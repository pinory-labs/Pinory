import { lstatSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { validFileType } from "../../shared/file-associations.ts";
import { join, relative, isAbsolute } from "node:path";
import type { AppDeclaration, AppManifest } from "../../shared/apps.ts";
import { appIconShapes, isAppIconName } from "../../shared/app-icons.ts";
import { parseAppRuntimeDeclaration, UnsupportedAppRuntime } from "../../../resources/extension-runtime/app-runtime-contract.ts";
import { readConfigHints, readConfigPanel } from "../extension-settings.ts";
import { parseExtensionManifest } from "../plugin-manifest.ts";
import { installedIdentity } from "../installation-identity.ts";
import { resolveExtensionPanelEntry, resolveExtensionRuntimeEntry } from "../extension-assets.ts";
import { normalizeExtensionDataScopes } from "../../shared/extension-scope.ts";
import { checkAppSchema } from "./validation.ts";
import { PLATFORM_CAPABILITIES } from "../../../resources/extension-runtime/platform-contract.ts";
import { resolveExtensionPanelAsset } from "../extension-assets.ts";

export function appSegment(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value)
    || value.endsWith(".") || ["constructor", "prototype"].includes(value) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) throw new Error("Invalid App identifier");
  return value;
}

export function readAppDeclarations(value: unknown): AppManifest["apps"] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) throw new Error("apps must be an array of at most 32 declarations");
  const seen = new Set<string>();
  return value.map(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid App declaration");
    const item = raw as Record<string, unknown>;
    if (item.renderer !== undefined) throw new Error("App UI must use a package HTML entry");
    const id = appSegment(item.id);
    if (seen.has(id)) throw new Error(`Duplicate App: ${id}`);
    seen.add(id);
    for (const field of ["adapterVersion", "storageVersion", "stateSchema", "initialState", "actions", "capabilities"]) if (item[field] !== undefined) throw new Error(`App ${id}: obsolete field ${field}; use MCP Apps`);
    if (item.connection !== undefined && !["mcp", "page"].includes(String(item.connection))) throw new Error(`App ${id}: invalid connection`);
    if (item.uiSource !== undefined && (typeof item.uiSource !== "string" || !["entry", "resource"].includes(item.uiSource))) throw new Error(`App ${id}: invalid uiSource`);
    if (item.connection === "page" && item.uiSource === "resource") throw new Error(`App ${id}: page UI must use entry`);
    if (item.connection !== "page" && (typeof item.server !== "string" || !item.server.trim() || typeof item.resourceUri !== "string" || !item.resourceUri.startsWith("ui://"))) throw new Error(`App ${id}: MCP server and ui:// resourceUri are required`);
    if (item.connection === "page" && (item.server !== undefined || item.resourceUri !== undefined)) throw new Error(`App ${id}: page does not use an MCP resource`);
    if (item.iconAsset !== undefined && (typeof item.iconAsset !== "string" || !/^[\w./-]+\.(png|webp|svg)$/i.test(item.iconAsset) || item.iconAsset.startsWith("/") || item.iconAsset.split("/").includes(".."))) throw new Error(`App ${id}: invalid iconAsset`);
    let hostCapabilities: AppDeclaration["hostCapabilities"];
    if (item.hostCapabilities !== undefined) {
      const declaration = item.hostCapabilities as Record<string, unknown>;
      if (!declaration || typeof declaration !== "object" || Array.isArray(declaration) || Object.keys(declaration).some(key => !["required", "optional"].includes(key))) throw new Error(`App ${id}: invalid hostCapabilities`);
      for (const key of ["required", "optional"]) if (declaration[key] !== undefined && (!Array.isArray(declaration[key]) || (declaration[key] as unknown[]).some(name => !PLATFORM_CAPABILITIES.includes(name as any)))) throw new UnsupportedAppRuntime(`App ${id}: unsupported ${key} host capability`);
      hostCapabilities = declaration as AppDeclaration["hostCapabilities"];
    }
    if (typeof item.label !== "string" || !item.label.trim() || item.label.length > 120) throw new Error(`App ${id}: label is required`);
    if (item.icon !== undefined && !isAppIconName(item.icon)) {
      throw new Error(`App ${id}: invalid icon; use ${Object.keys(appIconShapes).join(", ")} (custom files use iconAsset)`);
    }
    if (item.acceptsFiles !== undefined && typeof item.acceptsFiles !== "boolean") throw new Error(`App ${id}: acceptsFiles must be a boolean`);
    if ((typeof item.entry !== "string" || !/^(?:\.\/)?[a-zA-Z0-9_./-]+\.html?$/.test(item.entry)
      || item.entry.split("/").includes("..") || item.entry.startsWith("/"))) throw new Error(`App ${id}: invalid HTML entry`);
    if (item.instanceScope !== "project" && item.instanceScope !== "global") throw new Error(`App ${id}: invalid instanceScope`);
    if (item.dataScopes !== undefined && (!Array.isArray(item.dataScopes) || item.dataScopes.some(scope => !["project", "global", "system"].includes(scope as string)))) throw new Error(`App ${id}: invalid dataScopes`);
    let runtime: AppDeclaration["runtime"];
    if (item.runtime !== undefined) {
      runtime = parseAppRuntimeDeclaration(item.runtime, id);
    }
    let presentation: AppDeclaration["presentation"];
    if (item.presentation !== undefined) {
      if (!item.presentation || typeof item.presentation !== "object" || Array.isArray(item.presentation)) throw new Error(`App ${id}: invalid presentation`);
      const value = item.presentation as Record<string, unknown>;
      for (const key of Object.keys(value)) if (!["layout", "mobile", "preferredOrientation", "browserFullscreen"].includes(key)) throw new Error(`App ${id}: unknown presentation option ${key}`);
      if (value.layout !== undefined && value.layout !== "safe" && value.layout !== "immersive") throw new Error(`App ${id}: invalid layout`);
      if (value.mobile !== undefined && !["workspace", "mobile-immersive"].includes(value.mobile as string)) throw new Error(`App ${id}: invalid mobile presentation`);
      if (value.preferredOrientation !== undefined && !["any", "portrait", "landscape"].includes(value.preferredOrientation as string)) throw new Error(`App ${id}: invalid preferred orientation`);
      if (value.browserFullscreen !== undefined && !["never", "optional"].includes(value.browserFullscreen as string)) throw new Error(`App ${id}: invalid browser fullscreen option`);
      presentation = {
        ...(value.layout !== undefined ? { layout: value.layout } : {}),
        mobile: (value.mobile ?? "mobile-immersive") as NonNullable<AppDeclaration["presentation"]>["mobile"],
        preferredOrientation: value.preferredOrientation as NonNullable<AppDeclaration["presentation"]>["preferredOrientation"] | undefined,
        browserFullscreen: value.browserFullscreen as NonNullable<AppDeclaration["presentation"]>["browserFullscreen"] | undefined
      };
    } else if (runtime) presentation = { mobile: "mobile-immersive" };
    if (item.fileOpenMode !== undefined && !["copy", "reference"].includes(String(item.fileOpenMode))) throw new Error(`App ${id}: invalid fileOpenMode`);
    if (item.fileOpenMode === "copy" && item.acceptsFiles !== true) throw new Error(`App ${id}: copy mode requires acceptsFiles`);
    if (item.fileTypes !== undefined && (!Array.isArray(item.fileTypes) || item.fileTypes.length > 200 || item.fileTypes.some(value => typeof value !== "string" || !validFileType(value)))) throw new Error(`App ${id}: invalid fileTypes`);
    if (item.fileTypes !== undefined && item.fileOpenMode !== "reference") throw new Error(`App ${id}: fileTypes requires reference opening`);
    let preview: AppDeclaration["preview"];
    if (item.preview !== undefined) {
      const p = item.preview as Record<string, unknown>;
      if (item.fileOpenMode !== "reference" || !p || typeof p !== "object" || Array.isArray(p) ||
        (p.icon !== undefined && !isAppIconName(p.icon)) ||
        typeof p.entry !== "string" || !/^(?:\.\/)?[a-zA-Z0-9_./-]+\.html?$/.test(p.entry) || p.entry.startsWith("/") || p.entry.split("/").includes("..") ||
        (p.placement !== undefined && p.placement !== "workspace" && p.placement !== "auxiliary") ||
        (p.fileTypes !== undefined && (!Array.isArray(p.fileTypes) || !p.fileTypes.length || p.fileTypes.length > 200 || p.fileTypes.some(t => typeof t !== "string" || !validFileType(t)))))
        throw new Error(`App ${id}: invalid document preview`);
      preview = { entry: p.entry, placement: p.placement === "workspace" ? "workspace" : "auxiliary", fileTypes: p.fileTypes as string[] | undefined, ...(p.icon && {icon:p.icon}) };
    }
    return { id, label: item.label.trim(), icon: item.icon as AppDeclaration["icon"], entry: item.entry as string, ...(preview && {preview}),
      fileTypes: item.fileTypes as string[] | undefined,
      fileOpenMode: item.fileOpenMode as AppDeclaration["fileOpenMode"],
      connection: item.connection as AppDeclaration["connection"], uiSource: item.uiSource as AppDeclaration["uiSource"], iconAsset: item.iconAsset as string | undefined, hostCapabilities,
      server: typeof item.server === "string" ? item.server : "", resourceUri: typeof item.resourceUri === "string" ? item.resourceUri : "", instanceScope: item.instanceScope, acceptsFiles: item.acceptsFiles === true,
      dataScopes: normalizeExtensionDataScopes(item.dataScopes), presentation, runtime };
  });
}

