import { join, resolve } from "node:path";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { agentDir } from "../paths.ts";
import { resolveExtensionPanelEntry } from "../extension-assets.ts";
import { extensionEntry, readSettingsRecord, readExtensionConfigState, readExtensionBackgroundState, setExtensionEntry, diffConfig, mergeConfig, configDefaults, isSettingsRecord } from "../extension-settings.ts";
import { appSegment } from "./manifest.ts";
import { writeJsonAtomic } from "../json-file.ts";
import { checkAppValue } from "./validation.ts";
import type { JsonValue } from "../types.ts";
import type { AppDefinition } from "../../shared/apps.ts";
import { indexedExtensionResources, findExtensionResource } from "../extension-index.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import { extensionPackageDisplayPath } from "../extension-display-path.ts";
import { installedDisplayCatalog, directoryConfigHints } from "../extension-display-catalog.ts";
import type { AppResource } from "./resource.ts";
export type { AppResource } from "./resource.ts";

/** Independent App package discovery: shipped resources, user install, project install. */
export function discoverAppResources(projectDir: string, globalAgentDir = agentDir): AppResource[] {
  return [...indexedExtensionResources(projectDir, globalAgentDir, "app").values()];
}

export function discoverApps(projectDir: string, globalAgentDir = agentDir): AppDefinition[] {
  return appDefinitions(projectDir, globalAgentDir, discoverAppResources(projectDir, globalAgentDir));
}
function appDefinitions(projectDir: string, globalAgentDir: string, resources: AppResource[]): AppDefinition[] {
  const globalSettings = readSettingsRecord(join(globalAgentDir, "settings.json"));
  const projectSettings = readSettingsRecord(join(projectDir, ".pi", "settings.json"));
  const isolated = readProjectRuntimeSettings(projectDir).executionMode === "project-isolated";
  return resources.flatMap(resource => {
    const { manifest, scope } = resource;
    const display = installedDisplayCatalog(resource.path);
    const uiHints = directoryConfigHints(manifest.uiHints, display);
    const global = extensionEntry(globalSettings, "apps", manifest.id);
    const project = extensionEntry(projectSettings, "apps", manifest.id);
    const globalEnabled = typeof global.enabled === "boolean" ? global.enabled : true;
    const projectEnabled = typeof project.enabled === "boolean" ? project.enabled : globalEnabled;
    const config = readExtensionConfigState(projectDir, globalAgentDir, "apps", manifest.id, manifest.configSchema, { global: globalSettings, project: projectSettings });
    return manifest.apps.map(declaration => {
      const error = resource.error ?? (declaration.instanceScope === "global" && (scope === "project" || !declaration.dataScopes?.includes("global"))
        ? "Global App instance storage requires global data scope and a system or global installation" : undefined);
      return { ...declaration, key: `${manifest.id}:${declaration.id}`, packageId: manifest.id, packageName: manifest.name,
        iconRevision: declaration.iconAsset ? resource.iconRevision : undefined,
        packageVersion: manifest.version, languages: display?.languages, displayLocales: display?.apps[declaration.id], packageDisplayLocales: display?.package,
        mcpServerNames: Object.keys(manifest.mcp?.servers ?? {}), toolDisplayLocales: display?.tools,
        description: display?.package.en?.description, displayPath: extensionPackageDisplayPath(resource.path, isolated, projectDir),
        skills: manifest.skills, configSchema: manifest.configSchema,
        uiHints, configPanel: manifest.configPanel, uiPanels: manifest.uiPanels, config, installationScope: scope,
        globalEnabled, projectEnabled, globalConfigured: typeof global.enabled === "boolean", projectConfigured: typeof project.enabled === "boolean",
        hasBackgroundServices: Object.keys(manifest.projectServices).length > 0,
        ...readExtensionBackgroundState(projectDir, globalAgentDir, "apps", manifest.id, { global: globalSettings, project: projectSettings }),
        enabled: projectEnabled, available: !error, error, compatibilityError: resource.compatibilityError } satisfies AppDefinition;
    });
  }).sort((a, b) => a.label.localeCompare(b.label));
}

