import { basename, extname, join } from "node:path";
import { extensionInstallations, extensionDataScopeError } from "./extension-installations.ts";
import { parseExtensionManifest, pluginEntryFromSettings, readPluginManifest } from "./plugin-manifest.ts";
import { readSettingsRecord } from "./extension-settings.ts";
import type { UiExtensionManifest } from "./types.ts";

export type PluginScope = "system" | "global" | "project";

export type PluginResource = {
  path: string;
  scope: PluginScope;
  enabled: boolean;
  error?: string;
};

type DiscoveryOptions = {
  cwd: string;
  agentDir: string;
  includeDisabled?: boolean;
  tolerateInvalid?: boolean;
};

export function discoverPluginResources(options: DiscoveryOptions): PluginResource[] {
  return discoverPluginResourcesWithManifests(options).map(({ manifest: _, ...resource }) => resource);
}

/** One fresh snapshot per discovery, including manifests and both settings layers. */
export function discoverPluginResourcesWithManifests(options: DiscoveryOptions): Array<PluginResource & { manifest: UiExtensionManifest }> {
  const selected = new Map<string, PluginResource & { manifest: UiExtensionManifest }>();
  const documents = new Map<string, Record<string, unknown>>();
  const document = (file: string) => {
    let value = documents.get(file);
    if (!value) { value = readSettingsRecord(file); documents.set(file, value); }
    return value;
  };
  for (const candidate of extensionInstallations(options.cwd, options.agentDir, "plugin")) {
    let id = basename(candidate.path, extname(candidate.path));
    let error: string | undefined;
    let manifest: UiExtensionManifest | undefined;
    let enabled = false;
    try {
      manifest = readPluginManifest(candidate.path);
      id = manifest.id;
      error = extensionDataScopeError(manifest.dataScopes, candidate.scope);
      if (!error) {
        const global = candidate.scope === "project" ? undefined : pluginEntryFromSettings(document(join(options.agentDir, "settings.json")), id).enabled;
        const project = pluginEntryFromSettings(document(join(options.cwd, ".pi", "settings.json")), id).enabled;
        enabled = typeof project === "boolean" ? project : global === true;
      }
    } catch (caught) {
      if (!options.tolerateInvalid) throw caught;
      error = caught instanceof Error ? caught.message : String(caught);
      manifest ??= parseExtensionManifest({ id }, candidate.path, "plugin");
    }
    // Disabled and invalid project installations also shadow lower layers.
    selected.set(id, { ...candidate, enabled, error, manifest });
  }
  return [...selected.values()].filter(resource => options.includeDisabled || resource.enabled);
}
