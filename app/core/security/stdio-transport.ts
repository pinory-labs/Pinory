import { PassThrough } from "node:stream";
import type { JsonRpcMessage } from "@earendil-works/pi-mcp";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { ExecutionRunner, type AuthorizedExecution, type ManagedExecutionProcess, type CommandExecutionRequest } from "./runner.ts";
import type { ExecutionConstraints } from "./types.ts";
import type { CapabilityBroker } from "./broker.ts";

export type RunnerStdioOptions = {
  broker: CapabilityBroker;
  projectDir: string;
  command: string;
  args?: readonly string[];
  cwd?: string;
  env?: Record<string, string>;
  readOnlyMounts?: CommandExecutionRequest["readOnlyMounts"];
  dependencyUses?: CommandExecutionRequest["dependencyUses"];
  writableMounts?: CommandExecutionRequest["writableMounts"];
  authorization?: AuthorizedExecution;
  constraints?: ExecutionConstraints;
  sessionId?: string;
  taskId?: string;
  signal?: AbortSignal;
  maxMessageBytes?: number;
  onStderr?: (chunk: string) => void;
};

export type RunnerStdioProcess = ManagedExecutionProcess;

/** A line-delimited JSON-RPC transport whose child is always created by ExecutionRunner. */
export class RunnerPiStdioTransport {
  readonly options: Readonly<RunnerStdioOptions>;
  private managed?: ManagedExecutionProcess;
  private starting?: Promise<void>;
  private closing?: Promise<void>;
  private started = false;
  private closed = false;
  private closeEmitted = false;
  private readonly messageListeners = new Set<(message: JsonRpcMessage) => void>();
  private readonly errorListeners = new Set<(error: Error) => void>();
  private readonly closeListeners = new Set<(error?: Error) => void>();
  private readonly pendingRequests = new Set<string>();

  constructor(options: RunnerStdioOptions) { this.options = options; }
  get pid(): number | undefined { return this.closed ? undefined : this.managed?.processPid ?? this.managed?.child.pid; }

  async start(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.closed) throw new Error("MCP stdio transport is closed");
    if (this.started) return;
    this.started = true;
    this.starting = (async () => {
      try {
        const managed = await startRunnerStdio(this.options);
        this.managed = managed;
        managed.control?.update({ kind: "service", label: "MCP stdio", stop: () => this.close(),
          activity: () => ({ busy: this.pendingRequests.size > 0, requests: this.pendingRequests.size }) });
        if (this.closed) {
          await managed.terminate();
          this.managed = undefined;
          throw new Error("MCP stdio transport closed during startup");
        }
        wireRunnerOutput(managed, this.options, (message) => this.emitMessage(message), (error) => this.emitError(error),
          error => {
            this.emitClose(error);
            void this.close().catch(error => this.emitError(toError(error)));
          }, () => this.closed);
      } catch (error) {
        this.started = false;
        this.emitError(toError(error));
        throw error;
      }
    })().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (!this.managed || this.closed) throw new Error("MCP stdio transport is not running");
    const line = `${JSON.stringify(message)}\n`;
    const max = this.options.maxMessageBytes ?? 10 * 1024 * 1024;
    if (Buffer.byteLength(line) > max) throw new Error("MCP message exceeds the configured limit");
    const id = "id" in message ? message.id : undefined;
    const key = id !== undefined && id !== null ? JSON.stringify(id) : undefined;
    const request = "method" in message;
    if (key) { if (request) this.trackRequest(`out:${key}`); else this.pendingRequests.delete(`in:${key}`); }
    try { await writeStdin(this.managed.child.stdin, line); }
    catch (error) { if (key && request) this.pendingRequests.delete(`out:${key}`); throw error; }
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    // A close event only ends the protocol. Cleanup must still finish, even
    // after an unexpected exit or while startup is returning a late process.
    const closing = (async () => {
      await this.starting?.catch(() => {});
      await this.managed?.terminate();
      this.managed = undefined;
      this.pendingRequests.clear();
      this.emitClose();
    })();
    this.closing = closing;
    try { await closing; }
    catch (error) { if (this.closing === closing) this.closing = undefined; throw error; }
  }

  onMessage(listener: (message: JsonRpcMessage) => void): () => void { this.messageListeners.add(listener); return () => this.messageListeners.delete(listener); }
  onError(listener: (error: Error) => void): () => void { this.errorListeners.add(listener); return () => this.errorListeners.delete(listener); }
  onClose(listener: (error?: Error) => void): () => void { this.closeListeners.add(listener); return () => this.closeListeners.delete(listener); }

  private emitMessage(message: JsonRpcMessage): void {
    const id = "id" in message ? message.id : undefined;
    if (id !== undefined && id !== null) {
      const key = JSON.stringify(id);
      if ("method" in message) this.trackRequest(`in:${key}`); else this.pendingRequests.delete(`out:${key}`);
    }
    for (const listener of this.messageListeners) listener(message);
  }
  private trackRequest(key: string): void {
    if (key.length > 4096 || this.pendingRequests.size >= 1024 && !this.pendingRequests.has(key)) throw new Error("MCP pending requests exceed the managed transport limit");
    this.pendingRequests.add(key);
  }
  private emitError(error: Error): void { for (const listener of this.errorListeners) listener(error); }
  private emitClose(error?: Error): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.closed = true;
    for (const listener of this.closeListeners) listener(error);
  }
}

