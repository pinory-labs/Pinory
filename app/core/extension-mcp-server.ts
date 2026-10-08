import { pathToFileURL } from "node:url";
import { statSync } from "node:fs";
import { discoverExtensionResources } from "./extension-discovery.ts";
import { agentDir } from "./paths.ts";
import { resolveExtensionRuntimeEntry } from "./extension-assets.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { createExtensionHostApi } from "./extension-host-api.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { pathKey } from "./path-utils.ts";
import type { McpExecutionOptions } from "./mcp-client.ts";
import type { UiMcpServerConfig } from "./types.ts";

/** Dispatch a standard Web Request to a declared package handler. No business API lives here. */
export function extensionMcpFetch(config: UiMcpServerConfig, execution: McpExecutionOptions): typeof fetch {
  const projectDir = execution.projectDir!;
  const kind = execution.extensionKind ?? "plugin";
  return async (input, init) => {
    const resource = discoverExtensionResources({ cwd: projectDir, agentDir }).find(item => item.kind === kind && item.manifest.id === execution.extensionId);
    if (!resource || resource.error) throw new Error("MCP extension unavailable");
    const declared = Object.values(resource.manifest.mcp?.servers ?? {}).find(item => item.entry && item.handler === config.handler && resolveExtensionRuntimeEntry(resource.path, item.entry).entryPath === config.entry);
    if (!declared) throw new Error("MCP module is not declared by its owning extension");
    const parent = currentSecurityContext(), constraints = execution.constraints ?? parent?.constraints;
    if (parent && pathKey(parent.projectDir) !== pathKey(projectDir)) throw new Error("MCP request belongs to another project");
    const profile = readProjectRuntimeSettings(projectDir).executionProfile;
    if (profile === "isolated-strict" || constraints?.runner && !["local", "restricted-local"].includes(constraints.runner)) throw new Error("Package MCP cannot run in the host when strict isolation is required; use a managed stdio server");
    const path = resolveExtensionRuntimeEntry(resource.path, declared.entry!).entryPath;
    const module = await import(`${pathToFileURL(path).href}?v=${statSync(path).mtimeMs}`);
    const handler = module[declared.handler!];
    if (typeof handler !== "function") throw new Error("MCP handler export not found");
    const chain = [...(parent?.chain ?? []), { kind, id: resource.manifest.id }];
    const request = new Request(input instanceof Request ? input : String(input), init);
    return await withSecurityContext({ ...parent, projectDir, chain, constraints,
      sessionId: parent ? parent.sessionId : execution.sessionId, taskId: parent ? parent.taskId : execution.taskId,
      signal: parent?.signal ? AbortSignal.any([parent.signal, request.signal]) : request.signal }, () => handler(request, {
      projectDir, packageDir: resource.path, extensionId: resource.manifest.id, extensionKind: kind,
      pinory: createExtensionHostApi({ extensionId: resource.manifest.id, extensionKind: kind, cwd: projectDir })
    }));
  };
}
