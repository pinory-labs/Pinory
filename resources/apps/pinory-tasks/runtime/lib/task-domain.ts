import { extensionDataPath } from "../../../../plugin-runtime/extension-data.ts";
import { getPinoryHostApi, type ChannelNotificationTarget } from "../../../../plugin-runtime/pinory-host.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const APP_ID = "pinory-tasks";
export const BUILTIN_TASK_IDS = new Set(["heartbeat", "dream"]);
export const MIN_TICK_INTERVAL_MS = 5_000;
export const DEFAULT_LOOP_MAX_STEPS = 5;
export const DEFAULT_LOOP_MAX_MINUTES = 15;
const DEFAULT_TICK_INTERVAL_MS = 60_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15 * 60_000;
const DEFAULT_DREAM_INTERVAL_MS = 24 * 60 * 60_000;

export type JsonObject = Record<string, unknown>;
export type TaskKind = "heartbeat" | "dream" | "agent" | "reminder" | "todo";
export type ScheduleKind = "interval" | "once" | "preset" | "cron";
export type SchedulePreset = "every-morning" | "every-evening" | "hourly" | "weekdays" | "weekly" | "monthly";
export type TaskDelivery = "current-session" | "headless" | "new-session" | "channel" | "none";
export type TaskChannelTarget = string;
export type TaskExecutionMode = "single" | "loop";
export type TaskLoopPolicy = {
	maxSteps: number;
	maxMinutes: number;
};

export type Schedule = {
	kind: ScheduleKind;
	everyMs?: number;
	at?: string;
	firstDelayMs?: number;
	preset?: SchedulePreset;
	expr?: string;
	tz?: string;
};

export type TimeWindow = {
	start: string;
	end: string;
};

export type TaskConditions = {
	onlyWhenIdle?: boolean;
	daysOfWeek?: number[];
	timeWindows?: TimeWindow[];
	requireFiles?: string[];
	skipIfFilesExist?: string[];
	requireEnv?: string[];
	skipIfEnv?: string[];
	retryAfterMs?: number;
};

export type Task = {
	id: string;
	title: string;
	kind: TaskKind;
	enabled: boolean;
	builtIn: boolean;
	prompt: string;
	schedule?: Schedule;
	delivery: TaskDelivery;
	channelTarget: TaskChannelTarget;
	channelNotificationTarget?: ChannelNotificationTarget;
	executionMode: TaskExecutionMode;
	loop: TaskLoopPolicy;
	maxFailures: number;
	conditions?: TaskConditions;
	completed: boolean;
	createdAt?: string;
	completedAt?: string;
	deleteAfterRun?: boolean;
	dreamModes?: {
		govern: boolean;
		discover: boolean;
	};
};

export type TaskConfig = {
	enabled: boolean;
	tickIntervalMs: number;
	maxDuePerTick: number;
	displayTriggeredMessages: boolean;
	dryRun: boolean;
	heartbeat: {
		enabled: boolean;
		intervalMs: number;
		firstDelayMs: number;
		prompt: string;
		maxFailures: number;
		conditions: TaskConditions;
	};
	dream: {
		enabled: boolean;
		intervalMs: number;
		firstDelayMs: number;
		prompt: string;
		maxFailures: number;
		conditions: TaskConditions;
		govern: boolean;
		discover: boolean;
	};
};

const DEFAULT_HEARTBEAT_PROMPT = [
	"你是 Pi 项目心跳巡检器，不是后台任务执行器。",
	"只检查计划任务运行状态、连续失败、反复跳过、梦境结果，以及确实需要用户注意的后台事项。",
	"没有需要用户处理的事情时，只输出 HEARTBEAT_OK。需要提醒时，输出一段简短、可执行的提醒。",
	"不要从旧聊天里脑补任务，不要执行重活，不要进行破坏性修改。",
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
	"无治理价值或无新增长期记忆时，输出一句简短说明。",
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
		prompt: DEFAULT_HEARTBEAT_PROMPT,
		maxFailures: 3,
		conditions: {},
	},
	dream: {
		enabled: false,
		intervalMs: DEFAULT_DREAM_INTERVAL_MS,
		firstDelayMs: DEFAULT_DREAM_INTERVAL_MS,
		prompt: DEFAULT_DREAM_PROMPT,
		maxFailures: 3,
		conditions: {},
		govern: true,
		discover: false,
	},
};

