import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, join, parse, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { workspaceThemeId, workspaceThemePreferencesSchema, type WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme.ts";
import { isThemeData, workspaceThemeDataBytes, type ThemeData, type ThemeDataSnapshot } from "../../shared/workspace-theme-data.ts";
import { writeJsonAtomic } from "../json-file.ts";
import { agentDir, resourcesDir } from "../paths.ts";

export const workspaceThemeDataSchema = `
  CREATE TABLE IF NOT EXISTS workspace_preference_commit (
    slot INTEGER PRIMARY KEY CHECK(slot = 1), operation TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS workspace_theme_project_data (
    theme_id TEXT NOT NULL, project_path TEXT NOT NULL, root_identity TEXT NOT NULL,
    PRIMARY KEY(theme_id,project_path)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS workspace_theme_project_data_path ON workspace_theme_project_data(project_path);
`;

export class WorkspaceThemeDataError extends Error {
  readonly status = 409 as const;
  constructor(message: string) { super(message); }
}

type Stored = { revision: string; data: ThemeData; updatedAt: number; origin?: string };
type StoredPreferences = { revision: string; data: WorkspaceThemePreferences; updatedAt: number; origin?: string };
export type WorkspaceThemeDataLayer = "system" | "global" | "project";
const empty = (): ThemeDataSnapshot => ({ revision: null, data: {} });
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
function stat(path: string) {
  try { return lstatSync(path, { bigint: true }); }
  catch (error) { if (!missing(error)) throw error; }
}
function regularDirectory(path: string, create: boolean) {
  let entry = stat(path);
  if (!entry && create) {
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    entry = stat(path);
  }
  if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) throw new Error("主题数据目录必须是普通目录");
  return entry;
}
function regularDirectoryTree(path: string, create: boolean) {
  const absolute = resolve(path), root = parse(absolute).root;
  let current = root;
  for (const segment of absolute.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
    current = join(current, segment);
    if (!regularDirectory(current, create)) return false;
  }
  return true;
}
function projectRoot(path: string) {
  let root: string;
  try { root = realpathSync.native(path); }
  catch (error) { if (missing(error)) return; throw error; }
  const entry = regularDirectory(root, false);
  if (entry) return { root, id: `${entry.dev}:${entry.ino}:${entry.birthtimeNs}` };
}
function themeDataFile(root: string, id: string, create: boolean) {
  if (!workspaceThemeId.test(id)) throw new Error("无效的主题 ID");
  let path = root;
  for (const segment of [".pi", "data", `theme.${id}`]) {
    path = join(path, segment);
    if (!regularDirectory(path, create)) return;
  }
  return join(path, "state.json");
}
function layerDataFile(root: string, id: string, name: "state.json" | "preferences.json", create: boolean) {
  if (!workspaceThemeId.test(id)) throw new Error("无效的主题 ID");
  if (!regularDirectoryTree(root, create)) return;
  let path = root;
  for (const segment of [`theme.${id}`]) {
    path = join(path, segment);
    if (!regularDirectory(path, create)) return;
  }
  return join(path, name);
}
function assertStateFile(file: string) {
  const entry = stat(file);
  if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1n)) throw new Error("主题数据文件必须是普通文件");
  return entry;
}
function readPreferences(file: string | undefined): StoredPreferences | undefined {
  if (!file) return;
  const entry = assertStateFile(file);
  if (!entry || entry.size > 16 * 1024) return;
  const fd = openSync(file, "r");
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.ino !== entry.ino || opened.dev !== entry.dev || opened.size !== entry.size) return;
    const content = Buffer.alloc(Number(opened.size) + 1);
    if (readSync(fd, content, 0, content.byteLength, 0) !== Number(opened.size)) return;
    const result = JSON.parse(content.toString("utf8", 0, Number(opened.size))) as StoredPreferences | null;
    if (typeof result?.revision === "string" && Number.isSafeInteger(result.updatedAt) &&
        (result.origin === undefined || typeof result.origin === "string") &&
        workspaceThemePreferencesSchema.safeParse(result.data).success) return result;
  } catch { /* Damaged optional preferences use the theme defaults. */ }
  finally { closeSync(fd); }
}
function read(file: string): Stored | undefined {
  const entry = assertStateFile(file);
  if (!entry || entry.size > workspaceThemeDataBytes + 4096) return;
  const fd = openSync(file, "r");
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.ino !== entry.ino || opened.dev !== entry.dev || opened.size !== entry.size) return;
    const content = Buffer.alloc(Number(opened.size) + 1);
    if (readSync(fd, content, 0, content.byteLength, 0) !== Number(opened.size)) return;
    const result = JSON.parse(content.toString("utf8", 0, Number(opened.size))) as Stored | null;
    if (typeof result?.revision === "string" && Number.isSafeInteger(result.updatedAt) &&
        (result.origin === undefined || typeof result.origin === "string") && isThemeData(result.data) &&
        Buffer.byteLength(JSON.stringify(result.data)) <= workspaceThemeDataBytes) return result;
  } catch { /* Damaged optional presentation data uses defaults. */ }
  finally { closeSync(fd); }
}

