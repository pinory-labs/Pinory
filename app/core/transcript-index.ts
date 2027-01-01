import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import type { SessionEntry, SessionHeader } from "@earendil-works/pi-coding-agent";
import { projectAgentState } from "./agent-state.ts";
import { sessionLocation } from "./session-location.ts";
import { projectSessionDir } from "./paths.ts";
import { largeRuntimeHistoryBytes, TranscriptLines } from "./transcript-lines.ts";

export const transcriptThreshold = 256 * 1024;
const maxRecordBytes = 32 * 1024 * 1024;
const maxReadBytes = 48 * 1024 * 1024;
export type TranscriptFailure = "changed" | "repair" | "legacy" | "invalid" | "limit" | "unavailable";
export class TranscriptIndexError extends Error {
  readonly reason: TranscriptFailure;
  constructor(reason: TranscriptFailure) { super(`Session history index: ${reason}`); this.reason = reason; }
}

const activity = { scannedBytes: 0, readBytes: 0, builds: 0, hits: 0 };
export const transcriptIndexStats = () => ({ ...activity });
export type EntryPointer = {
  id: string; parentId: string | null; start: number; length: number;
  tag: string; visible: boolean; reads?: string[];
};
type Revision = { id: number; bytes: number; revision: string; boundary: string };
type Classify = (entry: SessionEntry) => Pick<EntryPointer, "tag" | "visible" | "reads">;
type IndexedPointer = Omit<EntryPointer, "visible" | "reads"> & { segment: number; seq: number; visible: 0 | 1 };
type BytePointer = Pick<EntryPointer, "id" | "parentId" | "start" | "length">;
type Transcript = {
  header: SessionHeader;
  branch(leaf: string | null | undefined): TranscriptBranch | undefined;
  sessionInfo(): IndexedPointer | undefined;
  entries(): Iterable<IndexedPointer>;
  leafId(): string | null;
  read: (pointers: readonly BytePointer[]) => SessionEntry[];
};

const columns = "entry_id AS id,parent_id AS parentId,position AS start,length,tag,visible,segment,seq";

function pointers(query: StatementSync, ...params: SQLInputValue[]) {
  return query.iterate(...params) as unknown as Iterable<IndexedPointer>;
}

class TranscriptIndex {
  readonly db: DatabaseSync;
  readonly id: number;

  constructor(db: DatabaseSync, id: number) { this.db = db; this.id = id; }

  at(position: number) {
    return this.db.prepare(`SELECT ${columns} FROM transcript_entries WHERE file_id=? AND position=?`)
      .get(this.id, position) as IndexedPointer | undefined;
  }

  byId(id: string) {
    return this.db.prepare(`SELECT ${columns} FROM transcript_entries WHERE file_id=? AND entry_id=?`)
      .get(this.id, id) as IndexedPointer | undefined;
  }

  last() {
    return this.db.prepare(`SELECT ${columns} FROM transcript_entries WHERE file_id=? ORDER BY position DESC LIMIT 1`)
      .get(this.id) as IndexedPointer | undefined;
  }

  sessionInfo() {
    return this.db.prepare(`SELECT ${columns} FROM transcript_entries WHERE file_id=? AND tag='session_info' ORDER BY position DESC LIMIT 1`)
      .get(this.id) as IndexedPointer | undefined;
  }

  branch(requested: string | null | undefined) {
    if (requested === null) return;
    const leaf = requested ? this.byId(requested) : this.last();
    if (leaf?.start) return new TranscriptBranch(this, leaf);
  }

  append(rows: Iterable<EntryPointer>) {
    const add = this.db.prepare("INSERT INTO transcript_entries VALUES (?,?,?,?,?,?,?,?,?)");
    const media = this.db.prepare("INSERT OR IGNORE INTO transcript_media_calls VALUES (?,?,?)");
    const parentById = this.db.prepare(`SELECT ${columns} FROM transcript_entries WHERE file_id=? AND entry_id=?`);
    let previous = this.last();
    for (const row of rows) {
      const parent = row.parentId === null ? undefined : previous?.id === row.parentId ? previous
        : parentById.get(this.id, row.parentId) as IndexedPointer | undefined;
      if (row.parentId !== null && !parent?.start) throw new TranscriptIndexError("invalid");
      const segment = parent && parent === previous ? parent.segment : row.start;
      const visible = row.visible ? 1 : 0;
      const seq = (parent?.seq ?? 0) + visible;
      add.run(this.id, row.start, row.length, row.id, row.parentId, row.tag, visible, segment, seq);
      for (const call of row.reads ?? []) media.run(this.id, row.start, call);
      previous = { ...row, visible, segment, seq };
    }
  }
}