export function safeId(value: string): string {
	return value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

export function normalizeSchedule(raw: unknown, fallbackMs: number): Schedule {
	if (isObject(raw)) {
		const kind = normalizeScheduleKind(raw.kind);
		if (kind === "once") {
			return { kind, at: stringValue(raw.at, new Date(Date.now() + fallbackMs).toISOString()) };
		}
		if (kind === "preset") return { kind, preset: normalizeSchedulePreset(raw.preset) || "every-morning" };
		if (kind === "cron") return { kind, expr: stringValue(raw.expr, "0 9 * * *"), tz: stringValue(raw.tz, "") };
		return {
			kind,
			everyMs: numberInRange(raw.everyMs, fallbackMs, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000),
			firstDelayMs: numberInRange(raw.firstDelayMs, fallbackMs, 0, 365 * 24 * 60 * 60_000),
		};
	}
	return { kind: "interval", everyMs: fallbackMs, firstDelayMs: fallbackMs };
}

export function normalizeScheduleKind(value: unknown): ScheduleKind {
	if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
	return "interval";
}

export function normalizeTaskDelivery(value: unknown, kind: TaskKind): TaskDelivery {
	if (kind === "todo") return "none";
	if (kind === "reminder") return "channel";
	if (value === "current-session" || value === "new-session" || value === "channel" || value === "none") return value;
	return "headless";
}

export function normalizeDeliveryForExecution(value: unknown, kind: TaskKind, executionMode: TaskExecutionMode): TaskDelivery {
	const delivery = normalizeTaskDelivery(value, kind);
	return executionMode === "loop" && delivery === "current-session" ? "headless" : delivery;
}

export function normalizeChannelTarget(value: unknown, kind: TaskKind): TaskChannelTarget {
	if (kind !== "reminder") return "";
	return typeof value === "string" ? value.trim() : "";
}

export function normalizeChannelNotificationTarget(value: unknown, channelTarget: TaskChannelTarget): ChannelNotificationTarget | undefined {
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
		targetLabel: typeof value.targetLabel === "string" && value.targetLabel.trim() ? value.targetLabel : undefined,
	};
}

export function normalizeExecutionMode(value: unknown, kind: TaskKind): TaskExecutionMode {
	if (kind !== "agent") return "single";
	return value === "loop" ? "loop" : "single";
}

export function normalizeLoopPolicy(raw: unknown): TaskLoopPolicy {
	const value = isObject(raw) ? raw : {};
	return {
		maxSteps: numberInRange(value.maxSteps, DEFAULT_LOOP_MAX_STEPS, 1, 20),
		maxMinutes: numberInRange(value.maxMinutes, DEFAULT_LOOP_MAX_MINUTES, 1, 180),
	};
}

export function normalizeSchedulePreset(value: unknown): SchedulePreset | undefined {
	if (value === "every-morning" || value === "every-evening" || value === "hourly" || value === "weekdays" || value === "weekly" || value === "monthly") return value;
	return undefined;
}

