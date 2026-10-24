import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appDir, buildDir, hostStateDir } from "./paths.ts";
import type { ExtensionBackgroundStore } from "./extension-background-store.ts";

export class BackgroundStorage {
  private readonly worker: Worker;
  private sequence = 0;
  private closing?: Promise<void>;
  private failed?: Error;
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  constructor(file = join(hostStateDir, "background.sqlite")) {
    const source = join(appDir, "core/extension-background-store-worker.ts");
    this.worker = new Worker(existsSync(source) ? source : join(buildDir, "server/background-store.js"), { workerData: { file }, execArgv: ["--experimental-strip-types"] });
    this.worker.on("message", ({ id, value, error }) => {
      const pending = this.pending.get(id); if (!pending) return;
      this.pending.delete(id); clearTimeout(pending.timer);
      if (!this.pending.size) this.worker.unref();
      if (error) pending.reject(new Error(error)); else pending.resolve(value);
    });
    const failed = (error: Error) => { this.failed = error; for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); } this.pending.clear(); };
    this.worker.once("error", failed); this.worker.once("exit", () => failed(new Error("Background storage worker exited"))); this.worker.unref();
  }
  call<K extends keyof ExtensionBackgroundStore>(method: K, ...args: Parameters<ExtensionBackgroundStore[K]>): Promise<ReturnType<ExtensionBackgroundStore[K]>> {
    if (this.failed) return Promise.reject(this.failed);
    if (this.closing && method !== "close") return Promise.reject(new Error("Background storage is closing"));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.worker.ref();
      const timer = setTimeout(() => { this.pending.delete(id); if (!this.pending.size) this.worker.unref(); reject(new Error(`Background storage timed out: ${method}`)); }, 10_000);
      this.pending.set(id, { resolve, reject, timer }); this.worker.postMessage({ id, method, args });
    });
  }
  close(): Promise<void> {
    return this.closing ??= (async () => { try { await this.call("close"); } finally { await this.worker.terminate(); } })();
  }
}
