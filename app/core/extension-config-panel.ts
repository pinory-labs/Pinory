import { sandboxLayout } from "./security/sandbox/registry.ts";
import { authorizeExecutionAsync, evaluateExecutionRequest, ExecutionPolicyError } from "./execution-policy.ts";
import { extensionDataEnvironment, prepareExtensionDataDirectories, requireExtensionDataDirectory, resolveExtensionDataDirectories, type ExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";
import { dirname } from "node:path";
import { planExtensionDataAccess } from "./extension-data-context.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import { ExecutionRunner, resolveBackend } from "./security/runner.ts";
import { planExtensionCodeMounts } from "./security/worker-client.ts";
import { executionProjectPath } from "./security/sandbox/environment.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { createPinoryEnvironment } from "./runtime-env.ts";
import { markExtensionPackage } from "./extension-code.ts";
import { pathKey } from "./path-utils.ts";
import type { ExtensionConfigPanel } from "../shared/extension-config.ts";

/** Shared execution plumbing; the caller supplies the actual extension identity. */
export async function runExtensionConfigPanelProcess(options: {
  projectDir: string; entryPath: string; packageDir?: string; input: Record<string, unknown>; panel: ExtensionConfigPanel;
  kind: "app" | "plugin"; id?: string;
  dataScopes?: ("project" | "global" | "system")[]; installationScope?: "system" | "global" | "project";
}): Promise<string> {
  const { projectDir, entryPath, panel } = options;
  if (!options.id) throw new Error("Configuration panel requires an extension identity");
  const packageDir = options.packageDir ?? dirname(entryPath);
  const dataOptions = { projectDir, id: options.id, kind: options.kind, agentDir, resourcesDir, dataScopes: options.dataScopes,
    installationScope: options.installationScope };
  const dataDir = requireExtensionDataDirectory(resolveExtensionDataDirectories(dataOptions));
  const dataRequest = { projectDir, capability: "file-write" as const, source: "rpc" as const, resource: dataDir,
    extensionKind: options.kind, extensionId: options.id,
    extensionDataScopes: options.dataScopes, extensionInstallationScope: options.installationScope };
  let env = createPinoryEnvironment({ FORCE_COLOR: "0", PINORY_PROJECT_DIR: projectDir,
    ...extensionDataEnvironment(options.id, options.kind, resolveExtensionDataDirectories(dataOptions)) }) as Record<string, string>;
  const method = options.input.method;
  const needsNetwork = typeof method === "string" && panel.networkMethods?.includes(method);
  const chain = [{ kind: "project" as const, id: projectDir }, { kind: options.kind, id: options.id }];
  const network = needsNetwork ? await authorizeExecutionAsync({ projectDir, capability: "network-access", source: options.kind,
    extensionKind: options.kind, extensionId: options.id, operation: `${options.kind}.config-panel.network`,
    resourceKind: options.kind, resource: `${options.id}:${method}`, chain, background: false,
    constraints: { cwd: projectDir, network: "allow" } }) : undefined;
  const constraints = { cwd: projectDir, timeoutMs: panel.timeoutMs ?? 120_000, maxOutputBytes: 2 * 1024 * 1024, allowedEnvironment: Object.keys(env),
    ...(network ? { network: network.result.snapshot.effectiveConstraints.network ?? "deny" as const } :
      panel.networkMethods ? { network: "deny" as const } : {}) };
  const authorization = await authorizeExecutionAsync(markExtensionPackage({ projectDir, capability: "command-execute", source: options.kind,
    operation: `${options.kind}.config-panel.rpc`, resourceKind: "command", command: process.execPath, background: false,
    extensionKind: options.kind, extensionId: options.id,
    extensionDataScopes: options.dataScopes, extensionInstallationScope: options.installationScope,
    chain,
    constraints }, packageDir));
  // The path mapper alone cannot expose package code: Supervisor admits only
  // the package bound to the authorized extension identity. Fail before exec
  // if that host-issued identity was lost during authorization.
  const authorizedPackage = authorization.result.snapshot.effectiveConstraints.extensionStorage?.packagePath;
  if (!authorizedPackage || pathKey(authorizedPackage) !== pathKey(packageDir)) {
    throw new Error("Configuration panel package boundary is unavailable");
  }
  const backend = resolveBackend(authorization.result.snapshot.effectiveConstraints.runner ?? "restricted-local", authorization.result.snapshot.effectiveConstraints, projectDir);
  const mounts = planExtensionCodeMounts(packageDir, backend);
  const assignedData = prepareExtensionDataDirectories(dataOptions);
  // Only the host can allocate an extension slot. Check the worker's write
  // permission on that allocated slot before exposing it to the process.
  const dataDecision = evaluateExecutionRequest(dataRequest);
  if (dataDecision.effect === "deny") throw new ExecutionPolicyError(dataDecision, dataRequest);
  const access = planExtensionDataAccess(assignedData, backend, projectDir);
  mounts.push(...access.readOnlyMounts);
  const pathMounts = [{ source: projectDir, target: executionProjectPath(projectDir, sandboxLayout(backend).filesystem)! }, ...mounts, ...access.writableMounts];
  const data = access.data;
  const pathMapper = new ExecutionPathMapper(sandboxLayout(backend).filesystem, pathMounts);
  const workerPath = (value: string) => pathMapper.requirePath(value, "host", "execution");
  env = { ...env, PINORY_PROJECT_DIR: workerPath(projectDir) ?? "", ...extensionDataEnvironment(options.id, options.kind, data) };
  const input = prepareExtensionConfigPanelInput(options.input, projectDir, data, pathMapper);
  const result = await new ExecutionRunner(getSecurityRuntime(projectDir).broker).run({ executable: sandboxLayout(backend).nodeExecutable,
    arguments: ["--experimental-strip-types", workerPath(entryPath)!], cwd: projectDir, readOnlyMounts: mounts, writableMounts: access.writableMounts,
    env, stdin: `${JSON.stringify(input)}\n`, authorization,
    constraints: { ...constraints, ...authorization.result.snapshot.effectiveConstraints } });
  if (result.timedOut) throw new Error("配置面板 RPC 超时");
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).slice(-1000) || `配置面板 RPC 退出：${result.code}`);
  return result.stdout;
}

/** Build the same path and configuration contract for App and plugin panels. */
export function prepareExtensionConfigPanelInput(
  source: Record<string, unknown>, projectDir: string, data: ExtensionDataDirectories, mapper: ExecutionPathMapper
): Record<string, unknown> {
  const workerPath = (value: string) => mapper.requirePath(value, "host", "execution");
  // The panel protocol is an allowlist: Core paths and future caller metadata
  // must not leak into an extension process merely because a caller added a field.
  const input: Record<string, unknown> = {
    method: source.method, payload: source.payload, scope: source.scope, config: source.config,
    projectDir: workerPath(projectDir), dataDir: requireExtensionDataDirectory(data), data
  };
  for (const key of ["pluginDir", "appDir", "extensionDir"]) {
    if (typeof source[key] === "string") input[key] = workerPath(source[key]);
  }
  return input;
}
