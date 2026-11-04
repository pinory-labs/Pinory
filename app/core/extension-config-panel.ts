import { sandboxLayout } from "./security/sandbox/registry.ts";
import { authorizeExecutionAsync, evaluateExecutionRequest, ExecutionPolicyError } from "./execution-policy.ts";
import { extensionDataEnvironment, prepareExtensionDataDirectories, requireExtensionDataDirectory, resolveExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";
import { dirname } from "node:path";
import { planExtensionDataAccess } from "./extension-data-context.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import { ExecutionRunner, resolveBackend } from "./security/runner.ts";
import { planExtensionCodeMounts } from "./security/worker-client.ts";
import { executionProjectPath } from "./security/sandbox/environment.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { createPinoryEnvironment } from "./runtime-env.ts";
import type { ExtensionConfigPanel } from "../shared/extension-config.ts";

/** Shared execution plumbing; the caller supplies the actual extension identity. */
export async function runExtensionConfigPanelProcess(options: {
  projectDir: string; entryPath: string; packageDir?: string; input: Record<string, unknown>; panel: ExtensionConfigPanel;
  kind: "app" | "plugin"; id?: string;
  dataScopes?: ("project" | "global" | "system")[]; installationScope?: "system" | "global" | "project";
}): Promise<string> {
  const { projectDir, entryPath, panel } = options;
  if (!options.id) throw new Error("Configuration panel requires an extension identity");
  const dataOptions = { projectDir, id: options.id, kind: options.kind, agentDir, resourcesDir, dataScopes: options.dataScopes,
    installationScope: options.installationScope };
  const dataDir = requireExtensionDataDirectory(resolveExtensionDataDirectories(dataOptions));
  const dataRequest = { projectDir, capability: "file-write" as const, source: "rpc" as const, resource: dataDir,
    extensionKind: options.kind, extensionId: options.id,
    extensionDataScopes: options.dataScopes, extensionInstallationScope: options.installationScope };
  const dataDecision = evaluateExecutionRequest(dataRequest);
  if (dataDecision.effect === "deny") throw new ExecutionPolicyError(dataDecision, dataRequest);
  let env = createPinoryEnvironment({ FORCE_COLOR: "0", PINORY_PROJECT_DIR: projectDir,
    ...extensionDataEnvironment(options.id, options.kind, resolveExtensionDataDirectories(dataOptions)) }) as Record<string, string>;
  const constraints = { cwd: dataDir, timeoutMs: panel.timeoutMs ?? 120_000, maxOutputBytes: 2 * 1024 * 1024, allowedEnvironment: Object.keys(env) };
  const authorization = await authorizeExecutionAsync({ projectDir, capability: "command-execute", source: options.kind,
    operation: `${options.kind}.config-panel.rpc`, resourceKind: "command", command: process.execPath, background: false,
    extensionKind: options.kind, extensionId: options.id,
    extensionDataScopes: options.dataScopes, extensionInstallationScope: options.installationScope,
    chain: [{ kind: "project", id: projectDir }, { kind: options.kind, id: options.id }],
    constraints });
  const backend = resolveBackend(authorization.result.snapshot.effectiveConstraints.runner ?? "restricted-local", authorization.result.snapshot.effectiveConstraints, dataDir);
  const mounts = planExtensionCodeMounts(options.packageDir ?? dirname(entryPath), backend);
  const assignedData = prepareExtensionDataDirectories(dataOptions);
  const access = planExtensionDataAccess(assignedData, backend, projectDir);
  mounts.push(...access.readOnlyMounts);
  const pathMounts = [{ source: projectDir, target: executionProjectPath(projectDir, sandboxLayout(backend).filesystem)! }, ...mounts, ...access.writableMounts];
  const data = access.data;
  const pathMapper = new ExecutionPathMapper(sandboxLayout(backend).filesystem, pathMounts);
  const workerPath = (value: string) => pathMapper.requirePath(value, "host", "execution");
  env = { ...env, PINORY_PROJECT_DIR: workerPath(projectDir) ?? "", ...extensionDataEnvironment(options.id, options.kind, data) };
  const input: Record<string, unknown> = { ...options.input, projectDir: workerPath(projectDir), dataDir: requireExtensionDataDirectory(data), data };
  for (const key of ["pluginDir", "appDir", "extensionDir", "agentDir"]) {
    if (typeof input[key] === "string") input[key] = workerPath(input[key]);
  }
  const result = await new ExecutionRunner(getSecurityRuntime(projectDir).broker).run({ executable: sandboxLayout(backend).nodeExecutable,
    arguments: ["--experimental-strip-types", workerPath(entryPath)!], cwd: dataDir, readOnlyMounts: mounts, writableMounts: access.writableMounts,
    env, stdin: `${JSON.stringify(input)}\n`, authorization,
    constraints: { ...authorization.result.snapshot.effectiveConstraints, ...constraints } });
  if (result.timedOut) throw new Error("配置面板 RPC 超时");
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).slice(-1000) || `配置面板 RPC 退出：${result.code}`);
  return result.stdout;
}
