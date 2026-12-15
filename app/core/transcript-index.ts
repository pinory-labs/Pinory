import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { SessionEntry, SessionHeader } from "@earendil-works/pi-coding-agent";
import { projectAgentState } from "./agent-state.ts";
import { sessionLocation } from "./session-location.ts";

export const transcriptThreshold = 256 * 1024;
export type EntryPointer = {
  id: string; parentId: string | null; start: number; length: number;
  tag: string; visible: boolean; reads?: string[];
};
type Revision = { id: number; bytes: number; revision: string; boundary: string };
type Classify = (entry: SessionEntry) => Pick<EntryPointer, "tag" | "visible" | "reads">;
type Transcript = {
  header: SessionHeader; entries: EntryPointer[];
  read: (pointers: EntryPointer[]) => SessionEntry[];
};

function existingState(project: string) {
  return existsSync(join(project, ".pi", "pinory", "agent-state.sqlite")) ? projectAgentState(project) : undefined;
}

export function forgetTranscript(file: string) {
  const owner = sessionLocation(file);
  if (owner) existingState(owner.projectDir)?.prepare("DELETE FROM transcript_files WHERE agent=? AND file=?")
    .run(owner.agentId, basename(file));
}

/** Reconcile against the directory listing already collected for this Agent, including an empty directory. */
export function reconcileTranscripts(project: string, agent: string, files: { filePath: string; stats: { size: number } }[]) {
  const db = existingState(project);
  if (!db) return;
  const indexed = db.prepare("SELECT id,file FROM transcript_files WHERE agent=?").all(agent);
  if (!indexed.length) return;
  const live = new Set(files.filter(f => f.stats.size >= transcriptThreshold).map(f => basename(f.filePath)));
  const stale = indexed.filter(row => !live.has(String(row.file)));
  if (!stale.length) return;
  const remove = db.prepare("DELETE FROM transcript_files WHERE id=? AND agent=? AND file=?");
  transaction(db, () => { for (const row of stale) remove.run(row.id, agent, row.file); });
}

function transaction(db: DatabaseSync, work: () => void) {
  db.exec("SAVEPOINT transcript_update");
  try { work(); db.exec("RELEASE transcript_update"); }
  catch (error) { db.exec("ROLLBACK TO transcript_update; RELEASE transcript_update"); throw error; }
}

function bytesAt(fd: number, position: number, size: number) {
  const data = Buffer.allocUnsafe(size);
  let used = 0;
  while (used < size) {
    const n = readSync(fd, data, used, size - used, position + used);
    if (!n) throw new Error("Transcript changed during read");
    used += n;
  }
  return data;
}

function boundary(fd: number, end: number) {
  const n = Math.min(end, 4096);
  return createHash("sha256").update(bytesAt(fd, 0, n)).update(bytesAt(fd, end - n, n)).digest("hex");
}

// Byte offsets, not JS character offsets. Keep at most one unfinished line across chunks.
function scan(fd: number, start: number, end: number, classify: Classify): EntryPointer[] {
  const records: EntryPointer[] = [];
  let pending: Buffer[] = [], line = start;
  for (let pos = start; pos < end;) {
    const block = bytesAt(fd, pos, Math.min(end - pos, 256 * 1024));
    let from = 0, to: number;
    while ((to = block.indexOf(10, from)) !== -1) {
      const part = block.subarray(from, to);
      const raw = pending.length ? Buffer.concat([...pending, part]) : part;
      pending = [];
      const text = raw.toString("utf8").trim();
      if (text) {
        const entry = JSON.parse(text);
        if (typeof entry.id !== "string" || !entry.id || typeof entry.type !== "string") throw new Error("Invalid transcript entry");
        if (!line) {
          if (entry.type !== "session" || entry.version !== 3) throw new Error("Session requires Pi migration");
          records.push({ id: entry.id, parentId: null, start: 0, length: raw.length, tag: "header", visible: false });
        } else {
          if (entry.type === "session" || (entry.parentId !== null && typeof entry.parentId !== "string")) throw new Error("Invalid transcript path");
          records.push({ id: entry.id, parentId: entry.parentId, start: line, length: raw.length, ...classify(entry) });
        }
      }
      from = to + 1;
      line = pos + from;
    }
    if (from < block.length) pending.push(block.subarray(from));
    pos += block.length;
  }
  if (pending.length) throw new Error("Unfinished transcript line");
  return records;
}

