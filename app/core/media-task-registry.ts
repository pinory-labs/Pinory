import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { projectMediaTaskFile } from "./paths.ts";
import { readMediaUsage, type MediaUsage } from "./media-usage.ts";

export type MediaTaskKind = "image" | "video";
export type MediaTaskStatus =
  | "running"
  | "cancelling"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "interrupted";
export type MediaTaskUpstreamState = "not_sent" | "unknown" | "rejected" | "completed";
export type MediaTaskDeliveryState = "held" | "pending" | "delivered";

export type MediaTaskOutput = {
  filePath: string;
  projectPath: string;
  mimeType: string;
  sourceUrl?: string;
  sourceUrlExpiresAt?: string;
  contentHash?: string;
  additionalFiles?: MediaTaskOutput[];
  warnings?: string[];
  usage?: MediaUsage;
};

export type MediaTaskRecord = {
  id: string;
  kind: MediaTaskKind;
  sessionId: string;
  anchorEntryId?: string;
  cwd: string;
  requestHash: string;
  model: string;
  status: MediaTaskStatus;
  phase: string;
  timeoutMs: number;
  createdAt: string;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  cancelRequestedAt?: string;
  upstreamState: MediaTaskUpstreamState;
  delivery: MediaTaskDeliveryState;
  output?: MediaTaskOutput;
  error?: string;
};

export type MediaTaskExecutionResult = MediaTaskOutput;

type ActiveMediaTask = {
  controller: AbortController;
  resolveCompletion: (record: MediaTaskRecord) => void;
  timedOut: boolean;
  timeoutTimer?: ReturnType<typeof setTimeout>;
};

type MediaTaskDelivery = (record: MediaTaskRecord) => boolean;

type SubmitMediaTaskOptions = {
  kind: MediaTaskKind;
  sessionId: string;
  anchorEntryId?: string;
  cwd: string;
  requestHash: string;
  model: string;
  timeoutMs: number;
  run: (
    signal: AbortSignal,
    updatePhase: (phase: string, upstreamState?: MediaTaskUpstreamState) => void
  ) => Promise<MediaTaskExecutionResult>;
  deliver: MediaTaskDelivery;
};

export type SubmittedMediaTask = {
  record: MediaTaskRecord;
  duplicate: boolean;
  completion?: Promise<MediaTaskRecord>;
};

type MediaTaskStore = {
  version: 1;
  tasks: MediaTaskRecord[];
};

type MediaTaskRegistryOptions = {
  storeFile: string;
  now?: () => Date;
  schedule?: (work: () => void) => void;
  retentionMs?: number;
  maxRecords?: number;
};

const mediaTaskCustomType = "pinory.media-task";
const defaultRetentionMs = 14 * 24 * 60 * 60_000;
const defaultMaxRecords = 200;
const maxPersistedErrorLength = 4_000;

declare global {
  var __pinoryMediaTaskRegistries: Map<string, MediaTaskRegistry> | undefined;
}

export class MediaTaskRegistry {
  private readonly storeFile: string;
  private readonly now: () => Date;
  private readonly schedule: (work: () => void) => void;
  private readonly retentionMs: number;
  private readonly maxRecords: number;
  private readonly records = new Map<string, MediaTaskRecord>();
  private readonly active = new Map<string, ActiveMediaTask>();
  private readonly deliveries = new Map<string, MediaTaskDelivery>();

  constructor(options: MediaTaskRegistryOptions) {
    this.storeFile = options.storeFile;
    this.now = options.now ?? (() => new Date());
    this.schedule = options.schedule ?? ((work) => setImmediate(work));
    this.retentionMs = options.retentionMs ?? defaultRetentionMs;
    this.maxRecords = options.maxRecords ?? defaultMaxRecords;
    this.load();
  }

