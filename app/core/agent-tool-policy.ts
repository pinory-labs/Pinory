import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { currentSecurityContext } from "./security/context.ts";

export const deferredToolSearchName = "pinory_search_tools";
export const deferredToolCallName = "pinory_call_tool";

export function deferredTarget(tool: { name: string; exposure?: string }) {
  return tool.exposure === "deferred" || tool.exposure === "codemode" && tool.name.startsWith("mcp__");
}

/** The two entry points do not grant access to any target on their own. */
export function requestedAgentTools(active: string[], registered: { name: string; exposure?: string }[],
  requested?: readonly string[], parent?: readonly string[]) {
  if (!requested) return parent?.slice();
  const targets = new Set(registered.filter(deferredTarget).map(tool => tool.name));
  const names = new Set<string>();
  for (const name of requested) {
    if (!active.includes(name) && !targets.has(name)) throw new Error("请求包含此会话未启用的工具");
    if (parent && !parent.includes(name)) continue;
    names.add(name);
    if (targets.has(name)) {
      names.add(deferredToolSearchName);
      names.add(deferredToolCallName);
    }
  }
  return [...names];
}

export function agentToolPolicy(pi: ExtensionAPI) {
  pi.on("tool_call", (event, ctx) => {
    const policy = currentSecurityContext();
    if (policy?.sessionId === ctx.sessionManager.getSessionId() && policy.agentToolNames && !policy.agentToolNames.includes(event.toolName)) {
      return { block: true, reason: "此应用请求未允许使用该工具" };
    }
  });
}
