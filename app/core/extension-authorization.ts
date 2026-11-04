import { extensionUnavailableError } from "./extension-discovery.ts";
import { findExtensionResource } from "./extension-index.ts";
import { pathKey } from "./path-utils.ts";
import { authorizeExecutionAsync, type ExecutionRequest } from "./execution-policy.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { builtinChain, isBundledInstallation, markBuiltin, unmarkBuiltin } from "./builtin-trust.ts";
import { markExtensionPackage } from "./extension-code.ts";

/** One owner binding for SDK operations, MCP discovery and later MCP calls. */
export function createExtensionAuthorizer(options: {
  cwd: string; agentDir: string; extensionId: string; extensionKind: ExtensionKind; expectedPath?: string;
}) {
  const discover = () => findExtensionResource({ cwd: options.cwd, agentDir: options.agentDir, kind: options.extensionKind, id: options.extensionId, includeDisabled: true });
  const resource = discover();
  if (!resource?.enabled || resource.error) throw extensionUnavailableError(options.extensionKind, options.extensionId, resource);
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
    let attributed: ExecutionRequest = markExtensionPackage({ ...unmarkBuiltin(request), source: options.extensionKind, chain, enabledPluginServiceStart: false,
      extensionId: options.extensionId, extensionKind: options.extensionKind,
      extensionDataScopes: (current.manifest.dataScopes ?? ["project"]).filter(scope => !request.extensionDataScopes || request.extensionDataScopes.includes(scope)), extensionInstallationScope: current.scope, extensionAgentDir: options.agentDir }, current.path);
    if (current.scope === "system" && isBundledInstallation(current.kind, current.manifest.id, current.path)
      && builtinChain(chain, (kind, id) => {
        const item = kind === options.extensionKind && id === options.extensionId ? current
          : findExtensionResource({ cwd: options.cwd, agentDir: options.agentDir, kind, id });
        return item?.enabled && !item.error ? item.path : undefined;
      })) attributed = markBuiltin(attributed);
    return parent ? withSecurityContext({ ...parent, chain }, () => authorizeExecutionAsync(attributed)) : authorizeExecutionAsync(attributed);
  };
}