  submit(options: SubmitMediaTaskOptions): SubmittedMediaTask {
    const existing = this.findActiveDuplicate(options.sessionId, options.kind, options.requestHash);
    if (existing) {
      return { record: cloneRecord(existing), duplicate: true };
    }

    const now = this.now().toISOString();
    const record: MediaTaskRecord = {
      id: `media-${randomUUID()}`,
      kind: options.kind,
      sessionId: options.sessionId,
      ...(options.anchorEntryId ? { anchorEntryId: options.anchorEntryId } : {}),
      cwd: options.cwd,
      requestHash: options.requestHash,
      model: options.model,
      status: "running",
      phase: "queued",
      timeoutMs: options.timeoutMs,
      createdAt: now,
      startedAt: now,
      updatedAt: now,
      upstreamState: "not_sent",
      delivery: "held"
    };
    let resolveCompletion!: (record: MediaTaskRecord) => void;
    const completion = new Promise<MediaTaskRecord>((resolve) => {
      resolveCompletion = resolve;
    });
    const active: ActiveMediaTask = {
      controller: new AbortController(),
      resolveCompletion,
      timedOut: false
    };
    this.records.set(record.id, record);
    this.active.set(record.id, active);
    this.deliveries.set(record.id, options.deliver);
    try {
      this.persist();
    } catch (error) {
      this.records.delete(record.id);
      this.active.delete(record.id);
      this.deliveries.delete(record.id);
      throw new Error("无法保存媒体任务状态，本次请求未向上游提交。请检查 userdata 磁盘空间和写入权限。", { cause: error });
    }
    this.schedule(() => {
      void this.execute(record.id, options.run);
    });
    return { record: cloneRecord(record), duplicate: false, completion };
  }

  get(taskId: string): MediaTaskRecord | undefined {
    const record = this.records.get(taskId);
    return record ? cloneRecord(record) : undefined;
  }

  latest(sessionId: string, kind: MediaTaskKind): MediaTaskRecord | undefined {
    const match = [...this.records.values()]
      .filter((record) => record.sessionId === sessionId && record.kind === kind)
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
    return match ? cloneRecord(match) : undefined;
  }

  list(sessionId: string, kind?: MediaTaskKind): MediaTaskRecord[] {
    return [...this.records.values()]
      .filter((record) => record.sessionId === sessionId && (!kind || record.kind === kind))
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      .map(cloneRecord);
  }

  hasActiveForSession(sessionId: string): boolean {
    return [...this.records.values()].some((record) =>
      record.sessionId === sessionId && isActiveMediaTaskStatus(record.status)
    );
  }

  cancel(taskId: string, sessionId: string): MediaTaskRecord | undefined {
    const record = this.records.get(taskId);
    if (!record || record.sessionId !== sessionId) return undefined;
    if (!isActiveMediaTaskStatus(record.status)) return cloneRecord(record);
    const now = this.now().toISOString();
    const wasQueued = record.phase === "queued";
    record.status = "cancelling";
    record.phase = "cancelling";
    record.cancelRequestedAt = now;
    record.updatedAt = now;
    record.upstreamState = wasQueued ? "not_sent" : "unknown";
    this.persistBestEffort("cancel");
    this.active.get(taskId)?.controller.abort(new DOMException("Media task cancelled", "AbortError"));
    return cloneRecord(record);
  }

  releaseDelivery(taskId: string): void {
    const record = this.records.get(taskId);
    if (!record || record.delivery === "delivered") return;
    record.delivery = "pending";
    record.updatedAt = this.now().toISOString();
    this.persistBestEffort("release delivery");
    this.attemptDelivery(record);
  }

  consumeTerminal(taskId: string): MediaTaskRecord | undefined {
    const record = this.records.get(taskId);
    if (!record || !isTerminalMediaTaskStatus(record.status)) return undefined;
    record.delivery = "delivered";
    record.updatedAt = this.now().toISOString();
    this.deliveries.delete(taskId);
    this.persistBestEffort("consume terminal result");
    return cloneRecord(record);
  }

  deliverPending(sessionId: string, deliver: MediaTaskDelivery): number {
    let delivered = 0;
    const pending = [...this.records.values()]
      .filter((record) =>
        record.sessionId === sessionId
        && isTerminalMediaTaskStatus(record.status)
        && record.delivery !== "delivered"
      )
      .sort((left, right) => Date.parse(left.updatedAt) - Date.parse(right.updatedAt));
    for (const record of pending) {
      let accepted = false;
      try {
        accepted = deliver(cloneRecord(record));
      } catch {
        continue;
      }
      if (!accepted) continue;
      record.delivery = "delivered";
      record.updatedAt = this.now().toISOString();
      this.deliveries.delete(record.id);
      delivered += 1;
    }
    if (delivered > 0) this.persistBestEffort("deliver pending results");
    return delivered;
  }

