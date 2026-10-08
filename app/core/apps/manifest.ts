import { lstatSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import type { AppDeclaration, AppManifest } from "../../shared/apps.ts";
import { readConfigHints, readConfigPanel } from "../extension-settings.ts";
import { parseExtensionManifest } from "../plugin-manifest.ts";
import { resolveExtensionPanelEntry, resolveExtensionRuntimeEntry } from "../extension-assets.ts";
import { defaultDirectoryAccessScope, isDirectoryAccessScope, normalizeExtensionDataScopes } from "../../shared/extension-scope.ts";
import { checkAppSchema } from "./validation.ts";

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
    if (typeof item.server !== "string" || !item.server.trim() || typeof item.resourceUri !== "string" || !item.resourceUri.startsWith("ui://")) throw new Error(`App ${id}: MCP server and ui:// resourceUri are required`);
    if (typeof item.label !== "string" || !item.label.trim() || item.label.length > 120) throw new Error(`App ${id}: label is required`);
    if (item.icon !== undefined && (typeof item.icon !== "string" || !["app", "folder", "document", "code", "image", "chart"].includes(item.icon))) throw new Error(`App ${id}: invalid icon`);
    if ((typeof item.entry !== "string" || !/^(?:\.\/)?[a-zA-Z0-9_./-]+\.html?$/.test(item.entry)
      || item.entry.split("/").includes("..") || item.entry.startsWith("/"))) throw new Error(`App ${id}: invalid HTML entry`);
    if (item.instanceScope !== "project" && item.instanceScope !== "global") throw new Error(`App ${id}: invalid instanceScope`);
    if (item.directoryAccess !== undefined && !isDirectoryAccessScope(item.directoryAccess)) throw new Error(`App ${id}: invalid directoryAccess`);
    if (item.dataScopes !== undefined && (!Array.isArray(item.dataScopes) || item.dataScopes.some(scope => !["project", "global", "system"].includes(scope as string)))) throw new Error(`App ${id}: invalid dataScopes`);
    return { id, label: item.label.trim(), icon: item.icon as AppDeclaration["icon"], entry: item.entry as string,
      server: item.server, resourceUri: item.resourceUri, instanceScope: item.instanceScope,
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
  if (raw.directoryAccess !== undefined && !isDirectoryAccessScope(raw.directoryAccess)) throw new Error("Invalid App package directoryAccess");
  if (raw.dataScopes !== undefined && (!Array.isArray(raw.dataScopes) || raw.dataScopes.some((scope: unknown) => !["project", "global", "system"].includes(String(scope))))) throw new Error("Invalid App package dataScopes");
  const directoryAccess = raw.directoryAccess ?? defaultDirectoryAccessScope;
  const dataScopes = normalizeExtensionDataScopes(raw.dataScopes);
  const declarations = Array.isArray(raw.apps) ? raw.apps.map((item: Record<string, unknown>) => ({ ...item, directoryAccess: item?.directoryAccess ?? directoryAccess, dataScopes: item?.dataScopes ?? dataScopes })) : raw.apps;
  const apps = readAppDeclarations(declarations);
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
  const shared = parseExtensionManifest(raw, directory, "app");
  for (const view of apps) if (!shared.mcp?.servers[view.server]) throw new Error('App MCP server not declared: ' + view.server);
  for (const server of Object.values(shared.mcp?.servers ?? {})) if (server.entry) resolveExtensionRuntimeEntry(directory, server.entry);
  for (const entry of [...shared.runtimeEntries, ...Object.values(shared.projectServices).map(item => item.entry), ...Object.values(shared.serverApis).map(item => item.entry)]) resolveExtensionRuntimeEntry(directory, entry);
  const configPanel = readConfigPanel(raw.configPanel);
  if (configPanel) {
    resolveExtensionPanelEntry(directory, configPanel.entry);
    if (configPanel.rpcEntry) resolveExtensionRuntimeEntry(directory, configPanel.rpcEntry);
  }
  for (const app of apps) resolveExtensionPanelEntry(directory, app.entry);
  return { ...shared, format: "app", id, name: typeof raw.name === "string" ? raw.name : id, description: typeof raw.description === "string" ? raw.description : undefined,
    version: typeof raw.version === "string" ? raw.version : undefined, apps, skills, directoryAccess, dataScopes, configSchema: raw.configSchema, uiHints: readConfigHints(raw.uiHints), configPanel };
}
