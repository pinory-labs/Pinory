import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { appDir, buildDir } from "../core/paths.ts";
import { pathKey } from "../core/path-utils.ts";
import { sessionLocation } from "../core/session-location.ts";
import type { TranscriptFailure, transcriptIndexStats } from "../core/transcript-index.ts";
import type { indexedChatProjection, indexedTreeSnapshot, piSessionProjection } from "./session-message-projection.ts";
import { HttpError } from "./http.ts";

export type TranscriptRead = { file: string; leaf?: string | null; cursor?: string; limit?: number; max: number };
type Chat = NonNullable<ReturnType<typeof indexedChatProjection>> | ReturnType<typeof piSessionProjection>;
type Tree = NonNullable<ReturnType<typeof indexedTreeSnapshot>>;
type Projection = Chat | Tree | undefined;
export type TranscriptJob = TranscriptRead & { tree?: true };
export type TranscriptActivity = ReturnType<typeof transcriptIndexStats> & { retries: number; compatibilityReads: number };
type Reply = { id: number; value?: Projection; failure?: TranscriptFailure; activity?: TranscriptActivity };
type Pending = { project: string; promise: Promise<Projection>; resolve(value: Projection): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };

/** One lazy, bounded reader for all projects. The Worker owns only derived
 * index work and closes each physical DB handle before returning a result. */
export class TranscriptReader {
  private worker?: Worker;
  private retiring?: Promise<void>;
  private idle?: ReturnType<typeof setTimeout>;
  private readonly pending = new Map<number, Pending>();
  private readonly deleting = new Set<string>();
  private sequence = 0;
  private closed = false;
  private readonly counts: TranscriptActivity = { scannedBytes: 0, readBytes: 0, builds: 0, hits: 0, retries: 0, compatibilityReads: 0 };
  private failed = 0;

  stats() {
    return { ...this.counts, failed: this.failed, pending: this.pending.size, workerActive: Number(Boolean(this.worker || this.retiring)) };
  }

  async read(request: TranscriptRead): Promise<Chat | undefined> {
    const value = await this.submit(request);
    if (value?.kind === "messages") return value;
  }

  async readTree(file: string): Promise<Tree | undefined> {
    const value = await this.submit({ file, tree: true, max: 0 });
    if (value?.kind === "tree") return value;
  }

  private async submit(request: TranscriptJob): Promise<Projection> {
    const owner = sessionLocation(request.file);
    if (!owner) return;
    const project = pathKey(owner.projectDir);
    if (this.closed || this.deleting.has(project) || this.retiring || this.pending.size >= 16) {
      throw new HttpError(503, "Session history reader is busy; retry shortly");
    }
    clearTimeout(this.idle);
    const worker = this.worker ?? this.start();
    worker.ref();
    const id = ++this.sequence;
    let resolve!: Pending["resolve"], reject!: Pending["reject"];
    const promise = new Promise<Projection>((done, fail) => { resolve = done; reject = fail; });
    const timer = setTimeout(() => { void this.retire(new HttpError(503, "Session history read timed out")); }, 45_000);
    this.pending.set(id, { project, promise, resolve, reject, timer });
    try { worker.postMessage({ id, ...request }); }
    catch (error) { void this.retire(error instanceof Error ? error : new Error(String(error))); }
    return promise;
  }

  async removeProject<T>(directory: string, remove: () => T): Promise<T> {
    const key = pathKey(directory);
    if (this.deleting.has(key)) throw new HttpError(409, "Project removal is already in progress");
    this.deleting.add(key);
    try {
      await Promise.allSettled([...this.pending.values()].filter(job => job.project === key).map(job => job.promise));
      return remove();
    } finally { this.deleting.delete(key); }
  }

  async close() {
    this.closed = true;
    await this.retire(new Error("Session history reader closed"));
  }

  private start() {
    const source = join(appDir, "server/transcript-worker.ts");
    const worker = this.worker = new Worker(existsSync(source) ? source : join(buildDir, "server/transcript-worker.js"),
      { execArgv: ["--experimental-strip-types"], resourceLimits: { maxOldGenerationSizeMb: 256 } });
    worker.on("message", ({ id, value, failure, activity }: Reply) => {
      if (this.worker !== worker || this.retiring) return;
      const job = this.pending.get(id);
      if (!job) return;
      this.pending.delete(id); clearTimeout(job.timer);
      if (activity) for (const key of Object.keys(this.counts) as (keyof TranscriptActivity)[]) this.counts[key] += activity[key];
      if (failure) { this.failed++; job.reject(historyError(failure)); }
      else job.resolve(value);
      if (this.pending.size === 0) {
        worker.unref();
        this.idle = setTimeout(() => { void this.retire(); }, 20_000);
        this.idle.unref();
      }
    });
    worker.once("error", () => { if (this.worker === worker) void this.retire(historyError("unavailable")); });
    worker.once("exit", () => { if (this.worker === worker) void this.retire(historyError("unavailable")); });
    return worker;
  }

  private retire(error = new Error("Session history reader stopped")): Promise<void> {
    if (this.retiring) return this.retiring;
    const worker = this.worker;
    if (!worker) return Promise.resolve();
    clearTimeout(this.idle);
    for (const job of this.pending.values()) clearTimeout(job.timer);
    this.worker = undefined;
    this.retiring = worker.terminate().then(() => {}).finally(() => {
      for (const job of this.pending.values()) job.reject(error);
      this.pending.clear(); this.retiring = undefined;
    });
    return this.retiring;
  }
}

function historyError(reason: TranscriptFailure) {
  if (reason === "legacy") return new HttpError(422, "This large conversation uses an older format. Export or resume it with Pi to migrate it.");
  if (reason === "invalid") return new HttpError(422, "This conversation has damaged history records and could not be displayed.");
  if (reason === "limit") return new HttpError(422, "This conversation contains records too large for the history viewer.");
  return new HttpError(503, "Session history is temporarily unavailable; retry shortly");
}