export function normalizeCustomTask(raw: unknown): Task | null {
	if (!isObject(raw)) return null;
	const id = safeId(typeof raw.id === "string" ? raw.id : "");
	if (!id || BUILTIN_TASK_IDS.has(id)) return null;
	const kind: TaskKind = raw.kind === "todo" ? "todo" : raw.kind === "reminder" ? "reminder" : "agent";
	const prompt = stringValue(raw.prompt, "");
	if (kind === "agent" && !prompt) return null;
	const executionMode = normalizeExecutionMode(raw.executionMode, kind);
	const schedule = kind !== "todo" && isObject(raw.schedule) && Object.keys(raw.schedule).length ? normalizeSchedule(raw.schedule, 60 * 60_000) : undefined;
	return {
		id,
		title: stringValue(raw.title, id),
		kind,
		enabled: kind !== "todo" && !boolValue(raw.completed, false) && !!schedule && boolValue(raw.enabled, true),
		builtIn: false,
		prompt,
		schedule,
		delivery: normalizeDeliveryForExecution(raw.delivery, kind, executionMode),
		channelTarget: normalizeChannelTarget(raw.channelTarget, kind),
		channelNotificationTarget: normalizeChannelNotificationTarget(raw.channelNotificationTarget, normalizeChannelTarget(raw.channelTarget, kind)),
		executionMode,
		loop: normalizeLoopPolicy(raw.loop),
		maxFailures: numberInRange(raw.maxFailures, 3, 0, 100),
		conditions: normalizeConditions(raw.conditions),
		completed: boolValue(raw.completed, false),
		createdAt: stringValue(raw.createdAt, ""),
		completedAt: stringValue(raw.completedAt, ""),
		deleteAfterRun: boolValue(raw.deleteAfterRun, false),
	};
}

export function normalizeConditions(raw: unknown): TaskConditions {
	if (!isObject(raw)) return {};
	const result: TaskConditions = {};
	if (typeof raw.onlyWhenIdle === "boolean") result.onlyWhenIdle = raw.onlyWhenIdle;
	if (Array.isArray(raw.daysOfWeek)) {
		const days = raw.daysOfWeek
			.map((item) => (typeof item === "number" ? item : typeof item === "string" ? Number(item) : NaN))
			.filter((item) => Number.isInteger(item) && item >= 0 && item <= 6);
		if (days.length) result.daysOfWeek = [...new Set(days)];
	}
	if (Array.isArray(raw.timeWindows)) {
		const windows = raw.timeWindows
			.filter(isObject)
			.map((item) => ({ start: stringValue(item.start, ""), end: stringValue(item.end, "") }))
			.filter((item) => /^\d{2}:\d{2}$/.test(item.start) && /^\d{2}:\d{2}$/.test(item.end));
		if (windows.length) result.timeWindows = windows;
	}
	result.requireFiles = stringArrayValue(raw.requireFiles);
	result.skipIfFilesExist = stringArrayValue(raw.skipIfFilesExist);
	result.requireEnv = stringArrayValue(raw.requireEnv);
	result.skipIfEnv = stringArrayValue(raw.skipIfEnv);
	if (raw.retryAfterMs !== undefined) result.retryAfterMs = numberInRange(raw.retryAfterMs, 5 * 60_000, MIN_TICK_INTERVAL_MS, 30 * 24 * 60 * 60_000);
	return result;
}

export function stringArrayValue(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const items = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
	return items.length ? items : undefined;
}

export function numberInRange(value: unknown, fallback: number, min: number, max: number): number {
	const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
	if (!Number.isFinite(n)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(n)));
}

