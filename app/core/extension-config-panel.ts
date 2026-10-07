import { authorizeExecutionAsync, evaluateExecutionRequest, ExecutionPolicyError } from "./execution-policy.ts";
import { extensionDataPath, ensureExtensionDataDirectory } from "../../resources/plugin-runtime/extension-data.ts";
import { ExecutionRunner } from "./security/runner.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { createPinoryEnvironment } from "./runtime-env.ts";
import type { ExtensionConfigPanel } from "../shared/extension-config.ts";

/** Shared execution plumbing; the caller supplies the actual extension identity. */
export async function runExtensionConfigPanelProcess(options: {
  projectDir: string; entryPath: string; input: Record<string, unknown>; panel: ExtensionConfigPanel;
  kind: "app" | "plugin"; id?: string; directoryAccess?: "data" | "project" | "unrestricted";
  dataScopes?: ("project" | "global" | "system")[]; installationScope?: "system" | "global" | "project";
}): Promise<string> {
  const { projectDir, entryPath, panel } = options;
  if (!options.id) throw new Error("Configuration panel requires an extension identity");
  const dataDir = extensionDataPath(projectDir, options.id, options.kind);
  const dataRequest = { projectDir, capability: "file-write" as const, source: "rpc" as const, resource: dataDir,
    directoryAccess: "data" as const, extensionKind: options.kind, extensionId: options.id,
    extensionDataScopes: options.dataScopes, extensionInstallationScope: options.installationScope };
  const dataDecision = evaluateExecutionRequest(dataRequest);
  if (dataDecision.effect === "deny") throw new ExecutionPolicyError(dataDecision, dataRequest);
  const constraints = { cwd: dataDir, timeoutMs: panel.timeoutMs ?? 120_000, maxOutputBytes: 2 * 1024 * 1024 };
  const authorization = await authorizeExecutionAsync({ projectDir, capability: options.kind === "app" ? "app-run" : "plugin-run", source: "rpc",
    operation: `${options.kind}.config-panel.rpc`, resourceKind: options.kind, resource: entryPath, background: false,
    extensionKind: options.kind, extensionId: options.id, directoryAccess: options.directoryAccess,
    extensionDataScopes: options.dataScopes, extensionInstallationScope: options.installationScope,
    chain: options.id ? [{ kind: options.kind, id: options.id }] : undefined,
    constraints });
  ensureExtensionDataDirectory(projectDir, options.id, options.kind);
  const result = await new ExecutionRunner(getSecurityRuntime(projectDir).broker).run({ executable: process.execPath,
    arguments: ["--experimental-strip-types", entryPath], cwd: dataDir,
    env: createPinoryEnvironment({ FORCE_COLOR: "0" }) as Record<string, string>, stdin: `${JSON.stringify({ ...options.input, dataDir })}\n`, authorization,
    constraints: { ...authorization.result.snapshot.effectiveConstraints, ...constraints } });
  if (result.timedOut) throw new Error("配置面板 RPC 超时");
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).slice(-1000) || `配置面板 RPC 退出：${result.code}`);
  return result.stdout;
}
