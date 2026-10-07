import { lstatSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import type { AppDeclaration, AppManifest } from "../../shared/apps.ts";
import { readConfigHints, readConfigPanel } from "../extension-settings.ts";
import { resourceAppsDir } from "../paths.ts";
import { resolveExtensionPanelEntry, resolveExtensionRuntimeEntry } from "../extension-assets.ts";
import { defaultDirectoryAccessScope, isDirectoryAccessScope, normalizeExtensionDataScopes } from "../../shared/extension-scope.ts";
import { checkAppSchema, checkAppValue } from "./validation.ts";
import type { ExtensionRuntimeManifest } from "../../shared/extension-runtime.ts";

export function appSegment(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value)
    || value.endsWith(".") || ["constructor", "prototype"].includes(value) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) throw new Error("Invalid App identifier");
  return value;
}

export function readAppDeclarations(value: unknown, hostRenderer = false): AppManifest["apps"] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) throw new Error("apps must be an array of at most 32 declarations");
  const seen = new Set<string>();
  return value.map(raw => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid App declaration");
    const item = raw as Record<string, unknown>;
    if (item.renderer !== undefined && (!hostRenderer || item.renderer !== "files")) throw new Error("Only system Apps can select a host renderer");
    const id = appSegment(item.id);
    if (seen.has(id)) throw new Error(`Duplicate App: ${id}`);
    seen.add(id);
    if (item.adapterVersion !== 1) throw new Error(`App ${id}: unsupported adapterVersion (expected 1)`);
    if (typeof item.label !== "string" || !item.label.trim() || item.label.length > 120) throw new Error(`App ${id}: label is required`);
    if (item.icon !== undefined && (typeof item.icon !== "string" || !["app", "folder", "document", "code", "image", "chart"].includes(item.icon))) throw new Error(`App ${id}: invalid icon`);
    if (!item.renderer && (typeof item.entry !== "string" || !/^(?:\.\/)?[a-zA-Z0-9_./-]+\.html?$/.test(item.entry)
      || item.entry.split("/").includes("..") || item.entry.startsWith("/"))) throw new Error(`App ${id}: invalid HTML entry`);
    if (item.instanceScope !== "project" && item.instanceScope !== "global") throw new Error(`App ${id}: invalid instanceScope`);
    if (item.directoryAccess !== undefined && !isDirectoryAccessScope(item.directoryAccess)) throw new Error(`App ${id}: invalid directoryAccess`);
    if (item.dataScopes !== undefined && (!Array.isArray(item.dataScopes) || item.dataScopes.some(scope => !["project", "global", "system"].includes(scope as string)))) throw new Error(`App ${id}: invalid dataScopes`);
    if (!Number.isSafeInteger(item.storageVersion) || Number(item.storageVersion) < 1) throw new Error(`App ${id}: invalid storageVersion`);
    // External host capabilities are deliberately fail-closed until a managed adapter exists.
    if (item.capabilities !== undefined && (!Array.isArray(item.capabilities) || item.capabilities.length)) throw new Error(`App ${id}: unsupported host capabilities`);
    if (item.actions !== undefined && (!Array.isArray(item.actions) || item.actions.length > 32)) throw new Error(`App ${id}: invalid actions`);
    const actionIds = new Set<string>();
    const actions = ((item.actions ?? []) as Record<string, unknown>[]).map(action => {
      const actionId = appSegment(action?.id);
      if (actionIds.has(actionId)) throw new Error(`App ${id}: duplicate action ${actionId}`);
      actionIds.add(actionId);
      if (typeof action.operation !== "string" || !["read", "replace", "patch"].includes(action.operation)) throw new Error(`App ${id}: invalid action operation`);
      checkAppSchema(action.inputSchema);
      return { id: actionId, label: typeof action.label === "string" ? action.label : actionId,
        operation: action.operation as "read" | "replace" | "patch", inputSchema: action.inputSchema };
    });
    checkAppSchema(item.stateSchema);
    checkAppValue(item.initialState ?? null, item.stateSchema);
    return { id, label: item.label.trim(), icon: item.icon as AppDeclaration["icon"], entry: item.renderer ? "" : item.entry as string, renderer: item.renderer as "files" | undefined, adapterVersion: 1,
      instanceScope: item.instanceScope, storageVersion: Number(item.storageVersion), stateSchema: item.stateSchema,
      initialState: item.initialState ?? null, capabilities: [], actions,
      directoryAccess: (item.directoryAccess as AppDeclaration["directoryAccess"] | undefined) ?? defaultDirectoryAccessScope,
      dataScopes: normalizeExtensionDataScopes(item.dataScopes, ["project", "global"]) };
  });
}

