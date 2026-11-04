import { StringDecoder } from "node:string_decoder";
import { AsyncResource } from "node:async_hooks";
import type { Readable, Writable } from "node:stream";
import { activeTimer, beginUserWait, observeUserWait } from "../user-wait.ts";

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof activeTimer>; waiting: (value: boolean) => void; abort?: () => void };
export type RpcHandler = (method: string, params: any) => unknown | Promise<unknown>;

/** Bounded, bidirectional RPC. No reflective access to the host API. */
export class WorkerRpc {
  private sequence = 0;
  private readonly pending = new Map<number, Pending>();
  private buffer = "";
  private readonly decoder = new StringDecoder("utf8");
  private closed = false;
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly handler: RpcHandler;
  private readonly maxBytes: number;
  private readonly disconnectedError: () => Error | Promise<Error>;
  private closeListener?: (error: Error) => void;
  private terminalError?: Error;
  get onclose(): ((error: Error) => void) | undefined { return this.closeListener; }
  set onclose(listener: ((error: Error) => void) | undefined) {
    this.closeListener = listener;
    if (listener && this.terminalError) queueMicrotask(() => listener(this.terminalError!));
  }
  onactivity?: (active: boolean) => void;

  private notifyActivity(): void { this.onactivity?.(this.pending.size + this.active.size > 0); }

  constructor(input: Readable, output: Writable, handler: RpcHandler, maxBytes = 4 * 1024 * 1024,
    disconnectedError: () => Error | Promise<Error> = () => new Error("Worker disconnected")) {
    this.input = input; this.output = output; this.handler = handler; this.maxBytes = maxBytes; this.disconnectedError = disconnectedError;
    input.on("data", this.onData); input.once("end", this.onEnd); input.once("error", this.onError);
    output.on("error", this.onError);
    input.resume();
  }

  call<T = any>(method: string, params?: unknown, options?: { timeoutMs?: number | null; signal?: AbortSignal }): Promise<T> {
    if (this.closed) return Promise.reject(this.terminalError ?? new Error("Worker RPC is closed"));
    if (options?.signal?.aborted) return Promise.reject(new Error("Worker request aborted"));
    if (this.pending.size >= 128) return Promise.reject(new Error("Worker RPC has too many pending requests"));
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      let endWait: (() => void) | undefined;
      const waiting = AsyncResource.bind((value: boolean) => {
        if (value && !endWait) endWait = beginUserWait();
        else if (!value) { endWait?.(); endWait = undefined; }
        timer.waiting(value);
      });
      const timer = activeTimer(() => {
        this.pending.delete(id); this.notifyActivity(); removeAbort(); reject(new Error(`Worker request timed out: ${method}`));
        void this.send({ kind: "cancel", id }).catch(() => {});
      }, options?.timeoutMs === null ? null : options?.timeoutMs ?? 120_000);
      const onAbort = () => {
        timer.dispose(); this.pending.delete(id); this.notifyActivity(); removeAbort(); reject(new Error("Worker request aborted"));
        void this.send({ kind: "cancel", id }).catch(() => {});
      };
      const removeAbort = () => { waiting(false); options?.signal?.removeEventListener("abort", onAbort); };
      this.pending.set(id, { resolve, reject, timer, waiting, abort: removeAbort });
      this.notifyActivity();
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      if (options?.signal?.aborted) { onAbort(); return; }
      void this.send({ kind: "request", id, method, params }).catch(error => {
        timer.dispose(); this.pending.delete(id); this.notifyActivity(); removeAbort(); reject(error);
      });
    });
  }

  private readonly active = new Map<number, AbortController>();
  signalFor(id: number): AbortSignal | undefined { return this.active.get(id)?.signal; }
  private async receive(frame: any): Promise<void> {
    if (!frame || !Number.isSafeInteger(frame.id) || frame.id <= 0) throw new Error("Invalid worker RPC frame");
    if (frame.kind === "waiting") { this.pending.get(frame.id)?.waiting(frame.waiting === true); return; }
    if (frame.kind === "response") {
      const pending = this.pending.get(frame.id);
      if (!pending) return;
      this.pending.delete(frame.id); pending.timer.dispose(); pending.abort?.();
      this.notifyActivity();
      if (frame.error) {
        const error = new Error(String(frame.error.message).slice(0, 4096));
        error.name = String(frame.error.name ?? "Error");
        if (frame.error.code !== undefined) Object.assign(error, { code: frame.error.code });
        pending.reject(error);
      } else pending.resolve(frame.value);
      return;
    }
    if (frame.kind === "cancel") { this.active.get(frame.id)?.abort(); return; }
    if (frame.kind !== "request" || typeof frame.method !== "string" || this.active.size >= 128) throw new Error("Invalid worker RPC request");
    const controller = new AbortController(); this.active.set(frame.id, controller); this.notifyActivity();
    try {
      const value = await observeUserWait(waiting => { void this.send({ kind: "waiting", id: frame.id, waiting }).catch(() => {}); },
        () => this.handler(frame.method, { value: frame.params, signal: controller.signal }));
      await this.send({ kind: "response", id: frame.id, value });
    } catch (error) {
      const failure = error as Error & { code?: unknown };
      await this.send({ kind: "response", id: frame.id, error: { name: failure?.name, message: failure?.message ?? "Worker operation failed", code: failure?.code } });
    } finally { this.active.delete(frame.id); this.notifyActivity(); }
  }

  private readonly onData = (chunk: Buffer) => {
    this.buffer += this.decoder.write(chunk);
    while (!this.closed) {
      const end = this.buffer.indexOf("\n");
      if (end === -1) break;
      const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
      if (Buffer.byteLength(line) > this.maxBytes) { this.close(new Error("Worker frame exceeds limit")); return; }
      try { void this.receive(JSON.parse(line)).catch(error => this.close(error)); }
      catch (error) { this.close(error instanceof Error ? error : new Error("Invalid worker JSON")); }
    }
    if (Buffer.byteLength(this.buffer) > this.maxBytes) this.close(new Error("Worker buffer exceeds limit"));
  };
  private readonly onEnd = () => {
    void Promise.resolve().then(() => this.disconnectedError())
      .then(error => this.close(error), error => this.close(error instanceof Error ? error : new Error("Worker disconnected")));
  };
  private readonly onError = (error: Error) => this.close(error);
  private send(frame: unknown): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Worker RPC is closed"));
    const text = JSON.stringify(frame) + "\n";
    if (Buffer.byteLength(text) > this.maxBytes) return Promise.reject(new Error("Worker frame exceeds limit"));
    return new Promise((resolve, reject) => { this.output.write(text, error => error ? reject(error) : resolve()); });
  }
  close(error = new Error("Worker RPC closed")): void {
    if (this.closed) return; this.closed = true;
    this.terminalError = error;
    this.input.off("data", this.onData); this.input.off("end", this.onEnd); this.input.off("error", this.onError);
    // Retain the output error listener until the owning process tears down the pipe.
    for (const pending of this.pending.values()) { pending.timer.dispose(); pending.abort?.(); pending.reject(error); }
    this.pending.clear(); for (const controller of this.active.values()) controller.abort(); this.active.clear(); this.notifyActivity();
    this.closeListener?.(error);
  }
}
