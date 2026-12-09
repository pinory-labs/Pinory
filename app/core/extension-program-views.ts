import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, opendir, realpath, rename, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathKey } from "./path-utils.ts";
import { readOrdinarySnapshot } from "./security/snapshot-file.ts";

export type ProgramFile = { name: string; stat: Stats };
const revisionName = /^[a-f0-9]{64}$/;
const temporaryName = /^building-[a-zA-Z0-9]+$/;
const segment = /^[\p{L}\p{M}\p{N}_.@+() -]{1,120}$/u;
const retentionMs = 24 * 60 * 60_000;
const refreshMs = 60 * 60_000;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

function parts(name: string) {
  const segments = name.split("/");
  if (segments.some(part => !segment.test(part) || /[. ]$/.test(part)))
    throw new Error("无效的扩展程序路径");
  return segments;
}

export function programViewRevision(artifact: string) {
  const [bucket, revision, ...suffix] = artifact.split("/");
  return revision && revisionName.test(revision) && bucket === revision.slice(0, 2) &&
    suffix.every(part => segment.test(part) && !/[. ]$/.test(part)) ? revision : undefined;
}

/** Private, versioned directories built from the selected package files.
 * Callers choose the files and placeholders; this store never reads data or
 * config on its own. A published revision is never changed in place. */
export class ExtensionProgramViews {
  readonly root: string;
  private readonly builds = new Map<string, Promise<string>>();
  private readonly inUse = new Map<string, number>();
  private readonly removing = new Map<string, Promise<void>>();
  private readonly recent = new Map<string, number>();
  private bucket = Math.floor(Date.now() / 60_000) % 256;
  private nextCollection = 0;
  private collecting?: Promise<void>;

  constructor(root: string) { this.root = resolve(root); }

  async prepare(source: string, files: readonly ProgramFile[], placeholders: readonly string[]) {
    const ordered = [...files].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const slots = [...new Set(placeholders)].sort();
    const revision = createHash("sha256").update(JSON.stringify([
      1, pathKey(resolve(source)), slots, ordered.map(({ name, stat }) =>
        [name, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, stat.mode, stat.nlink]),
    ])).digest("hex");
    let pending = this.builds.get(revision);
    if (!pending) {
      pending = this.publish(source, revision, ordered, slots).then(path => {
        this.recent.delete(revision);
        this.recent.set(revision, Date.now());
        if (this.recent.size > 4096) this.recent.delete(this.recent.keys().next().value!);
        return path;
      }).finally(() => this.builds.delete(revision));
      this.builds.set(revision, pending);
    }
    return pending;
  }

  retain(revisions: Iterable<string>) {
    const keys = [...new Set(revisions)];
    if (keys.some(key => !revisionName.test(key) || this.removing.has(key)))
      throw new Error("扩展程序目录正在回收，请重试");
    for (const key of keys) this.inUse.set(key, (this.inUse.get(key) ?? 0) + 1);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      for (const key of keys) {
        const count = this.inUse.get(key)!;
        if (count === 1) this.inUse.delete(key);
        else this.inUse.set(key, count - 1);
      }
      if (keys.length) this.collect();
    };
  }

  private async publish(source: string, revision: string, files: readonly ProgramFile[], slots: readonly string[]) {
    await this.removing.get(revision);
    const bucket = join(this.root, revision.slice(0, 2));
    await mkdir(bucket, { recursive: true, mode: 0o700 });
    if (pathKey(await realpath(bucket)) !== pathKey(resolve(bucket))) throw new Error("无效的扩展程序存储目录");
    const destination = join(bucket, revision);
    const existing = async () => {
      const current = await lstat(destination).catch(error => { if (!missing(error)) throw error; });
      if (!current) return false;
      if (!current.isDirectory() || current.isSymbolicLink()) throw new Error("无效的扩展程序目录");
      if (Date.now() - current.mtimeMs > refreshMs) {
        const now = new Date();
        await utimes(destination, now, now);
      }
      return true;
    };
    if (await existing()) return destination;
    const stage = await mkdtemp(join(bucket, "building-"));
    try {
      const jobs = files.map(({ name, stat }) => ({ relative: parts(name), stat }));
      const parents = new Set(jobs.map(({ relative }) => dirname(join(stage, ...relative))));
      for (const name of slots) parents.add(join(stage, ...parts(name)));
      for (const path of parents) await mkdir(path, { recursive: true, mode: 0o755 });
      for (let first = 0; first < jobs.length; first += 8) {
        const results = await Promise.allSettled(jobs.slice(first, first + 8).map(async ({ relative, stat }) => {
          const data = await readOrdinarySnapshot(join(source, ...relative), stat.size, stat);
          await writeFile(join(stage, ...relative), data, { flag: "wx", mode: stat.mode & 0o111 ? 0o755 : 0o644 });
        }));
        const failure = results.find(result => result.status === "rejected");
        if (failure) throw failure.reason;
      }
      // Publish only after the whole view and any child mountpoints exist.
      await chmod(stage, 0o755);
      try { await rename(stage, destination); }
      catch (error) { if (!await existing()) throw error; }
      this.collect();
      return destination;
    } finally { await rm(stage, { recursive: true, force: true }); }
  }

  /** Traffic-triggered, bounded cleanup; no idle timer or scan on a cache hit. */
  private collect() {
    const now = Date.now();
    if (this.collecting || now < this.nextCollection) return;
    this.nextCollection = now + 60_000;
    this.collecting = this.reap(now).catch(() => {}).finally(() => { this.collecting = undefined; });
  }

  private async reap(now: number) {
    // Only step through buckets that exist. Each pass is bounded and no
    // directory handle is kept open between passes or across shutdown.
    const buckets: string[] = [];
    const root = await opendir(this.root);
    try {
      for (let count = 0; count < 256; count++) {
        const entry = await root.read();
        if (!entry) break;
        if (entry.isDirectory() && /^[a-f0-9]{2}$/.test(entry.name)) buckets.push(entry.name);
      }
    } finally { await root.close(); }
    buckets.sort();
    const first = buckets.findIndex(key => Number.parseInt(key, 16) >= this.bucket);
    for (let index = 0; index < Math.min(4, buckets.length); index++) {
      const key = buckets[(Math.max(0, first) + index) % buckets.length]!;
      this.bucket = (Number.parseInt(key, 16) + 1) % 256;
      await this.reapBucket(key, now);
    }
  }

  private async reapBucket(bucket: string, now: number) {
    const root = join(this.root, bucket);
    if (pathKey(await realpath(root)) !== pathKey(root)) return;
    const directory = await opendir(root);
    try {
      for (let count = 0; count < 64; count++) {
        const entry = await directory.read();
        if (!entry) break;
        const key = entry.name;
        if (!entry.isDirectory() || entry.isSymbolicLink() || !revisionName.test(key) && !temporaryName.test(key)) continue;
        const target = join(root, key);
        const stat = await lstat(target).catch(() => undefined);
        if (!stat?.isDirectory() || stat.isSymbolicLink() || now - Math.max(stat.mtimeMs, this.recent.get(key) ?? 0) < retentionMs ||
          this.builds.has(key) || this.inUse.has(key) || this.removing.has(key)) continue;
        const removal = rm(target, { recursive: true, force: true });
        this.removing.set(key, removal);
        try { await removal; } finally { this.removing.delete(key); }
      }
    } finally { await directory.close(); }
  }
}