export function readAppManifest(directory: string): AppManifest {
  const file = join(directory, "app.json");
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Invalid app.json");
  const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid App manifest");
  const id = appSegment(raw.id);
  const system = resolve(directory).startsWith(resolve(resourceAppsDir) + "/") || resolve(directory).startsWith(resolve(resourceAppsDir) + "\\");
  if (raw.directoryAccess !== undefined && !isDirectoryAccessScope(raw.directoryAccess)) throw new Error("Invalid App package directoryAccess");
  if (raw.dataScopes !== undefined && (!Array.isArray(raw.dataScopes) || raw.dataScopes.some((scope: unknown) => !["project", "global", "system"].includes(String(scope))))) throw new Error("Invalid App package dataScopes");
  const directoryAccess = raw.directoryAccess ?? defaultDirectoryAccessScope;
  const dataScopes = normalizeExtensionDataScopes(raw.dataScopes);
  const declarations = Array.isArray(raw.apps) ? raw.apps.map((item: Record<string, unknown>) => ({ ...item, directoryAccess: item?.directoryAccess ?? directoryAccess, dataScopes: item?.dataScopes ?? dataScopes })) : raw.apps;
  const apps = readAppDeclarations(declarations, system);
  const directoryOrder = ["data", "project", "unrestricted"];
  if (apps.some(app => directoryOrder.indexOf(app.directoryAccess) > directoryOrder.indexOf(directoryAccess)
    || app.dataScopes?.some(scope => !dataScopes.includes(scope)))) throw new Error("App views cannot expand package directory or data scopes");
  if (!apps.length) throw new Error("app.json must declare at least one App view");
  const skills = Array.isArray(raw.skills) ? raw.skills : [];
  if (skills.some((entry: unknown) => typeof entry !== "string" || entry.includes(":") || entry.startsWith("/") || entry.includes("\\") || entry.split("/").includes(".."))) throw new Error("Invalid App Skill path");
  for (const entry of skills) {
    const path = join(directory, entry);
    if (!existsSync(path)) throw new Error("Declared App Skill path does not exist");
    const child = relative(realpathSync(directory), realpathSync(path));
    if (child.startsWith("..") || isAbsolute(child)) throw new Error("App Skill path escaped its package");
  }
  checkAppSchema(raw.configSchema);
  const runtime = readAppRuntime(raw.runtime, directory);
  const configPanel = readConfigPanel(raw.configPanel);
  if (configPanel) {
    resolveExtensionPanelEntry(directory, configPanel.entry);
    if (configPanel.rpcEntry) resolveExtensionRuntimeEntry(directory, configPanel.rpcEntry);
  }
  for (const app of apps) if (!app.renderer) resolveExtensionPanelEntry(directory, app.entry);
  return { id, name: typeof raw.name === "string" ? raw.name : id, description: typeof raw.description === "string" ? raw.description : undefined,
    version: typeof raw.version === "string" ? raw.version : undefined, apps, skills, directoryAccess, dataScopes, configSchema: raw.configSchema, uiHints: readConfigHints(raw.uiHints), configPanel, runtime };
}

function readAppRuntime(value: unknown, directory: string): ExtensionRuntimeManifest {
  if (value === undefined) return { projectServices: {}, serverApis: {} };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid App runtime");
  const raw = value as Record<string, unknown>;
  const readEntries = (input: unknown, service: boolean) => {
    if (input === undefined) return {};
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid App runtime declarations");
    const result: Record<string, any> = {};
    for (const [id, item] of Object.entries(input as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(id) || !item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid App runtime declaration");
      const entry = (item as Record<string, unknown>).entry;
      const handler = service ? (item as Record<string, unknown>).start : (item as Record<string, unknown>).handler;
      if (typeof entry !== "string" || typeof handler !== "string" || entry.includes("..") || entry.startsWith("/") || /^[A-Za-z]:/.test(entry)) throw new Error(`Invalid App runtime entry: ${id}`);
      const parsed: any = service ? { entry, start: handler } : { entry, handler };
      if (service && typeof (item as Record<string, unknown>).stop === "string") parsed.stop = (item as Record<string, unknown>).stop;
      if (service && ((item as Record<string, unknown>).network === "allow" || (item as Record<string, unknown>).network === "deny")) parsed.network = (item as Record<string, unknown>).network;
      result[id] = parsed;
      resolveExtensionRuntimeEntry(directory, entry);
    }
    return result;
  };
  return { projectServices: readEntries(raw.projectServices, true), serverApis: readEntries(raw.serverApis, false) };
}
