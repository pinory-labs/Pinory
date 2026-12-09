import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { hostStateDir } from "../paths.ts";
import { isWorkspacePreset, type WorkspaceBoot, type WorkspaceBootAttempt, type WorkspacePreset,
  type InstalledWorkspaceTheme, type WorkspaceThemeLibraryEntry, builtinWorkspaceThemes } from "../../shared/workspace-presentation.ts";
import { parseWorkspaceTheme, workspaceThemeAllowsPreferences, workspaceThemeAssetPaths, workspaceThemePreferencesSchema, type WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme.ts";
import type { WorkspaceThemePackage } from "../../../resources/extension-runtime/workspace-theme-archive.ts";
import { WorkspaceThemeDataError, WorkspaceThemeDataStore, workspaceThemeDataSchema } from "./workspace-theme-data.ts";
import { readResourceOriginKey, resourceOriginKey, type ResourceOrigin } from "../resource-origin.ts";

const schema = `
  CREATE TABLE IF NOT EXISTS workspace_presentation (
    user_id TEXT NOT NULL, device_id TEXT NOT NULL, revision TEXT NOT NULL,
    current_snapshot TEXT,
    PRIMARY KEY (user_id, device_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS workspace_theme_library (
    user_id TEXT NOT NULL, key TEXT NOT NULL, definition TEXT NOT NULL, release_version TEXT,
    PRIMARY KEY (user_id, key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS workspace_theme_library_id ON workspace_theme_library(
    CASE WHEN json_valid(definition) THEN json_extract(definition,'$.id') END
  );
  CREATE TABLE IF NOT EXISTS workspace_theme_lineage (
    user_id TEXT NOT NULL, theme_key TEXT NOT NULL, installation TEXT NOT NULL,
    PRIMARY KEY(user_id,theme_key),
    FOREIGN KEY(user_id,theme_key) REFERENCES workspace_theme_library(user_id,key) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS workspace_theme_asset (
    user_id TEXT NOT NULL, theme_key TEXT NOT NULL, path TEXT NOT NULL, data BLOB NOT NULL,
    PRIMARY KEY (user_id, theme_key, path),
    FOREIGN KEY (user_id, theme_key) REFERENCES workspace_theme_library(user_id,key) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS workspace_theme_preferences (
    user_id TEXT NOT NULL, device_id TEXT NOT NULL, theme TEXT NOT NULL, preferences TEXT NOT NULL,
    PRIMARY KEY (user_id, device_id, theme)
  ) STRICT;
  ${workspaceThemeDataSchema}
`;

type Scope = Readonly<{ userId: string; deviceId: string }>;
type Row = { revision: string; current_snapshot: string | null };
type Snapshot = {
  version: 1; preset: WorkspacePreset; themeKey?: string; preferences?: WorkspaceThemePreferences;
  startup?: { token: string };
};
const preferenceKey = (snapshot: Pick<Snapshot, "preset" | "themeKey">) => snapshot.themeKey ?? snapshot.preset;

function parse(raw: string | null): Snapshot | undefined {
  if (!raw) return;
  try {
    const s = JSON.parse(raw) as Snapshot | null;
    if (s?.version !== 1 || !isWorkspacePreset(s.preset)) return;
    if (s.themeKey !== undefined && (typeof s.themeKey !== "string" || !/^[a-f0-9]{64}$/.test(s.themeKey))) return;
    if (s.preferences !== undefined && !workspaceThemePreferencesSchema.safeParse(s.preferences).success) return;
    if (s.startup !== undefined && (!s.startup || typeof s.startup.token !== "string")) return;
    return s;
  } catch { return; }
}

/** Device UI state is separate from the databases for projects and execution. */
export function openWorkspacePresentation(file: string) {
  const sql = new DatabaseSync(file);
  try {
    sql.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
    sql.exec(schema);
  } catch (error) { sql.close(); throw error; }
  return {
    scope: (scope: Scope) => new WorkspacePresentationStore(sql, scope),
    forgetProjectData: (projectPath: string, themeId?: string) => sql.prepare(
      "DELETE FROM workspace_theme_project_data WHERE project_path=? AND (? IS NULL OR theme_id=?)").run(projectPath, themeId ?? null, themeId ?? null),
    close: () => sql.close(),
  };
}

let hostPresentation: ReturnType<typeof openWorkspacePresentation> | undefined;
export function workspacePresentationFor(scope: Scope) {
  hostPresentation ??= openWorkspacePresentation(join(hostStateDir, "workspace-presentation.sqlite"));
  return hostPresentation.scope(scope);
}

export function forgetDeletedWorkspaceThemeData(projectPath: string, themeId?: string) {
  const file = join(hostStateDir, "workspace-presentation.sqlite");
  if (!hostPresentation && !existsSync(file)) return;
  hostPresentation ??= openWorkspacePresentation(file);
  hostPresentation.forgetProjectData(projectPath, themeId);
}

export function closeWorkspacePresentation(): void {
  hostPresentation?.close();
  hostPresentation = undefined;
}

export class WorkspaceThemeReplaceRequired extends Error {
  readonly key: string;
  constructor(key: string) { super("此主题 ID 已安装。确认覆盖后再安装，项目布局会保留。"); this.key = key; }
}

const builtinIds = new Set(Object.values(builtinWorkspaceThemes).map(theme => theme.id));

/** A device has one selection. A failure clears it only if that revision is still current. */
class WorkspacePresentationStore {
  constructor(sql: DatabaseSync, scope: Scope) {
    this.sql = sql;
    this.scope = scope;
  }
  private readonly sql: DatabaseSync;
  private readonly scope: Scope;

  boot(): WorkspaceBoot {
    return this.transaction(() => {
      const row = this.read();
      if (row?.current_snapshot == null) return { kind: "default", revision: row?.revision ?? null };
      const snapshot = parse(row.current_snapshot);
      const installed = snapshot?.themeKey ? this.readTheme(snapshot.themeKey) : undefined;
      if (!snapshot || (snapshot.themeKey && !installed) ||
        !workspaceThemeAllowsPreferences(installed?.theme ?? builtinWorkspaceThemes[snapshot.preset], snapshot.preferences ?? {})) {
        return this.recover(snapshot);
      }
      return this.begin(row.revision, snapshot, installed);
    });
  }

  private begin(revision: string, snapshot: Snapshot, installed?: WorkspaceBootAttempt["installed"]): WorkspaceBootAttempt {
    const startup = snapshot.startup ?? { token: randomUUID() };
    if (!snapshot.startup) this.write({ ...snapshot, startup });
    return { kind: "saved", revision, preset: snapshot.preset, installed, preferences: snapshot.preferences,
      token: startup.token };
  }

  finish(revision: string, token: string, ready: boolean): WorkspaceBoot | undefined {
    return this.transaction(() => {
      const row = this.read();
      if (row?.revision !== revision) return;
      const snapshot = parse(row.current_snapshot);
      if (!snapshot) return;
      // Another tab may already have acknowledged this same selection.
      if (!snapshot.startup || snapshot.startup.token !== token) return;
      if (!ready) return this.recover(snapshot);
      this.confirmPreferences(snapshot);
      this.write({ ...snapshot, startup: undefined });
      return;
    });
  }

  /** A failed startup may discard its own selection, never another tab's selection or unrelated palettes. */
  reject(revision: string | null): WorkspaceBoot | undefined {
    return this.transaction(() => {
      const row = this.read();
      if ((row?.revision ?? null) !== revision) return;
      if (row?.current_snapshot == null) return { kind: "default", revision };
      return this.recover(parse(row.current_snapshot));
    });
  }

  activate(baseRevision: string | null, preset: WorkspacePreset, themeKey?: string, preferences?: WorkspaceThemePreferences): WorkspaceBoot | undefined {
    return this.transaction(() => {
      const row = this.read();
      if ((row?.revision ?? null) !== baseRevision) return;
      const installed = themeKey ? this.readTheme(themeKey) : undefined;
      if (themeKey && (!installed || preset !== "standard")) return;
      const theme = installed?.theme ?? builtinWorkspaceThemes[preset];
      const resettingPreferences = preferences !== undefined && !Object.keys(preferences).length;
      const key = preferenceKey({ preset, themeKey });
      const selected = preferences ?? this.readPreferences(key, theme);
      if (!workspaceThemeAllowsPreferences(theme, selected ?? {})) return;
      if (preset === "standard" && !installed && !Object.keys(selected ?? {}).length) {
        if (resettingPreferences) this.deletePreferences(key);
        return { kind: "default", revision: this.replace() };
      }
      const snapshot: Snapshot = { version: 1, preset, themeKey, preferences: selected,
        startup: { token: randomUUID() } };
      return this.begin(this.replace(snapshot), snapshot, installed);
    });
  }

  reset() {
    return this.transaction(() => {
      this.sql.prepare("DELETE FROM workspace_theme_preferences WHERE user_id=? AND device_id=?")
        .run(this.scope.userId, this.scope.deviceId);
      return this.replace();
    });
  }

  activeThemeData(reference: string) {
    const row = this.read();
    const snapshot = row && parse(row.current_snapshot);
    if (row?.current_snapshot && !snapshot) return;
    if (reference !== (snapshot ? preferenceKey(snapshot) : "standard")) return;
    const definition = snapshot?.themeKey ? this.readTheme(snapshot.themeKey)?.theme : builtinWorkspaceThemes[snapshot?.preset ?? "standard"];
    const keys = new Set([...(definition?.wide?.ui?.state ?? []), ...(definition?.narrow?.ui?.state ?? [])]);
    if (!keys.size) return;
    if (!definition) return;
    const origin = snapshot?.themeKey ? this.originKey(snapshot.themeKey) : undefined;
    return { keys, id: definition.id, store: new WorkspaceThemeDataStore(this.sql, origin) };
  }

  private originKey(key: string) {
    const row = this.sql.prepare("SELECT installation FROM workspace_theme_lineage WHERE user_id=? AND theme_key=?")
      .get(this.scope.userId, key);
    return typeof row?.installation === "string" ? row.installation : undefined;
  }

  themeOrigin(key: string) {
    const origin = this.originKey(key);
    return origin ? readResourceOriginKey(origin) : undefined;
  }

  private installations(id: string) {
    return this.sql.prepare(`
      SELECT l.user_id,l.key,p.installation AS origin FROM workspace_theme_library l
      LEFT JOIN workspace_theme_lineage p ON p.user_id=l.user_id AND p.theme_key=l.key
      WHERE CASE WHEN json_valid(l.definition) THEN json_extract(l.definition,'$.id') END=?
      ORDER BY l.rowid DESC
    `).all(id) as { user_id: string; key: string; origin: string | null }[];
  }

  private readPreferences(key: string, theme: Parameters<typeof workspaceThemeAllowsPreferences>[0]) {
    const row = this.sql.prepare("SELECT preferences FROM workspace_theme_preferences WHERE user_id=? AND device_id=? AND theme=?")
      .get(this.scope.userId, this.scope.deviceId, key);
    if (!row) return;
    try {
      const parsed = workspaceThemePreferencesSchema.safeParse(JSON.parse(String(row.preferences)));
      if (parsed.success && workspaceThemeAllowsPreferences(theme, parsed.data)) return parsed.data;
    } catch { /* A damaged preference must not stop this theme from using its defaults. */ }
    this.deletePreferences(key);
  }

  private confirmPreferences(snapshot: Snapshot) {
    const key = preferenceKey(snapshot);
    if (!Object.keys(snapshot.preferences ?? {}).length) return this.deletePreferences(key);
    this.sql.prepare(`
      INSERT INTO workspace_theme_preferences VALUES (?,?,?,?)
      ON CONFLICT(user_id, device_id, theme) DO UPDATE SET preferences=excluded.preferences
      WHERE workspace_theme_preferences.preferences<>excluded.preferences
    `).run(this.scope.userId, this.scope.deviceId, key, JSON.stringify(snapshot.preferences));
  }

  private deletePreferences(key: string) {
    this.sql.prepare("DELETE FROM workspace_theme_preferences WHERE user_id=? AND device_id=? AND theme=?")
      .run(this.scope.userId, this.scope.deviceId, key);
  }

  private recover(snapshot?: Snapshot): WorkspaceBoot {
    if (snapshot?.preferences) this.sql.prepare(`
      DELETE FROM workspace_theme_preferences WHERE user_id=? AND device_id=? AND theme=? AND preferences=?
    `).run(this.scope.userId, this.scope.deviceId, preferenceKey(snapshot), JSON.stringify(snapshot.preferences));
    return { kind: "default", revision: this.replace(), recovered: true };
  }

  installTheme({ theme, assets }: WorkspaceThemePackage, version?: string, source?: ResourceOrigin, overwrite?: boolean | string) {
    if (builtinIds.has(theme.id)) throw new Error("此主题 ID 由 Pinory 内置主题使用，请更改主题包的 ID");
    const definition = JSON.stringify(theme);
    const hash = createHash("sha256").update(definition);
    const paths = workspaceThemeAssetPaths(theme);
    for (const path of paths) {
      hash.update("\0").update(path).update("\0").update(createHash("sha256").update(assets.get(path)!).digest());
    }
    // Keep a definition fingerprint so boot can verify it without touching resources.
    const origin = resourceOriginKey(source);
    if (origin) hash.update("\0").update(origin);
    const key = createHash("sha256").update(definition).digest("hex").slice(0, 32) + hash.digest("hex").slice(32);
    return this.transaction(() => {
      const sql = this.sql;
      const installed = this.installations(theme.id).filter(item => item.user_id === this.scope.userId);
      if (installed.some(item => (item.origin ?? undefined) !== origin))
        throw new Error("此主题 ID 已被其他来源使用，请先在「设置 → 主题」处理原安装。");
      const prior = installed.filter(item => item.key !== key);
      if (prior.length && overwrite !== true && overwrite !== prior[0]!.key)
        throw new WorkspaceThemeReplaceRequired(prior[0]!.key);
      // Replacement stays in the same transaction as its package files and
      // selections. The next boot still checks the new presentation normally.
      const savedSelections = prior.length ? sql.prepare(`
        SELECT device_id,current_snapshot FROM workspace_presentation WHERE user_id=? AND current_snapshot IS NOT NULL
      `).all(this.scope.userId) : [];
      for (const item of prior)
        sql.prepare("DELETE FROM workspace_theme_library WHERE user_id=? AND key=?").run(this.scope.userId, item.key);
      if (!this.readTheme(key)) {
        // Reinstalling the exact package also repairs a damaged entry at its content key.
        sql.prepare("DELETE FROM workspace_theme_library WHERE user_id=? AND key=?").run(this.scope.userId, key);
        const { count } = sql.prepare("SELECT COUNT(*) AS count FROM workspace_theme_library WHERE user_id=?").get(this.scope.userId)!;
        if (Number(count) >= 64) throw new Error("主题库已达到 64 个版本");
        if (paths.length) {
          const { bytes } = sql.prepare("SELECT COALESCE(SUM(length(data)),0) AS bytes FROM workspace_theme_asset WHERE user_id=?").get(this.scope.userId)!;
          if (Number(bytes) + paths.reduce((total, path) => total + assets.get(path)!.byteLength, 0) > 64 * 1024 * 1024)
            throw new Error("主题库资源总大小已达到 64 MiB，请移除不再使用的版本");
        }
        sql.prepare("INSERT INTO workspace_theme_library VALUES (?,?,?,?)").run(this.scope.userId, key, definition, version ?? null);
        const insert = sql.prepare("INSERT INTO workspace_theme_asset VALUES (?,?,?,?)");
        for (const path of paths) insert.run(this.scope.userId, key, path, assets.get(path)!);
      } else if (version) {
        sql.prepare("UPDATE workspace_theme_library SET release_version=? WHERE user_id=? AND key=?").run(version, this.scope.userId, key);
      }
      if (origin) sql.prepare("INSERT OR IGNORE INTO workspace_theme_lineage VALUES (?,?,?)").run(this.scope.userId, key, origin);
      const oldKeys = new Set(prior.map(item => item.key));
      const preferenceRows = prior.length ? sql.prepare(`
        SELECT device_id,theme,preferences FROM workspace_theme_preferences WHERE user_id=?
      `).all(this.scope.userId) : [];
      for (const row of preferenceRows) {
        if (!oldKeys.has(String(row.theme))) continue;
        let compatible = false;
        try {
          const prefs = workspaceThemePreferencesSchema.parse(JSON.parse(String(row.preferences)));
          compatible = workspaceThemeAllowsPreferences(theme, prefs);
        } catch { /* A replacement does not inherit damaged appearance choices. */ }
        if (compatible) sql.prepare(`INSERT OR IGNORE INTO workspace_theme_preferences VALUES (?,?,?,?)`)
          .run(this.scope.userId, row.device_id, key, row.preferences);
      }
      for (const item of prior)
        sql.prepare("DELETE FROM workspace_theme_preferences WHERE user_id=? AND theme=?").run(this.scope.userId, item.key);
      for (const row of savedSelections) {
        const snapshot = parse(String(row.current_snapshot));
        if (!snapshot?.themeKey || !oldKeys.has(snapshot.themeKey)) continue;
        const preferences = workspaceThemeAllowsPreferences(theme, snapshot.preferences ?? {}) ? snapshot.preferences : undefined;
        sql.prepare(`UPDATE workspace_presentation SET revision=?,current_snapshot=? WHERE user_id=? AND device_id=?`)
          .run(randomUUID(), JSON.stringify({ ...snapshot, themeKey: key, preferences, startup: undefined }), this.scope.userId, row.device_id);
      }
      return { key, theme };
    });
  }

  listThemes(): WorkspaceThemeLibraryEntry[] {
    return this.sql.prepare("SELECT key,definition,release_version FROM workspace_theme_library WHERE user_id=? ORDER BY rowid DESC").all(this.scope.userId)
      .map(row => {
        const key = String(row.key);
        const entry = this.decodeTheme(key, String(row.definition));
        const version = typeof row.release_version === "string" ? row.release_version : undefined;
        return entry ? { ...entry, version } : { key, version };
      });
  }

  themeFiles(key: string) {
    const installed = this.readTheme(key);
    if (!installed) return;
    const assets = this.sql.prepare("SELECT path,length(data) AS size FROM workspace_theme_asset WHERE user_id=? AND theme_key=? ORDER BY path")
      .all(this.scope.userId, key).map(row => ({ name: String(row.path), size: Number(row.size) }));
    return [{ name: "theme.json", size: Buffer.byteLength(JSON.stringify(installed.theme)) }, ...assets];
  }

  readThemeAsset(key: string, path: string) {
    const row = this.sql.prepare("SELECT data FROM workspace_theme_asset WHERE user_id=? AND theme_key=? AND path=?")
      .get(this.scope.userId, key, path);
    return row?.data as Uint8Array | undefined;
  }

  exportTheme(key: string): WorkspaceThemePackage | undefined {
    const installed = this.readTheme(key);
    if (!installed) return;
    const assets = new Map<string, Uint8Array>();
    for (const path of workspaceThemeAssetPaths(installed.theme)) {
      const bytes = this.readThemeAsset(key, path);
      if (!bytes) return;
      assets.set(path, bytes);
    }
    return { theme: installed.theme, assets };
  }

  removeTheme(key: string, canAccessProject: (path: string) => boolean = () => true): boolean {
    return this.transaction(() => {
      const installed = this.readTheme(key);
      if (installed) {
        const selections = this.sql.prepare(`
          SELECT current_snapshot FROM workspace_presentation WHERE user_id=? AND current_snapshot IS NOT NULL
        `).all(this.scope.userId) as Omit<Row, "revision">[];
        if (selections.some(row => parse(row.current_snapshot)?.themeKey === key)) return false;
      }
      const id = installed?.theme.id;
      const origin = this.originKey(key);
      const retained = id && this.installations(id).some(item => (item.origin ?? undefined) === origin &&
        (item.user_id !== this.scope.userId || item.key !== key));
      if (id && !retained && !new WorkspaceThemeDataStore(this.sql, origin).remove(id, canAccessProject))
        throw new WorkspaceThemeDataError(409, "仍有项目目录无法访问。请重新连接该项目所在磁盘后再移除主题。");
      this.sql.prepare("DELETE FROM workspace_theme_library WHERE user_id=? AND key=?").run(this.scope.userId, key);
      this.sql.prepare("DELETE FROM workspace_theme_preferences WHERE user_id=? AND theme=?").run(this.scope.userId, key);
      return true;
    });
  }

  readTheme(key: string): InstalledWorkspaceTheme | undefined {
    const row = this.sql.prepare("SELECT definition,release_version FROM workspace_theme_library WHERE user_id=? AND key=?").get(this.scope.userId, key);
    const entry = row && this.decodeTheme(key, String(row.definition));
    return entry && { ...entry, version: typeof row.release_version === "string" ? row.release_version : undefined };
  }

  private decodeTheme(key: string, definition: string) {
    if (!createHash("sha256").update(definition).digest("hex").startsWith(key.slice(0, 32))) return;
    try { return { key, theme: parseWorkspaceTheme(definition) }; } catch { return; }
  }

  private transaction<T>(operation: () => T): T {
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  private read() {
    return this.sql.prepare(`
      SELECT revision, current_snapshot FROM workspace_presentation WHERE user_id=? AND device_id=?
    `).get(this.scope.userId, this.scope.deviceId) as Row | undefined;
  }

  private write(snapshot: Snapshot) {
    this.sql.prepare("UPDATE workspace_presentation SET current_snapshot=? WHERE user_id=? AND device_id=?")
      .run(JSON.stringify(snapshot), this.scope.userId, this.scope.deviceId);
  }

  private replace(current?: Snapshot) {
    const revision = randomUUID();
    this.sql.prepare(`
      INSERT INTO workspace_presentation (user_id,device_id,revision,current_snapshot) VALUES (?,?,?,?)
      ON CONFLICT(user_id, device_id) DO UPDATE SET revision=excluded.revision, current_snapshot=excluded.current_snapshot
    `).run(this.scope.userId, this.scope.deviceId, revision, current ? JSON.stringify(current) : null);
    return revision;
  }
}
