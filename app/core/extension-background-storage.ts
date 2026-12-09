import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appDir, buildDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import type { ExtensionBackgroundStore } from "./extension-background-store.ts";

type Reply = { value?: any; error?: string; initialized?: boolean };
type Pending = { resolve: (reply: Reply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
const owners = new Map<string, BackgroundStorage>();

/** Share a lazy thread across projects, rather than retaining one per project. */
class StorageThread {
  private worker?: Worker;
  private idle?: ReturnType<typeof setTimeout>;
  private retiring?: Promise<void>;
  private failed?: Error;
  private sequence = 0;
  private pending = new Map<number, Pending>();

  async call(file: string, method: string, args: unknown[], recoverHost: boolean): Promise<Reply> {
    while (this.retiring) await this.retiring;
    if (this.failed) throw this.failed;
    clearTimeout(this.idle); this.idle = undefined;
    if (!this.worker) {
      const source = join(appDir, "core/extension-background-store-worker.ts");
      const worker = this.worker = new Worker(existsSync(source) ? source : join(buildDir, "server/background-store.js"), { execArgv: ["--experimental-strip-types"] });
      worker.on("message", ({ id, ...reply }) => {
        const pending = this.pending.get(id); if (!pending) return;
        this.pending.delete(id); clearTimeout(pending.timer); pending.resolve(reply);
        if (!this.pending.size) { worker.unref(); this.armIdle(); }
      });
      const fail = (error: Error) => {
        if (this.worker !== worker) return;
        this.failed = error; this.worker = undefined; clearTimeout(this.idle);
        for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
        this.pending.clear(); void worker.terminate();
      };
      worker.once("error", fail); worker.once("exit", code => fail(new Error(
        `Background storage worker exited unexpectedly (code ${code}; ${this.retiring ? "retiring" : "active"}; ${this.pending.size} pending)`,
      )));
    }
    return this.send(this.worker!, { file, method, args, recoverHost });
  }

  private send(worker: Worker, input: object): Promise<Reply> {
    const id = ++this.sequence; worker.ref();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // A timed-out write has an unknown outcome. Never transparently retry it.
        this.pending.delete(id); reject(new Error("Background storage command timed out"));
        if (!this.pending.size) { worker.unref(); this.armIdle(); }
      }, 10_000);
      this.pending.set(id, { resolve, reject, timer });
      try { worker.postMessage({ id, ...input }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); if (!this.pending.size) { worker.unref(); this.armIdle(); } }
    });
  }

  private armIdle() {
    if (this.retiring || this.idle || !this.worker) return;
    this.idle = setTimeout(() => { this.idle = undefined; void this.retire().catch(error => console.warn("[Pinory] Storage retirement failed", error)); }, 30_000);
    this.idle.unref();
  }

  retire(): Promise<void> {
    if (this.retiring) return this.retiring;
    if (!this.worker || this.pending.size) return Promise.resolve();
    clearTimeout(this.idle); this.idle = undefined;
    const worker = this.worker;
    return this.retiring = Promise.resolve().then(async () => {
      try { const reply = await this.send(worker, { method: "$retire" }); if (reply.error) throw new Error(reply.error); }
      finally { if (this.worker === worker) this.worker = undefined; await worker.terminate(); }
    }).finally(() => { this.retiring = undefined; });
  }

  status() { return { workers: Number(Boolean(this.worker)), pending: this.pending.size }; }
}
const thread = new StorageThread();
export const backgroundStorageStatus = () => thread.status();
export const retireIdleBackgroundStorage = () => thread.retire();

export class BackgroundStorage {
  private initialized = false;
  private closing?: Promise<void>;
  private readonly active = new Set<Promise<unknown>>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly key: string;
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
    this.key = pathKey(file);
    if (owners.has(this.key)) throw new Error("Background registry already has a storage owner");
    owners.set(this.key, this);
  }
  call<K extends keyof ExtensionBackgroundStore>(method: K, ...args: Parameters<ExtensionBackgroundStore[K]>): Promise<ReturnType<ExtensionBackgroundStore[K]>> {
    if (this.closing) return Promise.reject(new Error("Background storage is closing"));
    const operation = this.queue.then(() => thread.call(this.file, method, args, !this.initialized)).then(reply => {
      if (reply.initialized) this.initialized = true;
      if (reply.error) throw new Error(reply.error);
      return reply.value;
    });
    this.active.add(operation);
    this.queue = operation.catch(() => {});
    void operation.finally(() => this.active.delete(operation)).catch(() => {});
    return operation;
  }
  close(): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      try { await Promise.allSettled([...this.active]); if (this.initialized) { const reply = await thread.call(this.file, "close", [], false); if (reply.error) throw new Error(reply.error); } }
      finally { owners.delete(this.key); }
    });
  }
}
