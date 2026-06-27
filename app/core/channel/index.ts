import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateSessionPathCache, resolveSessionPath } from "../session-reader.ts";
import { appDir, buildDir } from "../paths.ts";
import { pathKey } from "../path-utils.ts";
import { createPiAgentUiEnvironment } from "../runtime-env.ts";

export type ChannelRunRecord = Record<string, unknown>;

export const CHANNEL_NOTIFY_EVENT = "piagentui:channel-notify";

export type ChannelNotifyDelivery = {
  channelId: string;
  status: "sent" | "skipped" | "error";
  message: string;
  targetId?: string;
  targetLabel?: string;
};

export type ChannelNotifyResult = {
  delivered: boolean;
  message: string;
  deliveries: ChannelNotifyDelivery[];
};

export type ChannelNotifyRequest = {
  cwd: string;
  text: string;
  channelId?: string;
  target?: ChannelNotificationTarget;
  taskId?: string;
  runId?: string;
  respond?: (result: ChannelNotifyResult) => void;
};

export type ChannelNotificationTarget = {
  channelId: string;
  targetId: string;
  participantId: string;
  updatedAt: string;
  groupId?: string;
  contextToken?: string;
  lastMessageId?: string;
  targetLabel?: string;
};

export type ChannelTextReplyOptions = {
  cwd: string;
  channelId: string;
  participantId: string;
  prompt: string;
  timeoutMs: number;
  modelPatterns?: string[];
  sessionPrefix?: string;
  sessionScope?: string;
  workerEnv?: string;
};

export type ChannelControlOptions = {
  cwd: string;
  channelId: string;
  participantId: string;
  timeoutMs: number;
  modelPatterns?: string[];
  sessionPrefix?: string;
  sessionScope?: string;
  workerEnv?: string;
};

export type ChannelReplyWorkerRetainOptions = {
  cwd: string;
  workerEnv?: string;
};

type ChannelWorkerResponse = {
  id?: unknown;
  ok?: unknown;
  text?: unknown;
  error?: unknown;
};

type ChannelWorkerCommand = "prompt" | "compact";

type PendingReply = {
  resolve: (text: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type ChannelReplyWorker = {
  key: string;
  cwd: string;
  child: ChildProcessWithoutNullStreams;
  nextId: number;
  pending: Map<string, PendingReply>;
  stdoutBuffer: string;
  stderr: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  holdCount: number;
  closed: boolean;
};

type ChannelWorkerExecutable = {
  args: string[];
};

const channelReplyWorkers = new Map<string, ChannelReplyWorker>();
const channelReplyWorkerIdleMs = 300_000;
const maxWorkerStderrLength = 4000;

export function channelDataDir(cwd: string, pluginId: string, channelId: string): string {
  return path.join(cwd, ".pi", "data", pluginId, safeId(channelId));
}

export function readChannelNotificationTarget(dir: string): ChannelNotificationTarget | null {
  const target = readJsonFile<ChannelNotificationTarget>(path.join(dir, "notification-target.json"));
  if (!target || typeof target.channelId !== "string" || typeof target.targetId !== "string") return null;
  if (typeof target.participantId !== "string" || typeof target.updatedAt !== "string") return null;
  return target;
}

export function writeChannelNotificationTarget(dir: string, target: ChannelNotificationTarget): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "notification-target.json"), `${JSON.stringify(target, null, 2)}\n`, "utf8");
}

function readProcessedMessageKeys(dir: string): Set<string> {
  const parsed = readJsonFile<string[]>(path.join(dir, "processed-messages.json"));
  return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
}

export function claimMessageForProcessing(dir: string, key: string): boolean {
  const processed = readProcessedMessageKeys(dir);
  if (processed.has(key)) return false;

  const lockDir = path.join(dir, "processed-locks");
  mkdirSync(lockDir, { recursive: true });
  const lockPath = path.join(lockDir, `${safeId(key)}.lock`);
  try {
    const fd = openSync(lockPath, "wx");
    closeSync(fd);
  } catch {
    return false;
  }

  const latest = readProcessedMessageKeys(dir);
  if (latest.has(key)) return false;
  markMessageProcessed(dir, latest, key);
  return true;
}

