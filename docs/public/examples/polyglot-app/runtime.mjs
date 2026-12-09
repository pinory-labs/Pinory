import { readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { calculate, calculateInput } from "./business.mjs";
import { history } from "./history.mjs";
import { queueCalculation, queueInput } from "./background.mjs";

const uri = "ui://pinory-polyglot-example/main.html";
// This package chooses a small official MCP adapter. Core does not require this
// adapter: a backend in any language may serve modern MCP directly over stdio.
export function handleMcp(request, context) {
  return createMcpHandler(() => {
    const server = new McpServer({ name: context.extensionId, version: "1.0.0" }, { supportedProtocolVersions: ["2026-07-28"] });
    server.registerResource("view", uri, { mimeType: "text/html;profile=mcp-app" }, resource => ({ contents: [{ uri: resource.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(join(context.packageDir, "ui/index.html"), "utf8") }] }));
    server.registerTool("calculate", { description: "Multiply quantity by unit price using the selected business backend",
      inputSchema: calculateInput,
      annotations: { readOnlyHint: false }, _meta: { ui: { resourceUri: uri } }
    }, async input => {
      const value = await calculate(context, input);
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
    });
    server.registerTool("history", { description: "Read this project's saved calculations and background queue", inputSchema: {},
      annotations: { readOnlyHint: true } }, async () => {
      const value = await history(context);
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
    });
    server.registerTool("queue", { description: "Save a calculation and register it with the enabled project background service", inputSchema: queueInput,
      annotations: { readOnlyHint: false } }, async input => {
      const value = await queueCalculation(context, input);
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
    });
    return server;
  }, { legacy: "reject", responseMode: "auto" }).fetch(request);
}
