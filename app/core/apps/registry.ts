import { join, resolve } from "node:path";
import { existsSync, lstatSync, readFileSync, readdirSync, mkdirSync } from "node:fs";
import { agentDir, resourceAppsDir } from "../paths.ts";
import { resolveExtensionPanelEntry } from "../extension-assets.ts";
import { extensionEntry, readSettingsRecord, readExtensionConfigState, setExtensionEntry, diffConfig, mergeConfig, configDefaults, isSettingsRecord } from "../extension-settings.ts";
import { appSegment, readAppManifest } from "./manifest.ts";
import { atomicAppJson, checkAppValue } from "./store.ts";
import type { JsonValue } from "../types.ts";
import type { AppDefinition, AppManifest } from "../../shared/apps.ts";
import type { ExtensionInstallationScope } from "../../shared/extension-scope.ts";

export type AppResource = { path: string; scope: ExtensionInstallationScope; manifest: AppManifest; error?: string };

/** Independent App package discovery: shipped resources, user install, project install. */
export function discoverAppResources(projectDir: string, globalAgentDir = agentDir): AppResource[] {
  const packages = new Map<string, AppResource>();
  for (const [root, scope] of [[resourceAppsDir, "system"], [join(globalAgentDir, "apps"), "global"], [join(projectDir, ".pi", "apps"), "project"]] as const) {
    if (!existsSync(root)) continue;
    if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) throw new Error("Invalid App installation directory");
    for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || !entry.isDirectory() || entry.isSymbolicLink()) continue;
      const path = join(root, entry.name);
      let resource: AppResource;
      try { resource = { path, scope, manifest: readAppManifest(path) }; }
      catch (caught) {
        // A broken project copy still shadows the global copy; never execute the fallback.
        let raw: Record<string, unknown> = {};
        try { const file = join(path, "app.json"); if (lstatSync(file).size < 2 * 1024 * 1024) raw = JSON.parse(readFileSync(file, "utf8")); } catch { /* Report the invalid package. */ }
        let id: string;
        try { id = appSegment(raw.id ?? entry.name); } catch { continue; }
        const views: AppManifest["apps"] = [];
        for (const item of Array.isArray(raw.apps) && raw.apps.length ? raw.apps.slice(0, 32) : [{ id: "app", label: id }]) {
          try { views.push({ id: appSegment(item.id), label: typeof item.label === "string" ? item.label : id, entry: "", adapterVersion: 1,
            instanceScope: "project", storageVersion: 1, initialState: null, actions: [], capabilities: [], directoryAccess: "unrestricted", dataScopes: ["project"] }); } catch { /* Skip unroutable view IDs. */ }
        }
        resource = { path, scope, error: caught instanceof Error ? caught.message : String(caught),
          manifest: { id, name: typeof raw.name === "string" ? raw.name : id, apps: views, skills: [], directoryAccess: "unrestricted", dataScopes: ["project"], uiHints: {}, runtime: { projectServices: {}, serverApis: {} } } };
      }
      packages.set(resource.manifest.id, resource);
    }
  }
  return [...packages.values()];
}

export function discoverApps(projectDir: string, globalAgentDir = agentDir): AppDefinition[] {
  const globalSettings = readSettingsRecord(join(globalAgentDir, "settings.json"));
  const projectSettings = readSettingsRecord(join(projectDir, ".pi", "settings.json"));
  return discoverAppResources(projectDir, globalAgentDir).flatMap(resource => {
    const { manifest, scope } = resource;
    const global = scope === "project" ? {} : extensionEntry(globalSettings, "apps", manifest.id);
    const project = extensionEntry(projectSettings, "apps", manifest.id);
    const globalEnabled = typeof global.enabled === "boolean" ? global.enabled : true;
    const projectEnabled = typeof project.enabled === "boolean" ? project.enabled : globalEnabled;
    const config = readExtensionConfigState(projectDir, globalAgentDir, "apps", manifest.id, manifest.configSchema, scope === "project");
    return manifest.apps.map(declaration => {
      const error = resource.error ?? (declaration.instanceScope === "global" && (scope === "project" || !declaration.dataScopes?.includes("global"))
        ? "Global App instance storage requires global data scope and a system or global installation" : undefined);
      return { ...declaration, key: `${manifest.id}:${declaration.id}`, packageId: manifest.id, packageName: manifest.name,
        packageVersion: manifest.version, description: manifest.description, skills: manifest.skills, configSchema: manifest.configSchema,
        uiHints: manifest.uiHints, configPanel: manifest.configPanel, config, installationScope: scope,
        globalEnabled, projectEnabled, globalConfigured: typeof global.enabled === "boolean", projectConfigured: typeof project.enabled === "boolean",
        enabled: projectEnabled, available: !error, error } satisfies AppDefinition;
    });
  }).sort((a, b) => a.label.localeCompare(b.label));
}

