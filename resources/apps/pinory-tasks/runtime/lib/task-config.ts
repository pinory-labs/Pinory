import {
  APP_ID, MIN_TICK_INTERVAL_MS, DEFAULT_LOOP_MAX_STEPS, DEFAULT_LOOP_MAX_MINUTES,
  dataDir, readJsonObject, builtInTasks, resetTaskSchedule, deleteStoredTask, loadTaskConfig, readCustomTasks, addStoredTask,
  updateStoredTask, safeId, normalizeExecutionMode, normalizeLoopPolicy,
  normalizeChannelTarget, type JsonObject, type Task as CustomTask, type TaskKind,
  type ScheduleKind, type SchedulePreset, type TaskDelivery, type TaskChannelTarget,
  type TaskExecutionMode, type TaskLoopPolicy, type Schedule, type TaskConditions,
} from "./task-domain.ts";
import { taskSettingsPath, writeTaskSettings } from "./task-settings.ts";
import { channelDataPath } from "../../../../extension-runtime/channel-data.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { getPinoryHostApi, type ChannelNotificationTarget } from "../../../../extension-runtime/pinory-host.ts";

type LoopControlAction = "pause" | "resume" | "cancel";

type TaskState = {
  lastRunAt?: string;
  nextRunAt?: string;
  lastStatus?: string;
  lastError?: string;
  failureCount?: number;
  triggerCount?: number;
};

type TaskRunStatus = "queued" | "success" | "skipped" | "error" | "dry-run";

export type UiLoopEvent = {
  runId: string;
  step: number;
  status: "running" | "success" | "error" | "waiting" | "paused" | "cancelled" | "budget-exhausted";
  message: string;
  createdAt: string;
  durationMs: number | null;
  exitCode: number | null;
  signal: string | null;
};

export type UiTaskRun = {
  runId: string;
  taskId: string;
  taskTitle: string;
  taskKind: TaskKind;
  trigger: "auto" | "manual";
  status: TaskRunStatus;
  message: string;
  createdAt: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number | null;
  projectCwd: string;
  projectKey: string;
  delivery: "current-session" | "headless" | "new-session" | "channel" | "none";
  sessionId: string;
  executionMode: TaskExecutionMode;
  loopStepCount: number | null;
  loopOutcome: string;
  loopControl: LoopControlAction | "";
  loopEvents: UiLoopEvent[];
  displayed: boolean | null;
  exitCode: number | null;
  signal: string | null;
};

export type UiTaskItem = {
  id: string;
  title: string;
  kind: TaskKind;
  createdAt: string;
  completedAt: string;
  builtIn: boolean;
  enabled: boolean;
  intervalMs: number | null;
  firstDelayMs: number | null;
  onceAt: string;
  scheduleKind: "none" | ScheduleKind;
  schedulePreset: SchedulePreset | "";
  scheduleCronExpr: string;
  scheduleCronTz: string;
  delivery: TaskDelivery;
  sessionTarget?: CustomTask["sessionTarget"];
  channelTarget: TaskChannelTarget;
  channelTargetLabel: string;
  executionMode: TaskExecutionMode;
  loopMaxSteps: number;
  loopMaxMinutes: number;
  maxFailures: number;
  conditions: TaskConditions;
  prompt: string;
  completed: boolean;
  govern?: boolean;
  discover?: boolean;
  lastRunAt: string;
  nextRunAt: string;
  lastStatus: string;
  lastError: string;
  failureCount: number;
  triggerCount: number;
};

export type UiTasksConfig = {
  channels: Array<{ id: string; label: string }>;
  enabled: boolean;
  tickIntervalMs: number;
  maxDuePerTick: number;
  displayTriggeredMessages: boolean;
  dryRun: boolean;
  projectKey: string;
  dataDir: string;
  settingsPath: string;
  tasks: UiTaskItem[];
  runs: UiTaskRun[];
};

export type UiTaskDraft = {
  source: "ai" | "rules";
  originalText: string;
  title: string;
  mode: "todo" | "reminder" | "agent";
  scheduleKind: "none" | ScheduleKind;
  onceAt: string;
  everyMs: number | null;
  firstDelayMs: number | null;
  schedulePreset: SchedulePreset | "";
  cronExpr: string;
  cronTz: string;
  delivery: TaskDelivery;
  channelTarget: TaskChannelTarget;
  executionMode: TaskExecutionMode;
  loopMaxSteps: number;
  loopMaxMinutes: number;
  prompt: string;
  confidence: "low" | "medium" | "high";
  notes: string[];
};

