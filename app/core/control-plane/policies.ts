import type { SecurityPolicy } from "../security/types.ts";
import type { ControlDatabase } from "./database.ts";

export type SourcePermissions = NonNullable<SecurityPolicy["sourcePermissions"]>;
export interface PolicyRepository {
  read(projectId: string): SourcePermissions;
  replace(projectId: string, value: SourcePermissions): void;
}
export class SqlitePolicyRepository implements PolicyRepository {
  private readonly db: ControlDatabase;
  constructor(db: ControlDatabase) { this.db = db; }
  read(projectId: string): SourcePermissions {
    const value: SourcePermissions = {};
    for (const row of this.db.sql.prepare("SELECT source,category,choice FROM source_permissions WHERE project_id=?").all(projectId)) {
      const source = String(row.source), choices = value[source] ??= {};
      choices[row.category as keyof typeof choices] = row.choice as "allow" | "ask" | "deny";
    }
    return value;
  }
  replace(projectId: string, value: SourcePermissions): void {
    this.db.transaction(() => {
      this.db.sql.prepare("DELETE FROM source_permissions WHERE project_id=?").run(projectId);
      const insert = this.db.sql.prepare("INSERT INTO source_permissions VALUES (?,?,?,?)");
      for (const [source, choices] of Object.entries(value))
        for (const [category, choice] of Object.entries(choices)) insert.run(projectId, source, category, choice!);
      this.db.audit("policy.update", projectId);
    });
  }
}
