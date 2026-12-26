import { MessageChannel, Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appDir, buildDir, runningCompiledServer } from "./paths.ts";
import { WorkerRpc, type RpcHandler } from "./security/worker-rpc.ts";
import { createMessagePortStreams } from "./security/worker-message-transport.ts";
import { terminateExtensionChildTree, type ExtensionChildEvent } from "./security/extension-child-processes.ts";

/** A disposable module cache for trusted package code; not a security sandbox. */
export class LocalExtensionWorker {
  readonly rpc: WorkerRpc;
  readonly pid = process.pid;
  readonly threadId: number;
  private closeListener?: (error: Error) => void;
  private closeError?: Error;
  get onclose(): ((error: Error) => void) | undefined { return this.closeListener; }
  set onclose(listener: ((error: Error) => void) | undefined) {
    this.closeListener = listener;
    if (listener && this.closeError) queueMicrotask(() => listener(this.closeError!));
  }
  private closing?: Promise<void>;
  private readonly worker: Worker;
  private readonly workerExited: Promise<void>;
  private resolveWorkerExited!: () => void;
  private exitCode?: number;
  private readonly children = new Set<number>();
  onchild?: (event: ExtensionChildEvent) => void;
  private intentionalClose = false;
  private retainCount = 0;
  private rpcActive = false;
  private referenced = false;
  private readonly transport: ReturnType<typeof createMessagePortStreams>;
  private constructor(worker: Worker, port: MessageChannel["port1"], handler: RpcHandler) {
    this.worker = worker;
    this.threadId = worker.threadId;
    this.workerExited = new Promise(resolve => { this.resolveWorkerExited = resolve; });
    worker.on("message", (event: ExtensionChildEvent) => {
      if (!Number.isSafeInteger(event?.pid) || event.pid <= 0 || event.pid === process.pid) return;
      if (event.type === "pinory.child.spawn") this.children.add(event.pid);
      else if (event.type === "pinory.child.exit") this.children.delete(event.pid);
      this.onchild?.(event);
    });
    const streams = this.transport = createMessagePortStreams(port);
    this.rpc = new WorkerRpc(streams.input, streams.output, handler, 16 * 1024 * 1024, () => this.waitForDisconnectError());
    this.rpc.onactivity = active => { this.rpcActive = active; this.syncReferences(); };
    this.rpc.onclose = error => { if (!this.intentionalClose) this.notifyClosed(error); void this.close(); };
    worker.once("error", error => this.rpc.close(error));
    worker.once("exit", code => {
      this.exitCode = code;
      this.resolveWorkerExited();
      this.rpc.close(this.disconnectedError());
    });
    worker.unref();
  }
  private disconnectedError(): Error {
    if (this.intentionalClose) return new Error("Worker RPC closed");
    if (this.exitCode === undefined) {
      const error = new Error(`Worker output closed while its thread was still running (backend=local-thread, threadId=${this.threadId})`);
      error.name = "WorkerTransportClosedError";
      Object.assign(error, { code: "WORKER_OUTPUT_CLOSED", backend: "local-thread", threadId: this.threadId });
      return error;
    }
    return Object.assign(new Error(`Worker thread exited (code=${this.exitCode})`), {
      name: "WorkerThreadExitedError", code: "WORKER_THREAD_EXITED", exitCode: this.exitCode,
      backend: "local-thread", threadId: this.threadId
    });
  }
  private async waitForDisconnectError(): Promise<Error> {
    if (this.intentionalClose) return new Error("Worker RPC closed");
    if (this.exitCode === undefined) await new Promise<void>(resolve => {
      let settled = false;
      const finish = () => { if (settled) return; settled = true; clearTimeout(timer); resolve(); };
      const timer = setTimeout(finish, 1000); timer.unref();
      void this.workerExited.then(finish);
    });
    return this.disconnectedError();
  }
  private notifyClosed(error: Error): void {
    if (this.closeError) return;
    this.closeError = error;
    this.closeListener?.(error);
  }
  private syncReferences(): void {
    const required = this.retainCount > 0 || this.rpcActive;
    if (required === this.referenced) return;
    this.referenced = required;
    if (required) { this.worker.ref(); this.transport.ref(); }
    else { this.worker.unref(); this.transport.unref(); }
  }
  retain(): () => void {
    this.retainCount++;
    this.syncReferences();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.retainCount > 0) this.retainCount--;
      this.syncReferences();
    };
  }
  static async start(handler: RpcHandler): Promise<LocalExtensionWorker> {
    const source = join(appDir, "core/security/worker-entry.ts");
    const entry = !runningCompiledServer && existsSync(source) ? source : join(buildDir, "server/security-worker.mjs");
    const channel = new MessageChannel();
    const worker = new Worker(entry, { workerData: { transport: "message", port: channel.port2 }, transferList: [channel.port2],
      stdout: true, stderr: true, env: { ...process.env, PINORY_RUNNER_MANAGED: "1" }, execArgv: ["--experimental-strip-types"] });
    return new LocalExtensionWorker(worker, channel.port1, handler);
  }
  close(): Promise<void> {
    this.intentionalClose = true;
    return this.closing ??= this.worker.terminate().then(async () => {
      this.rpc.close();
      // Worker messages are delivered before its exit event. Even a forced
      // termination therefore leaves the supervisor with its child ownership.
      await Promise.allSettled([...this.children].map(terminateExtensionChildTree)); this.children.clear();
    });
  }
}
