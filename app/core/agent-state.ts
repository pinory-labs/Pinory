import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathKey } from "./path-utils.ts";
import { canonicalPath } from "./security/resources.ts";
import type { CollaborationTask } from "../shared/collaboration.ts";

type Handle = { db: DatabaseSync; timer: ReturnType<typeof setTimeout> };
const handles = new Map<string, Handle>();
const idleMs = 30_000;

/** Short synchronous transactions only. Waiting/model execution never holds a DB lease. */
export function agentStateAt(directory: string, { waitForLock = true } = {}): DatabaseSync {
  const file = resolve(directory, "agent-state.sqlite"), key = pathKey(file);
  const cached = handles.get(key);
  if (cached) { cached.timer.refresh(); return cached.db; }
  mkdirSync(dirname(file), { recursive: true });
  if (pathKey(canonicalPath(file)) !== pathKey(join(canonicalPath(directory), "agent-state.sqlite"))) throw new Error("Agent 状态文件不能是外部链接");
  const db = new DatabaseSync(file);
  try {
  const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
  if (version > 1) throw new Error("Agent 状态库版本高于当前宿主，请升级 Pinory");
  db.exec(`PRAGMA busy_timeout=${waitForLock ? 5000 : 0}; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,agent_id TEXT NOT NULL,status TEXT NOT NULL,updated_at INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT;
    CREATE INDEX IF NOT EXISTS tasks_owner ON tasks(agent_id,status,updated_at DESC,id);
    CREATE INDEX IF NOT EXISTS tasks_retirement ON tasks(status,updated_at,id);
    CREATE INDEX IF NOT EXISTS tasks_session ON tasks(agent_id,json_extract(payload,'$.sourceSessionId'),updated_at DESC,id);
    CREATE TABLE IF NOT EXISTS artifacts(task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,branch_id TEXT PRIMARY KEY,text TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS bindings(identity TEXT PRIMARY KEY,agent_id TEXT NOT NULL,session_id TEXT NOT NULL,initialized INTEGER NOT NULL CHECK(initialized IN(0,1))) STRICT;
    CREATE TABLE IF NOT EXISTS session_index(agent_id TEXT NOT NULL,session_id TEXT NOT NULL,kind TEXT NOT NULL,owner TEXT NOT NULL,PRIMARY KEY(agent_id,session_id)) STRICT;
    CREATE TABLE IF NOT EXISTS transcript_files(
      id INTEGER PRIMARY KEY, agent TEXT NOT NULL, file TEXT NOT NULL, revision TEXT NOT NULL,
      bytes INTEGER NOT NULL, boundary TEXT NOT NULL, UNIQUE(agent,file)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS transcript_blocks(
      file_id INTEGER NOT NULL REFERENCES transcript_files(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, records TEXT NOT NULL, PRIMARY KEY(file_id,position)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS transcript_entries(
      file_id INTEGER NOT NULL REFERENCES transcript_files(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, length INTEGER NOT NULL, entry_id TEXT NOT NULL, parent_id TEXT,
      tag TEXT NOT NULL, visible INTEGER NOT NULL, segment INTEGER NOT NULL, seq INTEGER NOT NULL,
      PRIMARY KEY(file_id,position), UNIQUE(file_id,entry_id)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS transcript_visible ON transcript_entries(file_id,segment,seq) WHERE visible=1;
    CREATE INDEX IF NOT EXISTS transcript_tags ON transcript_entries(file_id,segment,tag,position);
    CREATE INDEX IF NOT EXISTS transcript_info ON transcript_entries(file_id,position) WHERE tag='session_info';
    CREATE TABLE IF NOT EXISTS transcript_media_calls(
      file_id INTEGER NOT NULL, position INTEGER NOT NULL, call_id TEXT NOT NULL,
      PRIMARY KEY(file_id,position,call_id),
      FOREIGN KEY(file_id,position) REFERENCES transcript_entries(file_id,position) ON DELETE CASCADE
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS transcript_call_lookup ON transcript_media_calls(file_id,call_id);
    CREATE TABLE IF NOT EXISTS transcript_runtime(
      agent TEXT NOT NULL, file TEXT NOT NULL, manifest BLOB NOT NULL, signature BLOB NOT NULL,
      stored_bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(agent,file)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS transcript_runtime_blocks(
      agent TEXT NOT NULL, file TEXT NOT NULL, seq INTEGER NOT NULL, content BLOB NOT NULL,
      PRIMARY KEY(agent,file,seq),
      FOREIGN KEY(agent,file) REFERENCES transcript_runtime(agent,file) ON DELETE CASCADE
    ) STRICT, WITHOUT ROWID;`);
  if (version < 1) db.exec("PRAGMA user_version=1");
  if (!waitForLock) db.exec("PRAGMA busy_timeout=5000");
  } catch (error) { db.close(); throw error; }
  const timer = setTimeout(() => closeAgentStateAt(directory), idleMs); timer.unref();
  handles.set(key, { db, timer });
  while (handles.size > 64) { const [oldKey, old] = handles.entries().next().value!; clearTimeout(old.timer); old.db.close(); handles.delete(oldKey); }
  return db;
}
export function projectAgentState(projectDir: string, options?: { waitForLock?: boolean }): DatabaseSync {
  const directory = join(projectDir, ".pi", "pinory");
  if (pathKey(canonicalPath(directory)) !== pathKey(join(canonicalPath(projectDir), ".pi", "pinory"))) throw new Error("Agent 状态目录不能指向项目外部");
  return agentStateAt(directory, options);
}
export function closeAgentStateAt(directory: string): void {
  const key = pathKey(resolve(directory, "agent-state.sqlite")), handle = handles.get(key);
  if (handle) { clearTimeout(handle.timer); handle.db.close(); handles.delete(key); }
}
export function closeAgentStates(): void { for (const handle of handles.values()) { clearTimeout(handle.timer); handle.db.close(); } handles.clear(); }
export function writeAgentTask(db: DatabaseSync, task: CollaborationTask): void {
  db.prepare("INSERT INTO tasks VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET agent_id=excluded.agent_id,status=excluded.status,updated_at=excluded.updated_at,payload=excluded.payload")
    .run(task.id, task.sourceAgentId, task.status, task.updatedAt, JSON.stringify(task));
}
export function indexAgentSession(projectDir: string, agentId: string, sessionId: string, kind: "app" | "collaboration", owner: string): void {
  projectAgentState(projectDir).prepare("INSERT OR IGNORE INTO session_index VALUES (?,?,?,?)").run(agentId, sessionId, kind, owner);
}
