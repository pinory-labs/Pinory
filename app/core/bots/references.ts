import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ControlDatabase } from "../control-plane/database.ts";
import type { TaskFile } from "./task-files.ts";

export type BotReference = { name: string; size: number; digest: string };
const hash = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");

export function collectUnusedBotReferences(sql: DatabaseSync, bot: string) {
  sql.prepare(`DELETE FROM bot_reference_files AS f WHERE f.bot_id=?
    AND NOT EXISTS(SELECT 1 FROM bot_versions v, json_each(v.manifest,'$.references') r
      WHERE v.bot_id=f.bot_id AND json_extract(r.value,'$.digest')=f.digest)`).run(bot);
}

/** Read-only compatibility for immutable Bot versions created before references were removed. */
export class LegacyBotReferences {
  private readonly db: ControlDatabase;
  constructor(db: ControlDatabase) { this.db = db; }

  load(bot: string, refs: readonly BotReference[]): TaskFile[] {
    const read = this.db.sql.prepare("SELECT storage_key,size FROM bot_reference_files WHERE bot_id=? AND digest=?");
    return refs.map(ref => {
      const row = read.get(bot, ref.digest);
      if (!row || row.size !== ref.size)
        throw new Error("此版本的 Bot 参考资料不完整");
      const data = this.db.botFiles.read(String(row.storage_key), "data", ref.size);
      if (hash(data) !== ref.digest)
        throw new Error("此版本的 Bot 参考资料不完整");
      return { name: ref.name, content: data };
    });
  }

}
