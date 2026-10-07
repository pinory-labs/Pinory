import { basename, extname } from "node:path";
import { extensionInstallations, extensionDataScopeError } from "./extension-installations.ts";
import { isExtensionAllowedByPluginSettings, readPluginManifest } from "./plugin-manifest.ts";

export type PluginScope = "system" | "global" | "project";

export type PluginResource = {
  path: string;
  scope: PluginScope;
  enabled: boolean;
  error?: string;
};

export function discoverPluginResources(options: {
  cwd: string;
  agentDir: string;
  includeDisabled?: boolean;
  tolerateInvalid?: boolean;
}): PluginResource[] {
  const selected = new Map<string, PluginResource>();
  for (const candidate of extensionInstallations(options.cwd, options.agentDir, "plugin")) {
    let id = basename(candidate.path, extname(candidate.path));
    let error: string | undefined;
    let enabled = false;
    try {
      const manifest = readPluginManifest(candidate.path);
      id = manifest.id;
      error = extensionDataScopeError(manifest.dataScopes, candidate.scope);
      enabled = !error && isExtensionAllowedByPluginSettings(options.cwd, options.agentDir, candidate.path);
    } catch (caught) {
      if (!options.tolerateInvalid) throw caught;
      error = caught instanceof Error ? caught.message : String(caught);
    }
    // Disabled and invalid project installations also shadow lower layers.
    selected.set(id, { ...candidate, enabled, error });
  }
  return [...selected.values()].filter(resource => options.includeDisabled || resource.enabled);
}
