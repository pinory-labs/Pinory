import { readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";

// A UI-only App: no Agent tools, network requests or project data access.
export function handleMcp(request: Request, context: { packageDir: string }): Promise<Response> {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "pinory-starbreaker", version: "1.0.0" }, { supportedProtocolVersions: ["2026-07-28"] });
    server.registerResource("game", "ui://pinory-starbreaker/main.html", { mimeType: "text/html;profile=mcp-app" }, uri => ({
      contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(join(context.packageDir, "ui/dist/index.html"), "utf8") }]
    }));
    return server;
  }, { legacy: "reject", responseMode: "auto", keepAliveMs: 0 });
  return handler.fetch(request);
}
