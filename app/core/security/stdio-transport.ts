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
  private started = false;
  private closed = false;
  private closeEmitted = false;
  private readonly messageListeners = new Set<(message: JsonRpcMessage) => void>();
  private readonly errorListeners = new Set<(error: Error) => void>();
  private readonly closeListeners = new Set<() => void>();

  constructor(options: RunnerStdioOptions) { this.options = options; }
  get pid(): number | undefined { return this.managed?.processPid ?? this.managed?.child.pid; }

  async start(): Promise<void> {
    if (this.started) return;
    if (this.closed) throw new Error("MCP stdio transport is closed");
    this.started = true;
    try {
      this.managed = await startRunnerStdio(this.options);
      wireRunnerOutput(this.managed, this.options, (message) => this.emitMessage(message), (error) => this.emitError(error), () => this.emitClose());
    } catch (error) {
      this.started = false;
      this.emitError(toError(error));
      throw error;
    }
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (!this.managed || this.closed) throw new Error("MCP stdio transport is not running");
    const line = `${JSON.stringify(message)}\n`;
    const max = this.options.maxMessageBytes ?? 10 * 1024 * 1024;
    if (Buffer.byteLength(line) > max) throw new Error("MCP message exceeds the configured limit");
    await writeStdin(this.managed.child.stdin, line);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const managed = this.managed;
    await managed?.terminate();
    this.managed = undefined;
    this.emitClose();
  }

  onMessage(listener: (message: JsonRpcMessage) => void): () => void { this.messageListeners.add(listener); return () => this.messageListeners.delete(listener); }
  onError(listener: (error: Error) => void): () => void { this.errorListeners.add(listener); return () => this.errorListeners.delete(listener); }
  onClose(listener: () => void): () => void { this.closeListeners.add(listener); return () => this.closeListeners.delete(listener); }

  private emitMessage(message: JsonRpcMessage): void { for (const listener of this.messageListeners) listener(message); }
  private emitError(error: Error): void { for (const listener of this.errorListeners) listener(error); }
  private emitClose(): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    for (const listener of this.closeListeners) listener();
  }
}

/** Adapter for @modelcontextprotocol/client's Transport interface. */
export function createRunnerSdkStdioTransport(options: RunnerStdioOptions): {
  start: () => Promise<void>;
  send: (message: unknown) => Promise<void>;
  close: () => Promise<void>;
  stderr: PassThrough;
  get pid(): number | undefined;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: unknown) => void;
} {
  const stderr = new PassThrough();
  const pi = new RunnerPiStdioTransport({ ...options, onStderr: (chunk) => { stderr.write(chunk); options.onStderr?.(chunk); } });
  pi.onMessage((message) => transport.onmessage?.(message));
  pi.onError((error) => transport.onerror?.(error));
  pi.onClose(() => transport.onclose?.());
  const transport = {
    start: () => pi.start(),
    send: (message: unknown) => pi.send(message as JsonRpcMessage),
    close: () => pi.close(),
    stderr,
    get pid() { return pi.pid; },
    onclose: undefined as (() => void) | undefined,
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
  onClose: () => void
): void {
  const max = options.maxMessageBytes ?? 10 * 1024 * 1024;
  let buffer = "";
  managed.child.stdout.on("data", (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    buffer += text;
    if (Buffer.byteLength(buffer) > max * 2) { onError(new Error("MCP stdio buffer exceeds the configured limit")); void managed.terminate(); return; }
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try { onMessage(JSON.parse(line) as JsonRpcMessage); }
      catch (error) { onError(toError(error)); void managed.terminate(); return; }
    }
  });
  managed.child.on("error", onError);
  managed.child.on("close", onClose);
}

function writeStdin(stdin: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => { stdin.off("error", onError); reject(error); };
    stdin.once("error", onError);
    stdin.write(text, "utf8", () => { stdin.off("error", onError); resolve(); });
  });
}

function toError(error: unknown): Error { return error instanceof Error ? error : new Error(String(error)); }