export function boolValue(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

export function stringValue(value: unknown, fallback: string): string {
	return typeof value === "string" && value.trim() ? value : fallback;
}

export function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function nestedSettings(raw: JsonObject, key: "heartbeat" | "dream"): JsonObject {
	const value = raw[key];
	return isObject(value) ? value : {};
}

export function normalizeConfig(raw: JsonObject): TaskConfig {
	const heartbeat = nestedSettings(raw, "heartbeat");
	const dream = nestedSettings(raw, "dream");
	return {
		enabled: boolValue(raw.enabled, DEFAULT_CONFIG.enabled),
		tickIntervalMs: numberInRange(raw.tickIntervalMs, DEFAULT_CONFIG.tickIntervalMs, MIN_TICK_INTERVAL_MS, 24 * 60 * 60_000),
		maxDuePerTick: numberInRange(raw.maxDuePerTick, DEFAULT_CONFIG.maxDuePerTick, 1, 20),
		displayTriggeredMessages: boolValue(raw.displayTriggeredMessages, DEFAULT_CONFIG.displayTriggeredMessages),
		dryRun: boolValue(raw.dryRun, DEFAULT_CONFIG.dryRun),
		heartbeat: {
			enabled: boolValue(heartbeat.enabled, DEFAULT_CONFIG.heartbeat.enabled),
			intervalMs: numberInRange(heartbeat.intervalMs, DEFAULT_CONFIG.heartbeat.intervalMs, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000),
			firstDelayMs: numberInRange(heartbeat.firstDelayMs, DEFAULT_CONFIG.heartbeat.firstDelayMs, 0, 365 * 24 * 60 * 60_000),
			prompt: DEFAULT_CONFIG.heartbeat.prompt,
			maxFailures: numberInRange(heartbeat.maxFailures, DEFAULT_CONFIG.heartbeat.maxFailures, 0, 100),
			conditions: normalizeConditions(heartbeat.conditions),
		},
		dream: {
			enabled: boolValue(dream.enabled, DEFAULT_CONFIG.dream.enabled),
			intervalMs: numberInRange(dream.intervalMs, DEFAULT_CONFIG.dream.intervalMs, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000),
			firstDelayMs: numberInRange(dream.firstDelayMs, DEFAULT_CONFIG.dream.firstDelayMs, 0, 365 * 24 * 60 * 60_000),
			prompt: DEFAULT_CONFIG.dream.prompt,
			maxFailures: numberInRange(dream.maxFailures, DEFAULT_CONFIG.dream.maxFailures, 0, 100),
			conditions: normalizeConditions(dream.conditions),
			govern: boolValue(dream.govern, DEFAULT_CONFIG.dream.govern),
			discover: boolValue(dream.discover, DEFAULT_CONFIG.dream.discover),
		},
	};
}

export function dataDir(projectDir: string): string {
  return extensionDataPath(resolve(projectDir), APP_ID, "app");
}

export function readJsonObject(file: string): JsonObject {
  if (!existsSync(file)) return {};
  const value = JSON.parse(readFileSync(file, "utf8"));
  if (!isObject(value)) throw new Error("Task data must contain a JSON object: " + file);
  return value;
}

export function loadTaskConfig(projectDir: string): TaskConfig & { globalSettingsPath: string; projectSettingsPath: string } {
  const api = getPinoryHostApi(APP_ID, projectDir, "app");
  const resource = api.extensions.discoverResources({ cwd: projectDir, agentDir: api.paths.agentDir, includeDisabled: true })
    .find(item => item.kind === "app" && item.manifest.id === APP_ID);
  if (!resource || resource.error) throw new Error("Tasks App is unavailable");
  const state = api.extensions.readConfigState(projectDir, APP_ID, resource.manifest, "app");
  const config = normalizeConfig(state.effective);
  config.enabled = resource.enabled;
  const prompts = readPromptsOverride(projectDir);
  for (const id of ["heartbeat", "dream"] as const) {
    if (typeof prompts[id] === "string" && prompts[id].trim()) config[id].prompt = prompts[id].trim();
  }
  return { ...config, globalSettingsPath: state.globalSettingsPath, projectSettingsPath: state.projectSettingsPath };
}

export function readCustomTasks(projectDir: string): Task[] {
  const store = readJsonObject(join(dataDir(projectDir), "custom-tasks.json"));
  if (store.tasks !== undefined && !Array.isArray(store.tasks)) throw new Error("Invalid task store; the stored data has been preserved");
  return (Array.isArray(store.tasks) ? store.tasks : []).map(raw => {
    const task = normalizeCustomTask(raw);
    if (!task) throw new Error("Invalid task data; the stored tasks have been preserved");
    return task;
  });
}

export function readPromptsOverride(projectDir: string): Record<string, string> {
  const raw = readJsonObject(join(dataDir(projectDir), "prompts-override.json"));
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string" && !!entry[1].trim()));
}

export function writeCustomTasks(projectDir: string, tasks: Task[]): void {
  const file = join(dataDir(projectDir), "custom-tasks.json");
  const normalized = tasks.map(task => {
    const value = normalizeCustomTask(task);
    if (!value) throw new Error("Invalid stored task: " + task.id);
    return value;
  });
  if (!normalized.length) { rmSync(file, { force: true }); return; }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ tasks: normalized }, null, 2) + "\n", "utf8");
}

