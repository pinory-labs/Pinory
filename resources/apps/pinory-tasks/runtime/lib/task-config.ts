import { extensionDataPath } from "../../../../plugin-runtime/extension-data.ts";
import { channelDataPath } from "../../../../plugin-runtime/channel-data.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { getPinoryHostApi, type ChannelNotificationTarget } from "../../../../plugin-runtime/pinory-host.ts";

type JsonObject = Record<string, unknown>;
type TaskKind = "heartbeat" | "dream" | "agent" | "reminder" | "todo";
type ScheduleKind = "interval" | "once" | "preset" | "cron";
type TaskDelivery = "headless" | "current-session" | "new-session" | "channel" | "none";
type TaskChannelTarget = string;
type SchedulePreset = "every-morning" | "every-evening" | "hourly" | "weekdays" | "weekly" | "monthly";
type TaskExecutionMode = "single" | "loop";
type LoopControlAction = "pause" | "resume" | "cancel";
type TaskLoopPolicy = {
  maxSteps: number;
  maxMinutes: number;
};

type TaskState = {
  lastRunAt?: string;
  nextRunAt?: string;
  lastStatus?: string;
  lastError?: string;
  failureCount?: number;
  triggerCount?: number;
};

type TaskConfig = {
  enabled: boolean;
  tickIntervalMs: number;
  maxDuePerTick: number;
  displayTriggeredMessages: boolean;
  dryRun: boolean;
  heartbeat: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    prompt: string;
  };
  dream: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    prompt: string;
    govern: boolean;
    discover: boolean;
  };
};

