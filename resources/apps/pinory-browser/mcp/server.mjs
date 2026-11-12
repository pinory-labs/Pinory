import { Server } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { handleTool, shutdownBrowser, tools } from "./handlers.mjs";
import { browserServerInfo } from "../lib/app-info.mjs";

// Public MCP uses the official modern transport; Core's display/secret callbacks
// are private worker messages and never participate in MCP negotiation.
await serveStdio(() => {
  const server = new Server(browserServerInfo, {
    supportedProtocolVersions: ["2026-07-28"], capabilities: { tools: {} }
  });
  server.setRequestHandler("tools/list", async () => ({ tools }));
  server.setRequestHandler("tools/call", async ({ params }, ctx) => server.projectCallToolResult(await handleTool(params, {
    signal: ctx.mcpReq.signal, env: process.env,
    reportProgress(update = {}) {
      const progressToken = params._meta?.progressToken;
      if (progressToken !== undefined) void ctx.mcpReq.notify({ method: "notifications/progress", params: {
        progressToken, progress: Number.isFinite(update.progress) ? update.progress : 0,
        total: Number.isFinite(update.total) ? update.total : 1,
        ...(typeof update.message === "string" ? { message: update.message } : {})
      } });
    }
  }), undefined));
  return server;
}, { legacy: "reject" });
let stopping = false;
async function stop() { if (stopping) return; stopping = true; await shutdownBrowser(); }
process.stdin.once("end", () => { void stop(); });
for (const event of ["SIGINT", "SIGTERM"]) process.once(event, () => { void stop().finally(() => process.exit(0)); });