/** Appended runs share their prefixes at forks. Ranges are newest first. */
class TranscriptBranch {
  readonly leafId: string;
  readonly total: number;
  private readonly index: TranscriptIndex;
  private readonly ranges = new Map<number, { upper: IndexedPointer; before: number }>();

  constructor(index: TranscriptIndex, leaf: IndexedPointer) {
    this.index = index;
    this.leafId = leaf.id;
    this.total = leaf.seq;
    for (let upper: IndexedPointer | undefined = leaf; upper;) {
      const base = index.at(upper.segment);
      if (!base?.start) throw new TranscriptIndexError("repair");
      this.ranges.set(upper.segment, { upper, before: base.seq - base.visible });
      if (base.parentId === null) break;
      const parent = index.byId(base.parentId);
      if (!parent?.start || parent.start >= base.start) throw new TranscriptIndexError("repair");
      upper = parent;
    }
  }

  page(start: number, end: number) {
    if (start >= end) return [];
    const { db, id } = this.index;
    const list = db.prepare(`SELECT ${columns} FROM transcript_entries
      WHERE file_id=? AND segment=? AND visible=1 AND seq>? AND seq<=? ORDER BY seq DESC`);
    const result: IndexedPointer[] = [];
    for (const { upper, before } of this.ranges.values()) {
      if (upper.seq <= start) break;
      if (before >= end) continue;
      for (const row of pointers(list, id, upper.segment, start, Math.min(upper.seq, end))) result.push(row);
    }
    return result.reverse();
  }

  first(tag: string) { return this.edge(tag, "ASC"); }
  last(tag: string) { return this.edge(tag, "DESC"); }

  entry(id: string) {
    const row = this.index.byId(id);
    if (row && this.contains(row)) return row;
  }

  private contains(row: IndexedPointer) {
    return row.start <= (this.ranges.get(row.segment)?.upper.start ?? -1);
  }

  private edge(tag: string, order: "ASC" | "DESC") {
    const { db, id } = this.index;
    const select = db.prepare(`SELECT ${columns} FROM transcript_entries
      WHERE file_id=? AND segment=? AND tag=? AND position<=? ORDER BY position ${order} LIMIT 1`);
    const ranges = order === "ASC" ? [...this.ranges.values()].reverse() : this.ranges.values();
    for (const { upper } of ranges) {
      const row = select.get(id, upper.segment, tag, upper.start) as IndexedPointer | undefined;
      if (row) return row;
    }
  }

  records(tag: string, after = 0) {
    const { db, id } = this.index;
    const select = db.prepare(`SELECT ${columns} FROM transcript_entries
      WHERE file_id=? AND segment=? AND tag=? AND position>? AND position<=?`);
    const result: IndexedPointer[] = [];
    for (const { upper } of this.ranges.values()) {
      if (upper.start <= after) break;
      for (const row of pointers(select, id, upper.segment, tag, after, upper.start)) result.push(row);
    }
    return result;
  }

  mediaCalls(ids: ReadonlySet<string>) {
    if (!ids.size) return [];
    const { db, id } = this.index;
    const select = db.prepare(`SELECT ${columns} FROM transcript_entries
      WHERE file_id=?1 AND position IN (SELECT position FROM transcript_media_calls WHERE file_id=?1 AND call_id=?2)`);
    const result: IndexedPointer[] = [];
    for (const call of ids) for (const row of pointers(select, id, call)) {
      if (this.contains(row)) result.push(row);
    }
    return result;
  }
}

function existingState(project: string) {
  return existsSync(join(project, ".pi", "pinory", "agent-state.sqlite")) ? projectAgentState(project) : undefined;
}

export function forgetTranscript(file: string) {
  const owner = sessionLocation(file);
  const db = owner && existingState(owner.projectDir);
  if (db) transcriptTransaction(db, () => {
    db.prepare("DELETE FROM transcript_files WHERE agent=? AND file=?").run(owner.agentId, basename(file));
    db.prepare("DELETE FROM transcript_runtime WHERE agent=? AND file=?").run(owner.agentId, basename(file));
  });
}

