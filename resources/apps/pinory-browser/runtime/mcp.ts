import { readFileSync } from "node:fs";
import { Server, createMcpHandler } from "@modelcontextprotocol/server";
import type { AppMcpContext } from "../../../extension-runtime/app-server.ts";
import { browserServerInfo } from "../lib/app-info.mjs";

const tools = JSON.parse(readFileSync(new URL("../tools.json", import.meta.url), "utf8"));
// The MCP facade owns no browser process. Views and every Agent share the
// project owner through the SDK, including when this facade is disconnected.
export async function handleMcp(request: Request, context: AppMcpContext): Promise<Response> {
  const handler = createMcpHandler(() => {
    const server = new Server(browserServerInfo, {
      supportedProtocolVersions: ["2026-07-28"], capabilities: { tools: {} }
    });
    server.setRequestHandler("tools/list", async () => ({ tools }));
    server.setRequestHandler("tools/call", async ({ params }, ctx) => server.projectCallToolResult(
      await context.pinory.browser.call(params.name, params.arguments, { signal: ctx.mcpReq.signal,
        taskId: typeof params._meta?.pinorySecretTaskId === "string" ? params._meta.pinorySecretTaskId : undefined,
        onprogress: progress => { const progressToken = params._meta?.progressToken; if (progressToken !== undefined) void ctx.mcpReq.notify({ method: "notifications/progress", params: { ...progress, progressToken } }).catch(() => {}); }
      }), undefined));
    return server;
  }, { legacy: "reject", responseMode: "auto", keepAliveMs: 0 });
  return handler.fetch(request);
}
