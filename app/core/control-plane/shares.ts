import type { SharedWorkspaceResource } from "../../shared/workspace-access.ts";
import type { ControlDatabase } from "./database.ts";
import type { ProjectRepository } from "./projects.ts";

export interface ShareRepository {
  list(projectPath?: string, page?: { offset: number; limit: number }): SharedWorkspaceResource[];
  find(id: string): { owner: string; resource: SharedWorkspaceResource } | undefined;
  owned(projectPath: string): SharedWorkspaceResource[];
  mutate(ownerPath: string, id: string, update: (resource: SharedWorkspaceResource | undefined) => SharedWorkspaceResource | undefined): void;
}

export class SqliteShareRepository implements ShareRepository {
  private readonly db: ControlDatabase;
  private readonly projects: ProjectRepository;
  constructor(db: ControlDatabase, projects: ProjectRepository) { this.db = db; this.projects = projects; }

  list(projectPath?: string, page?: { offset: number; limit: number }): SharedWorkspaceResource[] {
    const project = projectPath ? this.projects.findByPath(projectPath) : undefined;
    if (projectPath && !project) return [];
    const where = project ? ` WHERE s.id IN (
      SELECT id FROM shares WHERE owner_id=?
      UNION SELECT share_id FROM share_participants WHERE project_id=?
    )` : "";
    const rows = this.db.sql.prepare(`SELECT s.* FROM shares s${where} ORDER BY s.id LIMIT ? OFFSET ?`)
      .all(...(project ? [project.id, project.id] : []), page?.limit ?? -1, page?.offset ?? 0);
    return this.resources(rows);
  }
  owned(projectPath: string): SharedWorkspaceResource[] {
    const project = this.projects.findByPath(projectPath);
    return project ? this.resources(this.db.sql.prepare("SELECT * FROM shares WHERE owner_id=? ORDER BY id").all(project.id)) : [];
  }
  find(id: string): { owner: string; resource: SharedWorkspaceResource } | undefined {
    const row = this.db.sql.prepare("SELECT s.*,p.path AS owner_path FROM shares s JOIN projects p ON p.id=s.owner_id WHERE s.id=?").get(id);
    return row ? { owner: String(row.owner_path), resource: this.resources([row])[0]! } : undefined;
  }
  mutate(ownerPath: string, id: string, update: (resource: SharedWorkspaceResource | undefined) => SharedWorkspaceResource | undefined): void {
    this.db.transaction(() => {
      const owner = this.projects.findByPath(ownerPath);
      if (!owner) throw new Error("共享来源项目不存在");
      const existing = this.find(id);
      if (existing && existing.resource.ownerProjectId !== owner.id) throw new Error("共享由来源项目管理");
      const before = existing && JSON.stringify(existing.resource);
      const next = update(existing?.resource);
      if (next && (next.id !== id || next.ownerProjectId !== undefined && next.ownerProjectId !== owner.id)) throw new Error("共享身份不能改变");
      if (next) next.ownerProjectId = owner.id;
      if (next && JSON.stringify(next) === before || !next && !existing) return;
      if (!next) this.db.sql.prepare("DELETE FROM shares WHERE id=? AND owner_id=?").run(id, owner.id);
      else {
        if (this.db.sql.prepare("SELECT id FROM shares WHERE owner_id=? AND path=? AND collaboration_task_id IS ? AND id<>?").get(owner.id, next.path, next.collaborationTaskId ?? null, id)) throw new Error("这个原件已经共享，请修改现有共享");
        this.db.sql.prepare("INSERT INTO shares VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,path=excluded.path,type=excluded.type,root_identity=excluded.root_identity,revision=excluded.revision,updated_at=excluded.updated_at,collaboration_task_id=excluded.collaboration_task_id")
          .run(id, owner.id, next.name, next.path, next.type, next.rootIdentity, next.revision, next.updatedAt, next.collaborationTaskId ?? null);
        this.db.sql.prepare("DELETE FROM share_participants WHERE share_id=?").run(id);
        const insert = this.db.sql.prepare("INSERT INTO share_participants (share_id,project_id,access,state,recipient_id,recipient_name) VALUES (?,?,?,?,?,?)");
        for (const member of next.participants) {
          if (this.projects.findByPath(member.projectPath)?.id !== member.projectId) throw new Error("共享参与项目无效");
          insert.run(id, member.projectId, member.access, member.state, member.recipientId ?? null, member.recipientName ?? null);
        }
      }
      this.db.audit("share.update", id);
    });
  }
  private resources(rows: Record<string, unknown>[]): SharedWorkspaceResource[] {
    if (!rows.length) return [];
    const participants = new Map<string, SharedWorkspaceResource["participants"]>();
    for (const row of this.db.sql.prepare(`SELECT p.share_id,p.project_id,p.access,p.state,p.recipient_id,p.recipient_name,r.path FROM share_participants p
        JOIN projects r ON r.id=p.project_id WHERE share_id IN (SELECT value FROM json_each(?)) ORDER BY p.project_id`)
        .all(JSON.stringify(rows.map(row => row.id)))) {
      const id = String(row.share_id), members = participants.get(id) ?? [];
      members.push({ projectId: String(row.project_id), projectPath: String(row.path), access: row.access as "read" | "edit", state: row.state as 'pending' | 'accepted' | 'declined', recipientId: row.recipient_id ? String(row.recipient_id) : undefined, recipientName: row.recipient_name ? String(row.recipient_name) : undefined });
      participants.set(id, members);
    }
    return rows.map(row => ({ id: String(row.id), name: String(row.name), path: String(row.path), type: row.type as "file" | "folder", ownerProjectId: String(row.owner_id),
      rootIdentity: String(row.root_identity), revision: Number(row.revision), updatedAt: Number(row.updated_at),
      ...(row.collaboration_task_id ? { collaborationTaskId: String(row.collaboration_task_id) } : {}),
      participants: participants.get(String(row.id)) ?? [] }));
  }
}
