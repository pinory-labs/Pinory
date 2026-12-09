import { createHash } from "node:crypto";
import { open, rm, stat } from "node:fs/promises";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import type { SessionFileInfo } from "./session-store.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";

type Entry = { stamp: string; info: SessionFileInfo };
export type SessionMetadataStats = Pick<import("node:fs").Stats, "size" | "mtimeMs" | "ctimeMs">;
const cache = new Map<string, Entry>();
const pending = new Map<string, { stamp: string; size: number; info: SessionFileInfo; onRefresh: () => void }>();
const queue: string[] = [];
let active = 0;
const stamp = (s: { size: number; mtimeMs: number; ctimeMs: number }) => `${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
const fileFor = (file: string) => join(dirname(dirname(file)), "session-index", createHash("sha256").update(file).digest("hex") + ".json");
function remember(file: string, entry: Entry): void {
  cache.delete(file); cache.set(file, entry);
  if (cache.size > 2048) cache.delete(cache.keys().next().value!);
}

/** Lists never scan an entire transcript on the request thread. Exact reads for
 * session operations still use the original reader; this is a disposable UI index. */
export function sessionListMetadata(file: string, sample: () => SessionFileInfo, onRefresh: () => void, knownStats?: SessionMetadataStats, completeSmallSample = false): SessionFileInfo {
  const stats = knownStats ?? statSync(file), revision = stamp(stats);
  let old = cache.get(file);
  // A short, fully read transcript is already its own index. Avoid a sidecar
  // lookup, a second pass and a disk write for a few lines of conversation.
  if (completeSmallSample && stats.size <= 8192) {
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
    pending.set(file, { stamp: revision, size: stats.size, info, onRefresh }); queue.push(file); pump();
  }
  return info;
}

function pump(): void {
  while (active < 2 && queue.length) {
    const file = queue.shift()!, work = pending.get(file);
    if (!work) continue;
    active++;
    const current = () => pending.get(file) === work;
    void latestName(file, work.size, current).then(async name => {
      const stats = await stat(file);
      if (!current() || stamp(stats) !== work.stamp) return;
      const entry = { stamp: work.stamp, info: { ...work.info, name } };
      remember(file, entry);
      writeJsonAtomic(fileFor(file), entry);
    }).catch(() => { /* Missing/changing histories are repaired on the next list request. */ })
      .finally(() => {
        if (current()) { pending.delete(file); work.onRefresh(); }
        active--; pump();
      });
  }
}

async function latestName(file: string, size: number, current: () => boolean): Promise<string | undefined> {
  const fd = await open(file, "r"), marker = Buffer.from('"session_info"');
  let position = size, carry: Buffer = Buffer.alloc(0);
  try {
    while (position > 0 && current()) {
      const start = Math.max(0, position - 64 * 1024), chunk = Buffer.alloc(position - start);
      await fd.read(chunk, 0, chunk.length, start);
      const searchable = Buffer.concat([chunk, carry]);
      let offset = searchable.lastIndexOf(marker, chunk.length - 1);
      while (offset >= 0) {
        const at = start + offset, from = Math.max(0, at - 8192), data = Buffer.alloc(Math.min(size - from, 272 * 1024));
        const { bytesRead } = await fd.read(data, 0, data.length, from);
        const bytes = data.subarray(0, bytesRead), before = bytes.lastIndexOf(10, at - from - 1), after = bytes.indexOf(10, at - from + marker.length);
        if ((before >= 0 || from === 0) && (after >= 0 || from + bytesRead === size)) {
          try {
            const value = JSON.parse(bytes.subarray(before + 1, after >= 0 ? after : bytes.length).toString("utf8"));
            if (value.type === "session_info" && typeof value.name === "string") return value.name;
          } catch { /* Not a complete session_info record. */ }
        }
        if (offset === 0) break;
        offset = searchable.lastIndexOf(marker, offset - 1);
      }
      carry = chunk.subarray(0, marker.length - 1); position = start;
    }
  } finally { await fd.close(); }
  return undefined;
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
