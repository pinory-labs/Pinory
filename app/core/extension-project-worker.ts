import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { appDir, buildDir, runningCompiledServer } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { WorkerRpc, type RpcHandler } from "./security/worker-rpc.ts";
import { terminateExtensionChildTree, type ExtensionChildEvent } from "./security/extension-child-processes.ts";

export type ExtensionWorkerClient = Pick<WorkerRpc, "call">;
const pools = new Map<string, ProjectProcess>();

/** Transport ownership only: the existing module leases determine idle retirement. */
class ProjectProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly rpc: WorkerRpc;
  readonly workers = new Map<string, ProjectExtensionWorker>();
  readonly children = new Set<number>();
  readonly exited: Promise<void>;
  closing?: Promise<void>;
  private active = false;
  private exitCode: number | null | undefined;
  private stderr = "";
  readonly key: string;
  constructor(key: string, cwd: string) {
    this.key = key;
    const source = join(appDir, "core/extension-project-worker-entry.ts");
    const entry = !runningCompiledServer && existsSync(source) ? source : join(buildDir, "server/project-extension-worker.js");
    this.child = spawn(process.execPath, ["--experimental-strip-types", entry], {
      cwd, env: { ...process.env, PINORY_RUNNER_MANAGED: "1" }, windowsHide: true,
      detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"]
    });
    this.exited = new Promise(done => this.child.once("exit", code => { this.exitCode = code; done(); }));
    this.child.stderr.on("data", chunk => { this.stderr = (this.stderr + String(chunk)).slice(-4096); });
    this.rpc = new WorkerRpc(this.child.stdout, this.child.stdin, async (method, { value, signal }) => {
      const worker = this.workers.get(value?.id);
      if (!worker) throw new Error("Extension Worker identity is no longer active");
      if (method === "project.host") return worker.dispatch(value.method, { value: value.value, signal });
      if (method === "project.child") {
        const event = value.event as ExtensionChildEvent;
        if (!Number.isSafeInteger(event?.pid) || event.pid <= 0 || event.pid === process.pid || event.pid === this.child.pid) return;
        if (event.type === "pinory.child.spawn") this.children.add(event.pid);
        else if (event.type === "pinory.child.exit") this.children.delete(event.pid);
        return;
      }
      if (method === "project.worker.exited") { worker.disconnected(Object.assign(new Error(value.error.message), value.error)); return; }
      throw new Error("Unknown project Worker operation");
    }, 16 * 1024 * 1024, async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.exited, new Promise(done => { timer = setTimeout(done, 1000); timer.unref(); })]);
      clearTimeout(timer);
      return Object.assign(new Error(`Project Worker process exited (code=${this.exitCode ?? "unknown"})${this.stderr ? ": " + this.stderr : ""}`), {
        code: "PROJECT_WORKER_EXITED", backend: "project-process", exitCode: this.exitCode, pid: this.child.pid
      });
    });
    this.rpc.onactivity = active => { this.active = active; this.syncReferences(); };
    this.rpc.onclose = error => {
      const stopping = this.close();
      for (const worker of this.workers.values()) worker.disconnected(error);
      void stopping.catch(() => {});
    };
    this.child.once("error", error => this.rpc.close(error));
    this.syncReferences();
  }
  syncReferences(): void {
    const retain = this.active || [...this.workers.values()].some(worker => worker.retained);
    for (const handle of [this.child, this.child.stdin, this.child.stdout, this.child.stderr]) {
      const reference = handle as unknown as { ref?: () => void; unref?: () => void };
      if (retain) reference.ref?.(); else reference.unref?.();
    }
  }
  close(): Promise<void> {
    return this.closing ??= Promise.resolve().then(async () => {
      if (this.exitCode === undefined) {
        await this.rpc.call("project.dispose", undefined, { timeoutMs: 5000 }).catch(() => {});
        this.child.stdin.end();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const exited = await Promise.race([this.exited.then(() => true), new Promise<false>(done => { timer = setTimeout(() => done(false), 1000); })]);
        clearTimeout(timer);
        if (!exited && this.child.pid) await terminateExtensionChildTree(this.child.pid);
      }
      await Promise.allSettled([...this.children].map(terminateExtensionChildTree)); this.children.clear();
      this.rpc.close();
      this.child.stdin.destroy(); this.child.stdout.destroy(); this.child.stderr.destroy();
      if (pools.get(this.key) === this) pools.delete(this.key);
    });
  }
}

/** A module Worker with project cwd; not an OS security boundary. */
export class ProjectExtensionWorker {
  readonly rpc: ExtensionWorkerClient;
  readonly id = randomUUID();
  readonly pid: number | undefined;
  threadId?: number;
  private retainCount = 0;
  private closeError?: Error;
  private closeListener?: (error: Error) => void;
  private closing?: Promise<void>;
  private intentionalClose = false;
  get retained(): boolean { return this.retainCount > 0; }
  get onclose(): ((error: Error) => void) | undefined { return this.closeListener; }
  set onclose(listener: ((error: Error) => void) | undefined) {
    this.closeListener = listener;
    if (listener && this.closeError) queueMicrotask(() => listener(this.closeError!));
  }
  private readonly pool: ProjectProcess;
  readonly dispatch: RpcHandler;
  private constructor(pool: ProjectProcess, dispatch: RpcHandler) {
    this.pool = pool; this.dispatch = dispatch;
    this.pid = pool.child.pid;
    this.rpc = { call: (method, value, options) => {
      if (this.closeError || this.intentionalClose) return Promise.reject(this.closeError ?? new Error("Worker RPC closed"));
      return pool.rpc.call("project.worker.call", { id: this.id, method, value }, options);
    } };
  }
  static async start(cwd: string, handler: RpcHandler, scopeKey = pathKey(cwd)): Promise<ProjectExtensionWorker> {
    while (pools.get(scopeKey)?.closing) await pools.get(scopeKey)!.closing;
    let pool = pools.get(scopeKey);
    if (!pool) { pool = new ProjectProcess(scopeKey, resolve(cwd)); pools.set(scopeKey, pool); }
    const worker = new ProjectExtensionWorker(pool, handler);
    pool.workers.set(worker.id, worker);
    try {
      const created = await pool.rpc.call<{ threadId: number }>("project.worker.create", { id: worker.id }, { timeoutMs: 15000 });
      worker.threadId = created.threadId;
      return worker;
    } catch (error) { await worker.close(); throw error; }
  }
  disconnected(error: Error): void {
    if (this.closeError || this.intentionalClose) return;
    this.closeError = error; this.closeListener?.(error);
  }
  retain(): () => void {
    this.retainCount++; this.pool.syncReferences();
    let released = false;
    return () => { if (!released) { released = true; this.retainCount--; this.pool.syncReferences(); } };
  }
  close(): Promise<void> {
    this.intentionalClose = true;
    return this.closing ??= (async () => {
      if (!this.pool.closing) await this.pool.rpc.call("project.worker.close", { id: this.id }, { timeoutMs: 10000 }).catch(error => {
        // A failed control message is not evidence that a thread in a still
        // live shared project process exited. Keep ownership for retry.
        if (this.pool.child.exitCode === null && this.pool.child.signalCode === null) throw error;
      });
      this.pool.workers.delete(this.id);
      if (this.pool.closing) await this.pool.closing;
      else if (!this.pool.workers.size) await this.pool.close();
      else this.pool.syncReferences();
    })().catch(error => { this.closing = undefined; throw error; });
  }
}