function markMessageProcessed(dir: string, processed: Set<string>, key: string): void {
  if (processed.has(key)) return;
  processed.add(key);
  while (processed.size > 500) {
    const oldest = processed.values().next().value as string | undefined;
    if (!oldest) break;
    processed.delete(oldest);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "processed-messages.json"), `${JSON.stringify([...processed], null, 2)}\n`, "utf8");
}

export function channelMessageKey(params: {
  id?: string | number;
  seq?: string | number;
  fallback: unknown;
}): string {
  if (params.id !== undefined) return `id:${params.id}`;
  if (params.seq !== undefined) return `seq:${params.seq}`;
  return `hash:${createHash("sha1").update(JSON.stringify(params.fallback)).digest("hex")}`;
}

export function appendChannelRun(dir: string, run: ChannelRunRecord): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(path.join(dir, "runs.jsonl"), `${JSON.stringify({
    createdAt: new Date().toISOString(),
    ...run
  })}\n`, "utf8");
}

export async function runChannelTextReply(options: ChannelTextReplyOptions): Promise<string> {
  const modelPatterns = normalizeModelPatterns(options.modelPatterns);
  const attempts = modelPatterns.length > 0 ? modelPatterns : [undefined];
  const errors: string[] = [];
  for (const modelPattern of attempts) {
    try {
      return await runChannelTextReplyAttempt(options, modelPattern);
    } catch (error) {
      const label = modelPattern ? `模型 ${modelPattern}` : "默认模型";
      errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(errors.join("\n"));
}

function runChannelTextReplyAttempt(options: ChannelTextReplyOptions, modelPattern: string | undefined): Promise<string> {
  const worker = getChannelReplyWorker(options);
  return sendChannelWorkerRequest(worker, "prompt", options, modelPattern);
}

export async function runChannelCompact(options: ChannelControlOptions): Promise<string> {
  const modelPatterns = normalizeModelPatterns(options.modelPatterns);
  const attempts = modelPatterns.length > 0 ? modelPatterns : [undefined];
  const errors: string[] = [];
  for (const modelPattern of attempts) {
    try {
      const worker = getChannelReplyWorker(options);
      return await sendChannelWorkerRequest(worker, "compact", options, modelPattern);
    } catch (error) {
      const label = modelPattern ? `模型 ${modelPattern}` : "默认模型";
      errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(errors.join("\n"));
}

export async function resetChannelSession(options: ChannelControlOptions): Promise<boolean> {
  shutdownChannelReplyWorkers(options.cwd, options.workerEnv);
  const sessionId = channelSessionId({
    cwd: options.cwd,
    channelId: options.channelId,
    participantId: options.participantId,
    sessionPrefix: options.sessionPrefix,
    sessionScope: options.sessionScope
  });
  const sessionFile = await resolveSessionPath(sessionId);
  if (!sessionFile) return false;
  rmSync(sessionFile, { force: true });
  invalidateSessionPathCache(sessionId);
  return true;
}

function getChannelReplyWorker(options: ChannelReplyWorkerRetainOptions): ChannelReplyWorker {
  const executable = resolveChannelWorkerExecutable();
  if (!executable) {
    throw new Error("PiAgentUI channel worker does not exist");
  }

  const key = channelReplyWorkerKey(options);
  const existing = channelReplyWorkers.get(key);
  if (existing && !existing.closed && existing.child.exitCode === null) {
    clearChannelReplyWorkerIdleTimer(existing);
    return existing;
  }

  const child = spawn(process.execPath, executable.args, {
    cwd: options.cwd,
    env: channelWorkerEnv(options.workerEnv),
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const worker: ChannelReplyWorker = {
    key,
    cwd: path.resolve(options.cwd),
    child,
    nextId: 0,
    pending: new Map(),
    stdoutBuffer: "",
    stderr: "",
    idleTimer: null,
    holdCount: 0,
    closed: false
  };
  channelReplyWorkers.set(key, worker);

  child.stdout.on("data", (chunk: Buffer) => {
    handleChannelWorkerStdout(worker, chunk.toString("utf8"));
  });
  child.stderr.on("data", (chunk: Buffer) => {
    worker.stderr = trimWorkerStderr(worker.stderr + chunk.toString("utf8"));
  });
  child.on("error", (error) => {
    closeChannelReplyWorker(worker, error);
  });
  child.on("close", (code) => {
    closeChannelReplyWorker(worker, new Error((worker.stderr || `channel 回复 worker 退出：${code}`).slice(-1000)));
  });

  return worker;
}

function resolveChannelWorkerExecutable(): ChannelWorkerExecutable | undefined {
  const compiledPath = path.join(buildDir, "server", "channel-worker.js");
  if (existsSync(compiledPath)) return { args: [compiledPath] };
  const sourcePath = path.join(appDir, "core", "channel", "worker.ts");
  if (existsSync(sourcePath)) return { args: ["--experimental-strip-types", sourcePath] };
  return undefined;
}

export function retainChannelReplyWorker(options: ChannelReplyWorkerRetainOptions): () => void {
  const worker = getChannelReplyWorker(options);
  worker.holdCount += 1;
  clearChannelReplyWorkerIdleTimer(worker);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    worker.holdCount = Math.max(worker.holdCount - 1, 0);
    scheduleChannelReplyWorkerIdle(worker);
  };
}

function sendChannelWorkerRequest(
  worker: ChannelReplyWorker,
  command: ChannelWorkerCommand,
  options: ChannelTextReplyOptions | ChannelControlOptions,
  modelPattern: string | undefined
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (worker.closed || worker.child.exitCode !== null || worker.child.stdin.destroyed) {
      rejectPromise(new Error("channel reply worker is closed"));
      return;
    }

    const sessionId = channelSessionId({
      cwd: options.cwd,
      channelId: options.channelId,
      participantId: options.participantId,
      sessionPrefix: options.sessionPrefix,
      sessionScope: options.sessionScope
    });
    const id = `${Date.now().toString(36)}-${++worker.nextId}`;
    const timer = setTimeout(() => {
      worker.pending.delete(id);
      rejectPromise(new Error("channel 回复超时"));
      stopChannelReplyWorker(worker);
    }, options.timeoutMs);
    worker.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });

    const payload = JSON.stringify({
      id,
      command,
      cwd: options.cwd,
      sessionId,
      ...("prompt" in options ? { prompt: options.prompt } : {}),
      modelPattern
    });

    try {
      worker.child.stdin.write(`${payload}\n`);
    } catch (error) {
      clearTimeout(timer);
      worker.pending.delete(id);
      rejectPromise(error);
      stopChannelReplyWorker(worker);
    }
  });
}

function handleChannelWorkerStdout(worker: ChannelReplyWorker, chunk: string): void {
  worker.stdoutBuffer += chunk;
  let newlineIndex = worker.stdoutBuffer.indexOf("\n");
  while (newlineIndex >= 0) {
    const line = worker.stdoutBuffer.slice(0, newlineIndex).trim();
    worker.stdoutBuffer = worker.stdoutBuffer.slice(newlineIndex + 1);
    if (line) handleChannelWorkerLine(worker, line);
    newlineIndex = worker.stdoutBuffer.indexOf("\n");
  }
  if (worker.stdoutBuffer.length > 1_000_000) {
    worker.stdoutBuffer = worker.stdoutBuffer.slice(-1000);
  }
}

function handleChannelWorkerLine(worker: ChannelReplyWorker, line: string): void {
  let response: ChannelWorkerResponse;
  try {
    response = JSON.parse(line) as ChannelWorkerResponse;
  } catch {
    worker.stderr = trimWorkerStderr(`${worker.stderr}\n${line}`);
    return;
  }

  if (typeof response.id !== "string") return;
  const pending = worker.pending.get(response.id);
  if (!pending) return;
  worker.pending.delete(response.id);
  clearTimeout(pending.timer);
  scheduleChannelReplyWorkerIdle(worker);

  if (response.ok === true) {
    pending.resolve(typeof response.text === "string" ? response.text : "");
    return;
  }
  pending.reject(new Error(typeof response.error === "string" ? response.error : "channel 回复失败"));
}

function closeChannelReplyWorker(worker: ChannelReplyWorker, error: Error): void {
  if (worker.closed) return;
  worker.closed = true;
  clearChannelReplyWorkerIdleTimer(worker);
  channelReplyWorkers.delete(worker.key);
  for (const pending of worker.pending.values()) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  worker.pending.clear();
}

function stopChannelReplyWorker(worker: ChannelReplyWorker): void {
  if (worker.closed) return;
  worker.closed = true;
  clearChannelReplyWorkerIdleTimer(worker);
  channelReplyWorkers.delete(worker.key);
  for (const pending of worker.pending.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error("channel reply worker is closed"));
  }
  worker.pending.clear();
  worker.child.kill();
}