export function readPiTasksConfig(projectDir: string): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const config = loadTaskConfig(normalizedProjectDir);
  const state = loadState(normalizedProjectDir);
  const tasks = [...builtInTasks(config), ...readCustomTasks(normalizedProjectDir)]
    .map(task => toUiTask(task, state[task.id], task.dreamModes ?? {}));

  return {
    channels: availableChannels(normalizedProjectDir),
    enabled: config.enabled,
    tickIntervalMs: config.tickIntervalMs,
    maxDuePerTick: config.maxDuePerTick,
    displayTriggeredMessages: config.displayTriggeredMessages,
    dryRun: config.dryRun,
    projectKey: projectKey(normalizedProjectDir),
    dataDir: dataDir(normalizedProjectDir),
    settingsPath: taskSettingsPath(normalizedProjectDir),
    tasks,
    runs: loadRuns(normalizedProjectDir, new Set(tasks.map((task) => task.id)))
  };
}

export function writePiTasksSettings(projectDir: string, input: unknown): UiTasksConfig {
  const patch = writeTaskSettings(projectDir, input);
  for (const id of ["heartbeat", "dream"] as const) {
    const change = patch[id];
    if (change && ["enabled", "intervalMs", "firstDelayMs", "conditions"].some(key => key in change)) resetTaskSchedule(projectDir, id);
  }
  return readPiTasksConfig(projectDir);
}

export function createPiTask(projectDir: string, draftInput: unknown, sessionTarget?: CustomTask["sessionTarget"]): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const draft = normalizePiTaskDraft(draftInput);
  const title = draft.title.trim();
  if (!title) throw new Error("任务内容不能为空");
  const tasks = readCustomTasks(normalizedProjectDir);
  const schedule = scheduleFromDraft(draft);
  const kind = taskKindFromDraft(draft);
  const now = new Date().toISOString();
  const task: CustomTask = {
    id: uniqueTaskId(tasks),
    title,
    kind,
    createdAt: now,
    completedAt: "",
    enabled: kind !== "todo" && schedule !== undefined,
    builtIn: false,
    prompt: kind === "agent" ? (draft.prompt.trim() || title) : "",
    completed: false,
    schedule,
    delivery: deliveryFromDraft(draft, kind),
    sessionTarget: deliveryFromDraft(draft, kind) === "current-session" ? requireSessionTarget(sessionTarget) : undefined,
    channelTarget: channelTargetFromDraft(draft, kind),
    channelNotificationTarget: channelNotificationTargetFromDraft(normalizedProjectDir, draft, kind),
    executionMode: executionModeFromDraft(draft, kind),
    loop: loopPolicyFromDraft(draft),
    maxFailures: 3
  };
  addStoredTask(normalizedProjectDir, task);
  return readPiTasksConfig(normalizedProjectDir);
}

export function createPiTodo(projectDir: string, textInput: unknown): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const title = stringValue(textInput, "").trim();
  if (!title) throw new Error("事项内容不能为空");
  const tasks = readCustomTasks(normalizedProjectDir);
  const now = new Date().toISOString();
  const task: CustomTask = {
    id: uniqueTaskId(tasks),
    title,
    kind: "todo",
    createdAt: now,
    completedAt: "",
    enabled: false,
    builtIn: false,
    prompt: "",
    completed: false,
    delivery: "none",
    channelTarget: "",
    executionMode: "single",
    loop: normalizeLoopPolicy(undefined),
    maxFailures: 3
  };
  addStoredTask(normalizedProjectDir, task);
  return readPiTasksConfig(normalizedProjectDir);
}

