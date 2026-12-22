import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { agentDir, hostStateDir, resourcesDir } from "../paths.ts";
import { isWorkspacePreset, type WorkspaceBoot, type WorkspaceBootAttempt, type WorkspacePreset,
  type InstalledWorkspaceTheme, type WorkspaceThemeLibraryEntry, builtinWorkspaceThemes, type WorkspaceThemeScope } from "../../shared/workspace-presentation.ts";
import { workspaceThemeAllowsPreferences, workspaceThemeDocuments, workspaceThemePreferencesSchema, type WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme.ts";
import type { WorkspaceThemePackage } from "../../../resources/extension-runtime/workspace-theme-archive.ts";
import { WorkspaceThemeTransaction, WorkspaceThemeDataError, WorkspaceThemeDataStore, workspaceThemeDataSchema } from "./workspace-theme-data.ts";
import { workspaceThemeResources, type WorkspaceThemeResources } from "../workspace-theme-resources.ts";
import { migrateLegacyWorkspaceThemes, type WorkspaceThemeMigrationNotice } from "./workspace-theme-migration.ts";
import { resourceOriginKey, type ResourceOrigin } from "../resource-origin.ts";
import type { UserIdentity } from "../../shared/identity.ts";
import type { ExecutionMode } from "../../shared/execution-mode.ts";

const schema = `
  CREATE TABLE IF NOT EXISTS workspace_presentation (
    user_id TEXT NOT NULL, device_id TEXT NOT NULL, revision TEXT NOT NULL,
    current_snapshot TEXT,
    PRIMARY KEY (user_id, device_id)
  ) STRICT;
  ${workspaceThemeDataSchema}
`;

type Scope = Readonly<{ userId: string; deviceId: string }>;
const globalScope: Scope = { userId: "workspace-global", deviceId: "theme" };
type Row = { revision: string; current_snapshot: string | null };
type Snapshot = {
  version: 1; preset: WorkspacePreset; scope?: WorkspaceThemeScope; themeKey?: string;
  preferences?: WorkspaceThemePreferences; preferenceRevision?: string;
  preferencesPending?: boolean; startup?: { token: string };
};
const themeKeyPattern = /^(?:system|global|project)\/[a-z][a-z0-9-]{0,47}$/;
const builtinIds = new Set(Object.values(builtinWorkspaceThemes).map(theme => theme.id));

type ThemeAccess = Readonly<{ managed: boolean; canChooseScope: boolean; canManageGlobalThemes: boolean }>;

export function resolveWorkspaceThemeAccess(managed: boolean, identity: Pick<UserIdentity, "provider" | "access">,
  executionMode: ExecutionMode): ThemeAccess {
  const workspace = managed ? identity.provider === "oidc" && !!identity.access && !identity.access.delivery
    : identity.provider === "local-owner";
  const fullHost = workspace && executionMode === "host-unrestricted";
  return { managed, canChooseScope: fullHost || (!managed && workspace), canManageGlobalThemes: fullHost };
}

function parse(raw: string | null): Snapshot | undefined {
  if (!raw) return;
  try {
    const s = JSON.parse(raw) as Snapshot | null;
    if (s?.version !== 1 || !isWorkspacePreset(s.preset)) return;
    if (s.scope !== undefined && s.scope !== "global" && s.scope !== "project") return;
    if (s.themeKey !== undefined && (typeof s.themeKey !== "string" || !themeKeyPattern.test(s.themeKey))) return;
    if (s.preferences !== undefined && !workspaceThemePreferencesSchema.safeParse(s.preferences).success) return;
    if (s.preferenceRevision !== undefined && (typeof s.preferenceRevision !== "string" || !/^[a-f0-9-]{36}$/.test(s.preferenceRevision))) return;
    if (s.preferencesPending !== undefined && typeof s.preferencesPending !== "boolean") return;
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
    sql.exec("BEGIN IMMEDIATE");
    new WorkspaceThemeTransaction(sql, file).recover();
    sql.exec("COMMIT");
  } catch (error) { sql.close(); throw error; }
  return {
    scope: (scope: Scope, projectDir: string, access: ThemeAccess) => {
      const resources = workspaceThemeResources(projectDir);
      const migrationNotice = runWorkspaceThemeMigration(sql, scope, projectDir, access.managed, resources);
      return new WorkspacePresentationStore(sql, file, scope, resources, projectDir, access, migrationNotice);
    },
    forgetProjectData: (projectPath: string, themeId?: string) => sql.prepare(
      "DELETE FROM workspace_theme_project_data WHERE project_path=? AND (? IS NULL OR theme_id=?)").run(projectPath, themeId ?? null, themeId ?? null),
    forgetProject: (id: string, path: string) => {
      sql.exec("BEGIN IMMEDIATE");
      try {
        sql.prepare("DELETE FROM workspace_presentation WHERE device_id=?").run(`project:${id}`);
        sql.prepare("DELETE FROM workspace_theme_project_data WHERE project_path=?").run(path);
        sql.exec("COMMIT");
      } catch (error) { sql.exec("ROLLBACK"); throw error; }
      const attempts = migrationAttempts.get(sql);
      if (attempts) for (const key of attempts.keys()) if (key.endsWith(`\0project:${path}`)) attempts.delete(key);
    },
    close: () => sql.close(),
  };
}

let hostPresentation: ReturnType<typeof openWorkspacePresentation> | undefined;
export function workspacePresentationForProject(scope: Scope, projectDir: string, access: ThemeAccess) {
  hostPresentation ??= openWorkspacePresentation(join(hostStateDir, "workspace-presentation.sqlite"));
  return hostPresentation.scope(scope, projectDir, access);
}

function existingPresentation() {
  const file = join(hostStateDir, "workspace-presentation.sqlite");
  if (!hostPresentation && !existsSync(file)) return;
  return hostPresentation ??= openWorkspacePresentation(file);
}

export function forgetDeletedWorkspaceThemeData(projectPath: string, themeId: string) {
  existingPresentation()?.forgetProjectData(projectPath, themeId);
}

export function forgetWorkspaceProject(projectId: string, projectPath: string) {
  existingPresentation()?.forgetProject(projectId, projectPath);
}

export function closeWorkspacePresentation(): void {
  hostPresentation?.close();
  hostPresentation = undefined;
}

const migrationAttempts = new WeakMap<DatabaseSync, Map<string, WorkspaceThemeMigrationNotice | undefined>>();
function runWorkspaceThemeMigration(sql: DatabaseSync, scope: Scope, projectDir: string, managed: boolean,
  resources: WorkspaceThemeResources): WorkspaceThemeMigrationNotice | undefined {
  let attempts = migrationAttempts.get(sql);
  if (!attempts) migrationAttempts.set(sql, attempts = new Map());
  const target = managed ? `project:${projectDir}` : "global";
  const key = `${scope.userId}\0${target}`;
  if (attempts.has(key)) return attempts.get(key);
  let notice: WorkspaceThemeMigrationNotice | undefined;
  try {
    notice = migrateLegacyWorkspaceThemes(sql, scope.userId, scope.deviceId, projectDir, managed, resources, {
      system: join(resourcesDir, ".pi", "data"), global: join(agentDir, "data"),
    });
  }
  catch (error) {
    console.error("[Pinory] Workspace theme migration was deferred", error);
    notice = "conflict";
  }
  attempts.set(key, notice);
  return notice;
}

/** Only the project choice overrides the shared selection. Preview never writes either layer. */
class WorkspacePresentationStore {
  constructor(sql: DatabaseSync, databasePath: string, scope: Scope, resources: WorkspaceThemeResources, projectDir: string,
    access: ThemeAccess, migrationNotice?: WorkspaceThemeMigrationNotice) {
    this.sql = sql;
    this.databasePath = databasePath;
    this.scope = scope;
    this.resources = resources;
    this.projectDir = projectDir;
    this.canChooseScope = access.canChooseScope;
    this.canManageGlobalThemes = access.canManageGlobalThemes;
    this.migrationNotice = migrationNotice;
  }
  private readonly sql: DatabaseSync;
  private readonly databasePath: string;
  private pending?: WorkspaceThemeTransaction;
  private readonly scope: Scope;
  private readonly resources: WorkspaceThemeResources;
  private readonly projectDir: string;
  private readonly canChooseScope: boolean;
  private readonly canManageGlobalThemes: boolean;
  private readonly migrationNotice?: WorkspaceThemeMigrationNotice;

  boot(): WorkspaceBoot {
    return this.bootLayered();
  }

  preview(scope: WorkspaceThemeScope): WorkspaceBoot | undefined {
    if (!this.canChooseScope && scope === "global") return;
    return this.bootLayered(scope);
  }

  private bootLayered(preview?: WorkspaceThemeScope, start = true): WorkspaceBoot {
    const projectRow = preview === "global" ? undefined : this.read();
    const projectSnapshot = projectRow?.current_snapshot ? parse(projectRow.current_snapshot) : undefined;
    const globalRow = this.canChooseScope ? this.read(globalScope) : undefined;
    const globalSnapshot = globalRow?.current_snapshot ? parse(globalRow.current_snapshot) : undefined;
    if (projectRow && projectRow.current_snapshot !== null && !projectSnapshot) {
      if (preview) throw new WorkspaceThemeDataError("项目主题设置损坏");
      this.discardInvalidSnapshot(projectRow, this.scope);
      return this.bootLayered(preview, start);
    }
    if (globalRow && globalRow.current_snapshot !== null && !globalSnapshot) {
      if (preview) throw new WorkspaceThemeDataError("全局主题设置损坏");
      this.discardInvalidSnapshot(globalRow, globalScope);
      return this.bootLayered(preview, start);
    }
    const globalRevision = globalRow?.revision ?? null;
    const personalScope: WorkspaceThemeScope = preview ?? (this.canChooseScope ? "global" : "project");
    const ownProjectSelection = projectSnapshot?.scope === "project" || projectSnapshot?.scope === undefined && !!projectSnapshot;
    const sourceSnapshot = ownProjectSelection ? projectSnapshot : globalSnapshot;
    const sourceRow = ownProjectSelection ? projectRow : globalRow;
    const effectiveScope = ownProjectSelection ? "project" : personalScope;
    if (!sourceSnapshot || !sourceRow) {
      return { kind: "default", revision: ownProjectSelection ? projectRow?.revision ?? null : globalRevision,
        scope: personalScope, canChooseScope: this.canChooseScope, canManageGlobalThemes: this.canManageGlobalThemes, globalRevision,
        migrationNotice: this.migrationNotice };
    }
    const installed = sourceSnapshot.themeKey ? this.readTheme(sourceSnapshot.themeKey) : undefined;
    const theme = installed?.theme ?? builtinWorkspaceThemes[sourceSnapshot.preset];
    const preferenceStore = this.preferenceStore(sourceSnapshot.themeKey);
    const stored = ownProjectSelection
      ? preferenceStore.loadPreferences(theme.id, "project", this.projectDir)
      : preferenceStore.loadPreferencesEffective(theme.id);
    const preferences = sourceSnapshot.preferencesPending ? sourceSnapshot.preferences
      : stored.revision ? stored.data : undefined;
    if ((sourceSnapshot.themeKey && !installed) || !workspaceThemeAllowsPreferences(theme, preferences ?? {})) {
      if (this.migrationNotice) return { kind: "default", revision: sourceRow.revision, scope: personalScope,
        canChooseScope: this.canChooseScope, canManageGlobalThemes: this.canManageGlobalThemes, globalRevision, migrationNotice: this.migrationNotice };
      return { kind: "default", revision: sourceRow.revision, recovered: true, scope: effectiveScope,
        canChooseScope: this.canChooseScope, canManageGlobalThemes: this.canManageGlobalThemes, globalRevision, migrationNotice: this.migrationNotice };
    }
    const snapshot = { ...sourceSnapshot, preferences, preferenceRevision: stored.revision ?? undefined };
    return { kind: "saved", revision: sourceRow.revision, preset: snapshot.preset, installed, preferences,
      scope: effectiveScope, inherited: !ownProjectSelection, canManageGlobalThemes: this.canManageGlobalThemes,
      canChooseScope: this.canChooseScope, globalRevision, migrationNotice: this.migrationNotice,
      token: start && !preview && ownProjectSelection ? snapshot.startup?.token : undefined };
  }

  private begin(revision: string, snapshot: Snapshot, installed?: WorkspaceBootAttempt["installed"]): WorkspaceBootAttempt {
    return { kind: "saved", revision, preset: snapshot.preset, installed, preferences: snapshot.preferences,
      token: snapshot.startup?.token, scope: "project", canChooseScope: this.canChooseScope, canManageGlobalThemes: this.canManageGlobalThemes,
      globalRevision: this.canChooseScope ? this.read(globalScope)?.revision ?? null : null, migrationNotice: this.migrationNotice };
  }

  finish(revision: string, token: string | undefined, ready: boolean): WorkspaceBoot | undefined {
    if (!token) return;
    return this.transaction(() => {
      const row = this.read();
      if (row?.revision !== revision) return;
      const snapshot = parse(row.current_snapshot);
      if (!snapshot) return;
      // Another tab may already have acknowledged this same selection.
      if (!snapshot.startup || snapshot.startup.token !== token) return;
      if (!ready) return this.recover();
      this.confirmPreferences(snapshot);
      const themeId = snapshot.themeKey ? this.readTheme(snapshot.themeKey)?.theme.id : snapshot.preset;
      this.write({ ...snapshot, preferences: undefined, preferencesPending: false,
        preferenceRevision: themeId
          ? this.preferenceStore(snapshot.themeKey).loadPreferencesEffective(themeId, this.projectDir).revision ?? undefined
          : undefined, startup: undefined });
      return;
    });
  }

  /** A failed startup may discard its own selection, never another tab's selection or unrelated palettes. */
  reject(revision: string | null): WorkspaceBoot | undefined {
    return this.transaction(() => {
      const row = this.read();
      if ((row?.revision ?? null) !== revision) return;
      if (row?.current_snapshot == null) return { kind: "default", revision };
      return this.recover();
    });
  }

  activate(baseRevision: string | null, preset: WorkspacePreset, themeKey: string | undefined, preferences: WorkspaceThemePreferences | undefined,
    targetScope: WorkspaceThemeScope, expectedGlobal?: string | null): WorkspaceBoot | undefined {
    if (targetScope === "global" && !this.canChooseScope) return;
    return this.transaction(() => {
      const targetRowScope = targetScope === "global" ? globalScope : this.scope;
      const projectRow = this.read();
      const globalRow = this.canChooseScope ? this.read(globalScope) : undefined;
      const expected = projectRow?.current_snapshot ? projectRow.revision : globalRow?.revision ?? null;
      if (expected !== baseRevision) return;
      if (targetScope === "global" && projectRow?.current_snapshot && expectedGlobal !== (globalRow?.revision ?? null)) return;
      const installed = themeKey ? this.readTheme(themeKey) : undefined;
      if (themeKey && (!installed || preset !== "standard")) return;
      if (targetScope === "global" && installed?.layer === "project") return;
      const theme = installed?.theme ?? builtinWorkspaceThemes[preset];
      const preferenceStore = this.preferenceStore(themeKey);
      const project = targetScope === "project";
      const stored = preferenceStore.loadPreferences(theme.id, targetScope, project ? this.projectDir : undefined);
      const independent = project && !!projectRow?.current_snapshot;
      const selected = preferences ?? (stored.revision && (!project || independent) ? stored.data
        : installed?.layer === "project" || independent || !this.canChooseScope ? {} : preferenceStore.loadPreferencesEffective(theme.id).data);
      if (!workspaceThemeAllowsPreferences(theme, selected ?? {})) return;
      if (targetScope === "global" && preferences !== undefined) {
        preferenceStore.savePreferences(theme.id, "global", undefined, stored.revision, selected);
      }
      const snapshot: Snapshot = { version: 1, preset, scope: targetScope, themeKey,
        preferences: project ? selected : undefined, preferenceRevision: stored.revision ?? undefined,
        preferencesPending: project,
        ...(targetScope !== "global" && { startup: { token: randomUUID() } }) };
      const revision = this.replace(snapshot, targetRowScope);
      if (!project && projectRow?.current_snapshot) this.clearIndependent(projectRow);
      if (targetScope === "global") return { kind: "saved", revision, preset, installed, preferences: selected,
        scope: "global", canChooseScope: this.canChooseScope, canManageGlobalThemes: this.canManageGlobalThemes,
        globalRevision: revision, migrationNotice: this.migrationNotice };
      return this.begin(revision, snapshot, installed);
    });
  }

  changeScope(scope: WorkspaceThemeScope, baseRevision: string | null, expectedGlobal?: string | null): WorkspaceBoot | undefined {
    const current = this.bootLayered(undefined, false);
    if (current.revision !== baseRevision) return;
    if (current.scope === scope) return current;
    if (scope === "global") {
      if (!this.canChooseScope) return;
      return this.transaction(() => {
        const row = this.read();
        const global = this.bootLayered("global");
        if (global.revision !== expectedGlobal || !row?.current_snapshot || row.revision !== baseRevision ||
          (global.kind === "default" && global.recovered)) return;
        this.clearIndependent(row);
        return global;
      });
    }
    if (this.read()?.current_snapshot) return this.boot();
    if (current.kind !== "saved") return this.activate(current.revision, "standard", undefined, {}, "project");
    return this.activate(current.revision, current.preset, current.installed?.key, current.preferences ?? {}, "project");
  }

  private clearIndependent(row: Row) {
    const selection = parse(row.current_snapshot);
    if (!selection) throw new WorkspaceThemeDataError("项目主题配置已更改");
    const id = selection.themeKey?.split("/")[1] ?? selection.preset;
    this.replace(undefined);
    if (!this.preferenceStore(selection.themeKey).removePreferences(id, "project", this.projectDir))
      throw new WorkspaceThemeDataError("无法确认项目主题偏好的来源");
  }

  reset() {
    return this.transaction(() => {
      const current = this.bootLayered(undefined, false);
      if (current.kind === "saved") {
        const id = current.installed?.theme.id ?? current.preset;
        this.preferenceStore(current.installed?.key).removePreferences(id, "project", this.projectDir);
      }
      return this.restoreStandard(current.globalRevision);
    });
  }

  activeThemeData(reference: string) {
    const active = this.bootLayered(undefined, false);
    const installed = active.kind === "saved" ? active.installed : undefined;
    const preset = active.kind === "saved" ? active.preset : "standard";
    if (reference !== (installed?.key ?? preset)) return;
    const definition = installed?.theme ?? builtinWorkspaceThemes[preset];
    const keys = new Set(definition.frontend.state ?? []);
    if (!keys.size) return;
    const origin = installed ? this.resources.origin(installed.key) : undefined;
    return { keys, id: definition.id, store: new WorkspaceThemeDataStore(this.sql, resourceOriginKey(origin)) };
  }

  themeOrigin(key: string) {
    return this.resources.origin(key);
  }

  private preferenceStore(themeKey?: string) {
    const origin = themeKey ? this.resources.origin(themeKey) : undefined;
    return new WorkspaceThemeDataStore(this.sql, resourceOriginKey(origin), undefined, this.pending);
  }

  private confirmPreferences(snapshot: Snapshot) {
    if (!snapshot.preferencesPending) return;
    const id = snapshot.themeKey ? this.readTheme(snapshot.themeKey)?.theme.id : snapshot.preset;
    if (!id) return;
    const store = this.preferenceStore(snapshot.themeKey);
    const saved = store.loadPreferences(id, "project", this.projectDir);
    if (saved.revision && isDeepStrictEqual(saved.data, snapshot.preferences ?? {})) return;
    store.savePreferences(id, "project", this.projectDir, snapshot.preferenceRevision ?? null, snapshot.preferences ?? {});
  }

  private restoreStandard(globalRevision?: string | null) {
    return this.replace(globalRevision ? { version: 1, preset: "standard", scope: "project" } : undefined);
  }

  private recover(): WorkspaceBoot {
    const globalRevision = this.canChooseScope ? this.read(globalScope)?.revision ?? null : null;
    const revision = this.restoreStandard(globalRevision);
    return { kind: "default", revision: globalRevision ? revision : null, recovered: true,
      scope: !this.canChooseScope || globalRevision ? "project" : "global", canChooseScope: this.canChooseScope,
      canManageGlobalThemes: this.canManageGlobalThemes, globalRevision, migrationNotice: this.migrationNotice };
  }

  installTheme({ theme, assets }: WorkspaceThemePackage, version?: string, source?: ResourceOrigin,
    overwrite?: boolean | string, layer: "global" | "project" = "project") {
    if (layer === "global" && !this.canManageGlobalThemes) throw new Error("当前项目无权安装全局主题");
    return this.resources.install({ theme, assets }, layer, version, source, overwrite);
  }

  listThemes(): WorkspaceThemeLibraryEntry[] {
    return this.resources.list().filter(entry => {
      const id = entry.key.split("/").at(-1);
      return entry.layer !== "system" || !id || !builtinIds.has(id);
    });
  }

  themeFiles(key: string) {
    const pkg = this.resources.export(key);
    return pkg ? [...Array.from(workspaceThemeDocuments(pkg.theme), ([name, text]) => ({ name, size: Buffer.byteLength(text) })),
      ...[...pkg.assets].map(([name, data]) => ({ name, size: data.byteLength }))] : undefined;
  }

  readThemeAsset(key: string, path: string) {
    return this.resources.readAsset(key, path);
  }

  exportTheme(key: string): WorkspaceThemePackage | undefined {
    return this.resources.export(key);
  }

  removeTheme(key: string): boolean {
    return this.transaction(transaction => this.uninstall(key, transaction));
  }

  private uninstall(key: string, transaction: WorkspaceThemeTransaction): boolean {
    const installed = this.resources.get(key);
    if (!installed || installed.layer === "system") return false;
    if (installed.layer === "global" && !this.canManageGlobalThemes) return false;
    const layer = installed.layer === "global" ? "global" : "project";
    const id = installed.theme.id;
    const selected = this.sql.prepare(`
        SELECT 1 FROM workspace_presentation
        WHERE current_snapshot IS NOT NULL AND json_valid(current_snapshot)
          AND json_extract(current_snapshot,'$.themeKey')=?
          AND (?='global' OR device_id=?)
        LIMIT 1
      `).get(key, layer, this.scope.deviceId);
    if (selected) return false;
    // A project layout belongs to the theme identity, not to the package directory.
    const shared = layer === "project" && this.resources.get(`global/${id}`) &&
      resourceOriginKey(this.resources.origin(key)) === resourceOriginKey(this.resources.origin(`global/${id}`));
    const store = this.preferenceStore(key);
    const removed = this.resources.remove(key, transaction);
    if (removed && !shared) {
      if (!store.removePreferences(id, layer, layer === "project" ? this.projectDir : undefined))
        throw new WorkspaceThemeDataError("无法确认主题偏好的来源，请先检查原文件");
      if (layer === "project") store.removeProjectLayout(id, this.projectDir);
    }
    return removed;
  }

  readTheme(key: string): InstalledWorkspaceTheme | undefined {
    return this.resources.get(key);
  }

  private transaction<T>(operation: (transaction: WorkspaceThemeTransaction) => T): T {
    this.sql.exec("BEGIN IMMEDIATE");
    const pending = new WorkspaceThemeTransaction(this.sql, this.databasePath);
    this.pending = pending;
    let committed = false;
    try {
      pending.recover();
      const result = operation(pending);
      this.sql.exec("COMMIT");
      committed = true;
      return result;
    } finally {
      this.pending = undefined;
      try {
        if (!committed) pending.finish(false);
        else {
          try { pending.finish(true); }
          catch (error) { console.warn("[Pinory] Theme journal cleanup deferred", error); }
        }
      } finally {
        if (!committed) this.sql.exec("ROLLBACK");
      }
    }
  }

  private read(scope: Scope = this.scope) {
    return this.sql.prepare(`
      SELECT revision, current_snapshot
      FROM workspace_presentation WHERE user_id=? AND device_id=?
    `).get(scope.userId, scope.deviceId) as Row | undefined;
  }

  private discardInvalidSnapshot(row: Row, scope: Scope) {
    this.sql.prepare(`UPDATE workspace_presentation SET revision=?,current_snapshot=NULL
      WHERE user_id=? AND device_id=? AND revision=? AND current_snapshot=?`)
      .run(randomUUID(), scope.userId, scope.deviceId, row.revision, row.current_snapshot);
  }

  private write(snapshot: Snapshot, scope: Scope = this.scope) {
    this.sql.prepare("UPDATE workspace_presentation SET current_snapshot=? WHERE user_id=? AND device_id=?")
      .run(JSON.stringify(snapshot), scope.userId, scope.deviceId);
  }

  private replace(current?: Snapshot, scope: Scope = this.scope) {
    const revision = randomUUID();
    this.sql.prepare(`
      INSERT INTO workspace_presentation (user_id,device_id,revision,current_snapshot) VALUES (?,?,?,?)
      ON CONFLICT(user_id, device_id) DO UPDATE SET revision=excluded.revision, current_snapshot=excluded.current_snapshot
    `).run(scope.userId, scope.deviceId, revision, current ? JSON.stringify(current) : null);
    return revision;
  }
}
