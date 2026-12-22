import { readFileSync } from "node:fs";
import type { ExtensionMcpAdapter } from "./types.ts";
import type { IndexedResource } from "./extension-index.ts";
import { resolveExtensionRuntimeEntry, resolveExtensionPanelEntry } from "./extension-assets.ts";
import { fetchExtensionModule } from "./extension-module-host.ts";
import { currentSecurityContext } from "./security/context.ts";
import { serveBusinessMcp } from "./mcp-business-handler.ts";

/** Official MCP implementation; only explicitly mapped POST business endpoints become tools. */
export async function fetchBusinessMcpAdapter(options: {
  request: Request; adapter: ExtensionMcpAdapter; resource: IndexedResource; projectDir: string;
}): Promise<Response> {
  const { adapter, resource } = options;
  const api = resource.manifest.serverApis[adapter.api];
  if (!api || api.transport !== "http") throw new Error("MCP adapter requires a declared HTTP business API");
  // The adapter and views belong to the same validated installation revision.
  const views = resource.kind === "app" ? resource.manifest.apps.filter(view => {
    if (view.connection === "page") return false;
    const declared = resource.manifest.mcp?.servers[view.server]?.adapter;
    return declared === adapter || declared && JSON.stringify(declared) === JSON.stringify(adapter);
  }) : [];
  const mcp = await serveBusinessMcp({ name: resource.manifest.id, version: resource.manifest.version ?? "1.0.0", tools: adapter.tools,
    views: views.map(view => ({ ...view, html: () => readFileSync(resolveExtensionPanelEntry(resource.path, view.entry).entryPath, "utf8") })),
    dispatch: (_tool, request) => fetchExtensionModule({ projectDir: options.projectDir, packagePath: resource.path,
      extensionId: resource.manifest.id, extensionKind: resource.kind, apiId: adapter.api,
      entry: resolveExtensionRuntimeEntry(resource.path, api.entry).entryPath, handler: api.handler, backend: Boolean(api.process),
      mode: "http", context: { ...currentSecurityContext()!, signal: request.signal }, boundary: { dataScopes: resource.manifest.dataScopes }
    }, request),
  });
  return mcp.fetch(options.request);
}
