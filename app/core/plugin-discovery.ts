import { basename, extname } from "node:path";
import { installedVersionError } from "./platform/execution.ts";
import { extensionInstallations, extensionDataScopeError, type ExtensionInstallation } from "./extension-installations.ts";
import { parseExtensionManifest, pluginEntryFromSettings, readPluginManifest } from "./plugin-manifest.ts";
import { extensionSettingsDocuments, type ExtensionSettingsDocuments } from "./extension-settings.ts";
import type { UiExtensionManifest } from "./types.ts";

export type PluginScope = "system" | "global" | "project";

export type PluginResource = {
  path: string;
  scope: PluginScope;
  enabled: boolean;
  compatibilityError?: string;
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

export function readPluginResource(candidate: ExtensionInstallation, tolerateInvalid = false): PluginResource & { manifest: UiExtensionManifest } {
  let id = basename(candidate.path, extname(candidate.path));
  let manifest: UiExtensionManifest | undefined;
  let error: string | undefined;
  try {
    manifest = readPluginManifest(candidate.path);
    error = extensionDataScopeError(manifest.dataScopes, candidate.scope);
    const compatibilityError = installedVersionError(manifest.executionRequirements);
    if (!error && compatibilityError) return { ...candidate, manifest, enabled: false, compatibilityError, error: compatibilityError };
  } catch (caught) {
    if (!tolerateInvalid) throw caught;
    error = caught instanceof Error ? caught.message : String(caught);
    manifest ??= parseExtensionManifest({ id }, candidate.path, "plugin", { placeholder: true });
  }
  return { ...candidate, enabled: false, error, manifest };
}

export function pluginResourceState(resource: PluginResource & { manifest: UiExtensionManifest }, documents: ExtensionSettingsDocuments,
  options: Pick<DiscoveryOptions, "tolerateInvalid">) {
  if (resource.error) return resource;
  try {
    const id = resource.manifest.id;
    const global = resource.scope === "project" ? undefined : pluginEntryFromSettings(documents.global, id).enabled;
    const project = pluginEntryFromSettings(documents.project, id).enabled;
    return { ...resource, enabled: typeof project === "boolean" ? project : global === true };
  } catch (caught) {
    if (!options.tolerateInvalid) throw caught;
    return { ...resource, enabled: false, error: caught instanceof Error ? caught.message : String(caught) };
  }
}

/** One fresh snapshot per discovery, including manifests and both settings layers. */
export function discoverPluginResourcesWithManifests(options: DiscoveryOptions, documents = extensionSettingsDocuments(options.cwd, options.agentDir)):
  Array<PluginResource & { manifest: UiExtensionManifest }> {
  const selected = new Map<string, PluginResource & { manifest: UiExtensionManifest }>();
  for (const candidate of extensionInstallations(options.cwd, options.agentDir, "plugin")) {
    const resource = pluginResourceState(readPluginResource(candidate, options.tolerateInvalid), documents, options);
    // Disabled and invalid project installations also shadow lower layers.
    selected.set(resource.manifest.id, resource);
  }
  return [...selected.values()].filter(resource => options.includeDisabled || resource.enabled);
}
