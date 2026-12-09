import type { ControlDatabase } from "../control-plane/database.ts";
import type { TaskFile } from "./task-files.ts";
import type { BotRunFiles } from "./run-files.ts";

export type GeneratedFileEntry = { id: string; name: string; size: number };
export type GeneratedFileScope = { id: string; bot_id: string; caller_id: string; conversation_id: string };
export type GeneratedFiles = {
  list: () => GeneratedFileEntry[];
  read: (id: string, remainingBytes: number) => TaskFile | undefined;
};

const outputGroup = "JOIN bot_run_file_groups g ON g.run_id=r.id AND g.direction='output'";
const fileSlots = "JOIN json_each(r.result,'$.files') f";
const position = "(f.value->>'index')";
const size = "(f.value->>'size')";
const name = "(f.value->>'name')";
const fileColumns = `${name} AS name,${size} AS size,g.storage_key,${position} AS position`;

/** Generated files remain in temporary storage until expiry or explicit conversation deletion. */
export class BotOutputs {
  private readonly db: ControlDatabase;
  private readonly runFiles: BotRunFiles;
  constructor(db: ControlDatabase, runFiles: BotRunFiles) { this.db = db; this.runFiles = runFiles; }
  save(run: string, files: readonly TaskFile[], projectId?: string) {
    this.runFiles.save(run, "output", files, projectId);
  }
  read(bot: string, caller: string, run: string, index: number): TaskFile | undefined {
    const row = this.db.sql.prepare(`SELECT ${fileColumns} FROM bot_runs r ${outputGroup} ${fileSlots}
      WHERE r.bot_id=? AND r.caller_id=? AND r.id=? AND r.hidden=0 AND r.status='completed'
        AND r.outputs_expire_at>? AND ${position}=CAST(? AS INTEGER)`)
      .get(bot, caller, run, Date.now(), index);
    return this.file(row);
  }
  /** Lazily scoped to older, completed runs in this caller's conversation. Never stages an entire history. */
  forConversation(scope: GeneratedFileScope): GeneratedFiles {
    const eligible = `r.bot_id=? AND r.caller_id=? AND r.conversation_id=? AND r.hidden=0 AND r.outputs_pending=1
      AND r.status='completed' AND r.rowid<(SELECT rowid FROM bot_runs WHERE id=?) AND r.outputs_expire_at>?`;
    const key = [scope.bot_id, scope.caller_id, scope.conversation_id, scope.id] as const;
    return {
      list: () => this.db.sql.prepare(`WITH recent AS (
        SELECT id,rowid FROM bot_runs r WHERE ${eligible} ORDER BY rowid DESC LIMIT 32
      )
      SELECT r.id || ':' || ${position} AS id,${name} AS name,${size} AS size
        FROM recent JOIN bot_runs r ON r.id=recent.id ${outputGroup} ${fileSlots}
        ORDER BY recent.rowid DESC,${position} LIMIT 32`).all(...key, Date.now())
        .map(({ id, name, size }) => ({ id: String(id), name: String(name), size: Number(size) })),
      read: (id, remainingBytes) => {
        const match = /^([a-f0-9-]{36}):(\d{1,2})$/i.exec(id);
        if (!match) return;
        return this.file(this.db.sql.prepare(`SELECT ${fileColumns} FROM bot_runs r ${outputGroup} ${fileSlots}
          WHERE ${eligible} AND r.id=? AND ${position}=CAST(? AS INTEGER) AND ${size}<=?`)
          .get(...key, Date.now(), match[1]!, Number(match[2]), remainingBytes));
      },
    };
  }
  private file(row: Record<string, unknown> | undefined): TaskFile | undefined {
    if (!row) return;
    try {
      return { name: String(row.name), content: this.db.botFiles.read(String(row.storage_key), String(row.position), Number(row.size)) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  discard(run: string) {
    this.runFiles.discard(run, "output");
    this.db.sql.prepare("UPDATE bot_runs SET outputs_pending=0 WHERE id=? AND outputs_pending=1").run(run);
  }
}
