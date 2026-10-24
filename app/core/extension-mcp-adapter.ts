import { readFileSync } from "node:fs";
import type { ExtensionMcpAdapter } from "./types.ts";
import type { ExtensionResource } from "./extension-discovery.ts";
import { resolveExtensionRuntimeEntry, resolveExtensionPanelEntry } from "./extension-assets.ts";
import { fetchExtensionModule } from "./extension-module-host.ts";
import { currentSecurityContext } from "./security/context.ts";

/** Official MCP implementation; only explicitly mapped POST business endpoints become tools. */
export async function fetchBusinessMcpAdapter(options: {
  request: Request; adapter: ExtensionMcpAdapter; resource: ExtensionResource; projectDir: string; kind: "app" | "plugin";
}): Promise<Response> {
  const { McpServer, createMcpHandler, fromJsonSchema } = await import("@modelcontextprotocol/server");
  const { adapter, resource } = options;
  const api = resource.manifest.serverApis[adapter.api];
  if (!api || api.transport !== "http") throw new Error("MCP adapter requires a declared HTTP business API");
  const views = options.kind === "app" ? (await import("./apps/manifest.ts")).readAppManifest(resource.path).apps
    .filter(view => view.connection !== "page" && JSON.stringify(resource.manifest.mcp?.servers[view.server]?.adapter) === JSON.stringify(adapter)) : [];
  return createMcpHandler(() => {
    const server = new McpServer({ name: resource.manifest.id, version: resource.manifest.version ?? "1.0.0" }, { supportedProtocolVersions: ["2026-07-28"] });
    for (const view of views) server.registerResource(view.id, view.resourceUri, { mimeType: "text/html;profile=mcp-app" }, uri => ({
      contents: [{ uri: uri.href, mimeType: "text/html;profile=mcp-app", text: readFileSync(resolveExtensionPanelEntry(resource.path, view.entry).entryPath, "utf8") }]
    }));
    for (const tool of adapter.tools) server.registerTool(tool.name, { title: tool.title, description: tool.description,
      inputSchema: fromJsonSchema(tool.inputSchema as Parameters<typeof fromJsonSchema>[0]),
      ...(tool.outputSchema ? { outputSchema: fromJsonSchema(tool.outputSchema) } : {}),
      annotations: tool.annotations, _meta: tool._meta }, async (input, context) => {
      const signal = context.mcpReq.signal;
      const response = await fetchExtensionModule({ projectDir: options.projectDir, packagePath: resource.path,
        extensionId: resource.manifest.id, extensionKind: options.kind, apiId: adapter.api,
        entry: resolveExtensionRuntimeEntry(resource.path, api.entry).entryPath, handler: api.handler, backend: Boolean(api.process),
        mode: "http", context: { ...currentSecurityContext()!, signal }, boundary: { dataScopes: resource.manifest.dataScopes }
      }, new Request(new URL(tool.path, "http://pinory.business"), { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(input), signal }));
      const text = await boundedText(response, 4 * 1024 * 1024);
      let result: unknown; try { result = JSON.parse(text); } catch { result = undefined; }
      return { content: [{ type: "text" as const, text }], ...(result && typeof result === "object" && !Array.isArray(result) ? { structuredContent: result as Record<string, unknown> } : {}),
        ...(response.ok ? {} : { isError: true }) };
    });
    return server;
  }, { legacy: "reject", responseMode: "auto" }).fetch(options.request);
}

async function boundedText(response: Response, max: number) {
  if (!response.body) return "";
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try { for (;;) { const chunk = await reader.read(); if (chunk.done) return Buffer.concat(chunks).toString("utf8");
    length += chunk.value.length; if (length > max) throw new Error("MCP business result exceeds limit"); chunks.push(chunk.value);
  } } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