type CustomTask = {
  id: string;
  title: string;
  kind: TaskKind;
  createdAt?: string;
  completedAt?: string;
  enabled: boolean;
  builtIn: boolean;
  prompt: string;
  completed: boolean;
  schedule?: {
    kind?: ScheduleKind;
    everyMs?: number;
    at?: string;
    firstDelayMs?: number;
    preset?: SchedulePreset;
    expr?: string;
    tz?: string;
  };
  delivery: TaskDelivery;
  channelTarget: TaskChannelTarget;
  channelNotificationTarget?: ChannelNotificationTarget;
  executionMode: TaskExecutionMode;
  loop: TaskLoopPolicy;
  maxFailures: number;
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
  channelTarget: TaskChannelTarget;
  channelTargetLabel: string;
  executionMode: TaskExecutionMode;
  loopMaxSteps: number;
  loopMaxMinutes: number;
  maxFailures: number;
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
  projectSettingsPath: string;
  promptsOverridePath: string;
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

const APP_ID = "pinory-tasks";
const MIN_TICK_INTERVAL_MS = 5_000;
const DEFAULT_TICK_INTERVAL_MS = 60_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15 * 60_000;
const DEFAULT_DREAM_INTERVAL_MS = 24 * 60 * 60_000;
const DEFAULT_LOOP_MAX_STEPS = 5;
const DEFAULT_LOOP_MAX_MINUTES = 15;

const DEFAULT_HEARTBEAT_PROMPT = [
  "你是 Pi 项目心跳巡检器，不是后台任务执行器。",
  "只检查计划任务运行状态、连续失败、反复跳过、梦境结果，以及确实需要用户注意的后台事项。",
  "没有需要用户处理的事情时，只输出 HEARTBEAT_OK。需要提醒时，输出一段简短、可执行的提醒。",
  "不要从旧聊天里脑补任务，不要执行重活，不要进行破坏性修改。"
].join("\n");

const DEFAULT_DREAM_PROMPT = [
  "你是 Pi 长期记忆治理器，不是聊天总结器。",
  "",
  "只根据本次任务消息里启用的梦境模式执行：",
  "- 整理记忆：检查已有 local/global 记忆，合并重复、冲突、过细的长期记忆。",
  "- 挖掘信息：从最近会话中提取稳定偏好、长期项目决策、可复用流程。",
  "",
  "每次梦境任务最多执行 3 条长期记忆写入、修改、合并或删除操作。优先使用当前项目已启用的长期记忆工具；没有可用记忆工具时跳过相关步骤，不要报错中断。",
  "不要记录临时排错细节、失败命令、日志、路径噪声，也不要记录 token、cookie、密码、私钥、API key 等敏感信息。",
  "无治理价值或无新增长期记忆时，输出一句简短说明。"
].join("\n");

const DEFAULT_CONFIG: TaskConfig = {
  enabled: true,
  tickIntervalMs: DEFAULT_TICK_INTERVAL_MS,
  maxDuePerTick: 1,
  displayTriggeredMessages: true,
  dryRun: false,
  heartbeat: {
    enabled: false,
    intervalMs: DEFAULT_HEARTBEAT_INTERVAL_MS,
    firstDelayMs: DEFAULT_HEARTBEAT_INTERVAL_MS,
    maxFailures: 3,
    prompt: DEFAULT_HEARTBEAT_PROMPT
  },
  dream: {
    enabled: false,
    intervalMs: DEFAULT_DREAM_INTERVAL_MS,
    firstDelayMs: DEFAULT_DREAM_INTERVAL_MS,
    maxFailures: 3,
    prompt: DEFAULT_DREAM_PROMPT,
    govern: true,
    discover: false
  }
};

export function readPiTasksConfig(projectDir: string): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const config = loadConfig(normalizedProjectDir);
  const state = loadState(normalizedProjectDir);
  const tasks = [
    toUiTask({
      id: "heartbeat",
      title: "Heartbeat",
      kind: "heartbeat",
      builtIn: true,
      enabled: config.heartbeat.enabled,
      prompt: config.heartbeat.prompt,
      completed: false,
      schedule: { kind: "interval", everyMs: config.heartbeat.intervalMs, firstDelayMs: config.heartbeat.firstDelayMs },
      delivery: "headless",
      channelTarget: "",
      executionMode: "single",
      loop: normalizeLoopPolicy(undefined),
      maxFailures: config.heartbeat.maxFailures
    }, state.heartbeat),
    toUiTask({
      id: "dream",
      title: "Dream",
      kind: "dream",
      builtIn: true,
      enabled: config.dream.enabled,
      prompt: config.dream.prompt,
      completed: false,
      schedule: { kind: "interval", everyMs: config.dream.intervalMs, firstDelayMs: config.dream.firstDelayMs },
      delivery: "headless",
      channelTarget: "",
      executionMode: "single",
      loop: normalizeLoopPolicy(undefined),
      maxFailures: config.dream.maxFailures
    }, state.dream, { govern: config.dream.govern, discover: config.dream.discover }),
    ...loadCustomTasks(normalizedProjectDir).map((task) => toUiTask(task, state[task.id]))
  ];

  return {
    channels: availableChannels(normalizedProjectDir),
    enabled: config.enabled,
    tickIntervalMs: config.tickIntervalMs,
    maxDuePerTick: config.maxDuePerTick,
    displayTriggeredMessages: config.displayTriggeredMessages,
    dryRun: config.dryRun,
    projectKey: projectKey(normalizedProjectDir),
    dataDir: dataDir(normalizedProjectDir),
    projectSettingsPath: projectSettingsPath(normalizedProjectDir),
    promptsOverridePath: promptsOverridePath(normalizedProjectDir),
    tasks,
    runs: loadRuns(normalizedProjectDir, new Set(tasks.map((task) => task.id)))
  };
}

