import { discoverPluginResources } from "./plugin-discovery.ts";
import { readPluginManifest, parseExtensionManifest } from "./plugin-manifest.ts";
import { discoverAppResources } from "./apps/registry.ts";
import { extensionEntry, readExtensionConfigState, readSettingsRecord } from "./extension-settings.ts";
import { join, basename, extname } from "node:path";
import type { UiExtensionManifest } from "./types.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import type { ExtensionInstallationScope } from "../shared/extension-scope.ts";

export type ExtensionResource = { kind: ExtensionKind; path: string; scope: ExtensionInstallationScope; enabled: boolean; manifest: UiExtensionManifest; error?: string };

export function discoverExtensionResources(options: { cwd: string; agentDir: string; kind?: ExtensionKind; includeDisabled?: boolean; tolerateInvalid?: boolean }): ExtensionResource[] {
  // Runtime lookups already know their kind; avoid loading unrelated package manifests.
  const plugins = options.kind === "app" ? [] : discoverPluginResources(options).flatMap(resource => {
    try { return [{ ...resource, kind: "plugin" as const, manifest: readPluginManifest(resource.path) }]; }
    catch (error) {
      if (!options.tolerateInvalid) throw error;
      return [{ ...resource, kind: "plugin" as const, enabled: false,
        error: resource.error ?? (error instanceof Error ? error.message : String(error)),
        manifest: parseExtensionManifest({ id: basename(resource.path, extname(resource.path)) }, resource.path, "plugin") }];
    }
  });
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
