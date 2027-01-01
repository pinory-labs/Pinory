import { createHash } from "node:crypto";
import { open, rm, stat } from "node:fs/promises";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import type { SessionFileInfo } from "./session-store.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";

type Checkpoint = { file: string; bytes: number; edge: string };
type Entry = { stamp: string; info: SessionFileInfo; checkpoint?: Checkpoint };
export type SessionMetadataStats = Pick<import("node:fs").Stats, "size" | "mtimeMs" | "ctimeMs">;
const cache = new Map<string, Entry>();
const pending = new Map<string, { stamp: string; size: number; info: SessionFileInfo; previous?: Entry; onRefresh: () => void }>();
const queue: string[] = [];
let active = 0;
let scannedBytes = 0;
export const sessionMetadataStats = () => ({ entries: cache.size, pending: pending.size, active, scannedBytes });
const stamp = (s: { size: number; mtimeMs: number; ctimeMs: number }) => `${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
const fileFor = (file: string) => join(dirname(dirname(file)), "session-index", createHash("sha256").update(file).digest("hex") + ".json");
function remember(file: string, entry: Entry): void {
  cache.delete(file); cache.set(file, entry);
  if (cache.size > 2048) cache.delete(cache.keys().next().value!);
}

/** Lists never scan an entire transcript on the request thread. Exact reads for
 * session operations still use the original reader; this is a disposable UI index. */
export function sessionListMetadata(file: string, sample: () => SessionFileInfo, onRefresh: () => void, knownStats?: SessionMetadataStats, completeSample = false): SessionFileInfo {
  const stats = knownStats ?? statSync(file), revision = stamp(stats);
  let old = cache.get(file);
  // A short, fully read transcript is already its own index. Avoid a sidecar
  // lookup, a second pass and a disk write when the sample already covers it.
  if (completeSample) {
    if (old?.stamp === revision) return old.info;
    const info = sample();
    info.firstMessage = info.firstMessage?.slice(0, 512);
    remember(file, { stamp: revision, info });
    return info;
  }
  if (!old) {
    try {
      const stored = readJsonFile(fileFor(file)) as Entry | undefined;
      if (stored && typeof stored.stamp === "string" && stored.info && typeof stored.info === "object") old = stored;
    } catch { /* Rebuild a damaged disposable index from the real transcript. */ }
  }
  if (old?.stamp === revision) { remember(file, old); return old.info; }
  const queued = pending.get(file);
  if (queued?.stamp === revision) return queued.info;
  const info = sample();
  info.firstMessage = info.firstMessage?.slice(0, 512);
  if (!info.name && old && stats.size > Number(old.stamp.split(":")[0])) info.name = old.info.name;
  if (!pending.has(file)) {
    pending.set(file, { stamp: revision, size: stats.size, info, previous: old, onRefresh }); queue.push(file); pump();
  }
  return info;
}

function pump(): void {
  while (active < 2 && queue.length) {
    const file = queue.shift()!, work = pending.get(file);
    if (!work) continue;
    active++;
    const current = () => pending.get(file) === work;
    void latestName(file, work.size, current, work.previous).then(async result => {
      const stats = await stat(file);
      if (!current() || stamp(stats) !== work.stamp) return;
      const entry = { stamp: work.stamp, info: { ...work.info, name: result.name }, checkpoint: result.checkpoint };
      remember(file, entry);
      writeJsonAtomic(fileFor(file), entry);
    }).catch(() => { /* Missing/changing histories are repaired on the next list request. */ })
      .finally(() => {
        if (current()) { pending.delete(file); work.onRefresh(); }
        active--; pump();
      });
  }
}

async function latestName(file: string, size: number, current: () => boolean, previous?: Entry) {
  const fd = await open(file, "r"), marker = Buffer.from('"session_info"');
  let position = size, carry: Buffer = Buffer.alloc(0);
  const read = async (start: number, length: number) => {
    const data = Buffer.allocUnsafe(length);
    const { bytesRead } = await fd.read(data, 0, data.length, start);
    scannedBytes += bytesRead;
    return data.subarray(0, bytesRead);
  };
  const boundary = async (end: number) => {
    const n = Math.min(end, 4096);
    const head = await read(0, n), tail = await read(end - n, n);
    return tail.at(-1) === 10 ? createHash("sha256").update(head).update(tail).digest("hex") : undefined;
  };
  try {
    const handle = await fd.stat(), identity = `${handle.dev}:${handle.ino}:${handle.birthtimeMs}`;
    const old = previous?.checkpoint;
    const append = old && typeof old.edge === "string" && Number.isSafeInteger(old.bytes) && old.bytes > 0
      && old.file === identity && size > old.bytes && await boundary(old.bytes) === old.edge;
    const edge = await boundary(size), checkpoint = edge ? { file: identity, bytes: size, edge } : undefined;
    const stop = append ? old.bytes : 0;
    while (position > stop && current()) {
      const start = Math.max(stop, position - 64 * 1024), chunk = await read(start, position - start);
      const searchable = Buffer.concat([chunk, carry]);
      let offset = searchable.lastIndexOf(marker, chunk.length - 1);
      while (offset >= 0) {
        const at = start + offset, from = Math.max(0, at - 8192);
        const bytes = await read(from, Math.min(size - from, 272 * 1024));
        const before = bytes.lastIndexOf(10, at - from - 1), after = bytes.indexOf(10, at - from + marker.length);
        if ((before >= 0 || from === 0) && (after >= 0 || from + bytes.length === size)) {
          try {
            const value = JSON.parse(bytes.subarray(before + 1, after >= 0 ? after : bytes.length).toString("utf8"));
            if (value.type === "session_info" && typeof value.name === "string") return { name: value.name as string, checkpoint };
          } catch { /* Not a complete session_info record. */ }
        }
        if (offset === 0) break;
        offset = searchable.lastIndexOf(marker, offset - 1);
      }
      carry = chunk.subarray(0, marker.length - 1); position = start;
    }
    return { name: append ? previous?.info.name : undefined, checkpoint };
  } finally { await fd.close(); }
}

export async function flushSessionMetadata(): Promise<void> {
  while (active || queue.length) await new Promise(resolve => setTimeout(resolve, 10));
}

export async function forgetSessionMetadata(file: string): Promise<void> {
  cache.delete(file);
  pending.delete(file);
  for (let index = queue.length - 1; index >= 0; index--) if (queue[index] === file) queue.splice(index, 1);
  await rm(fileFor(file), { force: true });
}

/** The containing project tree is being deleted; no per-transcript disk I/O is needed. */
export function forgetProjectSessionMetadata(projectDir: string): void {
  for (const file of cache.keys()) if (isSameOrInsideDirectory(projectDir, file)) cache.delete(file);
  for (const file of pending.keys()) if (isSameOrInsideDirectory(projectDir, file)) pending.delete(file);
  for (let index = queue.length - 1; index >= 0; index--) if (isSameOrInsideDirectory(projectDir, queue[index]!)) queue.splice(index, 1);
}
