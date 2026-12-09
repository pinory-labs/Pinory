import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { DatabaseSync } from "node:sqlite";
import { mebibyte } from "./host-policy.ts";
import type { BotStorageBudget } from "./storage-budget.ts";
import type { BotDiskFiles } from "./disk-files.ts";

export type BotAttachmentBlock = ImageContent | TextContent;
export type BotPromptTurn = { sequence: number; user: string; assistant: string; attachments: readonly BotAttachmentBlock[] };
export type BotPromptHistory = { through: number; turns: readonly BotPromptTurn[] };
export type BotPromptCheckpoint = { through: number; attachments: readonly BotAttachmentBlock[] };

// Internal replay bound rather than a user or administrator quota.
const conversationBytes = 8 * mebibyte;
const maxTranscriptBytes = 512 * 1024;
const maxTurns = 96;
type Scope = { id: string; bot_id: string; caller_id: string; conversation_id: string };

/** The executable context is smaller and shorter-lived than the visible conversation. */
export class BotContextStore {
  private readonly sql: DatabaseSync;
  private readonly disk: BotDiskFiles;
  constructor(sql: DatabaseSync, disk: BotDiskFiles) { this.sql = sql; this.disk = disk; }

  history(scope: Scope, now: number): BotPromptHistory {
    const key = [scope.bot_id, scope.caller_id, scope.conversation_id, scope.id] as const;
    const through = Number(this.sql.prepare(`SELECT context_through FROM bot_conversation_turns
      WHERE bot_id=? AND caller_id=? AND conversation_id=? AND status='completed'
        AND sequence<(SELECT rowid FROM bot_runs WHERE id=?) ORDER BY sequence DESC LIMIT 1`).get(...key)?.context_through ?? 0);
    const rows = this.sql.prepare(`SELECT r.sequence,r.message_text,r.message_attachments,r.result,a.storage_key,a.bytes
      FROM bot_conversation_turns r LEFT JOIN bot_retained_groups a ON a.kind='history' AND a.id=r.id AND a.expires_at>?
      WHERE r.bot_id=? AND r.caller_id=? AND r.conversation_id=? AND r.status='completed'
        AND r.sequence<(SELECT rowid FROM bot_runs WHERE id=?) AND r.sequence>? ORDER BY r.sequence DESC LIMIT ?`);
    const turns: BotPromptTurn[] = [];
    let remaining = maxTranscriptBytes, cut = through;
    for (const row of rows.iterate(now, ...key, through, maxTurns + 1)) {
      const user = String(row.message_text ?? ""), result = JSON.parse(String(row.result)) as { text?: string; files?: unknown[] };
      const assistant = result.text?.trim() ? result.text : result.files?.length ? "已生成文件。" : undefined;
      if (!assistant) continue;
      remaining -= Buffer.byteLength(user) + Buffer.byteLength(assistant);
      if (remaining < 0 || turns.length >= maxTurns) { cut = Number(row.sequence); break; }
      let blocks: BotAttachmentBlock[] | undefined;
      if (row.message_attachments && typeof row.storage_key === "string") {
        try { blocks = JSON.parse(this.disk.read(row.storage_key, "data", Number(row.bytes)).toString("utf8")); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      const attachments: BotAttachmentBlock[] = blocks ?? (row.message_attachments
        ? [{ type: "text", text: `历史附件 ${row.message_attachments} 的内容未保留。如需使用，请用户重新发送。` }] : []);
      turns.push({ sequence: Number(row.sequence), user, assistant, attachments });
    }
    return { through: cut, turns: turns.reverse() };
  }

  save(scope: Scope, checkpoint: BotPromptCheckpoint, now: number, budget: BotStorageBudget, projectId?: string): number | undefined {
    this.sql.prepare("UPDATE bot_runs SET context_through=? WHERE id=?").run(checkpoint.through, scope.id);
    // A compacted turn cannot re-enter model context. Let the background worker release its payload.
    const retired = checkpoint.through > 0 && this.sql.prepare(`UPDATE bot_retained_groups SET expires_at=?
      WHERE kind='history' AND expires_at>? AND id IN (SELECT id FROM bot_runs
      WHERE bot_id=? AND caller_id=? AND conversation_id=? AND rowid<=?)`).run(
        now, now, scope.bot_id, scope.caller_id, scope.conversation_id, checkpoint.through).changes;
    if (!checkpoint.attachments.length) return retired ? now : undefined;
    const blocks = Buffer.from(JSON.stringify(checkpoint.attachments));
    const scoped = this.sql.prepare(`SELECT coalesce(sum(bytes),0) AS bytes FROM bot_retained_groups
      WHERE kind='history' AND bot_id=? AND caller_id=? AND conversation_id=?`).get(scope.bot_id, scope.caller_id, scope.conversation_id)!;
    if (Number(scoped.bytes) + blocks.length > conversationBytes) return retired ? now : undefined;
    const expires = budget.historyExpiry(scope.bot_id, blocks.length, now);
    if (expires === undefined) return retired ? now : undefined;
    const storage = this.disk.write("history", [{ name: "data", content: blocks }], projectId);
    this.sql.prepare(`INSERT INTO bot_retained_groups(kind,id,bot_id,caller_id,conversation_id,run_id,expires_at,bytes,storage_key)
      VALUES('history',?,?,?,?,?,?,?,?)`).run(scope.id, scope.bot_id, scope.caller_id, scope.conversation_id, scope.id, expires, blocks.length, storage);
    return retired ? now : expires;
  }

  discard(run: string) { this.sql.prepare("DELETE FROM bot_retained_groups WHERE kind='history' AND id=?").run(run); }
}
