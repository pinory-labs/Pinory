import type { DatabaseSync } from "node:sqlite";
import { storageCategories, type StorageBreakdown, type ProjectStorageReport } from "../../shared/project-storage-usage.ts";
import type { NativeProjectStorageUsage } from "./btrfs-project-storage.ts";

export const storageObservationSchema = `CREATE TABLE project_storage_observations (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  path_key TEXT NOT NULL, snapshot TEXT, attempted_at INTEGER NOT NULL, failed INTEGER NOT NULL
) STRICT;`;
const sixHours = 6 * 60 * 60_000, cooldown = 5 * 60_000;
// Observations are disposable. Recount on demand when the reporting contract changes.
const format = storageCategories.join(",");
type Subject = { id: string; pathKey: string };

// Only totals leave the host. Read the compact SQL projection, never walk projects for a heartbeat.
export function storageReportTotals(db: DatabaseSync) {
  const rows = db.prepare(`SELECT o.project_id AS id,
    json_extract(snapshot,'$.breakdown.measuredAt') AS measuredAt,
    (SELECT sum(value) FROM json_each(snapshot,'$.breakdown.bytes')) AS usedBytes
    FROM project_storage_observations o JOIN projects p ON p.id=o.project_id AND p.path_key=o.path_key
    WHERE json_extract(snapshot,'$.format')=? AND json_extract(snapshot,'$.breakdown.partial')=0`).all(format);
  return new Map(rows.map(r=>[String(r.id), { usedBytes:Number(r.usedBytes), measuredAt:Number(r.measuredAt) }]));
}

export class ProjectStorageReports {
  private tail: Promise<void> = Promise.resolve();
  private readonly pending = new Map<string, Promise<void>>();
  constructor(privateDb: DatabaseSync, measure: (subject: Subject) => Promise<StorageBreakdown>, now = Date.now) {
    this.db = privateDb; this.measure = measure; this.now = now;
  }
  private readonly db: DatabaseSync;
  private readonly measure: (subject: Subject) => Promise<StorageBreakdown>;
  private readonly now: () => number;

  invalidate({ id, pathKey }: Subject) {
    // An older scan may still be walking. It no longer owns the publication slot.
    this.pending.delete(JSON.stringify([id, pathKey]));
    this.db.prepare("DELETE FROM project_storage_observations WHERE project_id=? AND path_key=?").run(id, pathKey);
  }
  async read(subject: Subject, mode: "open" | "refresh" | "wait", native?: () => Promise<NativeProjectStorageUsage>): Promise<ProjectStorageReport> {
    const { id, pathKey } = subject;
    const key = JSON.stringify([id, pathKey]);
    const readRow = () => this.db.prepare("SELECT snapshot,attempted_at,failed FROM project_storage_observations WHERE project_id=? AND path_key=? AND (snapshot IS NULL OR json_extract(snapshot,'$.format')=?)")
      .get(id, pathKey, format);
    let row = readRow();
    let job = this.pending.get(key);
    const age = this.now() - Number(row?.attempted_at ?? 0);
    if (!job && mode !== "wait" && (!row || age >= (mode === "refresh" || row.failed ? cooldown : sixHours))) {
      const save = (result?: StorageBreakdown) => this.db.prepare(`INSERT INTO project_storage_observations
        SELECT id,path_key,?,?,? FROM projects WHERE id=? AND path_key=?
        ON CONFLICT(project_id) DO UPDATE SET path_key=excluded.path_key,attempted_at=excluded.attempted_at,
        failed=excluded.failed,snapshot=coalesce(excluded.snapshot,CASE WHEN path_key=excluded.path_key AND json_extract(snapshot,'$.format')=? THEN snapshot END)`)
        .run(result ? JSON.stringify({ format, breakdown: result }) : null, this.now(), result ? 0 : 1, id, pathKey, format);
      job = this.tail.then(async () => {
        if (this.pending.get(key) !== job) return;
        const result = await this.measure(subject);
        if (this.pending.get(key) === job) save(result);
      }).catch(() => {
        if (this.pending.get(key) === job) save();
      }).finally(() => { if (this.pending.get(key) === job) this.pending.delete(key); });
      this.tail = job.catch(() => {});
      this.pending.set(key, job);
    }
    if (mode === "wait" && job) await job;
    const quota = await native?.().catch(() => null);
    row = readRow();
    const breakdown: StorageBreakdown | undefined = row?.snapshot ? JSON.parse(String(row.snapshot)).breakdown : undefined;
    return {
      breakdown, usedBytes: quota ? Number(quota.usedBytes) : breakdown && Object.values(breakdown.bytes).reduce((a,b) => a+b, 0),
      ...(quota?.limitBytes !== undefined && { limitBytes: Number(quota.limitBytes) }),
      ...(quota === null && { nativeUnavailable: true }),
      updating: this.pending.has(key), failed: Boolean(row?.failed),
      refreshAfter: Number(row?.attempted_at ?? 0) + cooldown,
    };
  }
}
