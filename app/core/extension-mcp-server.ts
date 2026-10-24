import { discoverExtensionResources } from "./extension-discovery.ts";
import { agentDir } from "./paths.ts";
import { resolveExtensionRuntimeEntry } from "./extension-assets.ts";
import { fetchExtensionModule } from "./extension-module-host.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { pathKey } from "./path-utils.ts";
import type { McpExecutionOptions } from "./mcp-client.ts";
import type { UiMcpServerConfig } from "./types.ts";

/** Dispatch a standard Web Request to a declared package handler. No business API lives here. */
export function extensionMcpFetch(config: UiMcpServerConfig, execution: McpExecutionOptions): typeof fetch {
  const projectDir = execution.projectDir!;
  const kind = execution.extensionKind ?? "plugin";
  return async (input, init) => {
    const resource = discoverExtensionResources({ cwd: projectDir, agentDir, kind }).find(item => item.manifest.id === execution.extensionId);
    if (!resource || resource.error) throw new Error("MCP extension unavailable");
    const declared = Object.values(resource.manifest.mcp?.servers ?? {}).find(item => config.adapter
      ? item.adapter && JSON.stringify(item.adapter) === JSON.stringify(config.adapter)
      : item.entry && item.handler === config.handler && resolveExtensionRuntimeEntry(resource.path, item.entry).entryPath === config.entry);
    if (!declared) throw new Error("MCP module is not declared by its owning extension");
    const parent = currentSecurityContext(), constraints = execution.constraints ?? parent?.constraints;
    if (parent && pathKey(parent.projectDir) !== pathKey(projectDir)) throw new Error("MCP request belongs to another project");
    const path = declared.entry ? resolveExtensionRuntimeEntry(resource.path, declared.entry).entryPath : undefined;
    const chain = [...(parent?.chain ?? []), { kind, id: resource.manifest.id }];
    const request = new Request(input instanceof Request ? input : String(input), init);
    return await withSecurityContext({ ...parent, projectDir, chain, constraints,
      sessionId: parent ? parent.sessionId : execution.sessionId, taskId: parent ? parent.taskId : execution.taskId,
      signal: parent?.signal ? AbortSignal.any([parent.signal, request.signal]) : request.signal }, async () => {
      if (declared.adapter) {
        const { fetchBusinessMcpAdapter } = await import("./extension-mcp-adapter.ts");
        return fetchBusinessMcpAdapter({ request, adapter: declared.adapter, resource, projectDir, kind });
      }
      return fetchExtensionModule({
      projectDir, packagePath: resource.path, extensionId: resource.manifest.id, extensionKind: kind,
      entry: path!, handler: declared.handler!, mode: "mcp", context: currentSecurityContext()!,
      boundary: { dataScopes: resource.manifest.dataScopes }
    }, request);
    });
  };
}
