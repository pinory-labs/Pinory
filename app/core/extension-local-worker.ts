import { MessageChannel, Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appDir, buildDir } from "./paths.ts";
import { WorkerRpc, type RpcHandler } from "./security/worker-rpc.ts";
import { createMessagePortStreams } from "./security/worker-message-transport.ts";
import { terminateExtensionChildTree, type ExtensionChildEvent } from "./security/extension-child-processes.ts";

/** A disposable module cache for trusted package code; not a security sandbox. */
export class LocalExtensionWorker {
  readonly rpc: WorkerRpc;
  readonly pid = process.pid;
  onclose?: () => void;
  private closing?: Promise<void>;
  private readonly worker: Worker;
  private readonly children = new Set<number>();
  private retainCount = 0;
  private rpcActive = false;
  private referenced = false;
  private readonly transport: ReturnType<typeof createMessagePortStreams>;
  private constructor(worker: Worker, port: MessageChannel["port1"], handler: RpcHandler) {
    this.worker = worker;
    worker.on("message", (event: ExtensionChildEvent) => {
      if (!Number.isSafeInteger(event?.pid) || event.pid <= 0 || event.pid === process.pid) return;
      if (event.type === "pinory.child.spawn") this.children.add(event.pid);
      else if (event.type === "pinory.child.exit") this.children.delete(event.pid);
    });
    const streams = this.transport = createMessagePortStreams(port);
    this.rpc = new WorkerRpc(streams.input, streams.output, handler, 16 * 1024 * 1024);
    this.rpc.onactivity = active => { this.rpcActive = active; this.syncReferences(); };
    this.rpc.onclose = () => { this.onclose?.(); void this.close(); };
    worker.once("error", error => this.rpc.close(error));
    worker.once("exit", () => this.rpc.close());
    worker.unref();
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
    const entry = existsSync(source) ? source : join(buildDir, "server/security-worker.mjs");
    const channel = new MessageChannel();
    const worker = new Worker(entry, { workerData: { transport: "message", port: channel.port2 }, transferList: [channel.port2],
      stdout: true, stderr: true, env: { ...process.env, PINORY_RUNNER_MANAGED: "1" }, execArgv: ["--experimental-strip-types"] });
    return new LocalExtensionWorker(worker, channel.port1, handler);
  }
  close(): Promise<void> {
    return this.closing ??= this.worker.terminate().then(async () => {
      this.rpc.close();
      // Worker messages are delivered before its exit event. Even a forced
      // termination therefore leaves the supervisor with its child ownership.
      await Promise.allSettled([...this.children].map(terminateExtensionChildTree)); this.children.clear();
    });
  }
}