export function inferPiTaskDraft(text: string, note?: string): UiTaskDraft {
  const title = text.trim();
  if (!title) throw new Error("任务内容不能为空");
  const inferred = inferTask(title);
  const schedule = inferred.schedule;
  return {
    source: "rules",
    originalText: title,
    title,
    mode: inferred.executable ? "agent" : schedule ? "reminder" : "todo",
    scheduleKind: schedule?.kind ?? "none",
    onceAt: schedule?.kind === "once" && typeof schedule.at === "string" ? schedule.at : "",
    everyMs: schedule?.kind === "interval" ? numberOrNull(schedule.everyMs) : null,
    firstDelayMs: schedule?.kind === "interval" ? numberOrNull(schedule.firstDelayMs) : null,
    schedulePreset: schedule?.kind === "preset" ? normalizeSchedulePreset(schedule.preset) : "",
    cronExpr: schedule?.kind === "cron" && typeof schedule.expr === "string" ? schedule.expr : "",
    cronTz: schedule?.kind === "cron" && typeof schedule.tz === "string" ? schedule.tz : "",
    delivery: inferred.executable ? "headless" : schedule ? "channel" : "none",
    channelTarget: "",
    executionMode: "single",
    loopMaxSteps: DEFAULT_LOOP_MAX_STEPS,
    loopMaxMinutes: DEFAULT_LOOP_MAX_MINUTES,
    prompt: inferred.executable ? title : "",
    confidence: "low",
    notes: [note ?? "AI 转换不可用，已用本地规则生成低置信度草案，请确认。"]
  };
}

export function normalizePiTaskDraft(value: unknown): UiTaskDraft {
  if (!isObject(value)) throw new Error("任务草案必须是对象");
  const originalText = stringValue(value.originalText, stringValue(value.title, "")).trim();
  const title = stringValue(value.title, originalText).trim();
  const mode = value.mode === "agent" || value.mode === "reminder" ? value.mode : "todo";
  const scheduleKind = normalizeDraftScheduleKind(value.scheduleKind);
  const notes = Array.isArray(value.notes)
    ? value.notes.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()).slice(0, 5)
    : [];
  const confidence = value.confidence === "high" || value.confidence === "medium" ? value.confidence : "low";
  return {
    source: value.source === "ai" ? "ai" : "rules",
    originalText,
    title,
    mode,
    scheduleKind,
    onceAt: typeof value.onceAt === "string" ? value.onceAt.trim() : "",
    everyMs: numberOrNull(value.everyMs),
    firstDelayMs: numberOrNull(value.firstDelayMs),
    schedulePreset: normalizeSchedulePreset(value.schedulePreset),
    cronExpr: typeof value.cronExpr === "string" ? value.cronExpr.trim() : "",
    cronTz: typeof value.cronTz === "string" ? value.cronTz.trim() : "",
    delivery: normalizeTaskDelivery(value.delivery),
    channelTarget: normalizeChannelTarget(value.channelTarget, mode),
    executionMode: normalizeExecutionMode(value.executionMode, mode),
    loopMaxSteps: numberValue(value.loopMaxSteps, DEFAULT_LOOP_MAX_STEPS, 1, 20),
    loopMaxMinutes: numberValue(value.loopMaxMinutes, DEFAULT_LOOP_MAX_MINUTES, 1, 180),
    prompt: typeof value.prompt === "string" ? value.prompt.trim() : "",
    confidence,
    notes
  };
}

export function updatePiTask(projectDir: string, taskId: string, patch: JsonObject, sessionTarget?: CustomTask["sessionTarget"]): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const safeTaskId = safeId(taskId);
  if (!safeTaskId) throw new Error("任务不存在");
  const tasks = readCustomTasks(normalizedProjectDir);
  const index = tasks.findIndex((task) => task.id === safeTaskId);
  if (index < 0) throw new Error("任务不存在");
  const task = { ...tasks[index] };
  if (typeof patch.title === "string" && patch.title.trim()) task.title = patch.title.trim();
  if (patch.draft !== undefined) {
    const draft = normalizePiTaskDraft(patch.draft);
    const title = draft.title.trim();
    if (!title) throw new Error("任务内容不能为空");
    const schedule = scheduleFromDraft(draft);
    const kind = taskKindFromDraft(draft);
    task.title = title;
    task.kind = kind;
    task.prompt = kind === "agent" ? (draft.prompt.trim() || title) : "";
    task.schedule = schedule;
    task.delivery = deliveryFromDraft(draft, kind);
    task.sessionTarget = task.delivery === "current-session" ? requireSessionTarget(task.sessionTarget ?? sessionTarget) : undefined;
    task.channelTarget = channelTargetFromDraft(draft, kind);
    task.channelNotificationTarget = channelNotificationTargetFromDraft(normalizedProjectDir, draft, kind);
    task.executionMode = executionModeFromDraft(draft, kind);
    task.loop = loopPolicyFromDraft(draft);
    task.enabled = !task.completed && kind !== "todo" && schedule !== undefined;
  }
  const changes: JsonObject = patch.draft !== undefined ? task as unknown as JsonObject : {};
  if (typeof patch.title === "string" && patch.title.trim()) changes.title = patch.title.trim();
  if (typeof patch.completed === "boolean") {
    changes.completed = patch.completed;
    if (patch.completed === false && patch.enabled === undefined) delete changes.enabled;
  }
  if (typeof patch.enabled === "boolean") changes.enabled = patch.enabled;
  updateStoredTask(normalizedProjectDir, safeTaskId, changes);
  return readPiTasksConfig(normalizedProjectDir);
}