export function findAppPackage(projectDir: string, packageId: string, globalAgentDir = agentDir): AppResource {
  const resource = discoverAppResources(projectDir, globalAgentDir).find(item => item.manifest.id === packageId);
  if (!resource) throw new Error("应用未安装");
  return resource;
}
export function resolveApp(projectDir: string, key: string, globalAgentDir = agentDir) {
  const definition = discoverApps(projectDir, globalAgentDir).find(app => app.key === key);
  if (!definition?.enabled || !definition.available) throw new Error(definition?.error ?? "应用已停用或未安装");
  const resource = findAppPackage(projectDir, definition.packageId, globalAgentDir);
  if (definition.renderer) return { definition, resource };
  return { definition, resource, ...resolveExtensionPanelEntry(resource.path, definition.entry) };
}

export type AppSettingsPatch = { packageId: string; scope: "project" | "global"; enabled?: boolean; config?: Record<string, unknown> };
/** Settings are package scoped, like plugins, in the separate apps.entries namespace. */
export function writeAppSettings(projectDir: string, patches: AppSettingsPatch[], globalAgentDir = agentDir): void {
  const documents = new Map<string, Record<string, unknown>>();
  // Normalize project differences against the newly saved global values in the same batch.
  for (const patch of [...patches].sort((a, b) => Number(a.scope === "project") - Number(b.scope === "project"))) {
    if (!["project", "global"].includes(patch.scope)) throw new Error("Invalid App settings scope");
    const resource = findAppPackage(projectDir, appSegment(patch.packageId), globalAgentDir);
    if (resource.scope === "project" && patch.scope === "global") throw new Error("项目应用只能保存项目设置");
    if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") throw new Error("Invalid App enabled state");
    const file = join(patch.scope === "global" ? globalAgentDir : join(projectDir, ".pi"), "settings.json");
    const settings = documents.get(file) ?? readSettingsRecord(file);
    const update: Record<string, unknown> = {};
    if (patch.enabled !== undefined) update.enabled = patch.enabled;
    if (patch.config !== undefined) {
      if (resource.error) throw new Error(resource.error);
      if (!isSettingsRecord(patch.config)) throw new Error("App config must be an object");
      checkAppValue(patch.config, resource.manifest.configSchema);
      const state = readExtensionConfigState(projectDir, globalAgentDir, "apps", patch.packageId, resource.manifest.configSchema, resource.scope === "project");
      const globalDocument = documents.get(join(globalAgentDir, "settings.json"));
      const base = patch.scope === "global" ? state.system : globalDocument && resource.scope !== "project"
        ? mergeConfig(configDefaults(resource.manifest.configSchema), extensionEntry(globalDocument, "apps", patch.packageId).config as Record<string, JsonValue> ?? {}) : state.globalEffective;
      update.config = diffConfig(base, patch.config as Record<string, JsonValue>);
    }
    setExtensionEntry(settings, "apps", patch.packageId, update);
    documents.set(file, settings);
  }
  for (const [file, settings] of documents) {
    const directory = resolve(file, "..");
    mkdirSync(directory, { recursive: true });
    if (lstatSync(directory).isSymbolicLink()) throw new Error("Invalid App settings directory");
    atomicAppJson(file, settings);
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
