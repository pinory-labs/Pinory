import type { ControlDatabase } from "./database.ts";
import type { SecurityGrant, SecurityGrantStore } from "../security/types.ts";

/** Host-owned remembered authority; never readable as project configuration. */
export function projectGrantStore(db: ControlDatabase, projectId: string): SecurityGrantStore {
  return {
    load: () => db.sql.prepare("SELECT value FROM capability_grants WHERE project_id=? ORDER BY id")
      .all(projectId).map(row => JSON.parse(String(row.value)) as SecurityGrant),
    save(grants) {
      db.transaction(() => {
        db.sql.prepare("DELETE FROM capability_grants WHERE project_id=?").run(projectId);
        const insert = db.sql.prepare("INSERT INTO capability_grants VALUES (?,?,?)");
        for (const grant of grants) insert.run(projectId, grant.id, JSON.stringify(grant));
      });
    }
  };
}