export function writePiTasksConfig(projectDir: string, patch: JsonObject): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const settingsPath = projectSettingsPath(normalizedProjectDir);
  const settings = readJsonObject(settingsPath);
  const apps = isObject(settings.apps) ? settings.apps : {};
  const entries = isObject(apps.entries) ? apps.entries : {};
  const entry = isObject(entries[APP_ID]) ? entries[APP_ID] : {};
  const plugin = isObject(entry.config) ? entry.config : {};

  assignOptionalNumber(plugin, patch, "tickIntervalMs", MIN_TICK_INTERVAL_MS, 24 * 60 * 60_000);
  assignOptionalNumber(plugin, patch, "maxDuePerTick", 1, 20);
  assignOptionalBoolean(plugin, patch, "displayTriggeredMessages");
  assignOptionalBoolean(plugin, patch, "dryRun");

  const heartbeatPatch = readOptionalObject(patch, "heartbeat");
  if (heartbeatPatch) {
    const heartbeat = isObject(plugin.heartbeat) ? plugin.heartbeat : {};
    assignOptionalBoolean(heartbeat, heartbeatPatch, "enabled");
    assignOptionalNumber(heartbeat, heartbeatPatch, "intervalMs", MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000);
    assignOptionalNumber(heartbeat, heartbeatPatch, "firstDelayMs", 0, 365 * 24 * 60 * 60_000);
    assignOptionalNumber(heartbeat, heartbeatPatch, "maxFailures", 0, 100);
    plugin.heartbeat = heartbeat;

    if (heartbeatPatch.resetPrompt === true) {
      const overrides = readPromptsOverride(normalizedProjectDir);
      delete overrides.heartbeat;
      writePromptsOverride(normalizedProjectDir, overrides);
      delete heartbeat.prompt;
    } else if (typeof heartbeatPatch.prompt === "string") {
      const prompt = heartbeatPatch.prompt.trim();
      if (!prompt) throw new Error("heartbeat prompt 不能为空");
      const overrides = readPromptsOverride(normalizedProjectDir);
      overrides.heartbeat = prompt;
      writePromptsOverride(normalizedProjectDir, overrides);
      delete heartbeat.prompt;
    }
  }

  const dreamPatch = readOptionalObject(patch, "dream");
  if (dreamPatch) {
    const dream = isObject(plugin.dream) ? plugin.dream : {};
    assignOptionalBoolean(dream, dreamPatch, "enabled");
    assignOptionalNumber(dream, dreamPatch, "intervalMs", MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000);
    assignOptionalNumber(dream, dreamPatch, "firstDelayMs", 0, 365 * 24 * 60 * 60_000);
    assignOptionalNumber(dream, dreamPatch, "maxFailures", 0, 100);
    assignOptionalBoolean(dream, dreamPatch, "govern");
    assignOptionalBoolean(dream, dreamPatch, "discover");
    plugin.dream = dream;

    if (dreamPatch.resetPrompt === true) {
      const overrides = readPromptsOverride(normalizedProjectDir);
      delete overrides.dream;
      writePromptsOverride(normalizedProjectDir, overrides);
      delete dream.prompt;
    } else if (typeof dreamPatch.prompt === "string") {
      const prompt = dreamPatch.prompt.trim();
      if (!prompt) throw new Error("dream prompt 不能为空");
      const overrides = readPromptsOverride(normalizedProjectDir);
      overrides.dream = prompt;
      writePromptsOverride(normalizedProjectDir, overrides);
      delete dream.prompt;
    }
  }

  entry.config = plugin;
  entries[APP_ID] = entry;
  apps.entries = entries;
  settings.apps = apps;
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  return readPiTasksConfig(normalizedProjectDir);
}

export function createPiTask(projectDir: string, draftInput: unknown): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const draft = normalizePiTaskDraft(draftInput);
  const title = draft.title.trim();
  if (!title) throw new Error("任务内容不能为空");
  const tasks = loadCustomTasks(normalizedProjectDir);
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
    channelTarget: channelTargetFromDraft(draft, kind),
    channelNotificationTarget: channelNotificationTargetFromDraft(normalizedProjectDir, draft, kind),
    executionMode: executionModeFromDraft(draft, kind),
    loop: loopPolicyFromDraft(draft),
    maxFailures: 3
  };
  writeCustomTasks(normalizedProjectDir, [task, ...tasks]);
  return readPiTasksConfig(normalizedProjectDir);
}

export function createPiTodo(projectDir: string, textInput: unknown): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const title = stringValue(textInput, "").trim();
  if (!title) throw new Error("事项内容不能为空");
  const tasks = loadCustomTasks(normalizedProjectDir);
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
  writeCustomTasks(normalizedProjectDir, [task, ...tasks]);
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

