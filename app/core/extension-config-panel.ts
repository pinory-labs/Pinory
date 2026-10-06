import { dirname } from "node:path";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { ExecutionRunner } from "./security/runner.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { createPiAgentUiEnvironment } from "./runtime-env.ts";
import type { ExtensionConfigPanel } from "../shared/extension-config.ts";

/** Shared execution plumbing; the caller supplies the actual extension identity. */
export async function runExtensionConfigPanelProcess(options: {
  projectDir: string; entryPath: string; input: Record<string, unknown>; panel: ExtensionConfigPanel;
  kind: "app" | "plugin"; id?: string; directoryAccess?: "data" | "project" | "unrestricted";
  dataScopes?: ("project" | "global" | "system")[]; installationScope?: "system" | "global" | "project";
}): Promise<string> {
  const { projectDir, entryPath, panel } = options;
  const constraints = { cwd: dirname(entryPath), timeoutMs: panel.timeoutMs ?? 120_000, maxOutputBytes: 2 * 1024 * 1024 };
  const authorization = await authorizeExecutionAsync({ projectDir, capability: "plugin-run", source: "rpc",
    operation: `${options.kind}.config-panel.rpc`, resourceKind: options.kind === "plugin" ? "plugin" : "command", resource: entryPath, background: false,
    extensionKind: options.kind, extensionId: options.id, directoryAccess: options.directoryAccess,
    extensionDataScopes: options.dataScopes, extensionInstallationScope: options.installationScope,
    chain: options.id ? [{ kind: options.kind, id: options.id }] : undefined,
    constraints: { ...constraints, ...(options.kind === "plugin" ? { roots: [projectDir, dirname(entryPath)] } : {}) } });
  const result = await new ExecutionRunner(getSecurityRuntime(projectDir).broker).run({ executable: process.execPath,
    arguments: ["--experimental-strip-types", entryPath], cwd: dirname(entryPath),
    env: createPiAgentUiEnvironment({ FORCE_COLOR: "0" }) as Record<string, string>, stdin: `${JSON.stringify(options.input)}\n`, authorization,
    constraints: { ...authorization.result.snapshot.effectiveConstraints, ...constraints } });
  if (result.timedOut) throw new Error("配置面板 RPC 超时");
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).slice(-1000) || `配置面板 RPC 退出：${result.code}`);
  return result.stdout;
}