export function addStoredTask(projectDir: string, task: Task): Task {
  const tasks = readCustomTasks(projectDir);
  const normalized = normalizeCustomTask(task);
  if (!normalized) throw new Error("Invalid task: " + task.id);
  if (tasks.some(item => item.id === normalized.id)) throw new Error("Task already exists: " + normalized.id);
  writeCustomTasks(projectDir, [normalized, ...tasks]);
  return normalized;
}

export function updateStoredTask(projectDir: string, id: string, patch: JsonObject): Task {
  const tasks = readCustomTasks(projectDir);
  const index = tasks.findIndex(task => task.id === safeId(id));
  if (index < 0) throw new Error("Task not found: " + id);
  const old = tasks[index];
  const completed = typeof patch.completed === "boolean" ? patch.completed : old.completed;
  const updated = normalizeCustomTask({ ...old, ...patch, id: old.id, createdAt: old.createdAt, completed,
    completedAt: completed ? old.completedAt || new Date().toISOString() : "",
    enabled: completed ? false : typeof patch.enabled === "boolean" ? patch.enabled : old.completed && !completed ? true : old.enabled });
  if (!updated) throw new Error("Invalid task update: " + id);
  tasks[index] = updated;
  writeCustomTasks(projectDir, tasks);
  if (["schedule", "kind", "enabled", "completed", "conditions"].some(key => key in patch)) resetTaskSchedule(projectDir, id);
  return updated;
}

export function resetTaskSchedule(projectDir: string, id: string): void {
  const file = join(dataDir(projectDir), "state.json");
  const state = readJsonObject(file);
  if (!isObject(state.tasks) || !isObject(state.tasks[id])) return;
  delete state.tasks[id].nextRunAt;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2) + "\n", "utf8");
}

