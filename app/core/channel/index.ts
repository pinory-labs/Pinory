import { channelDataPath } from "../../../resources/extension-runtime/channel-data.ts";
import type { SandboxProcess } from "../security/sandbox/types.ts";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidateSessionPathCache, resolveSessionPath } from "../session-reader.ts";
import { notifySessionFileChanged, notifySessionRuntimeEvent } from "../session-events.ts";
import { appDir, buildDir } from "../paths.ts";
import { pathKey } from "../path-utils.ts";
import { createPinoryEnvironment } from "../runtime-env.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { getSecurityRuntime } from "../security/runtime.ts";
import { ExecutionRunner, type AuthorizedExecution, type ManagedExecutionProcess } from "../security/runner.ts";
import { currentSecurityContext } from "../security/context.ts";
import { defaultProjectAgentId, inProjectAgent, resolveProjectAgent } from "../project-agents.ts";
import { currentProjectAgent, withProjectAgent, type ProjectAgentContext } from "../agent-context.ts";
import { projectAgentState } from "../agent-state.ts";

export type ChannelRunRecord = Record<string, unknown>;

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

export type ChannelAttachment = {
  path: string;
  name?: string;
  mimeType?: string;
};

export type ChannelNotifyRequest = {
  cwd: string;
  text: string;
  attachments?: ChannelAttachment[];
  channelId?: string;
  target?: ChannelNotificationTarget;
  taskId?: string;
  runId?: string;
};

export type ChannelNotifyHandler = (request: ChannelNotifyRequest) => Promise<ChannelNotifyResult>;

type ChannelNotifyHandlerEntry = {
  cwd: string;
  pluginId: string;
  extensionKind?: "app" | "plugin";
  handler: ChannelNotifyHandler;
};

export type ChannelNotificationTarget = {
  pluginId?: string;
  extensionKind?: "app" | "plugin";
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
  agentId?: string;
  channelId: string;
  participantId: string;
  prompt: string;
  systemPrompt?: string;
  timeoutMs: number;
  modelPatterns?: string[];
  sessionPrefix?: string;
  sessionScope?: string;
  workerEnv?: string;
};

export type ChannelControlOptions = {
  cwd: string;
  agentId?: string;
  channelId: string;
  participantId: string;
  timeoutMs: number;
  modelPatterns?: string[];
  sessionPrefix?: string;
  sessionScope?: string;
  workerEnv?: string;
};

export type ChannelSlashCommandName = "help" | "new" | "reset" | "stop" | "compact";

export type ChannelSlashCommand = {
  name: ChannelSlashCommandName;
  args: string;
};

export type ChannelTurnContext = {
  systemPrompt?: string;
};

export type ChannelReply = {
  text: string;
  attachments: ChannelAttachment[];
};

export type ChannelReplyWorkerRetainOptions = {
  cwd: string;
  workerEnv?: string;
};

type ChannelWorkerResponse = {
  id?: unknown;
  ok?: unknown;
  text?: unknown;
  attachments?: unknown;
  error?: unknown;
  event?: unknown;
};

type ChannelWorkerCommand = "prompt" | "compact";

type PendingReply = {
  owner: ProjectAgentContext;
  resolve: (reply: ChannelReply) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  sessionId: string;
};

type ChannelReplyWorker = {
  key: string;
  cwd: string;
  child: SandboxProcess;
  nextId: number;
  pending: Map<string, PendingReply>;
  stdoutBuffer: string;
  stderr: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  holdCount: number;
  closed: boolean;
  managed: ManagedExecutionProcess;
  stopping?: Promise<void>;
};

type ChannelWorkerExecutable = {
  args: string[];
};

declare global {
  var __pinoryChannelNotifyHandlers: Map<string, ChannelNotifyHandlerEntry> | undefined;
}

const channelReplyWorkers = new Map<string, ChannelReplyWorker>();
const channelReplyWorkerStarts = new Map<string, Promise<ChannelReplyWorker>>();
const channelReplyWorkerHoldReservations = new Map<string, number>();
const channelReplyWorkerIdleMs = 300_000;
const maxWorkerStderrLength = 4000;
const channelSlashCommandNames = new Set<ChannelSlashCommandName>(["help", "new", "reset", "stop", "compact"]);

