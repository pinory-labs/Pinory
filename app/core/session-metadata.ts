import { createHash } from "node:crypto";
import { open, rm, stat } from "node:fs/promises";
import { statSync } from "node:fs";
import { join } from "node:path";
import { hostStateDir } from "./paths.ts";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";
import type { SessionFileInfo } from "./project-store.ts";

type Entry = { stamp: string; info: SessionFileInfo };
const cache = new Map<string, Entry>();
const pending = new Map<string, { stamp: string; size: number; info: SessionFileInfo; onRefresh: () => void }>();
const queue: string[] = [];
let active = 0;
const stamp = (s: { size: number; mtimeMs: number; ctimeMs: number }) => `${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
const fileFor = (file: string) => join(hostStateDir, "session-metadata", createHash("sha256").update(file).digest("hex") + ".json");
function remember(file: string, entry: Entry): void {
  cache.delete(file); cache.set(file, entry);
  if (cache.size > 2048) cache.delete(cache.keys().next().value!);
}

/** Lists never scan an entire transcript on the request thread. Exact reads for
 * session operations still use the original reader; this is a disposable UI index. */
export function sessionListMetadata(file: string, sample: () => SessionFileInfo, onRefresh: () => void): SessionFileInfo {
  const stats = statSync(file), revision = stamp(stats);
  let old = cache.get(file);
  if (!old) {
    try {
      const stored = readJsonFile(fileFor(file)) as Entry | undefined;
      if (stored && typeof stored.stamp === "string" && stored.info && typeof stored.info === "object") old = stored;
    } catch { /* Rebuild a damaged disposable index from the real transcript. */ }
  }
  if (old?.stamp === revision) { remember(file, old); return old.info; }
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
    const file = queue.shift()!, work = pending.get(file)!;
    active++;
    void latestName(file, work.size).then(async name => {
      if (stamp(await stat(file)) !== work.stamp) return;
      const entry = { stamp: work.stamp, info: { ...work.info, name } };
      remember(file, entry);
      writeJsonAtomic(fileFor(file), entry);
    }).catch(() => { /* Missing/changing histories are repaired on the next list request. */ })
      .finally(() => { pending.delete(file); work.onRefresh(); active--; pump(); });
  }
}

async function latestName(file: string, size: number): Promise<string | undefined> {
  const fd = await open(file, "r"), marker = Buffer.from('"session_info"');
  let position = size, carry: Buffer = Buffer.alloc(0);
  try {
    while (position > 0) {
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
  await rm(fileFor(file), { force: true });
}
