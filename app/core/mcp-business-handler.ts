import { appMcpProtocolVersion } from "../shared/mcp-policy.ts";
import type { ExtensionMcpAdapter } from "./types.ts";

type BusinessRequest = (tool: ExtensionMcpAdapter["tools"][number], request: Request) => Promise<Response>;
type BusinessView = { id: string; resourceUri: string; html: () => string };

/** The transport is shared. The execution scope supplies the HTTP dispatcher. */
export async function serveBusinessMcp(options: {
  name: string; version: string; tools: ExtensionMcpAdapter["tools"]; dispatch: BusinessRequest; views?: BusinessView[];
}) {
  const { McpServer, createMcpHandler, fromJsonSchema } = await import("@modelcontextprotocol/server");
  return createMcpHandler(() => {
    const server = new McpServer({ name: options.name, version: options.version }, { supportedProtocolVersions: [appMcpProtocolVersion] });
    for (const view of options.views ?? []) server.registerResource(view.id, view.resourceUri,
      { mimeType: "text/html;profile=mcp-app" }, uri => ({
        contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: view.html() }]
      }));
    for (const tool of options.tools) server.registerTool(tool.name, { title: tool.title, description: tool.description,
      inputSchema: fromJsonSchema(tool.inputSchema as Parameters<typeof fromJsonSchema>[0]),
      ...(tool.outputSchema ? { outputSchema: fromJsonSchema(tool.outputSchema as Parameters<typeof fromJsonSchema>[0]) } : {}),
      annotations: tool.annotations, _meta: tool._meta }, async (input, context) => {
      const response = await options.dispatch(tool, new Request(new URL(tool.path, "http://pinory.business"), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input), signal: context.mcpReq.signal,
      }));
      const text = await boundedText(response, 4 * 1024 * 1024);
      let result: unknown; try { result = JSON.parse(text); } catch { result = undefined; }
      return { content: [{ type: "text" as const, text }],
        ...(result && typeof result === "object" && !Array.isArray(result) ? { structuredContent: result as Record<string, unknown> } : {}),
        ...(response.ok ? {} : { isError: true }) };
    });
    return server;
  }, { legacy: "reject", responseMode: "auto" });
}

async function boundedText(response: Response, max: number) {
  if (!response.body) return "";
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try { for (;;) { const chunk = await reader.read(); if (chunk.done) return Buffer.concat(chunks).toString("utf8");
    length += chunk.value.length; if (length > max) throw new Error("MCP business result exceeds limit"); chunks.push(chunk.value);
  } } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
