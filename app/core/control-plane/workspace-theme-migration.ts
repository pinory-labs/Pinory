import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { existsSync, realpathSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import {
  validateWorkspaceTheme, workspaceThemeFileLimit, workspaceThemeAllowsPreferences, workspaceThemeAssetPaths, workspaceThemeDocuments,
  workspaceThemePreferencesSchema, type WorkspaceThemePreferences,
} from "../../../resources/extension-runtime/workspace-theme.ts";
import type { WorkspaceThemePackage } from "../../../resources/extension-runtime/workspace-theme-archive.ts";
import { builtinWorkspaceThemes, isWorkspacePreset, type WorkspacePreset } from "../../shared/workspace-presentation.ts";
import { WorkspaceThemeDataStore } from "./workspace-theme-data.ts";
import { resourceOriginKey, readResourceOriginKey, type ResourceOrigin } from "../resource-origin.ts";
import { workspaceThemeKey, WorkspaceThemeResources } from "../workspace-theme-resources.ts";

type LegacyTheme = { key: string; definition: string; release_version: string | null };
type LegacySelection = { device_id: string; revision: string; current_snapshot: string | null };
type LegacySnapshot = { version: 1; preset: WorkspacePreset; themeKey?: string; preferences?: WorkspaceThemePreferences };
type LegacyPreference = { device_id: string; theme: string; preferences: string };
type Roots = { system: string; global: string };
type MigratedPackage = { key: string; layer: "global" | "project"; origin?: ResourceOrigin };

export type WorkspaceThemeMigrationNotice = "ownership" | "conflict";

function tableExists(sql: DatabaseSync, name: string): boolean {
  return Boolean(sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function parseSnapshot(raw: string | null): LegacySnapshot | undefined {
  if (!raw) return;
  try {
    const value = JSON.parse(raw) as LegacySnapshot;
    if (value?.version !== 1 || !isWorkspacePreset(value.preset) ||
      value.themeKey !== undefined && typeof value.themeKey !== "string") return;
    if (value.preferences !== undefined && !workspaceThemePreferencesSchema.safeParse(value.preferences).success) return;
    return value;
  } catch { return; }
}

function sameBytes(left: Uint8Array | undefined, right: Uint8Array | undefined): boolean {
  return !!left && !!right && Buffer.from(left).equals(Buffer.from(right));
}

function samePackage(left: WorkspaceThemePackage, right: WorkspaceThemePackage): boolean {
  if (!isDeepStrictEqual(left.theme, right.theme)) return false;
  return workspaceThemeAssetPaths(left.theme).every(path => sameBytes(left.assets.get(path), right.assets.get(path)));
}

function projectHasRecordedThemeData(sql: DatabaseSync, themeId: string, projectDir: string): boolean {
  if (!tableExists(sql, "workspace_theme_project_data") || !existsSync(projectDir)) return false;
  const rows = sql.prepare("SELECT project_path,root_identity FROM workspace_theme_project_data WHERE theme_id=?")
    .all(themeId) as { project_path: string; root_identity: string }[];
  if (rows.length !== 1) return false;
  const [row] = rows;
  let root: string;
  try { root = realpathSync.native(projectDir); }
  catch { return false; }
  const recordedPath = resolve(row.project_path);
  if ((process.platform === "win32" ? recordedPath.toLowerCase() : recordedPath) !==
      (process.platform === "win32" ? root.toLowerCase() : root)) return false;
  try {
    const stat = statSync(root, { bigint: true });
    return row.root_identity === `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  } catch { return false; }
}


function readLegacyPackage(sql: DatabaseSync, userId: string, row: LegacyTheme): {
  pkg: WorkspaceThemePackage;
  origin?: ResourceOrigin;
} | undefined {
  if (!/^[a-f0-9]{64}$/.test(row.key) ||
    !createHash("sha256").update(row.definition).digest("hex").startsWith(row.key.slice(0, 32))) return;
  let theme;
  try {
    if (Buffer.byteLength(row.definition) > workspaceThemeFileLimit) return;
    // Do not substitute built-in behavior for a user's custom window program.
    // Unconvertible records stay in the source table for explicit review.
    const source = JSON.parse(row.definition);
    if(source?.schemaVersion!==3 || !isDeepStrictEqual(source.wide,{layout:{}}) || source.narrow || source.frontend) return;
    const {wide,...metadata}=source;
    theme = validateWorkspaceTheme({...metadata,schemaVersion:4,frontend:{sdk:1,html:"index.html",script:"main.js"}});
    workspaceThemeDocuments(theme);
  } catch { return; }
  const assets = new Map<string, Uint8Array>();
  const stored = sql.prepare("SELECT path,data FROM workspace_theme_asset WHERE user_id=? AND theme_key=?")
    .all(userId, row.key) as { path: string; data: Uint8Array }[];
  for (const asset of stored) assets.set(asset.path, new Uint8Array(asset.data));
  const paths=workspaceThemeAssetPaths(theme).filter(path=>path!=="index.html"&&path!=="main.js");
  if (assets.size!==paths.length || paths.some(path => !assets.has(path))) return;
  const lineage = tableExists(sql, "workspace_theme_lineage")
    ? sql.prepare("SELECT installation FROM workspace_theme_lineage WHERE user_id=? AND theme_key=?").get(userId, row.key)
    : undefined;
  let origin: ResourceOrigin | undefined;
  if (lineage) {
    if (typeof lineage.installation !== "string" || !(origin = readResourceOriginKey(lineage.installation))) return;
  }
  const fingerprint = createHash("sha256").update(row.definition);
  for (const path of paths)
    fingerprint.update("\0").update(path).update("\0").update(createHash("sha256").update(assets.get(path)!).digest());
  const source = resourceOriginKey(origin);
  if (source) fingerprint.update("\0").update(source);
  if (fingerprint.digest("hex").slice(32) !== row.key.slice(32)) return;
  // A plain presentation without any layout behavior can use a self-contained
  // copy of the default page. Never reissue a publisher's signed artifact.
  if(origin)return;
  try {
    const standard = new WorkspaceThemeResources().export("system/standard");
    if (!standard) return;
    const { frontend, localization } = standard.theme;
    const catalogs = structuredClone(theme.localization?.catalogs ?? { en: {} });
    for (const [tag, words] of Object.entries(localization?.catalogs ?? {})) {
      catalogs[tag] = { ...words, ...catalogs[tag] };
    }
    theme = validateWorkspaceTheme({ ...theme, frontend, localization: { defaultLanguage: "en", catalogs } });
    workspaceThemeDocuments(theme);
    for (const file of [frontend.html, frontend.script, frontend.style]) if (file) assets.set(file,standard.assets.get(file)!);
    return { pkg: { theme, assets }, origin };
  } catch {
    return;
  }
}

function saveSelection(sql: DatabaseSync, userId: string, deviceId: string, snapshot: LegacySnapshot): void {
  const revision = randomUUID();
  const current = JSON.stringify({ version: 1, preset: snapshot.preset, scope: deviceId === "theme" ? "global" : "project",
    ...(snapshot.themeKey ? { themeKey: snapshot.themeKey } : {}) });
  sql.prepare(`INSERT INTO workspace_presentation(user_id,device_id,revision,current_snapshot) VALUES (?,?,?,?)
    ON CONFLICT(user_id,device_id) DO UPDATE SET revision=excluded.revision,current_snapshot=excluded.current_snapshot`)
    .run(userId, deviceId, revision, current);
}

function migratePreferences(
  sql: DatabaseSync,
  userId: string,
  legacyThemeKey: string,
  theme: ReturnType<typeof validateWorkspaceTheme>,
  layer: "global" | "project",
  projectDir: string,
  origin: ResourceOrigin | undefined,
  roots?: Roots,
): boolean {
  if (!tableExists(sql, "workspace_theme_preferences")) return true;
  const rows = sql.prepare("SELECT device_id,theme,preferences FROM workspace_theme_preferences WHERE user_id=? AND theme=?")
    .all(userId, legacyThemeKey) as LegacyPreference[];
  if (!rows.length) return true;
  const values: WorkspaceThemePreferences[] = [];
  for (const row of rows) {
    let raw: unknown;
    try { raw = JSON.parse(row.preferences); } catch { return false; }
    const parsed = workspaceThemePreferencesSchema.safeParse(raw);
    if (!parsed.success || !workspaceThemeAllowsPreferences(theme, parsed.data)) return false;
    values.push(parsed.data);
  }
  if (!values.every(value => isDeepStrictEqual(value, values[0]))) return false;
  const store = new WorkspaceThemeDataStore(sql, resourceOriginKey(origin), roots);
  const target = store.loadPreferences(theme.id, layer, layer === "project" ? projectDir : undefined);
  if (target.revision && !isDeepStrictEqual(target.data, values[0])) return false;
  if (!target.revision && Object.keys(values[0]!).length) {
    store.savePreferences(theme.id, layer, layer === "project" ? projectDir : undefined, null, values[0]!);
  }
  return true;
}

function legacySelectionRows(sql: DatabaseSync, userId: string): LegacySelection[] {
  if (!tableExists(sql, "workspace_presentation")) return [];
  return sql.prepare(`SELECT device_id,revision,current_snapshot FROM workspace_presentation
    WHERE user_id=? AND device_id NOT LIKE 'project:%' AND current_snapshot IS NOT NULL`)
    .all(userId) as LegacySelection[];
}

function migratePersonalSelection(
  sql: DatabaseSync,
  userId: string,
  mapping: ReadonlyMap<string, MigratedPackage>,
  resources: WorkspaceThemeResources,
  dataRoots?: Roots,
): WorkspaceThemeMigrationNotice | undefined {
  const rows = legacySelectionRows(sql, userId);
  if (!rows.length) return;
  if (sql.prepare("SELECT 1 FROM workspace_presentation WHERE user_id='workspace-global' AND device_id='theme'").get())
    return "conflict";
  const resolved = rows.map(row => {
    const snapshot = parseSnapshot(row.current_snapshot);
    if (!snapshot) return;
    const mapped = snapshot.themeKey ? mapping.get(snapshot.themeKey) : undefined;
    if (snapshot.themeKey && !mapped) return;
    const key = mapped?.key;
    const layer = mapped?.layer;
    const installed = key ? resources.get(key) : undefined;
    if (key && !installed) return;
    if (layer === "project") return;
    return { snapshot: { ...snapshot, ...(key ? { themeKey: key } : { themeKey: undefined }) }, row };
  });
  if (resolved.some(item => !item)) return "conflict";
  const selected = resolved[0]!;
  if (!resolved.every(item => item?.snapshot.preset === selected.snapshot.preset &&
    item.snapshot.themeKey === selected.snapshot.themeKey &&
    isDeepStrictEqual(item.snapshot.preferences, selected.snapshot.preferences))) return "conflict";
  const theme = selected.snapshot.themeKey
    ? resources.get(selected.snapshot.themeKey)?.theme
    : builtinWorkspaceThemes[selected.snapshot.preset];
  if (!theme) return "conflict";
  if (selected.snapshot.preferences && !workspaceThemeAllowsPreferences(theme, selected.snapshot.preferences)) return "conflict";
  if (selected.snapshot.preferences && dataRoots) {
    const origin = selected.snapshot.themeKey ? resources.origin(selected.snapshot.themeKey) : undefined;
    const store = new WorkspaceThemeDataStore(sql, resourceOriginKey(origin), dataRoots);
    const target = store.loadPreferences(theme.id, "global");
    if (target.revision && !isDeepStrictEqual(target.data, selected.snapshot.preferences)) return "conflict";
    if (!target.revision && Object.keys(selected.snapshot.preferences).length)
      store.savePreferences(theme.id, "global", undefined, null, selected.snapshot.preferences);
  }
  saveSelection(sql, "workspace-global", "theme", selected.snapshot);
  return;
}

function migrateManagedSelection(
  sql: DatabaseSync,
  userId: string,
  deviceId: string,
  projectDir: string,
  mapping: ReadonlyMap<string, MigratedPackage>,
  resources: WorkspaceThemeResources,
  dataRoots?: Roots,
): WorkspaceThemeMigrationNotice | undefined {
  // Browser choices do not identify a managed project. Only an unambiguous
  // selection of a package already attributed to this project can move with it.
  const rows = legacySelectionRows(sql, userId);
  if (!rows.length) return;
  const snapshot = parseSnapshot(rows[0]!.current_snapshot);
  if (!snapshot?.themeKey) return "ownership";
  const mapped = mapping.get(snapshot.themeKey);
  if (!mapped || mapped.layer !== "project") return "ownership";
  if (rows.some(row => !isDeepStrictEqual(parseSnapshot(row.current_snapshot), snapshot))) return "conflict";
  const target = sql.prepare("SELECT 1 FROM workspace_presentation WHERE user_id=? AND device_id=?");
  if (target.get(userId, deviceId)) return "conflict";
  const theme = resources.get(mapped.key)?.theme;
  if (!theme || snapshot.preferences && !workspaceThemeAllowsPreferences(theme, snapshot.preferences)) return "conflict";
  if (snapshot.preferences && dataRoots) {
    const origin = mapped?.origin;
    const store = new WorkspaceThemeDataStore(sql, resourceOriginKey(origin), dataRoots);
    const target = store.loadPreferences(theme.id, "project", projectDir);
    if (target.revision && !isDeepStrictEqual(target.data, snapshot.preferences)) return "conflict";
    if (!target.revision && Object.keys(snapshot.preferences).length)
      store.savePreferences(theme.id, "project", projectDir, null, snapshot.preferences);
  }
  if (target.get(userId, deviceId)) return "conflict";
  saveSelection(sql, userId, deviceId, { version: 1, preset: snapshot.preset, themeKey: mapped.key });
  return;
}

export function migrateLegacyWorkspaceThemes(
  sql: DatabaseSync,
  userId: string,
  scopeDeviceId: string,
  projectDir: string,
  managed: boolean,
  resources: WorkspaceThemeResources,
  dataRoots?: Roots,
): WorkspaceThemeMigrationNotice | undefined {
  if (!tableExists(sql, "workspace_theme_library")) return;
  const rows = sql.prepare("SELECT key,definition,release_version FROM workspace_theme_library WHERE user_id=? ORDER BY rowid")
    .all(userId) as LegacyTheme[];
  const migrated = new Map<string, MigratedPackage>();
  const convertedPreferences = new Set<string>();
  let notice: WorkspaceThemeMigrationNotice | undefined;
  if (!managed && dataRoots) {
    for (const [id, theme] of Object.entries(builtinWorkspaceThemes)) {
      if (!migratePreferences(sql, userId, id, theme, "global", projectDir, undefined, dataRoots)) notice = "conflict";
      else convertedPreferences.add(id);
    }
  }
  for (const row of rows) {
    const legacy = readLegacyPackage(sql, userId, row);
    if (!legacy) { notice = "conflict"; continue; }
    const layer = managed ? "project" : "global";
    if (managed && !projectHasRecordedThemeData(sql, legacy.pkg.theme.id, projectDir)) {
      notice = "ownership";
      continue;
    }
    const targetKey = workspaceThemeKey(layer, legacy.pkg.theme.id);
    const existing = resources.get(targetKey);
    const existingOrigin = resources.origin(targetKey);
    if (existing) {
      const existingPackage = resources.export(targetKey);
      if (!existingPackage || resourceOriginKey(existingOrigin) !== resourceOriginKey(legacy.origin) ||
        !samePackage(existingPackage, legacy.pkg)) {
        notice = "conflict";
        continue;
      }
    } else {
      try { resources.install(legacy.pkg, layer, row.release_version ?? undefined, legacy.origin); }
      catch { notice = "conflict"; continue; }
    }
    migrated.set(row.key, { key: targetKey, layer, origin: legacy.origin });
    const preferencesMigrated = migratePreferences(sql, userId, row.key, legacy.pkg.theme, layer, projectDir, legacy.origin, dataRoots);
    if (!preferencesMigrated) {
      notice = "conflict";
      continue;
    }
    convertedPreferences.add(row.key);
  }
  sql.exec("BEGIN IMMEDIATE");
  try {
    const selectionNotice = notice ?? (managed
      ? migrateManagedSelection(sql, userId, scopeDeviceId, projectDir, migrated, resources, dataRoots)
      : migratePersonalSelection(sql, userId, migrated, resources, dataRoots));
    // A conflict may involve multiple devices or an unreadable selection. Keep
    // its original database evidence together until ownership is settled.
    if (selectionNotice) {
      sql.exec("ROLLBACK");
      return selectionNotice;
    }
    if (legacySelectionRows(sql, userId).length)
      sql.prepare("DELETE FROM workspace_presentation WHERE user_id=? AND device_id NOT LIKE 'project:%'").run(userId);
    if (tableExists(sql, "workspace_theme_preferences")) {
      const clear = sql.prepare("DELETE FROM workspace_theme_preferences WHERE user_id=? AND theme=?");
      for (const key of convertedPreferences) clear.run(userId, key);
    }
    const clearPackage = sql.prepare("DELETE FROM workspace_theme_library WHERE user_id=? AND key=?");
    for (const key of migrated.keys()) clearPackage.run(userId, key);
    sql.exec("COMMIT");
  } catch (error) {
    try { sql.exec("ROLLBACK"); } catch { /* Preserve the original migration error. */ }
    throw error;
  }
}
