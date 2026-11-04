import type { ExtensionResource } from "./extension-discovery.ts";
import { findExtensionResource } from "./extension-index.ts";
import { agentDir } from "./paths.ts";
import { resolveExtensionRuntimeEntry } from "./extension-assets.ts";
import { fetchExtensionModule, prepareExtensionModuleRuntime, type ModuleOperation } from "./extension-module-host.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { pathKey } from "./path-utils.ts";
import { resolveExecutionContext } from "./execution-policy.ts";
import type { McpExecutionOptions } from "./mcp-client.ts";
import type { UiMcpServerConfig } from "./types.ts";

/** Dispatch a standard Web Request to a declared package handler. No business API lives here. */
export function extensionMcpFetch(config: UiMcpServerConfig, execution: McpExecutionOptions): typeof fetch & { prepare: () => Promise<void> } {
  const projectDir = execution.projectDir!;
  const kind = execution.extensionKind ?? "plugin";
  const withContext = async <T>(signal: AbortSignal | undefined, run: (operation: ModuleOperation, resource: ExtensionResource, declared: UiMcpServerConfig) => Promise<T>): Promise<T> => {
    const resource = execution.extensionId ? findExtensionResource({ cwd: projectDir, agentDir, kind, id: execution.extensionId }) : undefined;
    if (!resource || resource.error) throw new Error("MCP extension unavailable");
    const declared = Object.values(resource.manifest.mcp?.servers ?? {}).find(item => config.adapter
      ? item.adapter && JSON.stringify(item.adapter) === JSON.stringify(config.adapter)
      : item.entry && item.handler === config.handler && resolveExtensionRuntimeEntry(resource.path, item.entry).entryPath === config.entry);
    if (!declared) throw new Error("MCP module is not declared by its owning extension");
    const parent = currentSecurityContext();
    if (parent && pathKey(parent.projectDir) !== pathKey(projectDir)) throw new Error("MCP request belongs to another project");
    const constraints = resolveExecutionContext({ projectDir, constraints: execution.constraints,
      extensionId: resource.manifest.id, extensionKind: kind, extensionInstallationScope: resource.scope,
      extensionDataScopes: resource.manifest.dataScopes }).constraints;
    const path = declared.entry ? resolveExtensionRuntimeEntry(resource.path, declared.entry).entryPath : undefined;
    const chain = [...(parent?.chain ?? []), { kind, id: resource.manifest.id }];
    return await withSecurityContext({ ...parent, projectDir, chain, constraints,
      sessionId: parent ? parent.sessionId : execution.sessionId, taskId: parent ? parent.taskId : execution.taskId,
      signal: parent?.signal && signal ? AbortSignal.any([parent.signal, signal]) : parent?.signal ?? signal }, async () => run({
      projectDir, packagePath: resource.path, extensionId: resource.manifest.id, extensionKind: kind,
      entry: path!, handler: declared.handler!, mode: "mcp", context: currentSecurityContext()!,
      boundary: { dataScopes: resource.manifest.dataScopes }
    }, resource, declared));
  };
  const packageFetch: typeof fetch = async (input, init) => {
    const request = new Request(input instanceof Request ? input : String(input), init);
    return withContext(request.signal, async (operation, resource, declared) => {
      if (declared.adapter) {
        const { fetchBusinessMcpAdapter } = await import("./extension-mcp-adapter.ts");
        return fetchBusinessMcpAdapter({ request, adapter: declared.adapter, resource, projectDir, kind });
      }
      return fetchExtensionModule(operation, request);
    });
  };
  return Object.assign(packageFetch, { prepare: () => withContext(undefined, async (operation, _resource, declared) => {
    // Declarative adapters serve their schemas in the host; their business
    // process remains lazy until an actual tool invocation.
    if (!declared.adapter) await prepareExtensionModuleRuntime(operation);
  }) });
}
