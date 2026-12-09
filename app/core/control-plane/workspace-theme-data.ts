import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { workspaceThemeId } from "../../../resources/extension-runtime/workspace-theme.ts";
import { isThemeData, workspaceThemeDataBytes, type ThemeData, type ThemeDataSnapshot } from "../../shared/workspace-theme-data.ts";
import { writeJsonAtomic } from "../json-file.ts";

export const workspaceThemeDataSchema = `
  CREATE TABLE IF NOT EXISTS workspace_theme_project_data (
    theme_id TEXT NOT NULL, project_path TEXT NOT NULL, root_identity TEXT NOT NULL,
    PRIMARY KEY(theme_id,project_path)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS workspace_theme_project_data_path ON workspace_theme_project_data(project_path);
`;

export class WorkspaceThemeDataError extends Error {
  readonly status: 409 | 429;
  constructor(status: 409 | 429, message: string) { super(message); this.status = status; }
}

type Stored = { revision: string; data: ThemeData; updatedAt: number; origin?: string };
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
function assertStateFile(file: string) {
  const entry = stat(file);
  if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1n)) throw new Error("主题数据文件必须是普通文件");
  return entry;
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

export class WorkspaceThemeDataStore {
  private readonly sql: DatabaseSync;
  private readonly origin?: string;
  constructor(sql: DatabaseSync, origin?: string) { this.sql = sql; this.origin = origin; }

  load(path: string, id: string): ThemeDataSnapshot {
    const project = projectRoot(path);
    const file = project && themeDataFile(project.root, id, false);
    const stored = file ? read(file) : undefined;
    return stored && stored.origin === this.origin ? { revision: stored.revision, data: stored.data } : empty();
  }

  save(path: string, id: string, revision: string | null, data: ThemeData, now = Date.now(),
    keys?: ReadonlySet<string>): ThemeDataSnapshot {
    if (!isThemeData(data) || Buffer.byteLength(JSON.stringify(data)) > workspaceThemeDataBytes)
      throw new Error("主题数据格式无效或超过 64 KiB");
    const project = projectRoot(path);
    if (!project) throw new Error("项目目录不存在");
    const knownFile = themeDataFile(project.root, id, false);
    const old = knownFile ? read(knownFile) : undefined;
    if (old && old.origin !== this.origin) throw new WorkspaceThemeDataError(409, "此项目保留了其他来源的同 ID 主题数据");
    if ((old?.revision ?? null) !== revision) throw new WorkspaceThemeDataError(409, "主题数据已在另一处更新");
    if (old && now - old.updatedAt < 160) throw new WorkspaceThemeDataError(429, "保存太快，请稍后重试");
    const merged = keys && old ? { ...Object.fromEntries(Object.entries(old.data).filter(([key]) => !keys.has(key))), ...data } : data;
    if (Buffer.byteLength(JSON.stringify(merged)) > workspaceThemeDataBytes) throw new Error("主题数据超过 64 KiB");
    const next: Stored = { revision: randomUUID(), data: merged, updatedAt: now, origin: this.origin };
    const file = themeDataFile(project.root, id, true)!;
    assertStateFile(file);
    this.sql.prepare(`INSERT INTO workspace_theme_project_data VALUES(?,?,?)
      ON CONFLICT(theme_id,project_path) DO UPDATE SET root_identity=excluded.root_identity
      WHERE root_identity<>excluded.root_identity`).run(id, project.root, project.id);
    writeJsonAtomic(file, next, { compact: true });
    return { revision: next.revision, data };
  }

  remove(id: string, canAccessProject: (path: string) => boolean): boolean {
    const locations = this.sql.prepare("SELECT project_path,root_identity FROM workspace_theme_project_data WHERE theme_id=?").all(id);
    const clear = this.sql.prepare("DELETE FROM workspace_theme_project_data WHERE theme_id=? AND project_path=?");
    const verified: { path: string; file?: string }[] = [];
    for (const location of locations) {
      const path = String(location.project_path);
      if (!canAccessProject(path)) continue;
      const project = projectRoot(path);
      if (!project || project.root !== path || project.id !== location.root_identity) return false;
      const file = themeDataFile(path, id, false);
      if (file && assertStateFile(file) && read(file)?.origin !== this.origin) continue;
      verified.push({ path, file });
    }
    for (const { path, file } of verified) {
      if (file) {
        if (assertStateFile(file)) unlinkSync(file);
        const directory = dirname(file);
        for (const entry of readdirSync(directory, { withFileTypes: true }))
          if (entry.isFile() && /^state\.json\.[a-f0-9-]{36}\.partial$/.test(entry.name)) unlinkSync(join(directory, entry.name));
        try { rmdirSync(directory); }
        catch (error) { if (!missing(error) && !["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
      }
      clear.run(id, path);
    }
    return true;
  }
}