export function writeTaskConfig(projectDir: string, patch: JsonObject): void {
  const normalizedProjectDir = resolve(projectDir);
  const settingsPath = projectSettingsPath(normalizedProjectDir);
  const settings = readJsonObject(settingsPath);
  const apps = isObject(settings.apps) ? settings.apps : {};
  const entries = isObject(apps.entries) ? apps.entries : {};
  const entry = isObject(entries[APP_ID]) ? entries[APP_ID] : {};
  const config = isObject(entry.config) ? entry.config : {};

  assignOptionalNumber(config, patch, "tickIntervalMs", MIN_TICK_INTERVAL_MS, 24 * 60 * 60_000);
  assignOptionalNumber(config, patch, "maxDuePerTick", 1, 20);
  assignOptionalBoolean(config, patch, "displayTriggeredMessages");
  assignOptionalBoolean(config, patch, "dryRun");

  const overrides = readPromptsOverride(normalizedProjectDir);
  let promptsChanged = false;
  for (const id of ["heartbeat", "dream"] as const) {
    const taskPatch = readOptionalObject(patch, id);
    if (!taskPatch) continue;
    const taskConfig = isObject(config[id]) ? config[id] : {};
    assignOptionalBoolean(taskConfig, taskPatch, "enabled");
    assignOptionalNumber(taskConfig, taskPatch, "intervalMs", MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000);
    assignOptionalNumber(taskConfig, taskPatch, "firstDelayMs", 0, 365 * 24 * 60 * 60_000);
    assignOptionalNumber(taskConfig, taskPatch, "maxFailures", 0, 100);
    const conditions = readOptionalObject(taskPatch, "conditions");
    if (conditions) taskConfig.conditions = normalizeConditions(conditions);
    if (id === "dream") {
      assignOptionalBoolean(taskConfig, taskPatch, "govern");
      assignOptionalBoolean(taskConfig, taskPatch, "discover");
    }
    if (taskPatch.resetPrompt === true) {
      delete overrides[id];
      promptsChanged = true;
    } else if (typeof taskPatch.prompt === "string") {
      const prompt = taskPatch.prompt.trim();
      if (!prompt) throw new Error(`${id} prompt 不能为空`);
      overrides[id] = prompt;
      promptsChanged = true;
    }
    config[id] = taskConfig;
  }

  entry.config = config;
  entries[APP_ID] = entry;
  apps.entries = entries;
  settings.apps = apps;
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  if (promptsChanged) writePromptsOverride(normalizedProjectDir, overrides);
  for (const id of ["heartbeat", "dream"]) {
    const taskPatch = patch[id];
    if (isObject(taskPatch) && ["enabled", "intervalMs", "firstDelayMs", "conditions"].some(key => key in taskPatch)) {
      resetTaskSchedule(normalizedProjectDir, id);
    }
  }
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

function projectSettingsPath(projectDir: string): string {
  return join(projectDir, ".pi", "settings.json");
}

function promptsOverridePath(projectDir: string): string {
  return join(dataDir(projectDir), "prompts-override.json");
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

function runsPath(projectDir: string): string {
  return join(dataDir(projectDir), "runs.jsonl");
}

function loopEventsPath(projectDir: string, runId: string): string {
  return join(dataDir(projectDir), "loop-events", `${safeId(runId)}.jsonl`);
}

function loopControlPath(projectDir: string, runId: string): string {
  return join(dataDir(projectDir), "loop-control", `${safeId(runId)}.json`);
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

export function builtInTasks(config: TaskConfig): Task[] {
	return [
		{
			id: "heartbeat",
			title: "PiAgent Heartbeat",
			kind: "heartbeat",
			enabled: config.heartbeat.enabled,
			builtIn: true,
			completed: false,
			prompt: config.heartbeat.prompt,
			schedule: { kind: "interval", everyMs: config.heartbeat.intervalMs, firstDelayMs: config.heartbeat.firstDelayMs },
			delivery: "headless",
			channelTarget: "",
			executionMode: "single",
			loop: normalizeLoopPolicy(undefined),
			maxFailures: config.heartbeat.maxFailures,
			conditions: config.heartbeat.conditions,
		},
		{
			id: "dream",
			title: "PiAgent Dream Tick",
			kind: "dream",
			enabled: config.dream.enabled,
			builtIn: true,
			completed: false,
			prompt: config.dream.prompt,
			schedule: { kind: "interval", everyMs: config.dream.intervalMs, firstDelayMs: config.dream.firstDelayMs },
			delivery: "headless",
			channelTarget: "",
			executionMode: "single",
			loop: normalizeLoopPolicy(undefined),
			maxFailures: config.dream.maxFailures,
			conditions: config.dream.conditions,
			dreamModes: {
				govern: config.dream.govern,
				discover: config.dream.discover,
			},
		},
	];
}

export function deleteStoredTask(projectDir: string, id: string): void {
  const taskId = safeId(id);
  if (BUILTIN_TASK_IDS.has(taskId)) throw new Error("heartbeat/dream cannot be deleted");
  const tasks = readCustomTasks(projectDir);
  if (!tasks.some(task => task.id === taskId)) throw new Error("Task not found: " + id);
  writeCustomTasks(projectDir, tasks.filter(task => task.id !== taskId));
  const file = join(dataDir(projectDir), "state.json");
  const state = readJsonObject(file);
  if (isObject(state.tasks)) {
    delete state.tasks[taskId];
    writeFileSync(file, JSON.stringify(state, null, 2) + "\n", "utf8");
  }
  removeTaskRuns(projectDir, taskId);
}
