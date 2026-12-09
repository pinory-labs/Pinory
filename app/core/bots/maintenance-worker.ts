import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import type { BotMaintenanceJob, BotMaintenanceResult } from "./maintenance.ts";
import { collectRetiredBotRecords } from "./retired-records.ts";
import { BotDiskFiles, botFilesRoot } from "./disk-files.ts";

const { databaseFile, recordCutoff, recoverFiles } = workerData as BotMaintenanceJob;
const db = new DatabaseSync(databaseFile);
const files = new BotDiskFiles(botFilesRoot(databaseFile));
try {
  const now = Date.now();
  db.exec("PRAGMA busy_timeout=100; PRAGMA foreign_keys=ON");
  const candidates = db.prepare(`SELECT id FROM bot_runs WHERE outputs_pending=1 AND outputs_expire_at<=?
    ORDER BY outputs_expire_at,id LIMIT 4`).all(now);
  const markReleased = db.prepare("UPDATE bot_runs SET outputs_pending=0 WHERE id=? AND outputs_pending=1 AND outputs_expire_at<=?");
  const remove = db.prepare("DELETE FROM bot_run_file_groups WHERE run_id=? AND direction='output'");
  for (const { id } of candidates) {
    // Recheck the deadline while holding the write lock. Release each run separately.
    db.exec("BEGIN IMMEDIATE");
    try {
      if (markReleased.run(id, now).changes) remove.run(id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  db.prepare(`DELETE FROM bot_retained_groups WHERE rowid IN (
    SELECT rowid FROM bot_retained_groups WHERE kind='history' AND expires_at<=? ORDER BY expires_at,id LIMIT 4)`).run(now);
  const idleWorkspace = `NOT EXISTS(SELECT 1 FROM bot_runs r WHERE r.status='running' AND r.lease_until>?
    AND (r.bot_id,r.caller_id,r.conversation_id)=(w.bot_id,w.caller_id,w.conversation_id))`;
  // Drain a small batch, including both trees when they are due. Each delete
  // has its own short write lock and rechecks that a run has not claimed it.
  const expiredTrees = db.prepare(`SELECT w.rowid FROM bot_retained_groups w
    WHERE w.kind='workspace' AND w.expires_at<=? AND ${idleWorkspace} ORDER BY w.expires_at LIMIT 4`).all(now, now);
  const removeTree = db.prepare(`DELETE FROM bot_retained_groups AS w
    WHERE w.rowid=? AND w.kind='workspace' AND w.expires_at<=? AND ${idleWorkspace}`);
  for (const { rowid } of expiredTrees) removeTree.run(rowid, now, Date.now());
  const recordsPending = recordCutoff !== undefined && collectRetiredBotRecords(db, recordCutoff);
  if (recoverFiles) files.recover(db);
  const garbage = db.prepare(`SELECT g.storage_key FROM bot_file_garbage g
    WHERE NOT EXISTS(SELECT 1 FROM bot_run_file_groups WHERE storage_key=g.storage_key)
      AND NOT EXISTS(SELECT 1 FROM bot_retained_groups WHERE storage_key=g.storage_key)
      AND NOT EXISTS(SELECT 1 FROM bot_reference_files WHERE storage_key=g.storage_key)
      AND NOT EXISTS(SELECT 1 FROM bot_workspace_exports e WHERE e.storage_key=g.storage_key AND e.expires_at>?) LIMIT 16`).all(now);
  const forget = db.prepare("DELETE FROM bot_file_garbage WHERE storage_key=?");
  for (const { storage_key } of garbage) {
    await files.remove(String(storage_key));
    forget.run(storage_key);
  }
  const nextOutput = db.prepare(`SELECT outputs_expire_at FROM bot_runs WHERE outputs_pending=1 AND outputs_expire_at IS NOT NULL
    ORDER BY outputs_expire_at,id LIMIT 1`).get()?.outputs_expire_at;
  const nextInput = db.prepare("SELECT expires_at FROM bot_retained_groups WHERE kind='history' ORDER BY expires_at,id LIMIT 1").get()?.expires_at;
  const nextWork = db.prepare(`SELECT w.expires_at FROM bot_retained_groups w
    WHERE w.kind='workspace' AND (w.expires_at>? OR ${idleWorkspace}) ORDER BY w.expires_at LIMIT 1`).get(now, now)?.expires_at;
  const nextLease = db.prepare(`SELECT min(r.lease_until) AS lease_until FROM bot_runs r
    JOIN bot_retained_groups w USING (bot_id,caller_id,conversation_id)
    WHERE w.kind='workspace' AND r.status='running' AND r.lease_until>? AND w.expires_at<=?`)
    .get(now, now)?.lease_until;
  const nextExport = db.prepare(`SELECT min(e.expires_at) AS expires_at FROM bot_workspace_exports e
    JOIN bot_file_garbage g USING(storage_key) WHERE e.expires_at>?`).get(now)?.expires_at;
  const next = Math.min(garbage.length === 16 ? now : Infinity, Number(nextOutput ?? Infinity), Number(nextInput ?? Infinity),
    Number(nextWork ?? Infinity), Number(nextLease ?? Infinity), Number(nextExport ?? Infinity));
  const result: BotMaintenanceResult = { nextExpiry: Number.isFinite(next) ? next : null, recordsPending };
  parentPort!.postMessage(result);
} finally { db.close(); }