function requireSessionTarget(target: CustomTask["sessionTarget"]): NonNullable<CustomTask["sessionTarget"]> {
  if (!target?.sessionId?.trim()) throw new Error("当前会话任务缺少目标会话，请重新确认任务设置");
  return { sessionId: target.sessionId.trim(), createSession: target.createSession === true };
}

export function deletePiTask(projectDir: string, taskId: string): UiTasksConfig {
  deleteStoredTask(projectDir, taskId);
  return readPiTasksConfig(projectDir);
}

export function controlPiTaskRun(projectDir: string, runId: string, action: unknown): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const safeRunId = safeId(runId);
  if (!safeRunId) throw new Error("运行记录不存在");
  const controlAction = normalizeLoopControlAction(action);
  const filePath = loopControlPath(normalizedProjectDir, safeRunId);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify({ action: controlAction, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
  return readPiTasksConfig(normalizedProjectDir);
}

function toUiTask(task: CustomTask, state: TaskState | undefined, extra: Pick<UiTaskItem, "govern" | "discover"> = {}): UiTaskItem {
  const schedule: Partial<Schedule> = task.schedule ?? {};
  const isOnce = schedule.kind === "once";
  const scheduleKind = task.schedule?.kind ?? "none";
  return {
    id: task.id,
    title: task.title,
    kind: task.kind,
    createdAt: task.createdAt ?? "",
    completedAt: task.completedAt ?? "",
    builtIn: task.builtIn,
    enabled: task.enabled,
    intervalMs: isOnce ? null : numberOrNull(schedule.everyMs),
    firstDelayMs: isOnce ? null : numberOrNull(schedule.firstDelayMs),
    onceAt: isOnce && typeof schedule.at === "string" ? schedule.at : "",
    scheduleKind,
    schedulePreset: schedule.kind === "preset" ? normalizeSchedulePreset(schedule.preset) : "",
    scheduleCronExpr: schedule.kind === "cron" && typeof schedule.expr === "string" ? schedule.expr : "",
    scheduleCronTz: schedule.kind === "cron" && typeof schedule.tz === "string" ? schedule.tz : "",
    delivery: task.delivery,
    sessionTarget: task.sessionTarget,
    channelTarget: task.channelTarget,
    channelTargetLabel: channelTargetLabel(task),
    executionMode: task.executionMode,
    loopMaxSteps: task.loop.maxSteps,
    loopMaxMinutes: task.loop.maxMinutes,
    maxFailures: task.maxFailures,
    conditions: task.conditions ?? {},
    prompt: task.prompt,
    completed: task.completed,
    lastRunAt: state?.lastRunAt ?? "",
    nextRunAt: state?.nextRunAt ?? "",
    lastStatus: state?.lastStatus ?? "",
    lastError: state?.lastError ?? "",
    failureCount: state?.failureCount ?? 0,
    triggerCount: state?.triggerCount ?? 0,
    ...extra
  };
}

function loadState(projectDir: string): Record<string, TaskState> {
  const raw = readJsonObject(statePath(projectDir)).tasks;
  if (!isObject(raw)) return {};
  const state: Record<string, TaskState> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!isObject(value)) continue;
    state[id] = {
      lastRunAt: typeof value.lastRunAt === "string" ? value.lastRunAt : undefined,
      nextRunAt: typeof value.nextRunAt === "string" ? value.nextRunAt : undefined,
      lastStatus: typeof value.lastStatus === "string" ? value.lastStatus : undefined,
      lastError: typeof value.lastError === "string" ? value.lastError : undefined,
      failureCount: numberOrNull(value.failureCount) ?? 0,
      triggerCount: numberOrNull(value.triggerCount) ?? 0
    };
  }
  return state;
}

