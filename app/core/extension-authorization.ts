import { discoverExtensionResources } from "./extension-discovery.ts";
import { pathKey } from "./path-utils.ts";
import { authorizeExecutionAsync, type ExecutionRequest } from "./execution-policy.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";

/** One owner binding for SDK operations, MCP discovery and later MCP calls. */
export function createExtensionAuthorizer(options: {
  cwd: string; agentDir: string; extensionId: string; extensionKind: ExtensionKind; expectedPath?: string;
}) {
  const discover = () => discoverExtensionResources({ cwd: options.cwd, agentDir: options.agentDir, kind: options.extensionKind, includeDisabled: true, tolerateInvalid: true })
    .find(item => item.kind === options.extensionKind && item.manifest.id === options.extensionId);
  const resource = discover();
  if (!resource?.enabled || resource.error) throw new Error(`Extension unavailable: ${options.extensionKind}:${options.extensionId}`);
  if (options.expectedPath && pathKey(resource.path) !== pathKey(options.expectedPath)) throw new Error("Extension stopped or replaced");
  return (request: ExecutionRequest) => {
    if (pathKey(request.projectDir) !== pathKey(options.cwd)) throw new Error("Extension host API is bound to its project");
    const current = discover();
    if (!current?.enabled || current.error || pathKey(current.path) !== pathKey(resource.path)) throw new Error("Extension stopped or replaced");
    const parent = currentSecurityContext();
    const chain = [...(parent?.chain ?? request.chain ?? [{ kind: "project" as const, id: options.cwd }])];
    if (chain.at(-1)?.kind !== options.extensionKind || chain.at(-1)?.id !== options.extensionId) {
      chain.push({ kind: options.extensionKind, id: options.extensionId, label: current.manifest.name });
    }
    const attributed: ExecutionRequest = { ...request, source: options.extensionKind, chain, enabledPluginServiceStart: false,
      directoryAccess: current.manifest.directoryAccess, extensionId: options.extensionId, extensionKind: options.extensionKind,
      extensionDataScopes: current.manifest.dataScopes, extensionInstallationScope: current.scope, extensionAgentDir: options.agentDir };
    return parent ? withSecurityContext({ ...parent, chain }, () => authorizeExecutionAsync(attributed)) : authorizeExecutionAsync(attributed);
  };
}
