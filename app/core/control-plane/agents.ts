import { randomUUID } from "node:crypto";
import type { ControlDatabase } from "./database.ts";

export type AgentRegistration = { id: string; projectId: string; archived: boolean };
export class LastProjectAgentError extends Error {
  constructor() { super("请先创建另一位 Agent"); }
}

export class SqliteAgentRepository {
  private readonly db: ControlDatabase;
  constructor(db: ControlDatabase) { this.db = db; }
  list(projectId: string, archived = false): AgentRegistration[] {
    return this.db.sql.prepare("SELECT id,project_id,archived FROM project_agents WHERE project_id=? AND archived=? ORDER BY position,id")
      .all(projectId, Number(archived)).map(row => ({ id: String(row.id), projectId: String(row.project_id), archived: Boolean(row.archived) }));
  }
  find(projectId: string, id: string): AgentRegistration | undefined {
    const row = this.db.sql.prepare("SELECT id,project_id,archived FROM project_agents WHERE project_id=? AND id=?").get(projectId, id);
    return row ? { id: String(row.id), projectId: String(row.project_id), archived: Boolean(row.archived) } : undefined;
  }
  create(projectId: string, id: string = randomUUID()): AgentRegistration {
    this.db.sql.prepare("INSERT INTO project_agents(id,project_id,archived,position,created_at) VALUES (?,?,0,(SELECT coalesce(max(position),0)+1 FROM project_agents WHERE project_id=?),?)")
      .run(id, projectId, projectId, Date.now());
    this.db.audit("agent.create", id);
    return this.find(projectId, id)!;
  }
  archive(projectId: string, id: string): void {
    this.db.transaction(() => {
      const agents = this.list(projectId);
      if (!agents.some(agent => agent.id === id)) throw new Error("Agent 不存在");
      if (agents.length === 1) throw new LastProjectAgentError();
      this.db.sql.prepare("UPDATE project_agents SET archived=1 WHERE project_id=? AND id=?").run(projectId, id);
      this.db.sql.prepare("UPDATE projects SET assistant_id=? WHERE id=? AND assistant_id=?").run(agents.find(agent => agent.id !== id)!.id, projectId, id);
      this.db.audit("agent.archive", id);
    });
  }
}
