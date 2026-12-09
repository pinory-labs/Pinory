import { controlPlane } from "../control-plane/index.ts";
import { digest } from "./repository.ts";
import type { BotPresentationPatch } from "../../shared/bots.ts";

/** A person's display overrides on this Pinory never alter the published Bot. */
export class BotDirectoryAliases {
  private get sql() { return controlPlane().database.sql; }

  profiles(issuer: string, subject: string): ReadonlyMap<string, BotPresentationPatch & { hidden?: boolean }> {
    const rows = this.sql.prepare("SELECT product,name,description,hidden FROM bot_directory_aliases WHERE account_scope=?").all(digest([issuer, subject]));
    return new Map(rows.map(row => [String(row.product), {
      name: String(row.name) || undefined, description: String(row.description) || undefined, hidden: Boolean(row.hidden),
    }]));
  }
  setHidden(issuer: string, subject: string, product: string, hidden: boolean) {
    const scope = digest([issuer, subject]);
    this.sql.prepare(`INSERT INTO bot_directory_aliases(account_scope,product,name,description,hidden) VALUES(?,?,'','',?)
      ON CONFLICT(account_scope,product) DO UPDATE SET hidden=excluded.hidden`).run(scope, product, Number(hidden));
  }

  update(issuer: string, subject: string, product: string, patch: BotPresentationPatch): BotPresentationPatch {
    const scope = digest([issuer, subject]);
    const sql = this.sql;
    const existing = sql.prepare("SELECT name,description FROM bot_directory_aliases WHERE account_scope=? AND product=?").get(scope, product);
    const name = patch.name ?? String(existing?.name ?? "");
    const description = patch.description ?? String(existing?.description ?? "");
    if (!name && !description) sql.prepare("DELETE FROM bot_directory_aliases WHERE account_scope=? AND product=? AND hidden=0").run(scope, product);
    else sql.prepare(`INSERT INTO bot_directory_aliases(account_scope,product,name,description) VALUES(?,?,?,?)
      ON CONFLICT(account_scope,product) DO UPDATE SET name=excluded.name,description=excluded.description`).run(scope, product, name, description);
    return { name: name || undefined, description: description || undefined };
  }
}
