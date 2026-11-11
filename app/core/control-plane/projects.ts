import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathKey } from "../path-utils.ts";
import { defaultExecutionMode, isExecutionMode } from "../../shared/execution-mode.ts";
import type { UiProject } from "../types.ts";
import type { ControlDatabase } from "./database.ts";

export type ProjectRecord = UiProject & {
  ownerId: string; assistantId: string; storageType: "local-path"; createdAt: number; updatedAt: number;
};
export interface ProjectRepository {
  list(): ProjectRecord[];
  searchNames(query: string, options: { ownerId?: string; afterId?: string; excludeId?: string; limit: number }): Array<{ id: string; name: string }>;
  find(id: string): ProjectRecord | undefined;
  findByPath(path: string): ProjectRecord | undefined;
  create(input: UiProject): ProjectRecord;
  update(id: string, patch: Partial<Pick<UiProject, "path" | "name" | "summary" | "executionMode">>): ProjectRecord;
  remove(id: string): void;
}

export class SqliteProjectRepository implements ProjectRepository {
  private readonly db: ControlDatabase;
  constructor(db: ControlDatabase) { this.db = db; }

  list(): ProjectRecord[] {
    return this.db.sql.prepare("SELECT * FROM projects ORDER BY position,id").all().map(projectRecord);
  }
  searchNames(query: string, options: { ownerId?: string; afterId?: string; excludeId?: string; limit: number }) {
    return this.db.sql.prepare("SELECT id,name FROM projects WHERE (? IS NULL OR owner_id=?) AND id>? AND id<>? AND instr(lower(name),lower(?))>0 ORDER BY id LIMIT ?")
      .all(options.ownerId ?? null, options.ownerId ?? null, options.afterId ?? '', options.excludeId ?? '', query, options.limit)
      .map(row => ({ id: String(row.id), name: String(row.name) }));
  }
  find(id: string): ProjectRecord | undefined {
    const row = this.db.sql.prepare("SELECT * FROM projects WHERE id=?").get(id);
    return row && projectRecord(row);
  }
  findByPath(path: string): ProjectRecord | undefined {
    const row = this.db.sql.prepare("SELECT * FROM projects WHERE path_key=?").get(pathKey(resolve(path)));
    return row && projectRecord(row);
  }
  create(input: UiProject): ProjectRecord {
    const now = Date.now(), path = resolve(input.path);
    if (!input.id || !input.name.trim() || !isExecutionMode(input.executionMode ?? defaultExecutionMode)) throw new Error("项目记录无效");
    return this.db.transaction(() => {
      this.db.sql.prepare(`INSERT INTO projects VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        input.id, path, pathKey(path), input.name, input.summary, input.executionMode ?? defaultExecutionMode,
        this.db.metadata("owner_id"), randomUUID(), "local-path", now, now,
        Number(this.db.sql.prepare("SELECT coalesce(min(position),1)-1 AS n FROM projects").get()!.n)
      );
      this.db.audit("project.create", input.id);
      return this.find(input.id)!;
    });
  }
  update(id: string, patch: Partial<Pick<UiProject, "path" | "name" | "summary" | "executionMode">>): ProjectRecord {
    return this.db.transaction(() => {
      const old = this.find(id);
      if (!old) throw new Error("项目不存在");
      const next = { ...old, ...patch }, path = resolve(next.path);
      if (!next.name.trim() || !isExecutionMode(next.executionMode)) throw new Error("项目记录无效");
      this.db.sql.prepare("UPDATE projects SET path=?,path_key=?,name=?,summary=?,execution_mode=?,updated_at=? WHERE id=?")
        .run(path, pathKey(path), next.name, next.summary, next.executionMode, Date.now(), id);
      this.db.audit("project.update", id);
      return this.find(id)!;
    });
  }
  remove(id: string): void {
    this.db.transaction(() => {
      this.db.sql.prepare("DELETE FROM projects WHERE id=?").run(id);
      this.db.audit("project.remove", id);
    });
  }
}

function projectRecord(row: Record<string, unknown>): ProjectRecord {
  return { id: String(row.id), name: String(row.name), path: String(row.path), summary: String(row.summary),
    executionMode: row.execution_mode as ProjectRecord["executionMode"], ownerId: String(row.owner_id),
    assistantId: String(row.assistant_id), storageType: "local-path", createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) };
}