function scheduleChannelReplyWorkerIdle(worker: ChannelReplyWorker): void {
  clearChannelReplyWorkerIdleTimer(worker);
  if (worker.pending.size > 0 || worker.holdCount > 0 || worker.closed) return;
  worker.idleTimer = setTimeout(() => {
    if (worker.pending.size === 0 && worker.holdCount === 0) stopChannelReplyWorker(worker);
  }, channelReplyWorkerIdleMs);
}

function clearChannelReplyWorkerIdleTimer(worker: ChannelReplyWorker): void {
  if (!worker.idleTimer) return;
  clearTimeout(worker.idleTimer);
  worker.idleTimer = null;
}

export function shutdownChannelReplyWorkers(cwd?: string, workerEnv?: string): void {
  const normalizedCwd = cwd ? pathKey(cwd) : undefined;
  const expectedKey = cwd && workerEnv ? channelReplyWorkerKey({ cwd, workerEnv }) : undefined;
  for (const worker of [...channelReplyWorkers.values()]) {
    if (normalizedCwd && pathKey(worker.cwd) !== normalizedCwd) continue;
    if (expectedKey && worker.key !== expectedKey) continue;
    stopChannelReplyWorker(worker);
  }
}

function channelReplyWorkerKey(options: ChannelReplyWorkerRetainOptions): string {
  return `${pathKey(options.cwd)}|${options.workerEnv ?? ""}`;
}

function trimWorkerStderr(value: string): string {
  return value.length > maxWorkerStderrLength ? value.slice(-maxWorkerStderrLength) : value;
}

function normalizeModelPatterns(patterns: string[] | undefined): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const pattern of patterns ?? []) {
    const trimmed = pattern.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function channelSessionId(params: {
  cwd: string;
  channelId: string;
  participantId: string;
  sessionPrefix?: string;
  sessionScope?: string;
}): string {
  const prefix = params.sessionPrefix?.trim() || params.channelId;
  const base = `${safeId(prefix)}-${projectKey(params.cwd)}-${safeId(params.participantId)}`;
  const scope = params.sessionScope?.trim();
  return scope ? `${base}-${safeId(scope)}` : base;
}

function channelWorkerEnv(workerEnv: string | undefined): NodeJS.ProcessEnv {
  return createPiAgentUiEnvironment({
    PIAGENTUI_CHANNEL_WORKER: "1",
    ...(workerEnv ? { [workerEnv]: "1" } : {}),
    FORCE_COLOR: "0"
  });
}

function projectKey(cwd: string): string {
  return createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 10);
}

function safeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "default";
}

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}