  private async execute(
    taskId: string,
    run: SubmitMediaTaskOptions["run"]
  ): Promise<void> {
    const record = this.records.get(taskId);
    const active = this.active.get(taskId);
    if (!record || !active) return;
    const updatePhase = (phase: string, upstreamState?: MediaTaskUpstreamState) => {
      const current = this.records.get(taskId);
      if (!current || !isActiveMediaTaskStatus(current.status)) return;
      current.phase = normalizePhase(phase);
      current.updatedAt = this.now().toISOString();
      if (upstreamState) current.upstreamState = upstreamState;
      else if (current.phase !== "queued" && current.upstreamState === "not_sent") current.upstreamState = "unknown";
      this.persistBestEffort("update task phase");
    };

    try {
      if (active.controller.signal.aborted) {
        throw active.controller.signal.reason ?? new DOMException("Media task cancelled", "AbortError");
      }
      const elapsedMs = Math.max(0, this.now().getTime() - Date.parse(record.startedAt));
      const remainingMs = Math.max(1, record.timeoutMs - elapsedMs);
      active.timeoutTimer = setTimeout(() => {
        active.timedOut = true;
        active.controller.abort(new DOMException("Media task timed out", "AbortError"));
      }, remainingMs);
      const output = await run(active.controller.signal, updatePhase);
      const endedAt = this.now().toISOString();
      record.status = "succeeded";
      record.phase = "completed";
      record.output = { ...output };
      record.upstreamState = "completed";
      record.updatedAt = endedAt;
      record.endedAt = endedAt;
      delete record.error;
    } catch (error) {
      const endedAt = this.now().toISOString();
      const classified = classifyTaskError(error, {
        cancelRequested: Boolean(record.cancelRequestedAt),
        timedOut: active.timedOut,
        upstreamState: record.upstreamState,
        timeoutMs: record.timeoutMs
      });
      record.status = classified.status;
      record.phase = classified.phase;
      record.error = trimError(classified.message);
      record.upstreamState = classified.upstreamState;
      record.updatedAt = endedAt;
      record.endedAt = endedAt;
    } finally {
      if (active.timeoutTimer) clearTimeout(active.timeoutTimer);
      this.active.delete(taskId);
      this.persistBestEffort("finalize task");
      active.resolveCompletion(cloneRecord(record));
      this.attemptDelivery(record);
      this.prune();
    }
  }

  private attemptDelivery(record: MediaTaskRecord): void {
    if (!isTerminalMediaTaskStatus(record.status) || record.delivery !== "pending") return;
    const deliver = this.deliveries.get(record.id);
    if (!deliver) return;
    try {
      if (!deliver(cloneRecord(record))) return;
      record.delivery = "delivered";
      record.updatedAt = this.now().toISOString();
      this.persistBestEffort("deliver completed result");
    } catch {
      // A replaced session can deliver the pending record on its next session_start.
    } finally {
      // The callback closes over one live extension context. Retry later with a
      // fresh session callback instead of retaining an obsolete session.
      this.deliveries.delete(record.id);
    }
  }

  private findActiveDuplicate(
    sessionId: string,
    kind: MediaTaskKind,
    requestHash: string
  ): MediaTaskRecord | undefined {
    return [...this.records.values()].find((record) =>
      record.sessionId === sessionId
      && record.kind === kind
      && record.requestHash === requestHash
      && isActiveMediaTaskStatus(record.status)
    );
  }