/** Reconcile against the directory listing already collected for this Agent, including an empty directory. */
export function reconcileTranscripts(project: string, agent: string, files: { filePath: string; stats: { size: number } }[]) {
  const db = existingState(project);
  if (!db) return;
  const indexed = db.prepare(`SELECT file, 0 AS runtime FROM transcript_files WHERE agent=?1
    UNION ALL SELECT file, 1 AS runtime FROM transcript_runtime WHERE agent=?1`).all(agent);
  if (!indexed.length) return;
  const live = new Map(files.filter(f => f.stats.size >= transcriptThreshold).map(f => [basename(f.filePath), f.stats.size]));
  const directory = projectSessionDir(project, agent);
  const stale = indexed.filter(row => {
    const file = String(row.file), minimum = row.runtime ? largeRuntimeHistoryBytes : transcriptThreshold;
    if ((live.get(file) ?? 0) >= minimum || basename(file) !== file) return false;
    try {
      const latest = statSync(join(directory, file), { throwIfNoEntry: false });
      return !latest || latest.size < minimum;
    } catch { return false; }
  });
  if (!stale.length) return;
  const remove = db.prepare("DELETE FROM transcript_files WHERE agent=? AND file=?");
  const removeRuntime = db.prepare("DELETE FROM transcript_runtime WHERE agent=? AND file=?");
  transcriptTransaction(db, () => { for (const row of stale) (row.runtime ? removeRuntime : remove).run(agent, row.file); });
}

export function transcriptTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("SAVEPOINT transcript_update");
  try { const result = work(); db.exec("RELEASE transcript_update"); return result; }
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
  const lines = new TranscriptLines(start, (raw, line) => {
    let entry: SessionEntry | SessionHeader;
    try { entry = JSON.parse(raw.toString("utf8")); }
    catch {
      if (line === 0) throw new TranscriptIndexError("invalid");
      return; // Pi ignores blank and malformed message lines.
    }
    if (!entry || typeof entry.id !== "string" || !entry.id || typeof entry.type !== "string") throw new TranscriptIndexError("invalid");
    if (!line) {
      if (entry.type !== "session") throw new TranscriptIndexError("invalid");
      if (entry.version !== 3) throw new TranscriptIndexError("legacy");
      records.push({ id: entry.id, parentId: null, start: 0, length: raw.length, tag: "header", visible: false });
    } else {
      if (entry.type === "session" || (entry.parentId !== null && typeof entry.parentId !== "string")) throw new TranscriptIndexError("invalid");
      records.push({ id: entry.id, parentId: entry.parentId, start: line, length: raw.length, ...classify(entry) });
    }
  }, length => { if (length > maxRecordBytes) throw new TranscriptIndexError("limit"); });
  for (let pos = start; pos < end;) {
    const block = bytesAt(fd, pos, Math.min(end - pos, 256 * 1024));
    activity.scannedBytes += block.length;
    lines.push(block);
    pos += block.length;
  }
  lines.acceptPartialLine();
  return records;
}

function readEntries(fd: number, size: number, pointers: readonly BytePointer[]) {
  const entries = new Map<number, SessionEntry>();
  const ordered = [...new Map(pointers.map(row => [row.start, row])).values()].sort((a, b) => a.start - b.start);
  for (let i = 0; i < ordered.length;) {
    const start = ordered[i]!.start;
    let end = start, last = i;
    while (last < ordered.length && ordered[last]!.start - end <= 4096 && end - start < 512 * 1024) {
      const row = ordered[last++]!;
      if (row.start < end || row.length <= 0 || row.start + row.length > size) throw new TranscriptIndexError("repair");
      if (row.length > maxRecordBytes) throw new TranscriptIndexError("limit");
      end = row.start + row.length;
    }
    const data = bytesAt(fd, start, end - start);
    activity.readBytes += data.length;
    for (; i < last; i++) {
      const row = ordered[i]!, offset = row.start - start;
      let entry;
      try { entry = JSON.parse(data.toString("utf8", offset, offset + row.length)); }
      catch { throw new TranscriptIndexError("repair"); }
      if (entry?.id !== row.id || (entry.parentId ?? null) !== row.parentId) throw new TranscriptIndexError("repair");
      entries.set(row.start, entry);
    }
  }
  return pointers.map(row => entries.get(row.start)!);
}

type FileStat = ReturnType<typeof fstatSync>;

