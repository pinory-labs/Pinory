import { discoverPluginResourcesWithManifests } from "./plugin-discovery.ts";
import { discoverAppResources } from "./apps/registry.ts";
import { extensionEntry, extensionSettingsDocuments, readExtensionConfigState, type ExtensionSettingsDocuments } from "./extension-settings.ts";
import type { UiExtensionManifest } from "./types.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import type { ExtensionInstallationScope } from "../shared/extension-scope.ts";

export type ExtensionResource = { kind: ExtensionKind; path: string; scope: ExtensionInstallationScope; enabled: boolean; manifest: UiExtensionManifest; error?: string; compatibilityError?: string };

/** Keep discovery failures actionable instead of collapsing missing, invalid
 * and disabled installations into the same opaque transport error. */
export function extensionUnavailableError(kind: ExtensionKind, id: string, resource?: ExtensionResource): Error {
  const reason = !resource ? "未找到扩展安装" : resource.error ? `安装无效：${resource.error}` : "当前项目未启用，请在扩展设置中启用并保存";
  return new Error(`Extension unavailable: ${kind}:${id}；${reason}${resource ? `（${resource.path}）` : ""}`);
}

export function discoverExtensionResources(options: { cwd: string; agentDir: string; kind?: ExtensionKind; includeDisabled?: boolean; tolerateInvalid?: boolean;
  documents?: ExtensionSettingsDocuments }): ExtensionResource[] {
  const documents = options.documents ?? extensionSettingsDocuments(options.cwd, options.agentDir);
  // Runtime lookups already know their kind; avoid loading unrelated package manifests.
  const plugins = options.kind === "app" ? [] : discoverPluginResourcesWithManifests(options, documents)
    .map(resource => ({ ...resource, kind: "plugin" as const }));
  if (options.kind === "plugin") return plugins;
  const { global: globalSettings, project: projectSettings } = documents;
  const apps = discoverAppResources(options.cwd, options.agentDir).map(resource => {
    const global = extensionEntry(globalSettings, "apps", resource.manifest.id);
    const project = extensionEntry(projectSettings, "apps", resource.manifest.id);
    const enabled = !resource.error && (typeof project.enabled === "boolean" ? project.enabled : global.enabled !== false);
    return { ...resource, kind: "app" as const, enabled };
  }).filter(resource => options.includeDisabled || resource.enabled);
  return [...plugins, ...apps];
}

export function extensionConfigState(projectDir: string, agentDir: string, resource: ExtensionResource, documents?: ExtensionSettingsDocuments) {
  return readExtensionConfigState(projectDir, agentDir, resource.kind === "app" ? "apps" : "plugins", resource.manifest.id, resource.manifest.configSchema, documents);
}
