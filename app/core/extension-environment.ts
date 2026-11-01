import { fileMountTarget, packageMountTarget } from "./security/sandbox/mount-identity.ts";
import { extensionSdkMounts } from "./security/sandbox/sdk-mounts.ts";
import { sandboxLayout } from "./security/sandbox/registry.ts";
import { planRuntimeAssetMounts } from "./security/sandbox/runtime-mounts.ts";
import { executionProjectPath } from "./security/sandbox/environment.ts";
import { existsSync, readdirSync } from "node:fs";
import { authorizeDependencyInstallation, authorizeRuntimeInstallation } from "./runtime-installation.ts";
import { isAbsolute, join } from "node:path";
import type { RuntimeEnvironmentDeclaration } from "../../resources/extension-runtime/runtime-manager.mjs";
import { packagePath } from "../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { projectRoot, resourcesDir, runtimeDir } from "./paths.ts";
import { createMcpWorkerEnvironment } from "./mcp-worker-env.ts";
import { ExecutionRunner, resolveBackend, type AuthorizedExecution } from "./security/runner.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import type { ExecutionConstraints } from "./security/types.ts";
import type { RunnerBackend } from "./security/sandbox/types.ts";
import { createExtensionDataDirectories, planExtensionDataAccess } from "./extension-data-context.ts";
import { discoverExtensionResources } from "./extension-discovery.ts";
import { extensionDataEnvironment, mapExtensionDataDirectories, prepareExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { workspaceAccess } from "./workspace-access.ts";

type RuntimeResourceKind = "app" | "plugin" | "skill";

export type ExtensionExecutionPlan = Readonly<{
  backend: RunnerBackend;
  executable: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  authorization: AuthorizedExecution;
  constraints: Readonly<ExecutionConstraints>;
  readOnlyMounts: readonly { source: string; target: string }[];
  writableMounts: readonly { source: string; target: string }[];
}>;

/** Convert a prepared plan into the only supported Runner launch request shape. */
export function extensionExecutionRequest(plan: ExtensionExecutionPlan, overrides: {
  stdin?: string; signal?: AbortSignal; onData?: (data: Buffer) => void;
} = {}) {
  const constraints = { ...plan.constraints, allowedEnvironment: Object.keys(plan.env) };
  const authorization = { ...plan.authorization, result: { ...plan.authorization.result,
    snapshot: { ...plan.authorization.result.snapshot, effectiveConstraints: constraints } } };
  return { executable: plan.executable, arguments: [...plan.args], cwd: plan.cwd, env: { ...plan.env },
    readOnlyMounts: plan.readOnlyMounts.map(mount => ({ ...mount })),
    writableMounts: plan.writableMounts.map(mount => ({ ...mount })),
    constraints, authorization, ...overrides };
}

function pinExecutionBackend(authorization: AuthorizedExecution, constraints: ExecutionConstraints, backend: RunnerBackend): AuthorizedExecution {
  const pinned = { ...constraints, runner: backend };
  return { ...authorization, result: { ...authorization.result,
    snapshot: { ...authorization.result.snapshot, effectiveConstraints: pinned } } };
}

/** Preparation uses the selected execution backend, never a fallback to host execution. */
export async function prepareExtensionCommand(options: {
  projectDir: string; extensionId?: string; extensionKind?: RuntimeResourceKind; agentDir?: string; packageRoot?: string;
  command: string; args?: string[]; cwd?: string; env?: Record<string, string>;
  environment?: RuntimeEnvironmentDeclaration; authorization: AuthorizedExecution; signal?: AbortSignal;
}) {
  const constraints = options.authorization.result.snapshot.effectiveConstraints;
  const cwd = options.cwd ?? constraints.cwd ?? options.projectDir;
  const backend = resolveBackend(constraints.runner ?? "restricted-local", constraints, cwd);
  const baseAuthorization = pinExecutionBackend(options.authorization, constraints, backend);
  const sandboxFilesystem = sandboxLayout(backend).filesystem;
  const virtual = sandboxFilesystem === "mapped";
  const mappedProjectDir = executionProjectPath(options.projectDir, sandboxFilesystem);
  const map = (path: string, mounts: { source: string; target: string }[]) =>
    mapExtensionDataDirectories({ project: path }, mounts).project ?? path;
  const layout = resolveRuntimeLayout(projectRoot);
  // Preserve the worker allowlist. Never turn every host variable (including
  // provider credentials) into an explicitly approved extension variable.
  const inherited = createMcpWorkerEnvironment();
  const allowed = new Set((constraints.allowedEnvironment ?? [...Object.keys(inherited), ...Object.keys(options.env ?? {})]).map(key => key.toUpperCase()));
  const requested = Object.fromEntries(Object.entries(options.env ?? {}).filter(([key]) => allowed.has(key.toUpperCase())));
  const env = runtimeEnvironment(layout, { ...Object.fromEntries(Object.entries(inherited).filter(([key]) => allowed.has(key.toUpperCase()))), ...requested }) as Record<string, string>;
  const extensionKind = options.extensionKind ?? "plugin";
  const resource = options.extensionId && !options.packageRoot && extensionKind !== "skill"
    ? discoverExtensionResources({ cwd: options.projectDir, agentDir: options.agentDir ?? join(layout.home, ".pi"), kind: extensionKind }).reverse().find(item => item.manifest.id === options.extensionId) : undefined;
  const packageRoot = options.packageRoot ?? resource?.path ?? options.cwd ?? options.projectDir;
  const data = options.extensionId ? extensionKind === "skill"
    ? prepareExtensionDataDirectories({ id: options.extensionId, kind: "skill", projectDir: options.projectDir, dataScopes: ["project"] })
    : createExtensionDataDirectories({ projectDir: options.projectDir, extensionId: options.extensionId, extensionKind, agentDir: options.agentDir }) : {};
  const access = planExtensionDataAccess(data, backend, options.projectDir, mappedProjectDir);
  const sdkMounts = extensionSdkMounts(virtual ? "mapped" : "host");
  const sharedMounts = virtual ? workspaceAccess.mounts(options.projectDir) : [];
  const sharedReadOnlyMounts = sharedMounts.filter(mount => mount.access === "read").map(({ source, target }) => ({ source, target }));
  const sharedWritableMounts = sharedMounts.filter(mount => mount.access === "write").map(({ source, target }) => ({ source, target }));
  const commandMounts = [...access.readOnlyMounts, ...access.writableMounts, ...sdkMounts,
    ...sharedMounts.map(({ source, target }) => ({ source, target })),
    { source: packageRoot, target: virtual ? extensionKind === "skill" || !options.extensionId
      ? fileMountTarget(packageRoot, options.projectDir, mappedProjectDir) ?? packageMountTarget(packageRoot)
      : packageMountTarget(packageRoot) : packageRoot },
    { source: runtimeDir, target: virtual ? "/pinory/runtime" : runtimeDir }];
  const extensionEnvironment = options.extensionId ? {
    ...extensionDataEnvironment(options.extensionId, extensionKind, access.data),
    PINORY_PROJECT_DIR: mappedProjectDir ?? ""
  } : {};
  const mapValue = (value: string) => isAbsolute(value) ? map(value, commandMounts) : value;
  const args = options.args?.map(mapValue);
  const readOnlyMounts = [...sdkMounts, commandMounts.at(-2)!, ...(existsSync(runtimeDir) ? [commandMounts.at(-1)!] : [])];
  const mappedPackage = map(packageRoot, commandMounts);
  const mappedData = data.default ? map(data.default, commandMounts) : undefined;
  const workHome = mappedData ? `${mappedData}/dependencies/home` : "/tmp/pinory-preparation";
  const mappedLayout = virtual ? { ...layout, root: "/pinory", runtime: "/pinory/runtime", home: workHome, agent: `${workHome}/.pi`,
    runtimeHome: workHome, cache: `${workHome}/cache`, state: `${workHome}/.pi/pinory`, logs: `${workHome}/logs`,
  } : layout;
  const injectedEnv = { ...Object.fromEntries(Object.entries(env).map(([key, value]) => [key, mapValue(value)])), ...extensionEnvironment };
  const workerEnv = virtual ? runtimeEnvironment(mappedLayout, { ...injectedEnv, PATH: "/usr/local/bin:/usr/bin:/bin" }, {
    platform: sandboxLayout(backend).runtimePlatform ?? process.platform, arch: process.arch,
    executable: sandboxLayout(backend).nodeExecutable
  }) as Record<string, string> : { ...env, ...extensionEnvironment };
  // Native backends use the same environment and mounts, without requiring an interpreter.
  if (!options.environment && !/\{(?:platform|arch|exe)\}/.test(options.command) && !/^(?:node|python|python3|go|cargo|rustc|rustdoc)(?:\.exe)?$/.test(options.command)) {
    const executable = options.command.startsWith(".") ? packagePath(packageRoot, options.command) : options.command;
    return createPlan({ backend, executable: mapValue(executable), args, cwd, env: workerEnv,
      authorization: baseAuthorization, constraints: { ...constraints, runner: backend }, readOnlyMounts: [...readOnlyMounts, ...sharedReadOnlyMounts],
      writableMounts: [...sharedWritableMounts, ...access.writableMounts] });
  }
  const preparation = { ...baseAuthorization, result: { ...baseAuthorization.result, snapshot: { ...baseAuthorization.result.snapshot,
    effectiveConstraints: { ...constraints, runner: backend, timeoutMs: constraints.timeoutMs ?? 300000, allowedEnvironment: Object.keys(workerEnv) } } } };
  const prepare = (authorization: AuthorizedExecution, directories: readonly string[] = [], allowDependencyInstall = false) => {
    const runtimeComponents = new Set(directories.map(directory => directory.split("/")[0]));
    const assets = planRuntimeAssetMounts(runtimeDir, backend, directories.length
      ? [...(existsSync(runtimeDir) ? readdirSync(runtimeDir, { withFileTypes: true }).filter(item => item.isDirectory() && !runtimeComponents.has(item.name))
        .map(item => ({ directory: item.name, access: "read" as const })) : []), ...directories.map(directory => ({ directory, access: "write" as const }))]
      : [{ directory: "", access: "read" }]);
    return new ExecutionRunner(getSecurityRuntime(options.projectDir).broker).run({
      executable: sandboxLayout(backend).nodeExecutable,
      arguments: [virtual ? "/pinory/sdk/runtime-worker.mjs" : join(resourcesDir, "extension-runtime", "runtime-worker.mjs")],
      cwd, env: workerEnv, authorization, signal: options.signal,
      // Use the authorization for this preparation attempt. The first
      // attempt uses the normal execution authorization; after the host has
      // approved runtime or dependency installation, that authorization also
      // carries the short-lived network permission needed by the installer.
      constraints: authorization.result.snapshot.effectiveConstraints,
      stdin: JSON.stringify({ environment: options.environment ? { ...options.environment, executable: options.environment.executable ? mapValue(options.environment.executable) : undefined } : undefined,
        command: mapValue(options.command), args, allowDependencyInstall,
        packageRoot: mappedPackage, dataRoot: mappedData, layout: mappedLayout, env: workerEnv, allowInstall: directories.length > 0 }),
      readOnlyMounts: [...sdkMounts,
        ...access.readOnlyMounts, ...sharedReadOnlyMounts, commandMounts.at(-2)!, ...assets.readOnlyMounts],
      writableMounts: [...sharedWritableMounts, ...access.writableMounts, ...assets.writableMounts]
    });
  };
  let activeAuthorization: AuthorizedExecution = preparation;
  const runtimeDirectories = new Set<string>();
  let dependencyAuthorized = false;
  let result = await prepare(activeAuthorization);
  for (let attempt = 0; attempt < 3 && result.code !== 0 && !result.timedOut; attempt++) {
    let failure: { code?: string; directory?: string; networkRequired?: boolean; stage?: string; message?: string } = {};
    try { failure = JSON.parse(result.stderr.trim()); } catch { /* Ordinary errors are reported below. */ }
    if (failure.code === "RUNTIME_INSTALLATION_REQUIRED" && !runtimeDirectories.has(failure.directory ?? "")
      && /^[a-z][a-z0-9-]{0,31}(?:\/[A-Za-z0-9_.-]+)*$/.test(failure.directory ?? "")) {
      const installation = await authorizeRuntimeInstallation(options.projectDir, [failure.directory!], activeAuthorization, options.signal);
      activeAuthorization = { ...installation, result: { ...installation.result, snapshot: { ...installation.result.snapshot,
        // Runtime installation is a host-managed preparation step. Keep the
        // original execution boundary, but carry only the separately approved
        // transient download access into this preparation Worker. The command
        // returned below still uses baseAuthorization and therefore does not
        // retain the installer's network grant.
        effectiveConstraints: { ...preparation.result.snapshot.effectiveConstraints,
          ...(installation.result.snapshot.effectiveConstraints.network
            ? { network: installation.result.snapshot.effectiveConstraints.network } : {}) } } } };
      runtimeDirectories.add(failure.directory!);
      result = await prepare(activeAuthorization, [...runtimeDirectories], dependencyAuthorized);
      continue;
    }
    if (failure.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED" && !dependencyAuthorized && options.extensionId) {
      if (failure.networkRequired !== false) {
        activeAuthorization = await authorizeDependencyInstallation(options.projectDir, activeAuthorization,
          { kind: extensionKind, id: options.extensionId }, options.signal);
      }
      dependencyAuthorized = true;
      result = await prepare(activeAuthorization, [...runtimeDirectories], true);
      continue;
    }
    break;
  }
  if (result.code !== 0 || result.timedOut) throw formatPreparationFailure(options.command, result.stderr, result.timedOut);
  const prepared = JSON.parse(result.stdout) as { executable: string; args: string[]; cwd: string; env: Record<string, string> };
  const copiedNodePackage = options.environment?.language === "node" && options.environment.dependencies;
  // Node's ESM resolver uses the executing file's location, so a managed dependency installation
  // runs the private package copy; NODE_PATH would silently resolve the wrong dependency tree.
  const hostCwd = virtual ? map(prepared.cwd, commandMounts.map(mount => ({ source: mount.target, target: mount.source }))) : prepared.cwd;
  // The paths returned in PINORY_DATA_DIRS and PINORY_* runtime variables must
  // remain mounted at those same targets when the prepared command is launched.
  return createPlan({ backend, ...prepared, cwd: copiedNodePackage ? hostCwd : cwd,
    authorization: baseAuthorization, constraints: { ...constraints, runner: backend },
    readOnlyMounts: [...sdkMounts, ...access.readOnlyMounts, ...sharedReadOnlyMounts, commandMounts.at(-2)!, commandMounts.at(-1)!],
    writableMounts: [...sharedWritableMounts, ...access.writableMounts] });
}

function createPlan(value: {
  backend: RunnerBackend; executable: string; args?: string[]; cwd?: string; env: Record<string, string>;
  authorization: AuthorizedExecution; constraints: ExecutionConstraints;
  readOnlyMounts: Array<{ source: string; target: string }>;
  writableMounts: Array<{ source: string; target: string }>;
}): ExtensionExecutionPlan {
  return Object.freeze({ backend: value.backend, executable: value.executable, args: Object.freeze([...(value.args ?? [])]),
    cwd: value.cwd ?? ".", env: Object.freeze({ ...value.env }), authorization: value.authorization,
    constraints: Object.freeze({ ...value.constraints }),
    readOnlyMounts: Object.freeze(value.readOnlyMounts.map(mount => Object.freeze({ ...mount }))),
    writableMounts: Object.freeze(value.writableMounts.map(mount => Object.freeze({ ...mount }))) });
}

function formatPreparationFailure(command: string, stderr: string, timedOut: boolean): Error {
  let failure: { message?: string; stage?: string; code?: string } = {};
  try { failure = JSON.parse(stderr.trim()); } catch { /* Use raw process output for non-JSON errors. */ }
  const detail = failure.message ?? (stderr.trim() || "preparation timed out");
  if (failure.code === "EXTENSION_DEPENDENCY_INSTALL_FAILED") {
    if (/Temporary failure in name resolution|Name or service not known|EAI_AGAIN|ENOTFOUND/i.test(detail))
      return new Error(`扩展依赖准备失败（${command}）：沙箱内 DNS 无法解析依赖源。请检查隔离环境的 DNS/网络，或在扩展包中提供当前平台的离线依赖。原始错误：${detail}`);
    if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|Network is unreachable/i.test(detail))
      return new Error(`扩展依赖准备失败（${command}）：沙箱无法连接依赖源。请检查隔离环境网络和目标服务。原始错误：${detail}`);
    return new Error(`扩展依赖准备失败（${failure.stage ?? "dependency-install"}，${command}）：${detail}`);
  }
  return new Error(`扩展运行环境准备失败（${failure.stage ?? "runtime"}，${command}）：${detail}${timedOut ? "（已超时）" : ""}`);
}