export function readAppManifest(directory: string): AppManifest {
  const file = join(directory, "app.json");
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Invalid app.json");
  const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid App manifest");
  const id = installedIdentity(directory, "app", appSegment(raw.id));
  if (raw.dataScopes !== undefined && (!Array.isArray(raw.dataScopes) || raw.dataScopes.some((scope: unknown) => !["project", "global", "system"].includes(String(scope))))) throw new Error("Invalid App package dataScopes");
  const dataScopes = normalizeExtensionDataScopes(raw.dataScopes);
  const declarations = Array.isArray(raw.apps) ? raw.apps.map((item: Record<string, unknown>) => ({ ...item, label: item?.label === undefined ? raw.name : item.label, dataScopes: item?.dataScopes ?? dataScopes })) : raw.apps;
  const apps = readAppDeclarations(declarations);
  if (apps.some(app => app.dataScopes?.some(scope => !dataScopes.includes(scope)))) throw new Error("App views cannot expand package data scopes");
  if (!apps.length) throw new Error("app.json must declare at least one App view");
  let browserProvider: AppManifest["browserProvider"];
  if (raw.browserProvider !== undefined) {
    const p = raw.browserProvider;
    if (!p || p.version !== 1 || !apps.some(view => view.id === p.view && view.instanceScope === "project")
      || Object.keys(p).some(key => !["version", "view", "entry"].includes(key))) throw new Error("Invalid browserProvider declaration");
    if (p.entry !== undefined) resolveExtensionRuntimeEntry(directory, p.entry);
    browserProvider = { version: 1, view: p.view, ...(p.entry !== undefined && { entry: p.entry }) };
  }
  const skills = Array.isArray(raw.skills) ? raw.skills : [];
  if (skills.some((entry: unknown) => typeof entry !== "string" || entry.includes(":") || entry.startsWith("/") || entry.includes("\\") || entry.split("/").includes(".."))) throw new Error("Invalid App Skill path");
  for (const entry of skills) {
    const path = join(directory, entry);
    if (!existsSync(path)) throw new Error("Declared App Skill path does not exist");
    const child = relative(realpathSync(directory), realpathSync(path));
    if (child.startsWith("..") || isAbsolute(child)) throw new Error("App Skill path escaped its package");
  }
  checkAppSchema(raw.configSchema);
  const shared = parseExtensionManifest(raw, directory, "app");
  for (const view of apps) if (view.connection !== "page" && !shared.mcp?.servers[view.server]) throw new Error('App MCP server not declared: ' + view.server);
  for (const server of Object.values(shared.mcp?.servers ?? {})) if (server.entry) resolveExtensionRuntimeEntry(directory, server.entry);
  for (const entry of [...shared.runtimeEntries, ...Object.values(shared.projectServices).map(item => item.entry), ...Object.values(shared.serverApis).map(item => item.entry)]) resolveExtensionRuntimeEntry(directory, entry);
  const configPanel = readConfigPanel(raw.configPanel);
  if (configPanel) {
    resolveExtensionPanelEntry(directory, configPanel.entry);
    if (configPanel.rpcEntry) resolveExtensionRuntimeEntry(directory, configPanel.rpcEntry);
  }
  for (const app of apps) { resolveExtensionPanelEntry(directory, app.entry); if (app.preview) resolveExtensionPanelEntry(directory, app.preview.entry); if (app.iconAsset) resolveExtensionPanelAsset(directory, app.entry, app.iconAsset); }
  return { ...shared, ...(browserProvider && { browserProvider }), format: "app", id, name: typeof raw.name === "string" ? raw.name : id, description: typeof raw.description === "string" ? raw.description : undefined,
    version: typeof raw.version === "string" ? raw.version : undefined, apps, skills, dataScopes, configSchema: raw.configSchema, uiHints: readConfigHints(raw.uiHints), configPanel };
}