  private load(): void {
    const loadedPrimary = this.loadStoreFile(this.storeFile);
    const loadedFromBackup = !loadedPrimary && this.loadStoreFile(`${this.storeFile}.bak`);
    if (!loadedPrimary && !loadedFromBackup) {
      if (existsSync(this.storeFile) || existsSync(`${this.storeFile}.bak`)) {
        throw new Error(`Media task ledger is unreadable; original files have been preserved: ${this.storeFile}`);
      }
      return;
    }

    let recovered = false;
    const now = this.now().toISOString();
    for (const record of this.records.values()) {
      if (isActiveMediaTaskStatus(record.status)) {
        const wasQueued = record.phase === "queued";
        record.status = "interrupted";
        record.phase = "interrupted";
        record.upstreamState = wasQueued ? "not_sent" : "unknown";
        record.error = "Pinory 在任务完成前退出，本地连接已丢失；上游状态未知，请先核对上游记录后再决定是否重试。";
        record.updatedAt = now;
        record.endedAt = now;
        record.delivery = "pending";
        recovered = true;
      } else if (record.delivery === "held") {
        record.delivery = "pending";
        recovered = true;
      }
    }
    this.prune(false);
    if (recovered || loadedFromBackup) this.persistBestEffort("recover task ledger", loadedFromBackup);
  }