function readEntries(fd: number, size: number, pointers: EntryPointer[]) {
  const entries = new Map<number, SessionEntry>();
  const ordered = [...new Set(pointers)].sort((a, b) => a.start - b.start);
  for (let i = 0; i < ordered.length;) {
    const start = ordered[i]!.start;
    let end = start, last = i;
    while (last < ordered.length && ordered[last]!.start - end <= 4096 && end - start < 512 * 1024) {
      const row = ordered[last++]!;
      if (row.start < end || row.length <= 0 || row.start + row.length > size) throw new Error("Invalid transcript offset");
      end = row.start + row.length;
    }
    const data = bytesAt(fd, start, end - start);
    for (; i < last; i++) {
      const row = ordered[i]!, offset = row.start - start;
      const entry = JSON.parse(data.toString("utf8", offset, offset + row.length));
      if (entry.id !== row.id || (entry.parentId ?? null) !== row.parentId) throw new Error("Stale transcript offset");
      entries.set(row.start, entry);
    }
  }
  return pointers.map(row => entries.get(row.start)!);
}

function stamp(stat: ReturnType<typeof fstatSync>) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

/** Derived data only. Neither the transcript nor the database connection crosses an await. */
export function withTranscript<T>(file: string, classify: Classify, project: (source: Transcript) => T): T | undefined {
  const owner = sessionLocation(file);
  if (!owner) return;
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd);
    if (stat.size < transcriptThreshold) return;
    const db = projectAgentState(owner.projectDir);
    const name = basename(file), agent = owner.agentId, revision = stamp(stat);
    const old = db.prepare("SELECT * FROM transcript_files WHERE agent=? AND file=?").get(agent, name) as Revision | undefined;
    const unchanged = old?.revision === revision;
    const append = old && old.bytes < stat.size && old.revision.startsWith(`${stat.dev}:${stat.ino}:${stat.birthtimeMs}:`)
      && old.boundary === boundary(fd, old.bytes);
    const keep = old && (unchanged || append) ? old : undefined;
    const records: EntryPointer[] = [];
    if (keep) {
      for (const block of db.prepare("SELECT records FROM transcript_blocks WHERE file_id=? ORDER BY position").iterate(keep.id)) {
        for (const row of JSON.parse(String(block.records))) records.push(row);
      }
    }
    const start = keep?.bytes ?? 0;
    const added = scan(fd, start, stat.size, classify);
    for (const row of added) records.push(row);
    const headerRow = records.shift();
    if (headerRow?.tag !== "header" || !records.length) throw new Error("Incomplete transcript index");
    const read = (pointers: EntryPointer[]) => readEntries(fd, stat.size, pointers);
    const header = read([headerRow])[0] as unknown as SessionHeader;
    const result = project({ header, entries: records, read });
    if (stamp(statSync(file)) !== revision) return;
    if (!unchanged) {
      const edge = boundary(fd, stat.size);
      transaction(db, () => {
        if (old && !keep) db.prepare("DELETE FROM transcript_files WHERE id=?").run(old.id);
        const id = db.prepare(`INSERT INTO transcript_files(agent,file,revision,bytes,boundary) VALUES(?,?,?,?,?)
          ON CONFLICT(agent,file) DO UPDATE SET revision=excluded.revision, bytes=excluded.bytes, boundary=excluded.boundary RETURNING id`)
          .get(agent, name, revision, stat.size, edge)!.id;
        const insert = db.prepare("INSERT INTO transcript_blocks VALUES(?,?,?)");
        for (let i = 0; i < added.length; i += 128) {
          insert.run(id, added[i]!.start, JSON.stringify(added.slice(i, i + 128)));
        }
      });
    }
    return result;
  } catch {
    // Damaged or obsolete indexes are disposable. Let Pi recover invalid JSONL or legacy formats.
    try { forgetTranscript(file); } catch { /* The state store may be read-only. */ }
    return;
  } finally { closeSync(fd); }
}