type ThemeEdit = { file: string; directoryId: string; previous?: StoredPreferences | Stored; next?: string };
type RemovedTheme = { directory: string; identity: string };
type ThemeJournal = { operation: string; edits: ThemeEdit[]; removed?: RemovedTheme };

/** The SQLite commit marker distinguishes an interrupted edit from a completed edit awaiting journal cleanup. */
export class WorkspaceThemeTransaction {
  private readonly journal: string;
  private readonly sql: DatabaseSync;
  private readonly change: ThemeJournal = { operation: randomUUID(), edits: [] };

  constructor(sql: DatabaseSync, databasePath: string) {
    this.sql = sql;
    this.journal = databasePath === ":memory:" ? "" : `${databasePath}.theme.pending`;
  }

  recover() {
    if (!this.journal) return;
    if (!assertStateFile(this.journal)) {
      if (this.sql.prepare("SELECT 1 FROM workspace_preference_commit WHERE slot=1").get())
        this.sql.exec("DELETE FROM workspace_preference_commit WHERE slot=1");
      return;
    }
    const change = JSON.parse(readFileSync(this.journal, "utf8")) as ThemeJournal;
    const committed = this.sql.prepare("SELECT operation FROM workspace_preference_commit WHERE slot=1").get()?.operation;
    this.settle(change, committed === change.operation);
    unlinkSync(this.journal);
    if (committed) this.sql.exec("DELETE FROM workspace_preference_commit WHERE slot=1");
  }

  record(file: string, previous?: StoredPreferences | Stored, next?: string) {
    const directory = projectRoot(dirname(file));
    if (!directory) throw new WorkspaceThemeDataError("主题数据目录不可用");
    this.change.edits.push({ file, directoryId: directory.id, previous, next });
    this.persist();
  }

  // Rename on the same filesystem. Only the original directory may be restored or purged.
  removePackage(directory: string) {
    const target = projectRoot(directory);
    if (!target || this.change.removed) throw new WorkspaceThemeDataError("主题安装目录不可用");
    this.change.removed = { directory, identity: target.id };
    const pending = this.pendingPath(directory, this.change.operation);
    if (stat(pending)) throw new WorkspaceThemeDataError("主题移除目录已存在");
    this.persist();
    renameSync(directory, pending);
  }

  private pendingPath(directory: string, operation: string) {
    const parent = dirname(directory);
    if (basename(parent) !== "themes" || !workspaceThemeId.test(basename(directory)) ||
      !/^[a-f0-9-]{36}$/.test(operation) || !regularDirectoryTree(parent, false))
      throw new WorkspaceThemeDataError("主题安装目录已变化");
    return join(parent, `.${basename(directory)}.remove-${operation}`);
  }

  private persist() {
    if (!this.journal) return;
    writeJsonAtomic(this.journal, this.change, { compact: true });
    this.sql.prepare("INSERT OR REPLACE INTO workspace_preference_commit VALUES(1,?)").run(this.change.operation);
  }

  finish(committed: boolean) {
    if (!this.change.edits.length && !this.change.removed) return;
    if (!this.journal) return this.settle(this.change, committed);
    if (committed) this.sql.exec("BEGIN IMMEDIATE");
    try {
      const ownsJournal = assertStateFile(this.journal) && JSON.parse(readFileSync(this.journal, "utf8")).operation === this.change.operation;
      if (ownsJournal || !committed) this.settle(this.change, committed);
      if (ownsJournal) unlinkSync(this.journal);
      if (committed) this.sql.prepare("DELETE FROM workspace_preference_commit WHERE operation=?").run(this.change.operation);
    } finally {
      if (committed) this.sql.exec("COMMIT");
    }
  }