function loadRuns(projectDir: string, visibleTaskIds: ReadonlySet<string>): UiTaskRun[] {
  const filePath = runsPath(projectDir);
  if (!existsSync(filePath)) return [];
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  return lines
    .slice(-100)
    .map((line) => {
      try {
        return normalizeRun(JSON.parse(line) as unknown, projectDir);
      } catch {
        return null;
      }
    })
    .filter((item): item is UiTaskRun => item !== null && visibleTaskIds.has(item.taskId))
    .reverse();
}

function normalizeRun(value: unknown, projectDir: string): UiTaskRun | null {
  if (!isObject(value)) return null;
  const taskId = stringValue(value.taskId, "");
  if (!taskId) return null;
  const createdAt = stringValue(value.createdAt, "");
  const legacyStatus = stringValue(value.status, "queued");
  const status = normalizeRunStatus(legacyStatus);
  const normalizedRunId = stringValue(value.runId, `${taskId}-${createdAt}`);
  const executionMode = normalizeExecutionMode(value.executionMode, "agent");
  return {
    runId: normalizedRunId,
    taskId,
    taskTitle: stringValue(value.taskTitle, taskId),
    taskKind: normalizeTaskKind(value.taskKind),
    trigger: value.trigger === "manual" ? "manual" : "auto",
    status,
    message: stringValue(value.message, ""),
    createdAt,
    startedAt: stringValue(value.startedAt, createdAt),
    finishedAt: stringValue(value.finishedAt, status === "queued" ? "" : createdAt),
    durationMs: numberOrNull(value.durationMs),
    projectCwd: stringValue(value.projectCwd, projectDir),
    projectKey: stringValue(value.projectKey, projectKey(projectDir)),
    delivery: normalizeDelivery(value.delivery),
    sessionId: stringValue(value.sessionId, ""),
    executionMode,
    loopStepCount: numberOrNull(value.loopStepCount),
    loopOutcome: typeof value.loopOutcome === "string" ? value.loopOutcome : "",
    loopControl: executionMode === "loop" && status === "queued" ? readLoopControl(projectDir, normalizedRunId) : "",
    loopEvents: executionMode === "loop" ? loadLoopEvents(projectDir, normalizedRunId) : [],
    displayed: typeof value.displayed === "boolean" ? value.displayed : null,
    exitCode: numberOrNull(value.exitCode),
    signal: typeof value.signal === "string" ? value.signal : null
  };
}

function loadLoopEvents(projectDir: string, runId: string): UiLoopEvent[] {
  const filePath = loopEventsPath(projectDir, runId);
  if (!existsSync(filePath)) return [];
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean).slice(-40);
  const events: UiLoopEvent[] = [];
  for (const line of lines) {
    try {
      const event = normalizeLoopEvent(JSON.parse(line) as unknown);
      if (event) events.push(event);
    } catch {
      // Ignore corrupt loop event rows.
    }
  }
  return events;
}

function normalizeLoopEvent(value: unknown): UiLoopEvent | null {
  if (!isObject(value)) return null;
  const runId = stringValue(value.runId, "");
  if (!runId) return null;
  return {
    runId,
    step: numberValue(value.step, 0, 0, 10_000),
    status: normalizeLoopEventStatus(value.status),
    message: stringValue(value.message, ""),
    createdAt: stringValue(value.createdAt, ""),
    durationMs: numberOrNull(value.durationMs),
    exitCode: numberOrNull(value.exitCode),
    signal: typeof value.signal === "string" ? value.signal : null
  };
}

function normalizeLoopEventStatus(value: unknown): UiLoopEvent["status"] {
  if (
    value === "running" ||
    value === "success" ||
    value === "error" ||
    value === "waiting" ||
    value === "paused" ||
    value === "cancelled" ||
    value === "budget-exhausted"
  ) return value;
  return "running";
}

function readLoopControl(projectDir: string, runId: string): LoopControlAction | "" {
  const control = readJsonObject(loopControlPath(projectDir, runId));
  return normalizeLoopControlActionOrEmpty(control.action);
}

