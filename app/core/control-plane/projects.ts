import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { isSameOrInsideDirectory, pathKey } from "../path-utils.ts";
import { defaultExecutionMode, isExecutionMode } from "../../shared/execution-mode.ts";
import type { UiProject } from "../types.ts";
import type { ControlDatabase } from "./database.ts";
import { forgetProjectComputeLimit, projectComputeLimit } from "./project-compute-limits.ts";
import { currentRequestIdentity } from '../request-identity.ts';
import { managedStorageId, managedStorageRoot } from "../project-storage-location.ts";

export type ProjectRecord = UiProject & {
  executionMode: NonNullable<UiProject["executionMode"]>;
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
  private allowedIds(): readonly string[] | undefined { const identity = currentRequestIdentity(); if (identity?.provider !== 'oidc') return undefined;
    if (!identity.ownerSessionId) return [];
    const row = this.db.sql.prepare('SELECT identity FROM external_sessions WHERE id=? AND revoked_at IS NULL AND expires_at>?').get(identity.ownerSessionId, Date.now());
    return row ? JSON.parse(String(row.identity)).projectIds ?? [] : []; }
  private allowed(id: string): boolean { return this.allowedIds()?.includes(id) ?? true; }
  private assertOwner(): void { if (currentRequestIdentity()?.provider === 'oidc') throw new Error('仅宿主管理员可以修改系统登记'); }

  list(): ProjectRecord[] {
    const ids = this.allowedIds();
    return (ids ? this.db.sql.prepare('SELECT * FROM projects WHERE id IN (SELECT value FROM json_each(?)) ORDER BY position,id').all(JSON.stringify(ids))
      : this.db.sql.prepare("SELECT * FROM projects ORDER BY position,id").all()).map(projectRecord);
  }
  searchNames(query: string, options: { ownerId?: string; afterId?: string; excludeId?: string; limit: number }) {
    const ids = this.allowedIds();
    return this.db.sql.prepare("SELECT id,name FROM projects WHERE (? IS NULL OR owner_id=?) AND id>? AND id<>? AND instr(lower(name),lower(?))>0 AND (? IS NULL OR id IN (SELECT value FROM json_each(?))) ORDER BY id LIMIT ?")
      .all(options.ownerId ?? null, options.ownerId ?? null, options.afterId ?? '', options.excludeId ?? '', query, ids ? JSON.stringify(ids) : null, ids ? JSON.stringify(ids) : null, options.limit)
      .map(row => ({ id: String(row.id), name: String(row.name) }));
  }
  find(id: string): ProjectRecord | undefined {
    if (!this.allowed(id)) return undefined;
    const row = this.db.sql.prepare("SELECT * FROM projects WHERE id=?").get(id);
    return row && projectRecord(row);
  }
  findByPath(path: string): ProjectRecord | undefined {
    const row = this.db.sql.prepare("SELECT * FROM projects WHERE path_key=?").get(pathKey(resolve(path)));
    return row && this.allowed(String(row.id)) ? projectRecord(row) : undefined;
  }
  create(input: UiProject): ProjectRecord {
    this.assertOwner();
    const now = Date.now(), path = resolve(input.path);
    if (!input.id || !input.name.trim() || !isExecutionMode(input.executionMode ?? defaultExecutionMode)) throw new Error("项目记录无效");
    if (isSameOrInsideDirectory(managedStorageRoot, path) &&
        (managedStorageId(path) !== input.id || input.executionMode !== "project-isolated"))
      throw new Error("托管存储只允许登记其所属的隔离项目");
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
    this.assertOwner();
    return this.db.transaction(() => {
      const old = this.find(id);
      if (!old) throw new Error("项目不存在");
      const next = { ...old, ...patch }, path = resolve(next.path);
      if (!next.name.trim() || !isExecutionMode(next.executionMode)) throw new Error("项目记录无效");
      if ((isSameOrInsideDirectory(managedStorageRoot, path) || managedStorageId(old.path)) &&
          (pathKey(path) !== pathKey(old.path) || next.executionMode !== "project-isolated"))
        throw new Error("使用托管存储的项目不能更换存储目录或关闭隔离");
      if ((next.executionMode !== "project-isolated" || pathKey(path) !== pathKey(old.path)) &&
        projectComputeLimit(this.db, pathKey(old.path)))
        throw new Error("请先取消项目的 CPU 和内存上限，再更改隔离模式或存储路径");
      this.db.sql.prepare("UPDATE projects SET path=?,path_key=?,name=?,summary=?,execution_mode=?,updated_at=? WHERE id=?")
        .run(path, pathKey(path), next.name, next.summary, next.executionMode, Date.now(), id);
      this.db.audit("project.update", id);
      return this.find(id)!;
    });
  }
  remove(id: string): void {
    this.assertOwner();
    const old = this.find(id);
    this.db.transaction(() => {
      this.db.sql.prepare("DELETE FROM projects WHERE id=?").run(id);
      this.db.audit("project.remove", id);
    });
    if (old) forgetProjectComputeLimit(this.db, pathKey(old.path));
  }
}

function projectRecord(row: Record<string, unknown>): ProjectRecord {
  const managedStorage = managedStorageId(String(row.path)) === row.id;
  return { id: String(row.id), name: String(row.name), path: String(row.path), summary: String(row.summary),
    ...(managedStorage && { managedStorage: true as const }),
    executionMode: row.execution_mode as ProjectRecord["executionMode"], ownerId: String(row.owner_id),
    assistantId: String(row.assistant_id), storageType: "local-path", createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) };
}
