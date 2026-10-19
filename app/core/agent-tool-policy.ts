import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { currentSecurityContext } from "./security/context.ts";

export function agentToolPolicy(pi: ExtensionAPI) {
  pi.on("tool_call", (event, ctx) => {
    const policy = currentSecurityContext();
    if (policy?.sessionId === ctx.sessionManager.getSessionId() && policy.agentToolNames && !policy.agentToolNames.includes(event.toolName)) {
      return { block: true, reason: "此应用请求未允许使用该工具" };
    }
  });
}