export function updatePiTask(projectDir: string, taskId: string, patch: JsonObject): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const safeTaskId = safeId(taskId);
  if (!safeTaskId) throw new Error("任务不存在");
  const tasks = loadCustomTasks(normalizedProjectDir);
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
    task.channelTarget = channelTargetFromDraft(draft, kind);
    task.channelNotificationTarget = channelNotificationTargetFromDraft(normalizedProjectDir, draft, kind);
    task.executionMode = executionModeFromDraft(draft, kind);
    task.loop = loopPolicyFromDraft(draft);
    task.enabled = !task.completed && kind !== "todo" && schedule !== undefined;
  }
  if (typeof patch.completed === "boolean") {
    const wasCompleted = task.completed;
    task.completed = patch.completed;
    if (task.completed) {
      task.enabled = false;
      if (!wasCompleted || !task.completedAt) task.completedAt = new Date().toISOString();
    } else if (task.kind !== "todo" && task.schedule) {
      task.enabled = true;
      task.completedAt = "";
    } else {
      task.completedAt = "";
    }
  }
  if (typeof patch.enabled === "boolean") task.enabled = task.completed ? false : patch.enabled;
  tasks[index] = task;
  writeCustomTasks(normalizedProjectDir, tasks);
  clearTaskState(normalizedProjectDir, safeTaskId);
  return readPiTasksConfig(normalizedProjectDir);
}