export function channelDataDir(cwd: string, pluginId: string, channelId: string, kind: "app" | "plugin" = "plugin"): string {
  return channelDataPath(cwd, pluginId, channelId, kind);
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

export function registerChannelNotifyHandler(options: {
  cwd: string;
  pluginId: string;
  extensionKind?: "app" | "plugin";
  handler: ChannelNotifyHandler;
}): () => void {
  const key = channelNotifyHandlerKey(options.cwd, options.pluginId, options.extensionKind);
  channelNotifyHandlers().set(key, {
    cwd: path.resolve(options.cwd),
    pluginId: options.pluginId,
    extensionKind: options.extensionKind ?? "plugin",
    handler: options.handler
  });
  return () => {
    channelNotifyHandlers().delete(key);
  };
}

export function unregisterChannelNotifyHandler(options: {
  cwd: string;
  pluginId: string;
  extensionKind?: "app" | "plugin";
}): void {
  channelNotifyHandlers().delete(channelNotifyHandlerKey(options.cwd, options.pluginId, options.extensionKind));
}

export async function sendChannelNotification(request: ChannelNotifyRequest): Promise<ChannelNotifyResult> {
  const targetPluginId = request.target?.pluginId?.trim();
  const handlers = [...channelNotifyHandlers().values()].filter((entry) => {
    if (pathKey(entry.cwd) !== pathKey(request.cwd)) return false;
    return !targetPluginId || entry.pluginId === targetPluginId && (entry.extensionKind ?? "plugin") === (request.target?.extensionKind ?? "plugin");
  });
  if (handlers.length === 0) {
    return { delivered: false, message: "channel plugin is not enabled", deliveries: [] };
  }

  const results = await Promise.allSettled(handlers.map((entry) => entry.handler(request)));
  const deliveries: ChannelNotifyDelivery[] = [];
  const messages: string[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") {
      deliveries.push(...result.value.deliveries);
      if (result.value.message) messages.push(result.value.message);
      continue;
    }
    messages.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
  }
  const delivered = deliveries.some((item) => item.status === "sent");
  return {
    delivered,
    message: messages.filter(Boolean).join("; ") || (delivered ? "channel notification sent" : "channel notification skipped"),
    deliveries
  };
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

function channelAgentId(options: ChannelTextReplyOptions | ChannelControlOptions): string {
  const project = resolveProjectAgent(options.cwd, options.agentId ?? defaultProjectAgentId(options.cwd));
  if (!project.projectId) return project.agentId;
  const sessionId = channelSessionId(options), db = projectAgentState(options.cwd);
  const key = JSON.stringify(["channel", options.channelId, options.participantId, options.sessionPrefix ?? "", options.sessionScope ?? "", options.agentId ?? "default-route"]);
  const bound = db.prepare("SELECT agent_id FROM bindings WHERE identity=?").get(key);
  if (bound) return resolveProjectAgent(options.cwd, String(bound.agent_id)).agentId;
  const id = resolveProjectAgent(options.cwd, options.agentId ?? defaultProjectAgentId(options.cwd)).agentId;
  db.prepare("INSERT INTO bindings VALUES (?,?,?,1)").run(key, id, sessionId);
  return id;
}
export async function runChannelTextReply(options: ChannelTextReplyOptions): Promise<string> {
  const reply = await runChannelReply(options);
  return reply.text;
}

export async function runChannelReply(options: ChannelTextReplyOptions): Promise<ChannelReply> {
  const agentId = channelAgentId(options);
  if (currentProjectAgent(options.cwd)?.agentId !== agentId) return inProjectAgent(options.cwd, agentId, () => runChannelReply({ ...options, agentId }));
  const modelPatterns = normalizeModelPatterns(options.modelPatterns);
  const attempts = modelPatterns.length > 0 ? modelPatterns : [undefined];
  const errors: string[] = [];
  for (const modelPattern of attempts) {
    currentSecurityContext()?.signal?.throwIfAborted();
    try {
      return await runChannelReplyAttempt(options, modelPattern);
    } catch (error) {
      currentSecurityContext()?.signal?.throwIfAborted();
      const label = modelPattern ? `模型 ${modelPattern}` : "默认模型";
      errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(errors.join("\n"));
}

async function runChannelReplyAttempt(options: ChannelTextReplyOptions, modelPattern: string | undefined): Promise<ChannelReply> {
  const authorization = await ensureChannelReplyWorkerAuthorized(options);
  const worker = await getChannelReplyWorker(options, authorization);
  return sendChannelWorkerRequest(worker, "prompt", options, modelPattern);
}

export async function runChannelCompact(options: ChannelControlOptions): Promise<string> {
  const agentId = channelAgentId(options);
  if (currentProjectAgent(options.cwd)?.agentId !== agentId) return inProjectAgent(options.cwd, agentId, () => runChannelCompact({ ...options, agentId }));
  const modelPatterns = normalizeModelPatterns(options.modelPatterns);
  const attempts = modelPatterns.length > 0 ? modelPatterns : [undefined];
  const errors: string[] = [];
  for (const modelPattern of attempts) {
    currentSecurityContext()?.signal?.throwIfAborted();
    try {
      const authorization = await ensureChannelReplyWorkerAuthorized(options);
      const worker = await getChannelReplyWorker(options, authorization);
      return (await sendChannelWorkerRequest(worker, "compact", options, modelPattern)).text;
    } catch (error) {
      currentSecurityContext()?.signal?.throwIfAborted();
      const label = modelPattern ? `模型 ${modelPattern}` : "默认模型";
      errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(errors.join("\n"));
}

export async function resetChannelSession(options: ChannelControlOptions): Promise<boolean> {
  const agentId = channelAgentId(options);
  if (currentProjectAgent(options.cwd)?.agentId !== agentId) return inProjectAgent(options.cwd, agentId, () => resetChannelSession({ ...options, agentId }));
  shutdownChannelReplyWorkers(options.cwd, options.workerEnv);
  const sessionId = channelSessionId({
    cwd: options.cwd,
    channelId: options.channelId,
    participantId: options.participantId,
    sessionPrefix: options.sessionPrefix,
    sessionScope: options.sessionScope
  });
  const sessionFile = await resolveSessionPath(sessionId, options.cwd);
  if (!sessionFile) return false;
  rmSync(sessionFile, { force: true });
  invalidateSessionPathCache(sessionId, options.cwd);
  return true;
}

async function getChannelReplyWorker(options: ChannelReplyWorkerRetainOptions, authorization: AuthorizedExecution | undefined): Promise<ChannelReplyWorker> {
  const executable = resolveChannelWorkerExecutable();
  if (!executable) {
    throw new Error("Pinory channel worker does not exist");
  }

  const key = channelReplyWorkerKey(options);
  const existing = channelReplyWorkers.get(key);
  if (existing && !existing.closed && existing.child.exitCode === null) {
    clearChannelReplyWorkerIdleTimer(existing);
    return existing;
  }
  const starting = channelReplyWorkerStarts.get(key);
  if (starting) return await starting;
  if (!authorization) throw new Error("channel worker authorization is missing");
  const creation = createChannelReplyWorker(options, executable, authorization, key);
  channelReplyWorkerStarts.set(key, creation);
  try { return await creation; }
  finally { if (channelReplyWorkerStarts.get(key) === creation) channelReplyWorkerStarts.delete(key); }
}

async function createChannelReplyWorker(options: ChannelReplyWorkerRetainOptions, executable: ChannelWorkerExecutable,
  authorization: AuthorizedExecution, key: string): Promise<ChannelReplyWorker> {
  const managed = await awaitManagedChannelWorker(options, executable, authorization);
  const child = managed.child;
  const worker: ChannelReplyWorker = {
    key,
    cwd: path.resolve(options.cwd),
    child,
    nextId: 0,
    pending: new Map(),
    stdoutBuffer: "",
    stderr: "",
    idleTimer: null,
    holdCount: channelReplyWorkerHoldReservations.get(key) ?? 0,
    closed: false,
    managed
  };
  channelReplyWorkerHoldReservations.delete(key);
  channelReplyWorkers.set(key, worker);

  child.stdout.on("data", (chunk: Buffer) => {
    handleChannelWorkerStdout(worker, chunk.toString("utf8"));
  });
  child.stderr.on("data", (chunk: Buffer) => {
    worker.stderr = trimWorkerStderr(worker.stderr + chunk.toString("utf8"));
  });
  child.on("error", (error) => {
    closeChannelReplyWorker(worker, error);
    void managed.cleanup();
  });
  child.on("close", (code) => {
    closeChannelReplyWorker(worker, new Error((worker.stderr || `channel 回复 worker 退出：${code}`).slice(-1000)));
    void managed.cleanup();
  });

  return worker;
}

async function awaitManagedChannelWorker(
  options: ChannelReplyWorkerRetainOptions,
  executable: ChannelWorkerExecutable,
  authorization: AuthorizedExecution
): Promise<ManagedExecutionProcess> {
  return await new ExecutionRunner(getSecurityRuntime(options.cwd).broker).start({
    executable: process.execPath,
    arguments: executable.args,
    cwd: options.cwd,
    env: channelWorkerEnv(options.workerEnv) as Record<string, string>,
    principal: authorization.request.principal,
    authorization,
    persistentService: true,
    signal: currentSecurityContext()?.signal
  });
}

function resolveChannelWorkerExecutable(): ChannelWorkerExecutable | undefined {
  const compiledPath = path.join(buildDir, "server", "channel-worker.js");
  if (existsSync(compiledPath)) return { args: [compiledPath] };
  const sourcePath = path.join(appDir, "core", "channel", "worker.ts");
  if (existsSync(sourcePath)) return { args: ["--experimental-strip-types", sourcePath] };
  return undefined;
}

export function retainChannelReplyWorker(options: ChannelReplyWorkerRetainOptions): () => void {
  const key = channelReplyWorkerKey(options);
  const worker = channelReplyWorkers.get(key);
  if (worker && !worker.closed && worker.child.exitCode === null) {
    worker.holdCount += 1;
    clearChannelReplyWorkerIdleTimer(worker);
  } else {
    channelReplyWorkerHoldReservations.set(key, (channelReplyWorkerHoldReservations.get(key) ?? 0) + 1);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = channelReplyWorkers.get(key);
    if (current && !current.closed) {
      current.holdCount = Math.max(current.holdCount - 1, 0);
      scheduleChannelReplyWorkerIdle(current);
      return;
    }
    const reserved = channelReplyWorkerHoldReservations.get(key) ?? 0;
    if (reserved <= 1) channelReplyWorkerHoldReservations.delete(key);
    else channelReplyWorkerHoldReservations.set(key, reserved - 1);
  };
}

async function ensureChannelReplyWorkerAuthorized(options: ChannelTextReplyOptions | ChannelControlOptions): Promise<AuthorizedExecution | undefined> {
  const key = channelReplyWorkerKey(options);
  const existing = channelReplyWorkers.get(key);
  if (existing && !existing.closed && existing.child.exitCode === null) return undefined;
  return await authorizeExecutionAsync({
    projectDir: options.cwd,
    capability: "process-management",
    source: "system",
    operation: "channel-worker.start",
    resourceKind: "generic",
    resource: `channel-worker:${options.channelId}`,
    sessionId: channelSessionId({
      cwd: options.cwd,
      channelId: options.channelId,
      participantId: options.participantId,
      sessionPrefix: options.sessionPrefix,
      sessionScope: options.sessionScope
    }),
    background: true
  });
}

function sendChannelWorkerRequest(
  worker: ChannelReplyWorker,
  command: ChannelWorkerCommand,
  options: ChannelTextReplyOptions | ChannelControlOptions,
  modelPattern: string | undefined
): Promise<ChannelReply> {
  const signal = currentSecurityContext()?.signal;
  let abort: (() => void) | undefined;
  return new Promise<ChannelReply>((resolvePromise, rejectPromise) => {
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
      void stopChannelReplyWorker(worker).then(() => rejectPromise(new Error("channel 回复超时")), rejectPromise);
    }, options.timeoutMs);
    const owner = currentProjectAgent(options.cwd) ?? resolveProjectAgent(options.cwd, channelAgentId(options));
    worker.pending.set(id, { owner, resolve: resolvePromise, reject: rejectPromise, timer, sessionId });
    abort = () => {
      clearTimeout(timer); worker.pending.delete(id);
      // Only acknowledge cancellation after this managed process has exited.
      void stopChannelReplyWorker(worker).then(() => rejectPromise(signal?.reason ?? new Error("Channel work cancelled")), rejectPromise);
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }

    const payload = JSON.stringify({
      id,
      command,
      cwd: options.cwd,
      agentId: owner.agentId,
      sessionId,
      ...("prompt" in options ? { prompt: options.prompt, systemPrompt: options.systemPrompt } : {}),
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
  }).finally(() => { if (abort) signal?.removeEventListener("abort", abort); });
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

  if (isRecord(response.event)) {
    const event = response.event;
    withProjectAgent(pending.owner, () => notifySessionRuntimeEvent({
      sessionId: pending.sessionId,
      event
    }));
    return;
  }

  worker.pending.delete(response.id);
  clearTimeout(pending.timer);
  scheduleChannelReplyWorkerIdle(worker);

  if (response.ok === true) {
    withProjectAgent(pending.owner, () => notifySessionFileChanged({ sessionId: pending.sessionId, reason: "channel" }));
    pending.resolve({
      text: typeof response.text === "string" ? response.text : "",
      attachments: normalizeChannelAttachments(response.attachments)
    });
    return;
  }
  pending.reject(new Error(typeof response.error === "string" ? response.error : "channel 回复失败"));
}

function normalizeChannelAttachments(value: unknown): ChannelAttachment[] {
  if (!Array.isArray(value)) return [];
  const result: ChannelAttachment[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.path !== "string" || !item.path.trim()) continue;
    const attachment: ChannelAttachment = {
      path: item.path.trim()
    };
    if (typeof item.name === "string" && item.name.trim()) attachment.name = item.name.trim();
    if (typeof item.mimeType === "string" && item.mimeType.trim()) attachment.mimeType = item.mimeType.trim();
    const key = `${pathKey(attachment.path)}|${attachment.name ?? ""}|${attachment.mimeType ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(attachment);
  }
  return result.slice(0, 8);
}

function closeChannelReplyWorker(worker: ChannelReplyWorker, error: Error): void {
  if (worker.closed) return;
  worker.closed = true;
  clearChannelReplyWorkerIdleTimer(worker);
  if (channelReplyWorkers.get(worker.key) === worker) channelReplyWorkers.delete(worker.key);
  for (const pending of worker.pending.values()) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  worker.pending.clear();
}

function stopChannelReplyWorker(worker: ChannelReplyWorker): Promise<void> {
  if (worker.closed) return worker.stopping ?? Promise.resolve();
  worker.closed = true;
  clearChannelReplyWorkerIdleTimer(worker);
  if (channelReplyWorkers.get(worker.key) === worker) channelReplyWorkers.delete(worker.key);
  for (const pending of worker.pending.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error("channel reply worker is closed"));
  }
  worker.pending.clear();
  worker.stopping = worker.managed.terminate();
  void worker.stopping.catch(error => console.warn("[Pinory] channel worker cleanup failed", error));
  return worker.stopping;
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

export function parseChannelSlashCommand(text: string): ChannelSlashCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;

  const match = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:\s+([\s\S]*))?$/u.exec(trimmed);
  if (!match) return null;

  const name = match[1]?.toLowerCase();
  if (!isChannelSlashCommandName(name)) return null;

  return {
    name,
    args: match[2]?.trim() ?? ""
  };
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
  return createPinoryEnvironment({
    PINORY_CHANNEL_WORKER: "1",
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChannelSlashCommandName(value: string | undefined): value is ChannelSlashCommandName {
  return Boolean(value && channelSlashCommandNames.has(value as ChannelSlashCommandName));
}

function channelNotifyHandlers(): Map<string, ChannelNotifyHandlerEntry> {
  if (!globalThis.__pinoryChannelNotifyHandlers) {
    globalThis.__pinoryChannelNotifyHandlers = new Map();
  }
  return globalThis.__pinoryChannelNotifyHandlers;
}

function channelNotifyHandlerKey(cwd: string, pluginId: string, kind: "app" | "plugin" = "plugin"): string {
  return `${pathKey(cwd)}|${kind}|${pluginId}`;
}