  private settle({ edits, operation, removed }: ThemeJournal, committed: boolean) {
    if (removed) {
      const { directory, identity } = removed;
      const pending = this.pendingPath(directory, operation);
      if (regularDirectory(pending, false)) {
        if (projectRoot(pending)?.id !== identity) throw new WorkspaceThemeDataError("待移除的主题目录已变化");
        if (committed) rmSync(pending, { recursive: true });
        else {
          if (stat(directory)) throw new WorkspaceThemeDataError("主题安装位置已被占用");
          renameSync(pending, directory);
        }
      }
    }
    for (const { file, directoryId, previous, next } of [...edits].reverse()) {
      const name = basename(file);
      if (committed) {
        if (next === undefined && regularDirectoryTree(dirname(file), false) && projectRoot(dirname(file))?.id === directoryId) {
          try { rmdirSync(dirname(file)); }
          catch (error) { if (!missing(error) && !["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
        }
        continue;
      }
      if (!["preferences.json", "state.json"].includes(name) || !regularDirectoryTree(dirname(file), false) ||
        projectRoot(dirname(file))?.id !== directoryId) throw new WorkspaceThemeDataError("主题数据目录已变化");
      const current = name === "state.json" ? read(file) : readPreferences(file);
      if (!current && assertStateFile(file)) throw new WorkspaceThemeDataError("主题数据文件已变化");
      if (current?.revision === previous?.revision) continue;
      if (current?.revision !== next) throw new WorkspaceThemeDataError("主题数据已由其他操作修改");
      if (previous) writeJsonAtomic(file, previous, { compact: true });
      else unlinkSync(file);
    }
  }
}

export class WorkspaceThemeDataStore {
  private readonly sql: DatabaseSync;
  private readonly origin?: string;
  private readonly systemDataRoot: string;
  private readonly globalDataRoot: string;
  private readonly transaction?: WorkspaceThemeTransaction;
  constructor(sql: DatabaseSync, origin?: string, roots: { system: string; global: string } = {
    system: join(resourcesDir, ".pi", "data"), global: join(agentDir, "data"),
  }, transaction?: WorkspaceThemeTransaction) {
    this.sql = sql;
    this.transaction = transaction;
    this.origin = origin;
    this.systemDataRoot = roots.system;
    this.globalDataRoot = roots.global;
  }

  private dataRoot(layer: WorkspaceThemeDataLayer, project?: string) {
    if (layer === "system") return this.systemDataRoot;
    if (layer === "global") return this.globalDataRoot;
    if (!project) throw new Error("项目主题数据缺少项目目录");
    const root = projectRoot(project);
    if (!root) return;
    return join(root.root, ".pi", "data");
  }

  load(path: string, id: string): ThemeDataSnapshot {
    const project = projectRoot(path);
    const file = project && themeDataFile(project.root, id, false);
    const stored = file ? read(file) : undefined;
    return stored && stored.origin === this.origin ? { revision: stored.revision, data: stored.data } : empty();
  }

  loadEffective(path: string, id: string): ThemeDataSnapshot {
    for (const layer of ["project", "global", "system"] as const) {
      let file: string | undefined;
      try {
        const root = this.dataRoot(layer, layer === "project" ? path : undefined);
        if (root) file = layerDataFile(root, id, "state.json", false);
        const stored = file && read(file);
        if (stored && stored.origin === this.origin)
          return { revision: stored.revision, data: stored.data, ...(layer !== "project" && { inherited: true }) };
      } catch { /* A damaged higher layer must not hide a valid lower-layer default. */ }
    }
    return empty();
  }

  loadPreferencesEffective(id: string, path?: string): ThemeDataSnapshot & { data: WorkspaceThemePreferences } {
    for (const layer of ["project", "global", "system"] as const) {
      if (layer === "project" && !path) continue;
      try {
        const root = this.dataRoot(layer, layer === "project" ? path : undefined);
        const file = root && layerDataFile(root, id, "preferences.json", false);
        const stored = file && readPreferences(file);
        if (stored && stored.origin === this.origin) return { revision: stored.revision, data: stored.data };
      } catch { /* A damaged higher layer must not hide a valid lower-layer default. */ }
    }
    return { revision: null, data: {} };
  }

  loadPreferences(id: string, layer: WorkspaceThemeDataLayer, projectPath?: string): ThemeDataSnapshot & { data: WorkspaceThemePreferences } {
    try {
      const root = this.dataRoot(layer, projectPath);
      const file = root && layerDataFile(root, id, "preferences.json", false);
      const stored = file && readPreferences(file);
      if (stored && stored.origin === this.origin) return { revision: stored.revision, data: stored.data };
    } catch { /* Preferences are optional; the theme supplies its defaults. */ }
    return { revision: null, data: {} };
  }

  savePreferences(id: string, layer: Exclude<WorkspaceThemeDataLayer, "system">, projectPath: string | undefined,
    revision: string | null, data: WorkspaceThemePreferences, now = Date.now()): ThemeDataSnapshot & { data: WorkspaceThemePreferences } {
    if (!workspaceThemePreferencesSchema.safeParse(data).success || Buffer.byteLength(JSON.stringify(data)) > 12 * 1024)
      throw new Error("主题偏好格式无效或超过 12 KiB");
    const root = this.dataRoot(layer, projectPath);
    if (!root) throw new Error("项目目录不存在");
    const knownFile = layerDataFile(root, id, "preferences.json", false);
    const old = knownFile ? readPreferences(knownFile) : undefined;
    if (!old && knownFile && assertStateFile(knownFile)) throw new WorkspaceThemeDataError("主题偏好损坏，请检查原文件");
    if (old && old.origin !== this.origin) throw new WorkspaceThemeDataError("此主题偏好属于其他来源");
    if ((old?.revision ?? null) !== revision) {
      const inherited = old ? undefined : this.loadPreferencesEffective(id, projectPath);
      if (old || inherited?.revision !== revision) throw new WorkspaceThemeDataError("主题设置已在另一处更新");
    }
    const next: StoredPreferences = { revision: randomUUID(), data, updatedAt: now, origin: this.origin };
    const file = layerDataFile(root, id, "preferences.json", true)!;
    assertStateFile(file);
    this.transaction?.record(file, old, next.revision);
    writeJsonAtomic(file, next, { compact: true });
    return { revision: next.revision, data };
  }

  removePreferences(id: string, layer: Exclude<WorkspaceThemeDataLayer, "system">, projectPath?: string): boolean {
    try {
      const root = this.dataRoot(layer, projectPath);
      if (!root) return true;
      const file = layerDataFile(root, id, "preferences.json", false);
      if (!file || !assertStateFile(file)) return true;
      const stored = readPreferences(file);
      if (!stored || stored.origin !== this.origin) return false;
      this.transaction?.record(file, stored);
      unlinkSync(file);
      return true;
    } catch (error) {
      if (missing(error)) return true;
      throw error;
    }
  }

  save(path: string, id: string, revision: string | null, data: ThemeData, now = Date.now(),
    keys?: ReadonlySet<string>): ThemeDataSnapshot {
    if (!isThemeData(data) || Buffer.byteLength(JSON.stringify(data)) > workspaceThemeDataBytes)
      throw new Error("主题数据格式无效或超过 64 KiB");
    const project = projectRoot(path);
    if (!project) throw new Error("项目目录不存在");
    const knownFile = themeDataFile(project.root, id, false);
    const old = knownFile ? read(knownFile) : undefined;
    if (!old && knownFile && assertStateFile(knownFile)) throw new WorkspaceThemeDataError("主题布局损坏，请检查原文件");
    if (old && old.origin !== this.origin) throw new WorkspaceThemeDataError("此项目保留了其他来源的同 ID 主题数据");
    if ((old?.revision ?? null) !== revision) {
      const inherited = old ? undefined : this.loadEffective(path, id);
      if (old || inherited?.revision !== revision) throw new WorkspaceThemeDataError("主题数据已在另一处更新");
    }
    const merged = keys && old ? { ...Object.fromEntries(Object.entries(old.data).filter(([key]) => !keys.has(key))), ...data } : data;
    if (merged !== data && (!isThemeData(merged) || Buffer.byteLength(JSON.stringify(merged)) > workspaceThemeDataBytes))
      throw new Error("主题数据格式无效或超过 64 KiB");
    const next: Stored = { revision: randomUUID(), data: merged, updatedAt: now, origin: this.origin };
    const file = themeDataFile(project.root, id, true)!;
    assertStateFile(file);
    this.sql.prepare(`INSERT INTO workspace_theme_project_data VALUES(?,?,?)
      ON CONFLICT(theme_id,project_path) DO UPDATE SET root_identity=excluded.root_identity
      WHERE root_identity<>excluded.root_identity`).run(id, project.root, project.id);
    writeJsonAtomic(file, next, { compact: true });
    return { revision: next.revision, data };
  }

  removeProjectLayout(id: string, path: string): void {
    const project = projectRoot(path);
    if (!project) throw new WorkspaceThemeDataError("项目目录不可用");
    const location = this.sql.prepare("SELECT root_identity FROM workspace_theme_project_data WHERE theme_id=? AND project_path=?")
      .get(id, project.root);
    if (location && project.id !== location.root_identity) throw new WorkspaceThemeDataError("项目目录已更改");
    const file = themeDataFile(project.root, id, false);
    if (file) {
      if (assertStateFile(file)) {
        const layout = read(file);
        if (!layout) throw new WorkspaceThemeDataError("主题布局损坏，请检查原文件");
        if (layout.origin !== this.origin) return;
        this.transaction?.record(file, layout);
        unlinkSync(file);
      }
    }
    this.sql.prepare("DELETE FROM workspace_theme_project_data WHERE theme_id=? AND project_path=?").run(id, project.root);
  }
}
