import { statSync } from "node:fs";
import { resolve } from "node:path";

type FileRevision = {
  key: string;
  size: number;
};

type CacheEntry<T> = {
  path: string;
  revision: FileRevision;
  value: T;
  weight: number;
};
type Weight<T> = number | ((fileSize: number, value: T) => number);

export class SessionReadCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly pending = new Map<string, { promise: Promise<T> }>();
  private totalWeight = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(maxEntries = 8, maxBytes = 32 * 1024 * 1024) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
  }

  async get(path: string, variant: string, load: () => Promise<T>, weight?: Weight<T>): Promise<T> {
    const filePath = resolve(path);
    const key = `${filePath}\0${variant}`;
    const revision = readRevision(filePath);
    for (const [staleKey, entry] of this.entries) {
      if (entry.path === filePath && entry.revision.key !== revision.key) this.deleteEntry(staleKey);
    }
    const cached = this.entries.get(key);
    if (cached && cached.revision.key === revision.key) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.value;
    }
    if (cached) this.deleteEntry(key);

    const pendingKey = `${key}\0${revision.key}`;
    const existing = this.pending.get(pendingKey);
    if (existing) return existing.promise;

    const promise = this.loadStable(filePath, key, revision, load, weight).finally(() => {
      if (this.pending.get(pendingKey)?.promise === promise) this.pending.delete(pendingKey);
    });
    this.pending.set(pendingKey, { promise });
    return promise;
  }

  invalidate(path: string): void {
    const filePath = resolve(path);
    for (const [key, entry] of this.entries) {
      if (entry.path === filePath) this.deleteEntry(key);
    }
  }

  clear(): void {
    this.entries.clear();
    this.totalWeight = 0;
  }

  private async loadStable(
    path: string,
    key: string,
    initialRevision: FileRevision,
    load: () => Promise<T>,
    weight?: Weight<T>
  ): Promise<T> {
    let revision = initialRevision;
    let value!: T;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      value = await load();
      const afterLoad = readRevision(path);
      if (afterLoad.key === revision.key) {
        const cacheWeight = typeof weight === "function" ? weight(afterLoad.size, value) : weight ?? afterLoad.size;
        this.store(key, path, afterLoad, value, cacheWeight);
        return value;
      }
      revision = afterLoad;
    }
    return value;
  }

  private store(key: string, path: string, revision: FileRevision, value: T, weight: number): void {
    this.deleteEntry(key);
    if (!Number.isFinite(weight) || weight < 0 || weight > this.maxBytes) return;
    this.entries.set(key, { path, revision, value, weight });
    this.totalWeight += weight;
    while (this.entries.size > this.maxEntries || this.totalWeight > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (!oldestKey) break;
      this.deleteEntry(oldestKey);
    }
  }

  private deleteEntry(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.totalWeight -= entry.weight;
    this.entries.delete(key);
  }
}

function readRevision(path: string): FileRevision {
  const stats = statSync(path);
  return {
    key: [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs].join(":"),
    size: stats.size
  };
}
