import { existsSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { RuntimeEnvironmentDeclaration } from "../../resources/extension-runtime/runtime-manager.mjs";
import { packagePath } from "../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { projectRoot, resourcesDir, runtimeDir } from "./paths.ts";
import { createMcpWorkerEnvironment } from "./mcp-worker-env.ts";
import { ExecutionRunner, resolveBackend, type AuthorizedExecution } from "./security/runner.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { createExtensionDataDirectories, planExtensionDataAccess } from "./extension-data-context.ts";
import { discoverExtensionResources } from "./extension-discovery.ts";
import { mapExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";

/** Preparation uses the selected execution backend, never a fallback to host execution. */
export async function prepareExtensionCommand(options: {
  projectDir: string; extensionId?: string; extensionKind?: "app" | "plugin"; agentDir?: string;
  command: string; args?: string[]; cwd?: string; env?: Record<string, string>;
  environment?: RuntimeEnvironmentDeclaration; authorization: AuthorizedExecution; signal?: AbortSignal;
}) {
  const constraints = options.authorization.result.snapshot.effectiveConstraints;
  const cwd = options.cwd ?? constraints.cwd ?? options.projectDir;
  const backend = resolveBackend(constraints.runner ?? "restricted-local", constraints, cwd);
  const virtual = backend === "container" || backend === "linux-sandbox";
  const map = (path: string, mounts: { source: string; target: string }[]) =>
    mapExtensionDataDirectories({ project: path }, mounts).project ?? path;
  const layout = resolveRuntimeLayout(projectRoot);
  // Preserve the worker allowlist. Never turn every host variable (including
  // provider credentials) into an explicitly approved extension variable.
  const inherited = createMcpWorkerEnvironment();
  const allowed = new Set((constraints.allowedEnvironment ?? [...Object.keys(inherited), ...Object.keys(options.env ?? {})]).map(key => key.toUpperCase()));
  const requested = Object.fromEntries(Object.entries(options.env ?? {}).filter(([key]) => allowed.has(key.toUpperCase())));
  const env = runtimeEnvironment(layout, { ...Object.fromEntries(Object.entries(inherited).filter(([key]) => allowed.has(key.toUpperCase()))), ...requested }) as Record<string, string>;
  const resource = options.extensionId ? discoverExtensionResources({ cwd: options.projectDir, agentDir: options.agentDir ?? join(layout.home, ".pi"), kind: options.extensionKind ?? "plugin" }).reverse().find(item => item.manifest.id === options.extensionId) : undefined;
  const packageRoot = resource?.path ?? options.cwd ?? options.projectDir;
  const data = options.extensionId ? createExtensionDataDirectories({ projectDir: options.projectDir, extensionId: options.extensionId, extensionKind: options.extensionKind ?? "plugin", agentDir: options.agentDir }) : {};
  const access = planExtensionDataAccess(data, backend);
  const commandMounts = [...access.readOnlyMounts, ...access.writableMounts,
    { source: packageRoot, target: virtual ? "/pinory/package" : packageRoot },
    { source: runtimeDir, target: virtual ? "/pinory/runtime" : runtimeDir }];
  const mapValue = (value: string) => isAbsolute(value) ? map(value, commandMounts) : value;
  const args = options.args?.map(mapValue);
  const readOnlyMounts = [commandMounts.at(-2)!, ...(existsSync(runtimeDir) ? [commandMounts.at(-1)!] : [])];
  const mappedPackage = map(packageRoot, commandMounts);
  const mappedData = data.default ? map(data.default, commandMounts) : undefined;
  const workHome = mappedData ? `${mappedData}/dependencies/home` : "/tmp/pinory-preparation";
  const mappedLayout = virtual ? { ...layout, root: "/pinory", runtime: "/pinory/runtime", home: workHome, agent: `${workHome}/.pi`,
    runtimeHome: workHome, cache: `${workHome}/cache`, state: `${workHome}/.pi/pinory`, logs: `${workHome}/logs` } : layout;
  const workerEnv = virtual ? runtimeEnvironment(mappedLayout, { ...Object.fromEntries(Object.entries(env).map(([key, value]) => [key, mapValue(value)])), PATH: "/usr/local/bin:/usr/bin:/bin" }) as Record<string, string> : env;
  // Native backends use the same environment and mounts, without requiring an interpreter.
  if (!options.environment && !/\{(?:platform|arch|exe)\}/.test(options.command) && !/^(?:node|python|python3|go|cargo|rustc|rustdoc)(?:\.exe)?$/.test(options.command)) {
    const executable = options.command.startsWith(".") ? packagePath(packageRoot, options.command) : options.command;
    return { executable: mapValue(executable), args, cwd, env: workerEnv, readOnlyMounts };
  }
  mkdirSync(runtimeDir, { recursive: true });
  const preparation = { ...options.authorization, result: { ...options.authorization.result, snapshot: { ...options.authorization.result.snapshot,
    effectiveConstraints: { ...constraints, timeoutMs: constraints.timeoutMs ?? 300000, allowedEnvironment: Object.keys(workerEnv) } } } };
  const result = await new ExecutionRunner(getSecurityRuntime(options.projectDir).broker).run({
    executable: virtual ? "node" : process.execPath,
    arguments: [virtual ? "/pinory/sdk/runtime-worker.mjs" : join(resourcesDir, "extension-runtime", "runtime-worker.mjs")],
    cwd, env: workerEnv, authorization: preparation, signal: options.signal,
    constraints: preparation.result.snapshot.effectiveConstraints,
    stdin: JSON.stringify({ environment: options.environment ? { ...options.environment, executable: options.environment.executable ? mapValue(options.environment.executable) : undefined } : undefined,
      command: mapValue(options.command), args,
      packageRoot: mappedPackage, dataRoot: mappedData, layout: mappedLayout, env: workerEnv }),
    readOnlyMounts: [{ source: join(resourcesDir, "extension-runtime"), target: virtual ? "/pinory/sdk" : join(resourcesDir, "extension-runtime") }, commandMounts.at(-2)!],
    // Only the preparation worker can write the shared runtime. The extension gets a read-only mount.
    writableMounts: [commandMounts.at(-1)!]
  });
  if (result.code !== 0 || result.timedOut) throw new Error(`Extension environment preparation failed (${options.command}): ${result.stderr || "preparation timed out"}`);
  const prepared = JSON.parse(result.stdout) as { executable: string; args: string[]; cwd: string; env: Record<string, string> };
  const copiedNodePackage = options.environment?.language === "node" && options.environment.dependencies;
  // Node's ESM resolver uses the executing file's location, so a managed dependency installation
  // runs the private package copy; NODE_PATH would silently resolve the wrong dependency tree.
  const hostCwd = virtual ? map(prepared.cwd, commandMounts.map(mount => ({ source: mount.target, target: mount.source }))) : prepared.cwd;
  return { ...prepared, cwd: copiedNodePackage ? hostCwd : cwd, readOnlyMounts: [commandMounts.at(-2)!, commandMounts.at(-1)!] };
}
