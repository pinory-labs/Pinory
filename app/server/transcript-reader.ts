import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { appDir, buildDir } from "../core/paths.ts";
import { pathKey } from "../core/path-utils.ts";
import { sessionLocation } from "../core/session-location.ts";
import type { indexedChatProjection } from "./session-message-projection.ts";
import { HttpError } from "./http.ts";

export type TranscriptRead = { file: string; leaf?: string | null; cursor?: string; limit?: number; max: number };
type Projection = ReturnType<typeof indexedChatProjection>;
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

  async read(request: TranscriptRead): Promise<Projection> {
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
      { execArgv: ["--experimental-strip-types"] });
    worker.on("message", ({ id, value, error }: { id: number; value?: Projection; error?: string }) => {
      if (this.worker !== worker || this.retiring) return;
      const job = this.pending.get(id);
      if (!job) return;
      this.pending.delete(id); clearTimeout(job.timer);
      if (error) job.reject(new Error(error)); else job.resolve(value);
      if (this.pending.size === 0) {
        worker.unref();
        this.idle = setTimeout(() => { void this.retire(); }, 20_000);
        this.idle.unref();
      }
    });
    worker.once("error", error => { if (this.worker === worker) void this.retire(error); });
    worker.once("exit", code => { if (this.worker === worker) void this.retire(new Error(`Session history reader exited (${code})`)); });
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