export function deletePiTask(projectDir: string, taskId: string): UiTasksConfig {
  const normalizedProjectDir = resolve(projectDir);
  const safeTaskId = safeId(taskId);
  const tasks = loadCustomTasks(normalizedProjectDir).filter((task) => task.id !== safeTaskId);
  writeCustomTasks(normalizedProjectDir, tasks);
  clearTaskState(normalizedProjectDir, safeTaskId);
  removeTaskRuns(normalizedProjectDir, safeTaskId);
  return readPiTasksConfig(normalizedProjectDir);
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

function loadConfig(projectDir: string): TaskConfig {
  const api = getPinoryHostApi(APP_ID, projectDir, "app");
  const projectSettings = readJsonObject(projectSettingsPath(projectDir));
  const mergedSettings = deepMerge(readJsonObject(join(api.paths.agentDir, "settings.json")), projectSettings);
  const rawPluginSettings = deepMerge(DEFAULT_CONFIG as unknown as JsonObject, appSettingsFrom(mergedSettings));
  const config = normalizeConfig(rawPluginSettings);
  const prompts = readPromptsOverride(projectDir);
  if (typeof prompts.heartbeat === "string" && prompts.heartbeat.trim()) config.heartbeat.prompt = prompts.heartbeat.trim();
  if (typeof prompts.dream === "string" && prompts.dream.trim()) config.dream.prompt = prompts.dream.trim();
  return config;
}

function normalizeConfig(raw: JsonObject): TaskConfig {
  const heartbeat = readOptionalObject(raw, "heartbeat") ?? {};
  const dream = readOptionalObject(raw, "dream") ?? {};
  return {
    enabled: booleanValue(raw.enabled, DEFAULT_CONFIG.enabled),
    tickIntervalMs: numberValue(raw.tickIntervalMs, DEFAULT_CONFIG.tickIntervalMs, MIN_TICK_INTERVAL_MS, 24 * 60 * 60_000),
    maxDuePerTick: numberValue(raw.maxDuePerTick, DEFAULT_CONFIG.maxDuePerTick, 1, 20),
    displayTriggeredMessages: booleanValue(raw.displayTriggeredMessages, DEFAULT_CONFIG.displayTriggeredMessages),
    dryRun: booleanValue(raw.dryRun, DEFAULT_CONFIG.dryRun),
    heartbeat: {
      enabled: booleanValue(heartbeat.enabled, DEFAULT_CONFIG.heartbeat.enabled),
      intervalMs: numberValue(heartbeat.intervalMs, DEFAULT_CONFIG.heartbeat.intervalMs, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000),
      firstDelayMs: numberValue(heartbeat.firstDelayMs, DEFAULT_CONFIG.heartbeat.firstDelayMs, 0, 365 * 24 * 60 * 60_000),
      maxFailures: numberValue(heartbeat.maxFailures, DEFAULT_CONFIG.heartbeat.maxFailures, 0, 100),
      prompt: DEFAULT_CONFIG.heartbeat.prompt
    },
    dream: {
      enabled: booleanValue(dream.enabled, DEFAULT_CONFIG.dream.enabled),
      intervalMs: numberValue(dream.intervalMs, DEFAULT_CONFIG.dream.intervalMs, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000),
      firstDelayMs: numberValue(dream.firstDelayMs, DEFAULT_CONFIG.dream.firstDelayMs, 0, 365 * 24 * 60 * 60_000),
      maxFailures: numberValue(dream.maxFailures, DEFAULT_CONFIG.dream.maxFailures, 0, 100),
      prompt: DEFAULT_CONFIG.dream.prompt,
      govern: booleanValue(dream.govern, DEFAULT_CONFIG.dream.govern),
      discover: booleanValue(dream.discover, DEFAULT_CONFIG.dream.discover)
    }
  };
}

function toUiTask(task: CustomTask, state: TaskState | undefined, extra: Pick<UiTaskItem, "govern" | "discover"> = {}): UiTaskItem {
  const schedule = task.schedule ?? {};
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
    channelTarget: task.channelTarget,
    channelTargetLabel: channelTargetLabel(task),
    executionMode: task.executionMode,
    loopMaxSteps: task.loop.maxSteps,
    loopMaxMinutes: task.loop.maxMinutes,
    maxFailures: task.maxFailures,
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

function loadCustomTasks(projectDir: string): CustomTask[] {
  const store = readJsonObject(customTasksPath(projectDir));
  const rawTasks = Array.isArray(store.tasks) ? store.tasks : [];
  const tasks: CustomTask[] = [];
  for (const item of rawTasks) {
    if (!isObject(item)) continue;
    const id = stringValue(item.id, "");
    const kind: TaskKind = item.kind === "todo" ? "todo" : item.kind === "reminder" ? "reminder" : "agent";
    const prompt = stringValue(item.prompt, "");
    if (!id || (kind === "agent" && !prompt)) continue;
    const executionMode = normalizeExecutionMode(item.executionMode, kind);
    const schedule = isObject(item.schedule) ? item.schedule : {};
    const scheduleKind = normalizeStoredScheduleKind(schedule.kind);
    const hasSchedule = hasStoredSchedule(schedule, scheduleKind);
    tasks.push({
      id,
      title: stringValue(item.title, id),
      kind,
      createdAt: stringValue(item.createdAt, ""),
      completedAt: stringValue(item.completedAt, ""),
      enabled: kind !== "todo" && booleanValue(item.enabled, true),
      builtIn: false,
      prompt,
      completed: booleanValue(item.completed, false),
      schedule: hasSchedule ? normalizeStoredSchedule(schedule, scheduleKind) : undefined,
      delivery: normalizeDeliveryForExecution(item.delivery, kind, executionMode),
      channelTarget: normalizeChannelTarget(item.channelTarget, kind),
      channelNotificationTarget: normalizeChannelNotificationTarget(item.channelNotificationTarget, normalizeChannelTarget(item.channelTarget, kind)),
      executionMode,
      loop: normalizeLoopPolicy(item.loop),
      maxFailures: numberValue(item.maxFailures, 3, 0, 100)
    });
  }
  return tasks;
}

function writeCustomTasks(projectDir: string, tasks: CustomTask[]): void {
  const filePath = customTasksPath(projectDir);
  if (tasks.length === 0) {
    rmSync(filePath, { force: true });
    return;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify({ tasks }, null, 2)}\n`, "utf8");
}

function clearTaskState(projectDir: string, taskId: string): void {
  const filePath = statePath(projectDir);
  const state = readJsonObject(filePath);
  if (!isObject(state.tasks) || !isObject(state.tasks[taskId])) return;
  delete state.tasks[taskId];
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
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

function removeTaskRuns(projectDir: string, taskId: string): void {
  const filePath = runsPath(projectDir);
  if (!existsSync(filePath)) return;
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  const kept = lines.filter((line) => {
    try {
      const value = JSON.parse(line) as unknown;
      return !isObject(value) || stringValue(value.taskId, "") !== taskId;
    } catch {
      return true;
    }
  });
  if (kept.length === lines.length) return;
  if (kept.length === 0) {
    rmSync(filePath, { force: true });
    removeTaskLoopFiles(projectDir, taskId, lines);
    return;
  }
  writeFileSync(filePath, `${kept.join("\n")}\n`, "utf8");
  removeTaskLoopFiles(projectDir, taskId, lines.filter((line) => !kept.includes(line)));
}

function removeTaskLoopFiles(projectDir: string, taskId: string, lines: string[]): void {
  for (const line of lines) {
    try {
      const value = JSON.parse(line) as unknown;
      if (!isObject(value) || stringValue(value.taskId, "") !== taskId) continue;
      const runId = stringValue(value.runId, "");
      if (!runId) continue;
      rmSync(loopEventsPath(projectDir, runId), { force: true });
      rmSync(loopControlPath(projectDir, runId), { force: true });
    } catch {
      // Ignore corrupt run rows while deleting task-owned loop files.
    }
  }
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

function readPromptsOverride(projectDir: string): Record<string, string> {
  const raw = readJsonObject(promptsOverridePath(projectDir));
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.trim()) result[key] = value.trim();
  }
  return result;
}

function writePromptsOverride(projectDir: string, overrides: Record<string, string>): void {
  const filePath = promptsOverridePath(projectDir);
  if (Object.keys(overrides).length === 0) {
    rmSync(filePath, { force: true });
    return;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(overrides, null, 2)}\n`, "utf8");
}

function readJsonObject(filePath: string): JsonObject {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function projectSettingsPath(projectDir: string): string {
  return join(projectDir, ".pi", "settings.json");
}

function dataDir(projectDir: string): string {
  return extensionDataPath(projectDir, APP_ID, "app");
}

function customTasksPath(projectDir: string): string {
  return join(dataDir(projectDir), "custom-tasks.json");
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

function promptsOverridePath(projectDir: string): string {
  return join(dataDir(projectDir), "prompts-override.json");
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

function normalizeChannelNotificationTarget(value: unknown, channelTarget: TaskChannelTarget): ChannelNotificationTarget | undefined {
  if (!channelTarget || !isObject(value)) return undefined;
  if (value.channelId !== channelTarget) return undefined;
  if (typeof value.targetId !== "string" || !value.targetId.trim()) return undefined;
  if (typeof value.participantId !== "string" || !value.participantId.trim()) return undefined;
  if (typeof value.updatedAt !== "string" || !value.updatedAt.trim()) return undefined;
  return {
    pluginId: typeof value.pluginId === "string" && value.pluginId.trim() ? value.pluginId : undefined,
    extensionKind: value.extensionKind === "app" ? "app" : "plugin",
    channelId: channelTarget,
    targetId: value.targetId,
    participantId: value.participantId,
    updatedAt: value.updatedAt,
    groupId: typeof value.groupId === "string" && value.groupId.trim() ? value.groupId : undefined,
    contextToken: typeof value.contextToken === "string" && value.contextToken.trim() ? value.contextToken : undefined,
    lastMessageId: typeof value.lastMessageId === "string" && value.lastMessageId.trim() ? value.lastMessageId : undefined,
    targetLabel: typeof value.targetLabel === "string" && value.targetLabel.trim() ? value.targetLabel : undefined
  };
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

function normalizeExecutionMode(value: unknown, kind: TaskKind): TaskExecutionMode {
  return kind === "agent" && value === "loop" ? "loop" : "single";
}

function normalizeDeliveryForExecution(value: unknown, kind: TaskKind, executionMode: TaskExecutionMode): TaskDelivery {
  const delivery = normalizeTaskDeliveryForKind(value, kind);
  return executionMode === "loop" && delivery === "current-session" ? "headless" : delivery;
}

function normalizeLoopControlAction(value: unknown): LoopControlAction {
  if (value === "pause" || value === "resume" || value === "cancel") return value;
  throw new Error("长任务控制动作必须是 pause、resume 或 cancel");
}

function normalizeLoopControlActionOrEmpty(value: unknown): LoopControlAction | "" {
  return value === "pause" || value === "resume" || value === "cancel" ? value : "";
}

function normalizeLoopPolicy(raw: unknown): TaskLoopPolicy {
  const value = isObject(raw) ? raw : {};
  return {
    maxSteps: numberValue(value.maxSteps, DEFAULT_LOOP_MAX_STEPS, 1, 20),
    maxMinutes: numberValue(value.maxMinutes, DEFAULT_LOOP_MAX_MINUTES, 1, 180)
  };
}

function normalizeDraftScheduleKind(value: unknown): UiTaskDraft["scheduleKind"] {
  if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
  return "none";
}

function normalizeSchedulePreset(value: unknown): SchedulePreset | "" {
  if (value === "every-morning" || value === "every-evening" || value === "hourly" || value === "weekdays" || value === "weekly" || value === "monthly") return value;
  return "";
}

function normalizeStoredScheduleKind(value: unknown): ScheduleKind {
  if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
  return "interval";
}

function hasStoredSchedule(schedule: JsonObject, kind: ScheduleKind): boolean {
  if (kind === "once") return typeof schedule.at === "string" && schedule.at.trim().length > 0;
  if (kind === "interval") return schedule.everyMs !== undefined || schedule.firstDelayMs !== undefined;
  if (kind === "preset") return Boolean(normalizeSchedulePreset(schedule.preset));
  return typeof schedule.expr === "string" && isValidCronExpression(schedule.expr);
}

function normalizeStoredSchedule(schedule: JsonObject, kind: ScheduleKind): NonNullable<CustomTask["schedule"]> {
  if (kind === "once") {
    return { kind, at: typeof schedule.at === "string" ? schedule.at : "" };
  }
  if (kind === "interval") {
    return {
      kind,
      everyMs: numberOrNull(schedule.everyMs) ?? 60 * 60_000,
      firstDelayMs: numberOrNull(schedule.firstDelayMs) ?? numberOrNull(schedule.everyMs) ?? 60 * 60_000
    };
  }
  if (kind === "preset") {
    return { kind, preset: normalizeSchedulePreset(schedule.preset) || "every-morning" };
  }
  return { kind, expr: typeof schedule.expr === "string" ? schedule.expr.trim() : "", tz: typeof schedule.tz === "string" ? schedule.tz.trim() : "" };
}

function normalizeTaskDelivery(value: unknown): TaskDelivery {
  if (value === "current-session" || value === "new-session" || value === "channel" || value === "none") return value;
  return "headless";
}

function normalizeTaskDeliveryForKind(value: unknown, kind: TaskKind): TaskDelivery {
  if (kind === "todo") return "none";
  if (kind === "reminder") return "channel";
  return normalizeTaskDelivery(value);
}

function normalizeChannelTarget(value: unknown, kind: TaskKind): TaskChannelTarget {
  if (kind !== "reminder") return "";
  return typeof value === "string" ? value.trim() : "";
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

function safeId(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

function appSettingsFrom(settings: JsonObject): JsonObject {
  const apps = settings.apps;
  if (!isObject(apps)) return {};
  const entries = apps.entries;
  if (!isObject(entries)) return {};
  const entry = entries[APP_ID];
  if (!isObject(entry)) return {};
  const config = isObject(entry.config) ? entry.config : {};
  return {
    ...config,
    ...(typeof entry.enabled === "boolean" ? { enabled: entry.enabled } : {})
  };
}

function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
  const result: JsonObject = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const oldValue = result[key];
    result[key] = isObject(oldValue) && isObject(value) ? deepMerge(oldValue, value) : value;
  }
  return result;
}

function readOptionalObject(body: JsonObject, key: string): JsonObject | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new Error(`${key} 必须是对象`);
  return value;
}

function assignOptionalBoolean(target: JsonObject, source: JsonObject, key: string): void {
  if (source[key] === undefined) return;
  if (typeof source[key] !== "boolean") throw new Error(`${key} 必须是布尔值`);
  target[key] = source[key];
}

function assignOptionalNumber(target: JsonObject, source: JsonObject, key: string, min: number, max: number): void {
  if (source[key] === undefined) return;
  const value = source[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${key} 必须是数字`);
  target[key] = Math.min(max, Math.max(min, Math.floor(value)));
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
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