/** Adapter for @modelcontextprotocol/client's Transport interface. */
export function createRunnerSdkStdioTransport(options: RunnerStdioOptions): {
  start: () => Promise<void>;
  send: (message: unknown) => Promise<void>;
  close: () => Promise<void>;
  stderr: PassThrough;
  get pid(): number | undefined;
  onclose?: (error?: Error) => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: unknown) => void;
} {
  const stderr = new PassThrough();
  const pi = new RunnerPiStdioTransport({ ...options, onStderr: (chunk) => { stderr.write(chunk); options.onStderr?.(chunk); } });
  pi.onMessage((message) => transport.onmessage?.(message));
  pi.onError((error) => transport.onerror?.(error));
  pi.onClose(error => transport.onclose?.(error));
  const transport = {
    start: () => pi.start(),
    send: (message: unknown) => pi.send(message as JsonRpcMessage),
    close: () => pi.close(),
    stderr,
    get pid() { return pi.pid; },
    onclose: undefined as ((error?: Error) => void) | undefined,
    onerror: undefined as ((error: Error) => void) | undefined,
    onmessage: undefined as ((message: unknown) => void) | undefined
  };
  return transport;
}

async function startRunnerStdio(options: RunnerStdioOptions): Promise<ManagedExecutionProcess> {
  const authorization = options.authorization ?? await authorizeExecutionAsync({
    projectDir: options.projectDir,
    capability: "mcp-start",
    source: "mcp",
    operation: "stdio.start",
    resourceKind: "command",
    resource: options.command,
    command: options.command,
    sessionId: options.sessionId,
    taskId: options.taskId,
    signal: options.signal,
    constraints: options.constraints ?? { cwd: options.cwd ?? options.projectDir, roots: [options.projectDir] }
  });
  const runner = new ExecutionRunner(options.broker);
  const managed = await runner.start({
    executable: options.command,
    arguments: [...(options.args ?? [])],
    cwd: options.cwd ?? options.projectDir,
    env: options.env,
    readOnlyMounts: options.readOnlyMounts,
    dependencyUses: options.dependencyUses,
    writableMounts: options.writableMounts,
    authorization,
    signal: options.signal,
    persistentService: true,
    constraints: authorization.result.snapshot.effectiveConstraints
  });
  const stderr = managed.child.stderr;
  stderr.on("data", (chunk: Buffer | string) => options.onStderr?.(String(chunk)));
  return managed;
}

function wireRunnerOutput(
  managed: ManagedExecutionProcess,
  options: RunnerStdioOptions,
  onMessage: (message: JsonRpcMessage) => void,
  onError: (error: Error) => void,
  onClose: (error?: Error) => void,
  isIntentionalClose: () => boolean
): void {
  const max = options.maxMessageBytes ?? 10 * 1024 * 1024;
  let buffer = "";
  const fail = (error: Error) => { onError(error); onClose(error); };
  managed.child.stdout.on("data", (chunk: Buffer | string) => {
    if (isIntentionalClose()) return;
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    buffer += text;
    if (Buffer.byteLength(buffer) > max * 2) { fail(new Error("MCP stdio buffer exceeds the configured limit")); return; }
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try { onMessage(JSON.parse(line) as JsonRpcMessage); }
      catch (error) { fail(toError(error)); return; }
    }
  });
  managed.child.on("error", fail);
  managed.child.on("close", (code, signal) => onClose(isIntentionalClose() ? undefined : processExitError(managed, code, signal)));
}

function writeStdin(stdin: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => { stdin.off("error", onError); reject(error); };
    stdin.once("error", onError);
    stdin.write(text, "utf8", () => { stdin.off("error", onError); resolve(); });
  });
}

function toError(error: unknown): Error { return error instanceof Error ? error : new Error(String(error)); }

function processExitError(managed: ManagedExecutionProcess, code: number | null, signal: NodeJS.Signals | null): Error {
  const error = new Error(`MCP worker process exited (code=${code ?? "unknown"}, signal=${signal ?? "none"})`);
  error.name = "WorkerProcessExitedError";
  Object.assign(error, { code: "WORKER_PROCESS_EXITED", exitCode: code, signal, backend: managed.backend,
    pid: managed.processPid ?? managed.child.pid });
  return error;
}
