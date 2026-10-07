import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { agentDir } from "./paths.ts";
import type { McpServerPlan } from "./mcp-plan.ts";

export function createMcpAuthorizer(plan: Pick<McpServerPlan, "extensionKind" | "pluginId" | "pluginPath" | "agentDir">, cwd: string) {
  return plan.extensionKind ? createExtensionAuthorizer({ cwd, agentDir: plan.agentDir ?? agentDir, extensionId: plan.pluginId,
    extensionKind: plan.extensionKind, expectedPath: plan.pluginPath }) : authorizeExecutionAsync;
}