  private loadStoreFile(filePath: string): boolean {
    if (!existsSync(filePath)) return false;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<MediaTaskStore>;
      if (parsed.version !== 1 || !Array.isArray(parsed.tasks)) return false;
      const records: MediaTaskRecord[] = [];
      for (const value of parsed.tasks) {
        const record = normalizeStoredRecord(value);
        if (!record) return false;
        records.push(record);
      }
      this.records.clear();
      for (const record of records) this.records.set(record.id, record);
      return true;
    } catch {
      return false;
    }
  }

  private prune(persist = true): void {
    const cutoff = this.now().getTime() - this.retentionMs;
    for (const [taskId, record] of this.records) {
      if (isActiveMediaTaskStatus(record.status)) continue;
      if (Date.parse(record.updatedAt) < cutoff) {
        this.records.delete(taskId);
        this.deliveries.delete(taskId);
      }
    }
    const ordered = [...this.records.values()]
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
    const activeIds = new Set(ordered.filter((record) => isActiveMediaTaskStatus(record.status)).map((record) => record.id));
    let keptTerminal = 0;
    for (const record of ordered) {
      if (activeIds.has(record.id)) continue;
      keptTerminal += 1;
      if (keptTerminal > this.maxRecords) {
        this.records.delete(record.id);
        this.deliveries.delete(record.id);
      }
    }
    if (persist) this.persistBestEffort("prune task ledger");
  }

  private persistBestEffort(context: string, preserveBackup = false): boolean {
    try {
      this.persist(preserveBackup);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[media-tasks] Failed to ${context}: ${message}`);
      return false;
    }
  }

  private persist(preserveBackup = false): void {
    const store: MediaTaskStore = {
      version: 1,
      tasks: [...this.records.values()]
        .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
        .map(cloneRecord)
    };
    mkdirSync(dirname(this.storeFile), { recursive: true });
    const temporaryFile = `${this.storeFile}.${process.pid}.${randomUUID()}.tmp`;
    const payload = `${JSON.stringify(store, null, 2)}\n`;
    try {
      writeFileSync(temporaryFile, payload, "utf8");
      if (!preserveBackup && existsSync(this.storeFile)) {
        try {
          copyFileSync(this.storeFile, `${this.storeFile}.bak`);
        } catch {
          // The primary snapshot remains authoritative; backup is best-effort.
        }
      }
      try {
        renameSync(temporaryFile, this.storeFile);
      } catch (error) {
        if (!isWindowsReplaceContention(error)) throw error;
        writeFileSync(this.storeFile, payload, "utf8");
      }
    } finally {
      if (existsSync(temporaryFile)) {
        try {
          rmSync(temporaryFile, { force: true });
        } catch {
          // The committed ledger is authoritative; temp files are never read.
        }
      }
    }
  }
}

export function getMediaTaskRegistry(projectDir: string): MediaTaskRegistry {
  const key = process.platform === "win32" ? resolve(projectDir).toLowerCase() : resolve(projectDir);
  const registries = globalThis.__pinoryMediaTaskRegistries ??= new Map();
  let registry = registries.get(key);
  if (!registry) {
    registry = new MediaTaskRegistry({ storeFile: projectMediaTaskFile(projectDir) });
    registries.set(key, registry);
  }
  return registry;
}

export function hasActiveMediaTaskForSession(sessionId: string, projectDir: string): boolean {
  return getMediaTaskRegistry(projectDir).hasActiveForSession(sessionId);
}

export function createMediaTaskRequestHash(value: unknown): string {
  const hash = createHash("sha256");
  updateStableHash(hash, value);
  return hash.digest("hex");
}

export function isActiveMediaTaskStatus(status: MediaTaskStatus): boolean {
  return status === "running" || status === "cancelling";
}

export function isTerminalMediaTaskStatus(status: MediaTaskStatus): boolean {
  return !isActiveMediaTaskStatus(status);
}

export { mediaTaskCustomType };

function classifyTaskError(
  error: unknown,
  state: {
    cancelRequested: boolean;
    timedOut: boolean;
    upstreamState: MediaTaskUpstreamState;
    timeoutMs: number;
  }
): { status: MediaTaskStatus; phase: string; upstreamState: MediaTaskUpstreamState; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  const code = readErrorCode(error);
  if (state.timedOut) {
    return {
      status: "timed_out",
      phase: "timed_out",
      upstreamState: state.upstreamState === "not_sent" ? "not_sent" : "unknown",
      message: `媒体任务等待超过 ${formatDuration(state.timeoutMs)}，Pinory 已停止等待；上游状态可能未知，请勿立即重复提交。`
    };
  }
  if (state.cancelRequested || (error instanceof Error && error.name === "AbortError")) {
    return {
      status: "cancelled",
      phase: "cancelled",
      upstreamState: state.upstreamState === "not_sent" ? "not_sent" : "unknown",
      message: message || "媒体任务已取消；上游是否已停止未知。"
    };
  }
  if (code === "PINORY_CAPABILITY_REQUEST_TIMEOUT") {
    return { status: "timed_out", phase: "timed_out", upstreamState: "unknown", message };
  }
  if (code === "PINORY_CAPABILITY_TRANSPORT_ERROR") {
    return { status: "failed", phase: "transport_failed", upstreamState: "unknown", message };
  }
  if (code === "PINORY_CAPABILITY_REQUEST_SETUP_ERROR") {
    return { status: "failed", phase: "setup_failed", upstreamState: "not_sent", message };
  }
  if (code === "PINORY_CAPABILITY_TASK_QUERY_ERROR") {
    return { status: "failed", phase: "query_failed", upstreamState: "unknown", message };
  }
  if (code === "PINORY_CAPABILITY_UPSTREAM_ERROR") {
    return { status: "failed", phase: "upstream_rejected", upstreamState: "rejected", message };
  }
  if (code === "PINORY_MEDIA_OUTPUT_SAVE_ERROR" || state.upstreamState === "completed") {
    return { status: "failed", phase: "saving_failed", upstreamState: "completed", message };
  }
  return {
    status: "failed",
    phase: "failed",
    upstreamState: state.upstreamState === "not_sent" ? "rejected" : state.upstreamState,
    message
  };
}

function formatDuration(timeoutMs: number): string {
  const totalSeconds = Math.max(1, Math.round(timeoutMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0 ? `${minutes} 分钟` : `${minutes} 分 ${seconds} 秒`;
}

function readErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return "";
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

function isWindowsReplaceContention(error: unknown): boolean {
  return process.platform === "win32" && ["EPERM", "EACCES", "EBUSY", "EEXIST"].includes(readErrorCode(error));
}

function normalizeStoredRecord(value: unknown): MediaTaskRecord | null {
  if (!isRecord(value)) return null;
  const status = normalizeStatus(value.status);
  const kind = value.kind === "image" || value.kind === "video" ? value.kind : null;
  if (
    !kind
    || !status
    || typeof value.id !== "string"
    || typeof value.sessionId !== "string"
    || typeof value.cwd !== "string"
    || typeof value.requestHash !== "string"
    || typeof value.model !== "string"
  ) return null;
  const now = new Date().toISOString();
  const output = normalizeOutput(value.output);
  return {
    id: value.id,
    kind,
    sessionId: value.sessionId,
    ...(typeof value.anchorEntryId === "string" && value.anchorEntryId ? { anchorEntryId: value.anchorEntryId } : {}),
    cwd: value.cwd,
    requestHash: value.requestHash,
    model: value.model,
    status,
    phase: typeof value.phase === "string" ? normalizePhase(value.phase) : status,
    timeoutMs: typeof value.timeoutMs === "number" && Number.isFinite(value.timeoutMs) ? value.timeoutMs : 0,
    createdAt: normalizeDateString(value.createdAt, now),
    startedAt: normalizeDateString(value.startedAt, now),
    updatedAt: normalizeDateString(value.updatedAt, now),
    ...(typeof value.endedAt === "string" ? { endedAt: normalizeDateString(value.endedAt, now) } : {}),
    ...(typeof value.cancelRequestedAt === "string" ? { cancelRequestedAt: normalizeDateString(value.cancelRequestedAt, now) } : {}),
    upstreamState: normalizeUpstreamState(value.upstreamState),
    delivery: normalizeDeliveryState(value.delivery),
    ...(output ? { output } : {}),
    ...(typeof value.error === "string" && value.error ? { error: trimError(value.error) } : {})
  };
}

function normalizeStatus(value: unknown): MediaTaskStatus | null {
  return ["running", "cancelling", "succeeded", "failed", "timed_out", "cancelled", "interrupted"].includes(String(value))
    ? value as MediaTaskStatus
    : null;
}

function normalizeUpstreamState(value: unknown): MediaTaskUpstreamState {
  return ["not_sent", "unknown", "rejected", "completed"].includes(String(value))
    ? value as MediaTaskUpstreamState
    : "unknown";
}

function normalizeDeliveryState(value: unknown): MediaTaskDeliveryState {
  return ["held", "pending", "delivered"].includes(String(value))
    ? value as MediaTaskDeliveryState
    : "pending";
}

function normalizeOutput(value: unknown): MediaTaskOutput | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.filePath !== "string"
    || typeof value.projectPath !== "string"
    || typeof value.mimeType !== "string"
  ) return null;
  return {
    filePath: value.filePath, projectPath: value.projectPath, mimeType: value.mimeType,
    ...(readMediaUsage(value.usage) ? { usage: readMediaUsage(value.usage) } : {}),
    ...(typeof value.sourceUrl === "string" && /^https?:\/\//i.test(value.sourceUrl) ? { sourceUrl: value.sourceUrl } : {}),
    ...(typeof value.sourceUrlExpiresAt === "string" && Number.isFinite(Date.parse(value.sourceUrlExpiresAt)) ? { sourceUrlExpiresAt: value.sourceUrlExpiresAt } : {}),
    ...(typeof value.contentHash === "string" && /^[a-f0-9]{64}$/.test(value.contentHash) ? { contentHash: value.contentHash } : {}),
    ...(Array.isArray(value.additionalFiles) ? { additionalFiles: value.additionalFiles.map(normalizeOutput).filter((file): file is MediaTaskOutput => Boolean(file)) } : {}),
    ...(Array.isArray(value.warnings) ? { warnings: value.warnings.filter((warning): warning is string => typeof warning === "string") } : {})
  };
}

function normalizeDateString(value: unknown, fallback: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return fallback;
  return new Date(value).toISOString();
}

function normalizePhase(value: string): string {
  const normalized = value.trim().replace(/[^a-z0-9_-]+/gi, "_").slice(0, 64);
  return normalized || "running";
}

function trimError(value: string): string {
  const normalized = value.trim() || "媒体任务失败";
  return normalized.length <= maxPersistedErrorLength
    ? normalized
    : `${normalized.slice(0, maxPersistedErrorLength)}...`;
}

function cloneRecord(record: MediaTaskRecord): MediaTaskRecord {
  return {
    ...record,
    ...(record.output ? { output: structuredClone(record.output) } : {})
  };
}

function updateStableHash(hash: ReturnType<typeof createHash>, value: unknown): void {
  if (value === null) {
    hash.update("null;");
    return;
  }
  if (Array.isArray(value)) {
    hash.update("[");
    for (const item of value) updateStableHash(hash, item);
    hash.update("]");
    return;
  }
  if (isRecord(value)) {
    hash.update("{");
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      hash.update(`${key.length}:${key}=`);
      updateStableHash(hash, value[key]);
    }
    hash.update("}");
    return;
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  hash.update(`${typeof value}:${text.length}:${text};`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