function normalizeRunStatus(value: string): TaskRunStatus {
  if (value === "success" || value === "skipped" || value === "error" || value === "dry-run" || value === "queued") return value;
  if (value === "triggered" || value === "running") return "queued";
  return "queued";
}

function normalizeTaskKind(value: unknown): TaskKind {
  if (value === "heartbeat" || value === "dream" || value === "agent" || value === "reminder" || value === "todo") return value;
  return "agent";
}

function normalizeDelivery(value: unknown): UiTaskRun["delivery"] {
  if (value === "current-session" || value === "headless" || value === "new-session" || value === "channel" || value === "none") return value;
  return "none";
}

function statePath(projectDir: string): string {
  return join(dataDir(projectDir), "state.json");
}

function runsPath(projectDir: string): string {
  return join(dataDir(projectDir), "runs.jsonl");
}

function loopEventsPath(projectDir: string, runId: string): string {
  return join(dataDir(projectDir), "loop-events", `${safeId(runId) || "run"}.jsonl`);
}

function loopControlPath(projectDir: string, runId: string): string {
  return join(dataDir(projectDir), "loop-control", `${safeId(runId) || "run"}.json`);
}

function projectKey(projectDir: string): string {
  const base = basename(projectDir).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "pi-project";
  const hash = createHash("sha1").update(getPinoryHostApi(APP_ID, projectDir, "app").path.key(projectDir)).digest("hex").slice(0, 10);
  return `${base}-${hash}`;
}

function scheduleFromDraft(draft: UiTaskDraft): CustomTask["schedule"] | undefined {
  if (draft.scheduleKind === "once") {
    const at = draft.onceAt.trim();
    if (!at) return undefined;
    const timestamp = Date.parse(at);
    if (!Number.isFinite(timestamp)) throw new Error("一次性任务时间格式无效");
    return { kind: "once", at: new Date(timestamp).toISOString() };
  }

  if (draft.scheduleKind === "interval") {
    const everyMs = draft.everyMs ?? 0;
    if (!Number.isFinite(everyMs) || everyMs < MIN_TICK_INTERVAL_MS) throw new Error("周期任务间隔过短");
    const firstDelayMs = draft.firstDelayMs === null || draft.firstDelayMs === undefined
      ? everyMs
      : Math.max(0, Math.floor(draft.firstDelayMs));
    return { kind: "interval", everyMs: Math.floor(everyMs), firstDelayMs };
  }

  if (draft.scheduleKind === "preset") {
    const preset = normalizeSchedulePreset(draft.schedulePreset);
    if (!preset) throw new Error("预设任务必须选择预设");
    return { kind: "preset", preset };
  }

  if (draft.scheduleKind === "cron") {
    const expr = draft.cronExpr.trim();
    if (!isValidCronExpression(expr)) throw new Error("cron 表达式必须是 5 段");
    return { kind: "cron", expr, tz: draft.cronTz.trim() };
  }

  return undefined;
}

function taskKindFromDraft(draft: UiTaskDraft): TaskKind {
  if (draft.mode === "agent") return "agent";
  if (draft.mode === "reminder") return "reminder";
  return "todo";
}

function deliveryFromDraft(draft: UiTaskDraft, kind: TaskKind): TaskDelivery {
  if (kind === "todo") return "none";
  if (kind === "reminder") return "channel";
  const delivery = normalizeTaskDelivery(draft.delivery);
  if (executionModeFromDraft(draft, kind) === "loop" && delivery === "current-session") return "headless";
  return delivery === "none" ? "headless" : delivery;
}

function channelTargetFromDraft(draft: UiTaskDraft, kind: TaskKind): TaskChannelTarget {
  return kind === "reminder" ? normalizeChannelTarget(draft.channelTarget, kind) : "";
}

function channelNotificationTargetFromDraft(projectDir: string, draft: UiTaskDraft, kind: TaskKind): ChannelNotificationTarget | undefined {
  const target = channelTargetFromDraft(draft, kind);
  if (!target) return undefined;
  return readLatestChannelNotificationTarget(projectDir, target);
}