function identity(stat: FileStat) { return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:`; }
function stamp(stat: FileStat) { return `${identity(stat)}${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`; }

function isAppend(fd: number, current: FileStat, previous: Pick<Revision, "revision" | "bytes" | "boundary">) {
  return current.size > previous.bytes && previous.revision.startsWith(identity(current))
    && previous.bytes > 0 && bytesAt(fd, previous.bytes - 1, 1)[0] === 10
    && previous.boundary === boundary(fd, previous.bytes);
}

/** Derived data only. Neither the transcript nor the database connection crosses an await. */
export function withTranscript<T>(file: string, classify: Classify, project: (source: Transcript) => T): T | undefined {
  const owner = sessionLocation(file);
  if (!owner) return;
  let fd: number | undefined;
  let invalidSnapshot: { db: DatabaseSync; revision: Revision } | undefined;
  try {
    const source = fd = openSync(file, "r");
    const stat = fstatSync(source);
    if (stat.size < transcriptThreshold) return;
    const db = projectAgentState(owner.projectDir);
    const name = basename(file), agent = owner.agentId, revision = stamp(stat);
    const revisionForFile = db.prepare("SELECT * FROM transcript_files WHERE agent=? AND file=?");
    const read = (pointers: readonly BytePointer[]) => {
      if (pointers.reduce((total, row) => total + row.length, 0) > maxReadBytes) throw new TranscriptIndexError("limit");
      return readEntries(source, stat.size, pointers);
    };
    const view = (index: TranscriptIndex) => {
      const headerRow = index.at(0);
      if (headerRow?.tag !== "header") throw new TranscriptIndexError("repair");
      const header = read([headerRow])[0] as unknown as SessionHeader;
      return project({ header, branch: leaf => index.branch(leaf), sessionInfo: () => index.sessionInfo(),
        entries: () => pointers(db.prepare(`SELECT ${columns} FROM transcript_entries WHERE file_id=? AND position>0 ORDER BY position`), index.id),
        leafId: () => { const last = index.last(); return last?.start ? last.id : null; }, read });
    };
    const observeFile = () => statSync(file, { throwIfNoEntry: false });
    const snapshot = transcriptTransaction(db, () => {
      const old = revisionForFile.get(agent, name) as Revision | undefined;
      const indexed = Boolean(old && new TranscriptIndex(db, old.id).at(0)?.tag === "header");
      const legacy = Boolean(old && !indexed && db.prepare("SELECT 1 FROM transcript_blocks WHERE file_id=? LIMIT 1").get(old.id));
      if (!old || old.revision !== revision || !indexed) return { ready: false as const, old, indexed, legacy };
      invalidSnapshot = { db, revision: old };
      return { ready: true as const, old, page: view(new TranscriptIndex(db, old.id)) };
    });
    if (snapshot.ready) {
      const current = observeFile();
      if (current && (stamp(current) === revision || isAppend(source, current, snapshot.old))) { activity.hits++; return snapshot.page; }
      throw new TranscriptIndexError("changed");
    }

    const { old, indexed, legacy } = snapshot;
    const keep = old && (indexed || legacy) && (old.revision === revision || isAppend(source, stat, old)) ? old : undefined;
    const migrate = Boolean(keep && legacy);
    const start = keep?.bytes ?? 0;
    activity.builds++;
    const added = start === stat.size ? [] : scan(source, start, stat.size, classify);

    // Scan outside the write lock, then publish offsets and their revision together.
    const edge = boundary(source, stat.size);
    const observed = { revision, bytes: stat.size, boundary: edge };
    db.exec("BEGIN IMMEDIATE");
    try {
      const current = revisionForFile.get(agent, name) as Revision | undefined;
      const before = observeFile();
      if (current?.revision !== old?.revision || !before || identity(before) !== identity(stat) || before.size < stat.size) {
        throw new TranscriptIndexError("changed");
      }
      if (old && !keep) db.prepare("DELETE FROM transcript_files WHERE id=?").run(old.id);
      const id = Number(db.prepare(`INSERT INTO transcript_files(agent,file,revision,bytes,boundary) VALUES(?,?,?,?,?)
        ON CONFLICT(agent,file) DO UPDATE SET revision=excluded.revision, bytes=excluded.bytes, boundary=excluded.boundary RETURNING id`)
        .get(agent, name, revision, stat.size, edge)!.id);
      const index = new TranscriptIndex(db, id);
      if (migrate) {
        // Old indexes already contain every byte offset. Upgrade without scanning the transcript.
        const blocks = db.prepare("SELECT records FROM transcript_blocks WHERE file_id=? ORDER BY position");
        index.append((function* () {
          for (const block of blocks.iterate(id)) yield* JSON.parse(String(block.records)) as EntryPointer[];
        })());
        db.prepare("DELETE FROM transcript_blocks WHERE file_id=?").run(id);
      }
      index.append(added);
      const result = view(index);
      // A concurrent append may still leave a usable page, but never publish stale offsets.
      const after = observeFile();
      const unchanged = after && stamp(after) === revision;
      const readable = unchanged || (after && isAppend(source, after, observed));
      if (!readable) throw new TranscriptIndexError("changed");
      db.exec(unchanged ? "COMMIT" : "ROLLBACK");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    if (!(error instanceof TranscriptIndexError)) throw new TranscriptIndexError("unavailable");
    if (error.reason !== "repair") throw error;
    // Only discard the failed derived snapshot, never the rest of the Agent database.
    if (invalidSnapshot) {
      try {
        invalidSnapshot.db.prepare("DELETE FROM transcript_files WHERE id=? AND revision=?")
          .run(invalidSnapshot.revision.id, invalidSnapshot.revision.revision);
      } catch { throw new TranscriptIndexError("unavailable"); }
    }
    throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
}
