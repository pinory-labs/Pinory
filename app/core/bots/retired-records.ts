import type { DatabaseSync } from "node:sqlite";
import { collectUnusedBotReferences } from "./references.ts";

/** Remove one bounded batch of metadata after the file worker has reclaimed expired bytes. */
export function collectRetiredBotRecords(sql: DatabaseSync, cutoff: number): boolean {
  sql.exec("BEGIN IMMEDIATE");
  try {
    const candidates = sql.prepare(`SELECT r.rowid FROM bot_runs r WHERE r.status IN ('completed','failed','cancelled')
      AND r.usage_pending=0 AND r.outputs_pending=0 AND r.updated_at<?
      AND NOT EXISTS(SELECT 1 FROM bot_retained_groups a WHERE a.run_id=r.id)
      ORDER BY r.updated_at LIMIT 64`).all(cutoff).map(row => Number(row.rowid));
    if (candidates.length) {
      const batch = JSON.stringify(candidates);
      sql.prepare(`INSERT INTO bot_turn_archive
        SELECT id,bot_id,caller_id,conversation_id,rowid,request_id,request_hash,maximum_units,
          status,result,error_code,message_text,message_attachments,created_at,updated_at,outputs_expire_at,due_at,
          charged_units,usage_grant,context_through FROM bot_runs
        WHERE rowid IN (SELECT value FROM json_each(?)) AND hidden=0 AND conversation_id IS NOT NULL`).run(batch);
      sql.prepare("DELETE FROM bot_runs WHERE rowid IN (SELECT value FROM json_each(?))").run(batch);
    }
    const deleted = sql.prepare(`DELETE FROM bot_deleted_conversations WHERE rowid IN (
      SELECT rowid FROM bot_deleted_conversations WHERE deleted_at<? ORDER BY deleted_at LIMIT 64)`).run(cutoff);
    const versions = sql.prepare(`DELETE FROM bot_versions WHERE rowid IN (
      SELECT v.rowid FROM bot_versions v
      WHERE (v.nominated=0 OR v.superseded_at IS NOT NULL)
        AND (v.nominated=0 OR v.superseded_at<?)
        AND NOT EXISTS(SELECT 1 FROM bot_runs r WHERE r.bot_id=v.bot_id AND r.digest=v.digest)
        AND NOT EXISTS(SELECT 1 FROM bots b WHERE b.id=v.bot_id AND b.live_digest=v.digest)
      LIMIT 16) RETURNING bot_id`).all(cutoff);
    for (const bot of new Set(versions.map(row => String(row.bot_id)))) {
      collectUnusedBotReferences(sql, bot);
    }
    sql.exec("COMMIT");
    return candidates.length === 64 || Number(deleted.changes) === 64 || versions.length === 16;
  } catch (error) {
    sql.exec("ROLLBACK");
    throw error;
  }
}