function readLatestChannelNotificationTarget(projectDir: string, channelId: string): ChannelNotificationTarget | undefined {
  let latest: ChannelNotificationTarget | undefined;
  const api = getPinoryHostApi(APP_ID, projectDir, "app");
  for (const provider of channelProviders(projectDir, channelId)) {
    const target = api.channel.readNotificationTarget(channelDataPath(projectDir, provider.extensionId, channelId, provider.kind));
    if (!target) continue;
    const candidate: ChannelNotificationTarget = { ...target, pluginId: provider.extensionId, extensionKind: provider.kind };
    if (!latest || Date.parse(candidate.updatedAt) > Date.parse(latest.updatedAt)) {
      latest = candidate;
    }
  }
  return latest;
}

function channelProviders(projectDir: string, channelId: string): Array<{ extensionId: string; kind: "app" | "plugin" }> {
  const providers: Array<{ extensionId: string; kind: "app" | "plugin" }> = [];
  const api = getPinoryHostApi(APP_ID, projectDir, "app");
  for (const resource of api.extensions.discoverResources({ cwd: projectDir, agentDir: api.paths.agentDir, includeDisabled: false })) {
    const manifest = resource.manifest;
    if (Object.prototype.hasOwnProperty.call(manifest.channels, channelId)) {
      providers.push({ extensionId: manifest.id, kind: resource.kind });
    }
  }
  return providers;
}

function availableChannels(projectDir: string): Array<{ id: string; label: string }> {
  const channels = new Map<string, string>();
  const api = getPinoryHostApi(APP_ID, projectDir, "app");
  for (const resource of api.extensions.discoverResources({ cwd: projectDir, agentDir: api.paths.agentDir, includeDisabled: false })) {
    const manifest = resource.manifest;
    for (const [id, channel] of Object.entries(manifest.channels)) channels.set(id, channel.label ?? id);
  }
  return [...channels].map(([id, label]) => ({ id, label }));
}

function channelTargetLabel(task: CustomTask): string {
  if (task.kind !== "reminder") return "";
  if (task.channelNotificationTarget?.targetLabel) return task.channelNotificationTarget.targetLabel;
  return task.channelTarget;
}

function executionModeFromDraft(draft: UiTaskDraft, kind: TaskKind): TaskExecutionMode {
  return kind === "agent" && draft.executionMode === "loop" ? "loop" : "single";
}

function loopPolicyFromDraft(draft: UiTaskDraft): TaskLoopPolicy {
  return {
    maxSteps: numberValue(draft.loopMaxSteps, DEFAULT_LOOP_MAX_STEPS, 1, 20),
    maxMinutes: numberValue(draft.loopMaxMinutes, DEFAULT_LOOP_MAX_MINUTES, 1, 180)
  };
}

function normalizeLoopControlAction(value: unknown): LoopControlAction {
  if (value === "pause" || value === "resume" || value === "cancel") return value;
  throw new Error("长任务控制动作必须是 pause、resume 或 cancel");
}

function normalizeLoopControlActionOrEmpty(value: unknown): LoopControlAction | "" {
  return value === "pause" || value === "resume" || value === "cancel" ? value : "";
}

function normalizeDraftScheduleKind(value: unknown): UiTaskDraft["scheduleKind"] {
  if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
  return "none";
}

function normalizeSchedulePreset(value: unknown): SchedulePreset | "" {
  if (value === "every-morning" || value === "every-evening" || value === "hourly" || value === "weekdays" || value === "weekly" || value === "monthly") return value;
  return "";
}

function normalizeTaskDelivery(value: unknown): TaskDelivery {
  if (value === "current-session" || value === "new-session" || value === "channel" || value === "none") return value;
  return "headless";
}

function isValidCronExpression(value: string): boolean {
  return value.trim().split(/\s+/).length === 5;
}

function inferTask(text: string): { executable: boolean; schedule?: CustomTask["schedule"] } {
  const schedule = inferSchedule(text);
  const asksReminder = /提醒|记得/.test(text);
  const executable = Boolean(schedule) && !asksReminder && /自动|执行|检查|整理|总结|运行|生成|写|更新/.test(text);
  return { executable, schedule };
}

