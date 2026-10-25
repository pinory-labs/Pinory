import { prepareExtensionDataDirectories, type ExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";
import { discoverExtensionResources, extensionUnavailableError } from "./extension-discovery.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
export { planExtensionDataAccess } from "./security/directory-access.ts";

/** Allocate private data from the enabled manifest and installation layer, independently of business roots. */
export function createExtensionDataDirectories(options: { projectDir: string; extensionId: string; extensionKind: ExtensionKind; agentDir?: string }): ExtensionDataDirectories {
  const ownerAgentDir = options.agentDir ?? agentDir;
  const resource = discoverExtensionResources({ cwd: options.projectDir, agentDir: ownerAgentDir, kind: options.extensionKind, includeDisabled: true, tolerateInvalid: true }).find(item => item.manifest.id === options.extensionId);
  if (!resource?.enabled || resource.error) throw extensionUnavailableError(options.extensionKind, options.extensionId, resource);
  return prepareExtensionDataDirectories({ id: options.extensionId, kind: options.extensionKind, projectDir: options.projectDir, agentDir: ownerAgentDir, resourcesDir,
    dataScopes: resource.manifest.dataScopes, installationScope: resource.scope });
}
