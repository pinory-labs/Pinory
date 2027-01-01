import { createHash, hash, type Hash } from "node:crypto";
import { closeSync, openSync, readSync, statSync, type BigIntStats } from "node:fs";
import { open, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { CURRENT_SESSION_VERSION, SessionManager, type FileEntry } from "@earendil-works/pi-coding-agent";
import { countArchivedUserTurnsPort } from "../../resources/extension-runtime/pi-session-state.ts";
import { sessionCacheCoverage } from "../shared/cache-usage.ts";
import { pathKey } from "./path-utils.ts";
import { RuntimeHistoryArchive } from "./pi-runtime-history-archive.ts";
import { RuntimeHistoryBlocks, RuntimeHistoryIndex, RuntimeHistorySnapshot, type RuntimeHistoryRecord, type RuntimePayloadPointer } from "./pi-runtime-history-index.ts";
import { largeRuntimeHistoryBytes, TranscriptLines } from "./transcript-lines.ts";

const payloadThreshold = 4 * 1024;
const oldPayloadThreshold = 512;
const recentInlineWindow = 8 * 1024 * 1024;
const maxAppendBytes = 64 * 1024 * 1024;
const counts = { opened: 0, scannedBytes: 0, deferred: 0, loaded: 0, loadedBytes: 0,
  indexHits: 0, indexBuilds: 0, indexAppends: 0, appendScannedBytes: 0, indexReadMs: 0, indexRestoreMs: 0,
  retired: 0, retiredBytes: 0, archiveMaterialized: 0 };
export const runtimeHistoryStats = () => ({ ...counts });

type Payload = NonNullable<RuntimeHistoryRecord["payload"]>;
type Projection = ReturnType<SessionManager["buildSessionProjection"]>;
const archives = new WeakMap<SessionManager, RuntimeHistoryArchive>();

function countArchivedUserTurns(this: SessionManager, leaf: string) {
  return this.hasArchivedHistory() ? archives.get(this)?.countUserTurns(leaf) : undefined;
}

export function runtimeSessionCacheCoverage(manager: SessionManager) {
  const archive = archives.get(manager);
  return archive && manager.hasArchivedHistory()
    ? sessionCacheCoverage(manager.liveEntries(), archive.cacheCoverage)
    : sessionCacheCoverage(manager.getEntries());
}

function payloadKeys(entry: FileEntry): readonly string[] {
  switch (entry.type) {
    case "message":
      return entry.message && typeof entry.message === "object"
        ? ["content", "details", "result", "command", "output", "summary", "errorMessage", "diagnostics"] : [];
    case "compaction":
      return ["summary", "details", "systemMessage"];
    case "branch_summary":
      return ["summary", "details"];
    case "context_edit":
      return ["replacement"];
    case "custom_message":
      return ["content", "details"];
    case "custom":
      return ["data"];
    default:
      return [];
  }
}

function payloadTarget(entry: FileEntry): object {
  return entry.type === "message" ? entry.message : entry;
}

function savedToolCallCount(entry: FileEntry): number | undefined {
  if (entry.type !== "message" || entry.message.role !== "assistant") return;
  const { content } = entry.message;
  if (!Array.isArray(content)) return 0;
  let count = 0;
  for (const block of content) {
    if (block == null) return; // Keep Pi's handling of malformed blocks.
    if (block.type === "toolCall") count++;
  }
  return count;
}

function digest(bytes: Buffer) { return hash("sha256", bytes, "hex"); }
function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}
function sameRevision(a: BigIntStats | undefined, b: BigIntStats | undefined) {
  return a === b || Boolean(a && b && sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs);
}
function revisionKey(s: BigIntStats) {
  return `${s.dev}:${s.ino}:${s.birthtimeNs}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
}
function snapshot(file: string): BigIntStats | undefined {
  try { return statSync(file, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

/** Pi chooses what to read. During a synchronous projection, share one
 * descriptor and amortize reads only when the requested records are adjacent. */
class RuntimePayloadReader {
  private readonly file: string;
  size: number;
  private scoped = false;
  private fd?: number;
  private window?: { start: number; bytes: Buffer };
  private lastEnd?: number;

  constructor(file: string, size: number) { this.file = file; this.size = size; }

  project<T>(work: () => T): T {
    if (this.scoped) return work();
    this.scoped = true;
    try { return work(); }
    finally {
      this.scoped = false;
      this.window = this.lastEnd = undefined;
      const fd = this.fd; this.fd = undefined;
      if (fd !== undefined) closeSync(fd);
    }
  }

  read(id: string, pointer: RuntimePayloadPointer): object {
    const end = pointer.offset + pointer.length;
    const window = this.window;
    let bytes: Buffer;
    if (window && pointer.offset >= window.start && end <= window.start + window.bytes.length) {
      bytes = window.bytes.subarray(pointer.offset - window.start, end - window.start);
    } else {
      const adjacent = this.scoped && this.lastEnd !== undefined && pointer.offset >= this.lastEnd && pointer.offset - this.lastEnd <= 256;
      const goal = adjacent ? Math.max(pointer.length, Math.min(8192, this.size - pointer.offset)) : pointer.length;
      const fd = this.scoped ? this.fd ??= openSync(this.file, "r") : openSync(this.file, "r");
      const buffer = Buffer.allocUnsafe(goal);
      let read = 0;
      try {
        while (read < goal) {
          const count = readSync(fd, buffer, read, goal - read, pointer.offset + read);
          if (!count) break;
          read += count;
        }
      } finally { if (!this.scoped) closeSync(fd); }
      counts.loadedBytes += read;
      if (this.scoped) this.window = read > pointer.length ? { start: pointer.offset, bytes: buffer.subarray(0, read) } : undefined;
      bytes = buffer.subarray(0, Math.min(read, pointer.length));
    }
    if (this.scoped) this.lastEnd = end;
    if (bytes.length !== pointer.length || digest(bytes) !== pointer.hash) {
      throw new Error("Session history changed on disk; reopen the session before reading the old result");
    }
    const entry = JSON.parse(bytes.toString("utf8")) as FileEntry;
    if (entry.id !== id) throw new Error("Unexpected persisted history entry");
    counts.loaded++;
    return payloadTarget(entry);
  }
}

class DeferredPayload {
  readonly owner: RuntimePayloads;
  readonly entry: FileEntry;
  readonly payload: Payload;
  readonly tracked: boolean;
  data?: object;

  constructor(owner: RuntimePayloads, entry: FileEntry, payload: Payload, tracked = true) {
    this.owner = owner;
    this.entry = entry;
    this.payload = payload;
    this.tracked = tracked;
  }

  release() {
    this.data = undefined;
    return true;
  }
}

const deferredAssistantPayloads = new WeakMap<object, DeferredPayload>();

/** Residency belongs to the active Pi projection, not the lifetime of its tree. */
class RuntimePayloads {
  private readonly resident = new Map<FileEntry, { payload: Payload; release: () => boolean }>();
  private readonly reader: RuntimePayloadReader;
  private projecting = false;
  private used?: Set<FileEntry>;
  private checkpoint?: string;
  private borrowing = false;
  private borrowed?: { entry: FileEntry; data: object };

  constructor(reader: RuntimePayloadReader) { this.reader = reader; }

  setSize(bytes: number) { this.reader.size = bytes; }

  use(entry: FileEntry) {
    if (this.projecting && this.resident.has(entry)) (this.used ??= new Set()).add(entry);
  }

  project(work: () => Projection, current: () => boolean): Projection {
    if (this.projecting) return work();
    this.projecting = true;
    try {
      const projection = this.reader.project(work);
      const first = projection.entries[0]?.sourceEntry;
      const checkpoint = first?.type === "compaction" ? first.id : undefined;
      if (this.checkpoint !== checkpoint && this.resident.size && current()) {
        const kept = new Set<FileEntry>(projection.entries.map(row => row.sourceEntry));
        for (const [entry, item] of this.resident) {
          if (kept.has(entry) || this.used?.has(entry)) continue;
          this.resident.delete(entry);
          if (item.release()) {
            counts.retired++;
            counts.retiredBytes += item.payload.pointer.length;
          }
        }
      }
      this.checkpoint = checkpoint;
      return projection;
    } finally {
      this.projecting = false;
      this.used = undefined;
    }
  }

  borrow<T>(work: () => T): T {
    if (this.borrowing) return work();
    this.borrowing = true;
    try { return this.reader.project(work); }
    finally { this.borrowing = false; this.borrowed = undefined; }
  }

  remember(entry: FileEntry, payload: Payload) {
    const target = payloadTarget(entry);
    const descriptors = payload.keys.map(key => Object.getOwnPropertyDescriptor(target, key));
    this.resident.set(entry, { payload, release: () => {
      if (payloadTarget(entry) !== target || payload.keys.some((key, i) => {
        const old = descriptors[i], live = Object.getOwnPropertyDescriptor(target, key);
        return !old || !live?.configurable || !("value" in live) || !Object.is(live.value, old.value);
      })) return false;
      // Pi can have handed the finalized message object to a consumer. Leave
      // that object alone; change only what the history entry holds.
      if (entry.type === "message") {
        const property = Object.getOwnPropertyDescriptor(entry, "message");
        const prototype = Object.getPrototypeOf(target);
        if (!property?.writable || (prototype !== Object.prototype && prototype !== null)) return false;
        entry.message = Object.create(prototype, Object.getOwnPropertyDescriptors(target)) as typeof entry.message;
      }
      this.install(entry, { ...payload, toolCalls: savedToolCallCount(entry) });
      return true;
    } });
  }

  restore({ entry, payload }: RuntimeHistoryRecord, tracked = true): FileEntry {
    if (payload) this.install(entry, payload, tracked);
    return entry;
  }

  private install(entry: FileEntry, payload: Payload, tracked = true) {
    if (entry.type === "session") return;
    counts.deferred++;
    const target = payloadTarget(entry);
    const state = new DeferredPayload(this, entry, payload, tracked);
    if (payload.toolCalls !== undefined) deferredAssistantPayloads.set(target, state);
    // Capture the original target's state even when the accessor is used through a proxy.
    for (const key of payload.keys) Object.defineProperty(target, key, {
      enumerable: true, configurable: true,
      get: () => Reflect.get(state.owner.load(state, true), key),
      set: value => {
        Reflect.set(state.owner.load(state, false), key, value);
        state.owner.markModified(state.entry);
      }
    });
  }

  load(state: DeferredPayload, borrow: boolean): object {
    const { entry, payload } = state;
    this.use(entry);
    if (state.data) return state.data;
    if (borrow && this.borrowing && !this.projecting) {
      if (this.borrowed?.entry !== entry) this.borrowed = { entry, data: this.reader.read(entry.id, payload.pointer) };
      return this.borrowed.data;
    }
    state.data = this.reader.read(entry.id, payload.pointer);
    if (state.tracked) this.resident.set(entry, state);
    this.use(entry);
    return state.data;
  }

  markModified(entry: FileEntry) {
    // Direct writes have no matching disk receipt; do not restore over them.
    this.resident.delete(entry);
  }
}

/** Pi owns the transcript, entry graph, and prompt. Pinory supplies the backing
 * store for historical payload fields only. */
export class PiRuntimeHistory {
  readonly manager: SessionManager;
  private readonly file: string;
  private revision: BigIntStats | undefined;
  private index?: RuntimeHistoryIndex;
  private appended?: Hash;
  private flushing?: Promise<void>;
  private readonly payloads: RuntimePayloads;

  private constructor(manager: SessionManager, file: string, revision: BigIntStats | undefined, index?: RuntimeHistoryIndex,
    payloads = new RuntimePayloads(new RuntimePayloadReader(file, Number(revision?.size ?? 0n)))) {
    this.manager = manager;
    this.file = file;
    this.revision = revision;
    this.index = index;
    this.payloads = payloads;
    const project = manager.buildSessionProjection.bind(manager);
    manager.buildSessionProjection = () => payloads.project(project, () => Boolean(this.revision && !this.isStale(file)));
    manager.observeProjectionRead = entry => payloads.use(entry);
    manager.countDeferredAssistantToolCalls = message => {
      const state = deferredAssistantPayloads.get(message);
      if (state && !state.data) return state.payload.toolCalls;
    };
    manager.observePersistence = () => {
      if (manager.getSessionFile() !== file || !sameRevision(this.revision, snapshot(file))) {
        this.index = undefined;
        this.appended = undefined;
        return;
      }
      const before = this.revision;
      let offset = Number(before?.size ?? 0n);
      const initial: { entry: FileEntry; payload: Payload }[] = [];
      return (line, entry) => {
        const length = line?.length ?? 0;
        const at = offset;
        offset += length;
        const payload = entry && line && length >= oldPayloadThreshold
          ? PiRuntimeHistory.reference(entry, line, at, length) : undefined;
        if (!before && line !== undefined) {
          if (entry && payload) initial.push({ entry, payload });
          return;
        }
        const next = snapshot(file);
        if (!next) return;
        if ((!before || sameFile(before, next)) && BigInt(offset) === next.size) {
          this.revision = next;
          payloads.setSize(offset);
          for (const item of initial) payloads.remember(item.entry, item.payload);
          if (entry && payload) payloads.remember(entry, payload);
          if (this.index && line !== undefined) (this.appended ??= createHash("sha256")).update(line);
        }
      };
    };
  }

  static async open(file: string): Promise<PiRuntimeHistory> {
    const before = await stat(file, { bigint: true });
    if (before.size >= largeRuntimeHistoryBytes) {
      const size = Number(before.size);
      const payloads = new RuntimePayloads(new RuntimePayloadReader(file, size));
      const index = RuntimeHistoryIndex.forFile(file);
      const unchanged = () => sameRevision(before, snapshot(file));
      const makeArchive = (saved: RuntimeHistorySnapshot) => new RuntimeHistoryArchive(saved, (row, working) => {
        counts.archiveMaterialized++;
        if (row.entry.type === "session") throw new Error("Unexpected session header");
        payloads.restore(row, working);
        return row.entry;
      });
      const openArchive = (archive: RuntimeHistoryArchive) => {
        if (!unchanged()) throw new Error("Session history changed during startup; retry");
        const manager = SessionManager.openArchived(file, dirname(file), archive);
        archives.set(manager, archive);
        Object.defineProperty(manager, countArchivedUserTurnsPort, { value: countArchivedUserTurns });
        counts.opened++;
        return new PiRuntimeHistory(manager, manager.getSessionFile()!, before,
          index?.indexedBytes === undefined ? undefined : index, payloads);
      };
      const indexedAt = performance.now();
      let archive: RuntimeHistoryArchive | undefined;
      if (index?.read(revisionKey(before), size, saved => { archive = makeArchive(saved); }) && archive) {
        const indexDone = performance.now();
        const result = openArchive(archive);
        counts.indexHits++;
        counts.indexReadMs += indexDone - indexedAt;
        counts.indexRestoreMs += performance.now() - indexDone;
        return result;
      }
      const build = index ? await this.buildArchive(file, before, makeArchive) : undefined;
      if (index && build?.kind === "built") {
        if (index.write(revisionKey(before), size, build.blocks, false, unchanged)) counts.indexBuilds++;
        return openArchive(build.archive);
      }
      if (build?.kind !== "native") {
        // Only a transcript that cannot use the archive needs a preloaded tree.
        const entries: FileEntry[] = [];
        const complete = await this.scanEntries(file, before, (entry, line, offset) => {
          const threshold = index ? 0 : offset < size - recentInlineWindow ? oldPayloadThreshold : payloadThreshold;
          entries.push(payloads.restore(this.describe(entry, line, offset, threshold)));
        });
        if (complete && entries.length) {
          if (!unchanged()) throw new Error("Session history changed during startup; retry");
          const manager = SessionManager.openPreloaded(file, dirname(file), entries);
          counts.opened++;
          return new PiRuntimeHistory(manager, manager.getSessionFile()!, before, undefined, payloads);
        }
      }
    }
    const manager = SessionManager.open(file, dirname(file));
    const resolved = manager.getSessionFile()!;
    return new PiRuntimeHistory(manager, resolved, snapshot(resolved));
  }

  private static async buildArchive(file: string, before: BigIntStats, make: (saved: RuntimeHistorySnapshot) => RuntimeHistoryArchive) {
    const blocks = new RuntimeHistoryBlocks();
    try {
      const complete = await this.scanEntries(file, before, (entry, line, offset) => {
        if (!blocks.add(this.describe(entry, line, offset, 0))) throw new ArchiveCapacityReached();
      });
      if (!complete) return { kind: "native" } as const;
    } catch (error) {
      if (error instanceof ArchiveCapacityReached) return;
      throw error;
    }
    const data = blocks.finish();
    if (!data) return;
    if (!data.length) return { kind: "native" } as const;
    try {
      return { kind: "built", archive: make(RuntimeHistorySnapshot.fromEncoded(data)), blocks: data } as const;
    } catch { /* Broken ancestry keeps the native tree path. */ }
  }

  private static scanEntries(file: string, before: BigIntStats,
    accept: (entry: FileEntry, line: Buffer, offset: number) => void) {
    let headerSeen = false;
    return this.scan(file, before, 0, (line, offset) => {
      let entry: FileEntry;
      try { entry = JSON.parse(line.toString("utf8")); } catch { return; }
      if (!entry) return;
      if (!headerSeen) {
        if (entry.type !== "session" || entry.version !== CURRENT_SESSION_VERSION || typeof entry.id !== "string") {
          throw new UnsupportedSnapshot();
        }
        headerSeen = true;
      }
      accept(entry, line, offset);
    });
  }

  static track(manager: SessionManager): PiRuntimeHistory | undefined {
    const file = manager.getSessionFile();
    return file ? new PiRuntimeHistory(manager, file, snapshot(file)) : undefined;
  }

  isStale(file: string): boolean {
    return pathKey(file) !== pathKey(this.file) || !sameRevision(this.revision, snapshot(file));
  }

  get isLarge(): boolean {
    return (this.revision?.size ?? 0n) >= largeRuntimeHistoryBytes;
  }

  borrowHistory<T>(work: () => T): T { return this.payloads.borrow(work); }

  async flushIndex(): Promise<void> {
    while (this.flushing) await this.flushing;
    const index = this.index, start = index?.indexedBytes, before = this.revision;
    if (!index || start === undefined || !before || !this.appended) return;
    const expected = this.appended.copy().digest("hex");
    const bytes = Number(before.size);
    if (bytes - start > maxAppendBytes) { this.index = this.appended = undefined; return; }
    const unchanged = () => this.index === index && sameRevision(before, this.revision) && sameRevision(before, snapshot(this.file));
    this.flushing = (async () => {
      if (!unchanged()) return;
      const blocks = new RuntimeHistoryBlocks();
      const appended = createHash("sha256");
      const complete = await PiRuntimeHistory.scan(this.file, before, start, (line, offset) => {
        const entry = JSON.parse(line.toString("utf8")) as FileEntry;
        blocks.add(PiRuntimeHistory.describe(entry, line, offset, 0));
      }, { appended, signal: AbortSignal.timeout(1500) });
      if (!complete || appended.digest("hex") !== expected || !unchanged()) return;
      const data = blocks.finish();
      if (!data) { this.index = this.appended = undefined; return; }
      if (index.write(revisionKey(before), bytes, data, true, unchanged)) {
        this.appended = undefined;
        counts.indexAppends++;
      } else if (index.indexedBytes === undefined) this.index = this.appended = undefined;
    })().catch(() => { /* The canonical append is already durable; stale indexes are misses. */ })
      .finally(() => { this.flushing = undefined; });
    return this.flushing;
  }

  private static async scan(file: string, before: BigIntStats, start: number,
    accept: (line: Buffer, offset: number) => void, { appended, signal }: { appended?: Hash; signal?: AbortSignal } = {}): Promise<boolean> {
    const handle = await open(file, "r");
    try {
      if (!sameRevision(before, await handle.stat({ bigint: true }))) throw new Error("Session history changed during startup; retry");
      const size = Number(before.size);
      const lines = new TranscriptLines(start, accept);
      const stream = handle.createReadStream({ autoClose: false, start, end: size - 1, highWaterMark: 512 * 1024, signal });
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        if (appended) { counts.appendScannedBytes += chunk.length; appended.update(chunk); }
        else counts.scannedBytes += chunk.length;
        lines.push(chunk);
      }
      // Pi repairs an unterminated tail itself; leave that path unchanged.
      if (lines.hasPartialLine) return false;
      if (lines.offset !== size) throw new Error("Session history changed during startup; retry");
      return true;
    } catch (error) {
      if (error instanceof UnsupportedSnapshot) return false;
      throw error;
    } finally { await handle.close(); }
  }

  private static reference(entry: FileEntry, line: Buffer, offset: number, length: number): Payload | undefined {
    const candidates = payloadKeys(entry);
    if (!candidates.length) return;
    const original = payloadTarget(entry);
    const keys = candidates.filter(key => Object.hasOwn(original, key));
    if (keys.length) return { keys, pointer: { offset, length, hash: digest(line) } };
  }

  private static describe(entry: FileEntry, line: Buffer, offset: number, threshold: number): RuntimeHistoryRecord {
    if (line.length < threshold) return { entry };
    const payload = this.reference(entry, line, offset, line.length);
    if (!payload) return { entry };
    // Detach short metadata strings from the original parsed line, preserving field order.
    const envelope = { ...payloadTarget(entry) };
    for (const key of payload.keys) Reflect.set(envelope, key, null);
    const detached = structuredClone(entry.type === "message" ? { ...entry, message: envelope } : envelope) as FileEntry;
    return { entry: detached, payload: { ...payload, toolCalls: savedToolCallCount(entry) } };
  }
}

class UnsupportedSnapshot extends Error {}
class ArchiveCapacityReached extends Error {}