function inferSchedule(text: string): CustomTask["schedule"] | undefined {
  const time = inferTimeOfDay(text);
  if (/每天|每日/.test(text)) {
    return { kind: "cron", expr: `${time?.minute ?? 0} ${time?.hour ?? 9} * * *`, tz: "Asia/Shanghai" };
  }
  if (/每周|每星期/.test(text)) {
    const weekday = inferWeekday(text);
    return { kind: "cron", expr: `${time?.minute ?? 0} ${time?.hour ?? 9} * * ${weekday ?? new Date().getDay()}`, tz: "Asia/Shanghai" };
  }
  if (/每月/.test(text)) {
    const monthlyWeekday = inferMonthlyWeekday(text);
    if (monthlyWeekday) {
      const range = monthlyWeekday.ordinal === -1 ? "22-31" : `${(monthlyWeekday.ordinal - 1) * 7 + 1}-${monthlyWeekday.ordinal * 7}`;
      return { kind: "cron", expr: `${time?.minute ?? 0} ${time?.hour ?? 9} ${range} * ${monthlyWeekday.weekday}`, tz: "Asia/Shanghai" };
    }
    const monthDay = inferMonthDay(text);
    return { kind: "cron", expr: `${time?.minute ?? 0} ${time?.hour ?? 9} ${monthDay ?? new Date().getDate()} * *`, tz: "Asia/Shanghai" };
  }
  if (!time) return undefined;
  const dayOffset = text.includes("后天") ? 2 : text.includes("明天") ? 1 : text.includes("今天") ? 0 : undefined;
  if (dayOffset === undefined) return undefined;
  const at = new Date();
  at.setDate(at.getDate() + dayOffset);
  at.setHours(time.hour, time.minute, 0, 0);
  if (at.getTime() <= Date.now()) return undefined;
  return { kind: "once", at: at.toISOString() };
}

function inferWeekday(text: string): number | undefined {
  const values: Array<[RegExp, number]> = [
    [/周日|星期日|礼拜日|周天|星期天|礼拜天/, 0],
    [/周一|星期一|礼拜一/, 1],
    [/周二|星期二|礼拜二/, 2],
    [/周三|星期三|礼拜三/, 3],
    [/周四|星期四|礼拜四/, 4],
    [/周五|星期五|礼拜五/, 5],
    [/周六|星期六|礼拜六/, 6]
  ];
  return values.find(([pattern]) => pattern.test(text))?.[1];
}

function inferMonthDay(text: string): number | undefined {
  const match = /每月\s*(\d{1,2})\s*(?:号|日)?/.exec(text);
  if (!match) return undefined;
  const day = Number(match[1]);
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : undefined;
}

function inferMonthlyWeekday(text: string): { ordinal: number; weekday: number } | undefined {
  const weekday = inferWeekday(text);
  if (weekday === undefined) return undefined;
  const ordinalPatterns: Array<[RegExp, number]> = [
    [/第\s*一\s*个|第\s*1\s*个|首个/, 1],
    [/第\s*二\s*个|第\s*2\s*个/, 2],
    [/第\s*三\s*个|第\s*3\s*个/, 3],
    [/第\s*四\s*个|第\s*4\s*个/, 4],
    [/最后\s*一?\s*个|末个/, -1]
  ];
  const ordinal = ordinalPatterns.find(([pattern]) => pattern.test(text))?.[1];
  return ordinal === undefined ? undefined : { ordinal, weekday };
}

function inferTimeOfDay(text: string): { hour: number; minute: number } | undefined {
  const match = /(?:(凌晨|早上|上午|中午|下午|晚上)\s*(\d{1,2})(?:点(?:(\d{1,2})分?)?|[:：](\d{1,2}))?|(\d{1,2})(?:[:：](\d{1,2})|点(?:(\d{1,2})分?)?))/.exec(text);
  if (!match) return undefined;
  const period = match[1] ?? "";
  let hour = Number(match[2] ?? match[5]);
  const minute = Number(match[3] ?? match[4] ?? match[6] ?? match[7] ?? 0);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) return undefined;
  if (/下午|晚上/.test(period) && hour < 12) hour += 12;
  if (/中午/.test(period) && hour < 11) hour += 12;
  if (hour < 0 || hour > 23) return undefined;
  return { hour, minute };
}

function uniqueTaskId(tasks: CustomTask[]): string {
  const existing = new Set(tasks.map((task) => task.id));
  for (let index = 0; index < 1000; index += 1) {
    const id = safeId(`task-${Date.now().toString(36)}${index ? `-${index}` : ""}`);
    if (!existing.has(id)) return id;
  }
  throw new Error("无法创建任务 id");
}

function numberValue(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
