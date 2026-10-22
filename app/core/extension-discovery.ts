import { discoverPluginResourcesWithManifests } from "./plugin-discovery.ts";
import { discoverAppResources } from "./apps/registry.ts";
import { extensionEntry, readExtensionConfigState, readSettingsRecord } from "./extension-settings.ts";
import { join } from "node:path";
import type { UiExtensionManifest } from "./types.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import type { ExtensionInstallationScope } from "../shared/extension-scope.ts";

export type ExtensionResource = { kind: ExtensionKind; path: string; scope: ExtensionInstallationScope; enabled: boolean; manifest: UiExtensionManifest; error?: string };

export function discoverExtensionResources(options: { cwd: string; agentDir: string; kind?: ExtensionKind; includeDisabled?: boolean; tolerateInvalid?: boolean }): ExtensionResource[] {
  // Runtime lookups already know their kind; avoid loading unrelated package manifests.
  const plugins = options.kind === "app" ? [] : discoverPluginResourcesWithManifests(options)
    .map(resource => ({ ...resource, kind: "plugin" as const }));
  if (options.kind === "plugin") return plugins;
  const globalSettings = readSettingsRecord(join(options.agentDir, "settings.json"));
  const projectSettings = readSettingsRecord(join(options.cwd, ".pi", "settings.json"));
  const apps = discoverAppResources(options.cwd, options.agentDir).map(resource => {
    const global = resource.scope === "project" ? {} : extensionEntry(globalSettings, "apps", resource.manifest.id);
    const project = extensionEntry(projectSettings, "apps", resource.manifest.id);
    const enabled = !resource.error && (typeof project.enabled === "boolean" ? project.enabled : global.enabled !== false);
    return { ...resource, kind: "app" as const, enabled };
  }).filter(resource => options.includeDisabled || resource.enabled);
  return [...plugins, ...apps];
}

export function extensionConfigState(projectDir: string, agentDir: string, resource: ExtensionResource) {
  return readExtensionConfigState(projectDir, agentDir, resource.kind === "app" ? "apps" : "plugins", resource.manifest.id, resource.manifest.configSchema, resource.scope === "project");
}
