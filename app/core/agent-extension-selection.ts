import { agentAllowsCapability, type AgentExtensionPreference } from "../shared/agents.ts";
import { discoverExtensionResources } from "./extension-discovery.ts";
import { discoverIndexedExtensionResources } from "./extension-index.ts";
import { extensionSettingsDocuments, type ExtensionSettingsDocuments } from "./extension-settings.ts";

/** The same enabled installation and Agent selection rules apply at both entry points. */
export function agentExtensionResources(cwd: string, agentDir: string, preference?: AgentExtensionPreference,
  documents?: ExtensionSettingsDocuments) {
  const resolvedDocuments = documents ?? extensionSettingsDocuments(cwd, agentDir);
  const installed = documents
    ? discoverExtensionResources({ cwd, agentDir, documents })
    : discoverIndexedExtensionResources({ cwd, agentDir });
  return { installed, selected: installed.filter(resource => agentAllowsCapability(preference, {
    extensionKind: resource.kind, pluginId: resource.manifest.id,
  })), documents: resolvedDocuments };
}