export function findAppPackage(projectDir: string, packageId: string, globalAgentDir = agentDir): AppResource {
  const resource = findExtensionResource({ cwd: projectDir, agentDir: globalAgentDir,
    kind: "app", id: appSegment(packageId), includeDisabled: true });
  if (!resource) throw new Error("应用未安装");
  return resource;
}
export function resolveApp(projectDir: string, key: string, globalAgentDir = agentDir) {
  const separator = key.indexOf(":");
  const packageId = separator < 1 ? key : key.slice(0, separator);
  const resource = findAppPackage(projectDir, packageId, globalAgentDir);
  if (!resource) throw new Error("应用已停用或未安装");
  const definition = appDefinitions(projectDir, globalAgentDir, [resource]).find(app => app.key === key);
  if (!definition?.enabled || !definition.available) throw new Error(definition?.error ?? "应用已停用或未安装");
  return { definition, resource, ...resolveExtensionPanelEntry(resource.path, definition.entry) };
}

export type AppSettingsPatch = { packageId: string; scope: "project" | "global"; enabled?: boolean; backgroundEnabled?: boolean; config?: Record<string, unknown> };
/** Settings are package scoped, like plugins, in the separate apps.entries namespace. */
export function writeAppSettings(projectDir: string, patches: AppSettingsPatch[], globalAgentDir = agentDir): void {
  applyAppSettings(prepareAppSettings(projectDir, patches, globalAgentDir));
}

export function prepareAppSettings(projectDir: string, patches: AppSettingsPatch[], globalAgentDir = agentDir) {
  const documents = new Map<string, Record<string, unknown>>();
  // Normalize project differences against the newly saved global values in the same batch.
  for (const patch of [...patches].sort((a, b) => Number(a.scope === "project") - Number(b.scope === "project"))) {
    if (!["project", "global"].includes(patch.scope)) throw new Error("Invalid App settings scope");
    const resource = findAppPackage(projectDir, appSegment(patch.packageId), globalAgentDir);
    if (resource.compatibilityError && (patch.enabled || patch.backgroundEnabled)) throw new Error(resource.compatibilityError);
    if (resource.scope === "project" && patch.scope === "global") throw new Error("项目应用只能保存项目设置");
    if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") throw new Error("Invalid App enabled state");
    if (patch.backgroundEnabled !== undefined && (typeof patch.backgroundEnabled !== "boolean" || !Object.keys(resource.manifest.projectServices).length)) throw new Error("App background entry is not declared");
    const file = join(patch.scope === "global" ? globalAgentDir : join(projectDir, ".pi"), "settings.json");
    const settings = documents.get(file) ?? readSettingsRecord(file);
    const update: Record<string, unknown> = {};
    if (patch.enabled !== undefined) update.enabled = patch.enabled;
    if (patch.backgroundEnabled !== undefined) update.backgroundEnabled = patch.backgroundEnabled;
    if (patch.config !== undefined) {
      if (resource.error) throw new Error(resource.error);
      if (!isSettingsRecord(patch.config)) throw new Error("App config must be an object");
      checkAppValue(patch.config, resource.manifest.configSchema);
      const state = readExtensionConfigState(projectDir, globalAgentDir, "apps", patch.packageId, resource.manifest.configSchema);
      const globalDocument = documents.get(join(globalAgentDir, "settings.json"));
      const base = patch.scope === "global" ? state.system : globalDocument
        ? mergeConfig(configDefaults(resource.manifest.configSchema), extensionEntry(globalDocument, "apps", patch.packageId).config as Record<string, JsonValue> ?? {}) : state.globalEffective;
      update.config = diffConfig(base, patch.config as Record<string, JsonValue>);
    }
    setExtensionEntry(settings, "apps", patch.packageId, update);
    documents.set(file, settings);
  }
  return documents;
}

export function applyAppSettings(documents: Map<string, Record<string, unknown>>): void {
  for (const [file, settings] of documents) {
    const directory = resolve(file, "..");
    mkdirSync(directory, { recursive: true });
    if (lstatSync(directory).isSymbolicLink()) throw new Error("Invalid App settings directory");
    writeJsonAtomic(file, settings);
  }
}
export function setAppAvailable(projectDir: string, key: string, enabled: boolean, scope: "project" | "global") {
  const app = discoverApps(projectDir).find(item => item.key === key);
  if (!app) throw new Error("应用未安装");
  writeAppSettings(projectDir, [{ packageId: app.packageId, scope, enabled }]);
}
export function appSkillPaths(projectDir: string, globalAgentDir = agentDir): string[] {
  const enabled = new Set(discoverApps(projectDir, globalAgentDir).filter(item => item.available && item.enabled).map(item => item.packageId));
  return discoverAppResources(projectDir, globalAgentDir).filter(item => enabled.has(item.manifest.id)).flatMap(resource => resource.manifest.skills
    .map(entry => join(resource.path, entry)).filter(path => existsSync(path)));
}
