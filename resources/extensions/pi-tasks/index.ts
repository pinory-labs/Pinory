import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CHANNEL_NOTIFY_EVENT, type ChannelNotificationTarget, type ChannelNotifyRequest, type ChannelNotifyResult } from "../../../app/core/channel/index.ts";
import { runLoop, type LoopControlAction, type LoopEvent } from "./lib/loop.ts";

const PLUGIN_NAME = "pi-tasks";
const MESSAGE_TYPE = "pi-tasks";
const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
const ENV_WORKER = "PI_TASKS_WORKER";
const BUILTIN_TASK_IDS = new Set(["heartbeat", "dream"]);
const DEFAULT_TICK_INTERVAL_MS = 60_000;
const MIN_TICK_INTERVAL_MS = 5_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15 * 60_000;
const DEFAULT_DREAM_INTERVAL_MS = 24 * 60 * 60_000;
const MAX_RUN_LOG_ITEMS = 200;
const SUBPROCESS_TIMEOUT_MS = 30 * 60_000;
const MAX_SUBPROCESS_OUTPUT_CHARS = 12_000;
const DEFAULT_LOOP_MAX_STEPS = 5;
const DEFAULT_LOOP_MAX_MINUTES = 15;
const CHANNEL_NOTIFY_TIMEOUT_MS = 45_000;

type JsonObject = Record<string, unknown>;
type TaskKind = "heartbeat" | "dream" | "agent" | "reminder" | "todo";
type ScheduleKind = "interval" | "once" | "preset" | "cron";
type SchedulePreset = "every-morning" | "every-evening" | "hourly" | "weekdays" | "weekly" | "monthly";
type TaskDelivery = "current-session" | "headless" | "new-session" | "channel" | "none";
type TaskChannelTarget = "" | "wechat" | "feishu";
type TaskExecutionMode = "single" | "loop";
type TaskLoopPolicy = {
	maxSteps: number;
	maxMinutes: number;
};

type Schedule = {
	kind: ScheduleKind;
	everyMs?: number;
	at?: string;
	firstDelayMs?: number;
	preset?: SchedulePreset;
	expr?: string;
	tz?: string;
};

type TimeWindow = {
	start: string;
	end: string;
};

type TaskConditions = {
	onlyWhenIdle?: boolean;
	daysOfWeek?: number[];
	timeWindows?: TimeWindow[];
	requireFiles?: string[];
	skipIfFilesExist?: string[];
	requireEnv?: string[];
	skipIfEnv?: string[];
	retryAfterMs?: number;
};

type Task = {
	id: string;
	title: string;
	kind: TaskKind;
	enabled: boolean;
	builtIn: boolean;
	prompt: string;
	schedule: Schedule;
	delivery: TaskDelivery;
	channelTarget: TaskChannelTarget;
	channelNotificationTarget?: ChannelNotificationTarget;
	executionMode: TaskExecutionMode;
	loop: TaskLoopPolicy;
	maxFailures: number;
	conditions: TaskConditions;
	completed?: boolean;
	deleteAfterRun?: boolean;
	dreamModes?: {
		govern: boolean;
		discover: boolean;
	};
};

type TaskState = {
	lastRunAt?: string;
	nextRunAt?: string;
	lastStatus?: string;
	lastError?: string;
	failureCount?: number;
	triggerCount?: number;
	updatedAt?: string;
};

type RunRecord = {
	runId: string;
	taskId: string;
	taskTitle: string;
	taskKind: TaskKind;
	trigger: "auto" | "manual";
	status: "queued" | "success" | "skipped" | "error" | "dry-run";
	message: string;
	createdAt: string;
	startedAt: string;
	finishedAt?: string;
	durationMs?: number;
	projectCwd: string;
	projectKey: string;
	delivery: TaskDelivery;
	executionMode?: TaskExecutionMode;
	loopStepCount?: number;
	loopOutcome?: string;
	displayed?: boolean;
	exitCode?: number | null;
	signal?: string | null;
};

type PiPrintOptions = {
	isolateRun?: boolean;
	isCancelRequested?: () => Promise<boolean>;
};

type DynamicTaskStore = {
	tasks: Task[];
};

type StateStore = {
	tasks: Record<string, TaskState>;
};

type RegisteredProject = {
	cwd: string;
	key: string;
	addedAt: string;
	updatedAt: string;
};

type ProjectRegistry = {
	projects: RegisteredProject[];
};

type PluginConfig = {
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

type LoadedConfig = PluginConfig & {
	globalSettingsPath: string;
	projectSettingsPath: string;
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
	"每次梦境任务最多执行 3 条长期记忆写入、修改、合并或删除操作。优先使用 mempalace_maintain / mempalace_remember 工具；MemPalace 未启用或不可用时跳过相关步骤，不要报错中断。",
	"不要记录临时排错细节、失败命令、日志、路径噪声，也不要记录 token、cookie、密码、私钥、API key 等敏感信息。",
	"无治理价值或无新增长期记忆时，输出一句简短说明。",
].join("\n");

const DEFAULT_CONFIG: PluginConfig = {
	enabled: false,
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

type ProjectScheduler = {
	cwd: string;
	timer: ReturnType<typeof setInterval> | null;
	running: boolean;
	context: ExtensionContext | null;
	config: LoadedConfig | null;
};

const schedulers = new Map<string, ProjectScheduler>();
let lastContext: ExtensionContext | null = null;
let currentCwd = process.cwd();
let activeSubprocessCount = 0;

function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
	const result: JsonObject = { ...base };
	for (const [key, value] of Object.entries(override)) {
		const oldValue = result[key];
		if (isObject(oldValue) && isObject(value)) {
			result[key] = deepMerge(oldValue, value);
		} else {
			result[key] = value;
		}
	}
	return result;
}

function portableHomeDir(): string {
	return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

function configuredAgentDir(): string | undefined {
	const value = process.env[ENV_AGENT_DIR]?.trim();
	return value ? path.resolve(value) : undefined;
}

function projectSettingsPath(cwd: string): string {
	return path.join(cwd, ".pi", "settings.json");
}

function inferAgentDirFromProjectSettings(cwd: string): string | undefined {
	try {
		const settingsPath = projectSettingsPath(cwd);
		if (!existsSync(settingsPath)) return undefined;
		const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
		if (!isObject(parsed) || !Array.isArray(parsed.extensions)) return undefined;
		for (const item of parsed.extensions) {
			if (typeof item !== "string" || !item.includes(PLUGIN_NAME)) continue;
			const resolved = path.resolve(cwd, item);
			const extensionDir = path.basename(resolved) === PLUGIN_NAME ? resolved : path.dirname(resolved);
			const availableExtensionsDir = path.dirname(extensionDir);
			const candidate = path.dirname(availableExtensionsDir);
			if (path.basename(availableExtensionsDir) === "available-extensions" && path.basename(candidate) === "agent") {
				return candidate;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function normalizeCwd(cwd = currentCwd): string {
	return path.resolve(cwd || process.cwd());
}

function schedulerKey(cwd: string): string {
	return normalizeCwd(cwd).toLowerCase();
}

function getScheduler(cwd: string): ProjectScheduler {
	const normalized = normalizeCwd(cwd);
	const key = schedulerKey(normalized);
	let scheduler = schedulers.get(key);
	if (!scheduler) {
		scheduler = { cwd: normalized, timer: null, running: false, context: null, config: null };
		schedulers.set(key, scheduler);
	}
	return scheduler;
}

function agentDir(cwd = currentCwd): string {
	return configuredAgentDir() ?? inferAgentDirFromProjectSettings(cwd) ?? path.join(portableHomeDir(), ".pi", "agent");
}

function globalSettingsPath(cwd = currentCwd): string {
	return path.join(agentDir(cwd), "settings.json");
}

function projectKeyBase(cwd: string): string {
	return path.basename(cwd).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "pi-project";
}

function projectKey(cwd: string): string {
	const base = projectKeyBase(cwd).slice(0, 48) || "pi-project";
	const hash = createHash("sha1").update(normalizeCwd(cwd).toLowerCase()).digest("hex").slice(0, 10);
	return `${base}-${hash}`;
}

function dataDir(cwd: string): string {
	return path.join(normalizeCwd(cwd), ".pi", "data", PLUGIN_NAME);
}

function customTasksPath(cwd: string): string {
	return path.join(dataDir(cwd), "custom-tasks.json");
}

function statePath(cwd: string): string {
	return path.join(dataDir(cwd), "state.json");
}

function runsPath(cwd: string): string {
	return path.join(dataDir(cwd), "runs.jsonl");
}

function loopEventsDir(cwd: string): string {
	return path.join(dataDir(cwd), "loop-events");
}

function loopEventsPath(cwd: string, runIdValue: string): string {
	return path.join(loopEventsDir(cwd), `${safeId(runIdValue) || "run"}.jsonl`);
}

function loopControlDir(cwd: string): string {
	return path.join(dataDir(cwd), "loop-control");
}

function loopControlPath(cwd: string, runIdValue: string): string {
	return path.join(loopControlDir(cwd), `${safeId(runIdValue) || "run"}.json`);
}

function promptsOverridePath(cwd: string): string {
	return path.join(dataDir(cwd), "prompts-override.json");
}

function projectRegistryPath(cwd = currentCwd): string {
	return path.join(agentDir(cwd), "data", PLUGIN_NAME, "projects.json");
}

async function readJsonObject(filePath: string): Promise<{ exists: boolean; value: JsonObject }> {
	try {
		const raw = await readFile(filePath, "utf8");
		const parsed = JSON.parse(raw) as unknown;
		return { exists: true, value: isObject(parsed) ? parsed : {} };
	} catch {
		return { exists: false, value: {} };
	}
}

async function loadProjectRegistry(cwd = currentCwd): Promise<ProjectRegistry> {
	const file = await readJsonObject(projectRegistryPath(cwd));
	const rawProjects = Array.isArray(file.value.projects) ? file.value.projects : [];
	const projects = rawProjects
		.filter(isObject)
		.map((item): RegisteredProject | null => {
			const projectCwd = typeof item.cwd === "string" && item.cwd.trim() ? normalizeCwd(item.cwd) : "";
			if (!projectCwd) return null;
			return {
				cwd: projectCwd,
				key: typeof item.key === "string" && item.key.trim() ? item.key : projectKey(projectCwd),
				addedAt: typeof item.addedAt === "string" && item.addedAt.trim() ? item.addedAt : isoNow(),
				updatedAt: typeof item.updatedAt === "string" && item.updatedAt.trim() ? item.updatedAt : isoNow(),
			};
		})
		.filter((item): item is RegisteredProject => item !== null);
	const deduped = new Map<string, RegisteredProject>();
	for (const item of projects) deduped.set(schedulerKey(item.cwd), item);
	return { projects: [...deduped.values()] };
}

async function saveProjectRegistry(cwd: string, registry: ProjectRegistry): Promise<void> {
	const filePath = projectRegistryPath(cwd);
	await mkdir(path.dirname(filePath), { recursive: true });
	await writeFile(filePath, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
}

async function readPromptsOverride(cwd: string): Promise<Record<string, string>> {
	const file = await readJsonObject(promptsOverridePath(cwd));
	const result: Record<string, string> = {};
	for (const [key, value] of Object.entries(file.value)) {
		if (typeof value === "string" && value.trim()) result[key] = value.trim();
	}
	return result;
}

async function savePromptsOverride(cwd: string, overrides: Record<string, string>): Promise<void> {
	const filePath = promptsOverridePath(cwd);
	await mkdir(dataDir(cwd), { recursive: true });
	// Remove entries with empty strings to keep file minimal
	const cleaned: Record<string, string> = {};
	for (const [key, value] of Object.entries(overrides)) {
		if (value.trim()) cleaned[key] = value.trim();
	}
	if (Object.keys(cleaned).length === 0) {
		await rm(filePath, { force: true });
		return;
	}
	await writeFile(filePath, `${JSON.stringify(cleaned, null, 2)}\n`, "utf8");
}

async function registerProject(cwd: string): Promise<ProjectRegistry> {
	const normalized = normalizeCwd(cwd);
	const registry = await loadProjectRegistry(normalized);
	const key = schedulerKey(normalized);
	const now = isoNow();
	const existing = registry.projects.find((item) => schedulerKey(item.cwd) === key);
	if (existing) {
		existing.cwd = normalized;
		existing.key = projectKey(normalized);
		existing.updatedAt = now;
	} else {
		registry.projects.push({ cwd: normalized, key: projectKey(normalized), addedAt: now, updatedAt: now });
	}
	registry.projects.sort((a, b) => a.key.localeCompare(b.key));
	await saveProjectRegistry(normalized, registry);
	return registry;
}

function pluginSettingsFrom(settings: JsonObject): JsonObject {
	const plugins = settings.plugins;
	if (!isObject(plugins)) return {};
	const entries = plugins.entries;
	if (!isObject(entries)) return {};
	const entry = entries[PLUGIN_NAME];
	if (!isObject(entry)) return {};
	const config = isObject(entry.config) ? entry.config : {};
	return {
		...config,
		...(typeof entry.enabled === "boolean" ? { enabled: entry.enabled } : {}),
	};
}

function numberInRange(value: unknown, fallback: number, min: number, max: number): number {
	const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
	if (!Number.isFinite(n)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(n)));
}

function boolValue(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function stringValue(value: unknown, fallback: string): string {
	return typeof value === "string" && value.trim() ? value : fallback;
}

function nestedSettings(raw: JsonObject, key: "heartbeat" | "dream"): JsonObject {
	const value = raw[key];
	return isObject(value) ? value : {};
}

function stringArrayValue(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const items = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
	return items.length ? items : undefined;
}

function normalizeConditions(raw: unknown): TaskConditions {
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

function normalizeConfig(raw: JsonObject): PluginConfig {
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

async function loadConfig(cwd: string): Promise<LoadedConfig> {
	const globalPath = globalSettingsPath(cwd);
	const projectPath = projectSettingsPath(cwd);
	const globalSettings = await readJsonObject(globalPath);
	const projectSettings = await readJsonObject(projectPath);
	const mergedSettings = deepMerge(globalSettings.value, projectSettings.value);
	const mergedPluginSettings = deepMerge(DEFAULT_CONFIG as unknown as JsonObject, pluginSettingsFrom(mergedSettings));
	const projectPluginSettings = pluginSettingsFrom(projectSettings.value);
	mergedPluginSettings.enabled = typeof projectPluginSettings.enabled === "boolean" ? projectPluginSettings.enabled : DEFAULT_CONFIG.enabled;
	const config = normalizeConfig(mergedPluginSettings);
	// Apply prompt override from data directory (not settings.json)
	const prompts = await readPromptsOverride(cwd);
	if (prompts.heartbeat) config.heartbeat.prompt = prompts.heartbeat;
	if (prompts.dream) config.dream.prompt = prompts.dream;
	return {
		...config,
		globalSettingsPath: globalPath,
		projectSettingsPath: projectPath,
	};
}

async function loadCustomTasks(cwd: string): Promise<Task[]> {
	const file = await readJsonObject(customTasksPath(cwd));
	const rawTasks = Array.isArray(file.value.tasks) ? file.value.tasks : [];
	return rawTasks.map(normalizeCustomTask).filter((task): task is Task => task !== null);
}

async function saveCustomTasks(cwd: string, tasks: Task[]): Promise<void> {
	const store: DynamicTaskStore = { tasks: tasks.filter((task) => !task.builtIn && !BUILTIN_TASK_IDS.has(task.id)) };
	if (store.tasks.length === 0) {
		await rm(customTasksPath(cwd), { force: true });
		return;
	}
	await mkdir(dataDir(cwd), { recursive: true });
	await writeFile(customTasksPath(cwd), `${JSON.stringify(store, null, 2)}\n`, "utf8");
}

async function loadState(cwd: string): Promise<StateStore> {
	const file = await readJsonObject(statePath(cwd));
	const tasks = isObject(file.value.tasks) ? file.value.tasks : {};
	return { tasks: tasks as Record<string, TaskState> };
}

async function saveState(cwd: string, state: StateStore): Promise<void> {
	await mkdir(dataDir(cwd), { recursive: true });
	await writeFile(statePath(cwd), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function appendRun(cwd: string, record: RunRecord): Promise<void> {
	await mkdir(dataDir(cwd), { recursive: true });
	await appendFile(runsPath(cwd), `${JSON.stringify(record)}\n`, "utf8");
}

async function saveRunRecord(cwd: string, record: RunRecord): Promise<void> {
	const filePath = runsPath(cwd);
	let lines: string[] = [];
	if (existsSync(filePath)) {
		lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
	}
	let replaced = false;
	const next = lines.map((line) => {
		try {
			const value = JSON.parse(line) as unknown;
			if (isObject(value) && stringValue(value.runId, "") === record.runId) {
				replaced = true;
				return JSON.stringify(record);
			}
		} catch {
			// Keep corrupt rows untouched.
		}
		return line;
	});
	if (!replaced) next.push(JSON.stringify(record));
	await mkdir(dataDir(cwd), { recursive: true });
	await writeFile(filePath, `${next.slice(-MAX_RUN_LOG_ITEMS).join("\n")}\n`, "utf8");
}

async function appendLoopEvent(cwd: string, event: LoopEvent): Promise<void> {
	await mkdir(loopEventsDir(cwd), { recursive: true });
	await appendFile(loopEventsPath(cwd, event.runId), `${JSON.stringify(event)}\n`, "utf8");
}

async function readLoopControl(cwd: string, runIdValue: string): Promise<LoopControlAction> {
	const file = await readJsonObject(loopControlPath(cwd, runIdValue));
	const action = file.value.action;
	if (action === "pause" || action === "cancel") return action;
	return "none";
}

async function clearLoopControl(cwd: string, runIdValue: string): Promise<void> {
	await rm(loopControlPath(cwd, runIdValue), { force: true });
}

function removeTaskRuns(cwd: string, taskId: string): void {
	const filePath = runsPath(cwd);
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
		removeTaskLoopEvents(cwd, taskId, lines);
		return;
	}
	writeFileSync(filePath, `${kept.join("\n")}\n`, "utf8");
	removeTaskLoopEvents(cwd, taskId, lines.filter((line) => !kept.includes(line)));
}

function removeTaskLoopEvents(cwd: string, taskId: string, lines: string[]): void {
	for (const line of lines) {
		try {
			const value = JSON.parse(line) as unknown;
			if (!isObject(value) || stringValue(value.taskId, "") !== taskId) continue;
			const id = stringValue(value.runId, "");
			if (id) {
				rmSync(loopEventsPath(cwd, id), { force: true });
				rmSync(loopControlPath(cwd, id), { force: true });
			}
		} catch {
			// Ignore corrupt run rows while deleting task-owned event files.
		}
	}
}

function safeId(value: string): string {
	return value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

function normalizeSchedule(raw: unknown, fallbackMs: number): Schedule {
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

function normalizeScheduleKind(value: unknown): ScheduleKind {
	if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
	return "interval";
}

function normalizeTaskDelivery(value: unknown, kind: TaskKind): TaskDelivery {
	if (kind === "todo") return "none";
	if (kind === "reminder") return "channel";
	if (value === "current-session" || value === "new-session" || value === "channel" || value === "none") return value;
	return "headless";
}

function normalizeDeliveryForExecution(value: unknown, kind: TaskKind, executionMode: TaskExecutionMode): TaskDelivery {
	const delivery = normalizeTaskDelivery(value, kind);
	return executionMode === "loop" && delivery === "current-session" ? "headless" : delivery;
}

function normalizeChannelTarget(value: unknown, kind: TaskKind): TaskChannelTarget {
	if (kind !== "reminder") return "";
	if (value === "wechat" || value === "feishu") return value;
	return "wechat";
}

function normalizeChannelNotificationTarget(value: unknown, channelTarget: TaskChannelTarget): ChannelNotificationTarget | undefined {
	if (!channelTarget || !isObject(value)) return undefined;
	if (value.channelId !== channelTarget) return undefined;
	if (typeof value.targetId !== "string" || !value.targetId.trim()) return undefined;
	if (typeof value.participantId !== "string" || !value.participantId.trim()) return undefined;
	if (typeof value.updatedAt !== "string" || !value.updatedAt.trim()) return undefined;
	return {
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

function normalizeExecutionMode(value: unknown, kind: TaskKind): TaskExecutionMode {
	if (kind !== "agent") return "single";
	return value === "loop" ? "loop" : "single";
}

function normalizeLoopPolicy(raw: unknown): TaskLoopPolicy {
	const value = isObject(raw) ? raw : {};
	return {
		maxSteps: numberInRange(value.maxSteps, DEFAULT_LOOP_MAX_STEPS, 1, 20),
		maxMinutes: numberInRange(value.maxMinutes, DEFAULT_LOOP_MAX_MINUTES, 1, 180),
	};
}

function normalizeSchedulePreset(value: unknown): SchedulePreset | undefined {
	if (value === "every-morning" || value === "every-evening" || value === "hourly" || value === "weekdays" || value === "weekly" || value === "monthly") return value;
	return undefined;
}

function normalizeCustomTask(raw: unknown): Task | null {
	if (!isObject(raw)) return null;
	const id = safeId(typeof raw.id === "string" ? raw.id : "");
	if (!id || BUILTIN_TASK_IDS.has(id)) return null;
	const kind: TaskKind = raw.kind === "todo" ? "todo" : raw.kind === "reminder" ? "reminder" : "agent";
	const prompt = stringValue(raw.prompt, "");
	if (kind === "agent" && !prompt) return null;
	const executionMode = normalizeExecutionMode(raw.executionMode, kind);
	return {
		id,
		title: stringValue(raw.title, id),
		kind,
		enabled: kind !== "todo" && boolValue(raw.enabled, true),
		builtIn: false,
		prompt,
		schedule: normalizeSchedule(raw.schedule, 60 * 60_000),
		delivery: normalizeDeliveryForExecution(raw.delivery, kind, executionMode),
		channelTarget: normalizeChannelTarget(raw.channelTarget, kind),
		channelNotificationTarget: normalizeChannelNotificationTarget(raw.channelNotificationTarget, normalizeChannelTarget(raw.channelTarget, kind)),
		executionMode,
		loop: normalizeLoopPolicy(raw.loop),
		maxFailures: numberInRange(raw.maxFailures, 3, 0, 100),
		conditions: normalizeConditions(raw.conditions),
		completed: boolValue(raw.completed, false),
		deleteAfterRun: boolValue(raw.deleteAfterRun, false),
	};
}

function builtInTasks(config: LoadedConfig): Task[] {
	return [
		{
			id: "heartbeat",
			title: "PiAgent Heartbeat",
			kind: "heartbeat",
			enabled: config.heartbeat.enabled,
			builtIn: true,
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

async function allTasks(cwd: string, config: LoadedConfig): Promise<Task[]> {
	return [...builtInTasks(config), ...(await loadCustomTasks(cwd))];
}

function isoNow(): string {
	return new Date().toISOString();
}

function nextRunFor(task: Task, state: TaskState | undefined, nowMs = Date.now()): string | undefined {
	if (task.kind === "todo" || task.completed) return undefined;
	if (!task.enabled) return undefined;
	if (state?.nextRunAt) return state.nextRunAt;
	if (task.schedule.kind === "once") return state?.lastRunAt ? undefined : task.schedule.at;
	if (task.schedule.kind === "preset" || task.schedule.kind === "cron") return nextCronRun(task.schedule, nowMs);
	const firstDelay = task.schedule.firstDelayMs ?? task.schedule.everyMs ?? 60 * 60_000;
	return new Date(nowMs + firstDelay).toISOString();
}

function computeFollowingRun(task: Task, nowMs = Date.now()): string | undefined {
	if (!task.enabled) return undefined;
	if (task.schedule.kind === "once") return undefined;
	if (task.schedule.kind === "preset" || task.schedule.kind === "cron") return nextCronRun(task.schedule, nowMs + 60_000);
	return new Date(nowMs + (task.schedule.everyMs ?? 60 * 60_000)).toISOString();
}

function nextCronRun(schedule: Schedule, nowMs: number): string | undefined {
	const expr = schedule.kind === "preset" ? cronExprForPreset(schedule.preset) : schedule.expr;
	if (!expr) return undefined;
	const parsed = parseCronExpr(expr);
	if (!parsed) return undefined;
	const start = new Date(nowMs + 60_000);
	start.setSeconds(0, 0);
	const maxMinutes = 366 * 24 * 60;
	for (let offset = 0; offset < maxMinutes; offset += 1) {
		const candidate = new Date(start.getTime() + offset * 60_000);
		if (cronMatches(parsed, candidate)) return candidate.toISOString();
	}
	return undefined;
}

function cronExprForPreset(preset: SchedulePreset | undefined): string | undefined {
	if (preset === "every-morning") return "0 8 * * *";
	if (preset === "every-evening") return "0 18 * * *";
	if (preset === "hourly") return "0 * * * *";
	if (preset === "weekdays") return "0 9 * * 1-5";
	if (preset === "weekly") return "0 9 * * 1";
	if (preset === "monthly") return "0 9 1 * *";
	return undefined;
}

type ParsedCron = {
	minutes: Set<number>;
	hours: Set<number>;
	daysOfMonth: Set<number>;
	months: Set<number>;
	daysOfWeek: Set<number>;
	domWildcard: boolean;
	dowWildcard: boolean;
};

function parseCronExpr(expr: string): ParsedCron | undefined {
	const parts = expr.trim().split(/\s+/);
	if (parts.length !== 5) return undefined;
	const minutes = parseCronField(parts[0], 0, 59);
	const hours = parseCronField(parts[1], 0, 23);
	const daysOfMonth = parseCronField(parts[2], 1, 31);
	const months = parseCronField(parts[3], 1, 12);
	const daysOfWeek = parseCronField(parts[4], 0, 7);
	if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) return undefined;
	const normalizedDow = new Set([...daysOfWeek].map((day) => (day === 7 ? 0 : day)));
	return {
		minutes,
		hours,
		daysOfMonth,
		months,
		daysOfWeek: normalizedDow,
		domWildcard: parts[2] === "*",
		dowWildcard: parts[4] === "*",
	};
}

function parseCronField(field: string, min: number, max: number): Set<number> | undefined {
	const values = new Set<number>();
	for (const part of field.split(",")) {
		const [rangePart, stepPart] = part.split("/");
		const step = stepPart === undefined ? 1 : Number(stepPart);
		if (!Number.isInteger(step) || step <= 0) return undefined;
		const range = rangePart === "*" ? [min, max] : parseCronRange(rangePart, min, max);
		if (!range) return undefined;
		for (let value = range[0]; value <= range[1]; value += step) values.add(value);
	}
	return values.size ? values : undefined;
}

function parseCronRange(value: string, min: number, max: number): [number, number] | undefined {
	if (value.includes("-")) {
		const [startText, endText] = value.split("-");
		const start = Number(startText);
		const end = Number(endText);
		if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) return undefined;
		return [start, end];
	}
	const number = Number(value);
	if (!Number.isInteger(number) || number < min || number > max) return undefined;
	return [number, number];
}

function cronMatches(cron: ParsedCron, date: Date): boolean {
	if (!cron.minutes.has(date.getMinutes())) return false;
	if (!cron.hours.has(date.getHours())) return false;
	if (!cron.months.has(date.getMonth() + 1)) return false;
	const domMatches = cron.daysOfMonth.has(date.getDate());
	const dowMatches = cron.daysOfWeek.has(date.getDay());
	const dayMatches = cron.domWildcard && cron.dowWildcard
		? true
		: cron.domWildcard
			? dowMatches
			: cron.dowWildcard
				? domMatches
				: domMatches || dowMatches;
	return dayMatches;
}

function isDue(task: Task, state: TaskState | undefined, nowMs = Date.now()): boolean {
	if (task.kind === "todo" || task.completed) return false;
	if (!task.enabled) return false;
	const next = nextRunFor(task, state, nowMs);
	if (!next) return false;
	const nextMs = Date.parse(next);
	return Number.isFinite(nextMs) && nextMs <= nowMs;
}

function minutesSinceMidnight(date: Date): number {
	return date.getHours() * 60 + date.getMinutes();
}

function parseHHMM(value: string): number | undefined {
	const match = /^(\d{2}):(\d{2})$/.exec(value);
	if (!match) return undefined;
	const h = Number(match[1]);
	const m = Number(match[2]);
	if (h < 0 || h > 23 || m < 0 || m > 59) return undefined;
	return h * 60 + m;
}

function inTimeWindow(now: Date, window: TimeWindow): boolean {
	const start = parseHHMM(window.start);
	const end = parseHHMM(window.end);
	if (start === undefined || end === undefined) return true;
	const current = minutesSinceMidnight(now);
	if (start <= end) return current >= start && current <= end;
	return current >= start || current <= end;
}

function resolveTaskPath(cwd: string, item: string): string {
	return path.isAbsolute(item) ? item : path.resolve(cwd, item);
}

function conditionSkipReason(task: Task, cwd: string, ctx?: ExtensionContext | null, nowMs = Date.now()): string | undefined {
	const conditions = task.conditions ?? {};
	// For background project schedulers there may be no interactive ctx. That is OK: tasks run in isolated headless child processes.
	if (conditions.onlyWhenIdle && ctx && !ctx.isIdle()) return "agent is busy";
	const now = new Date(nowMs);
	if (conditions.daysOfWeek?.length && !conditions.daysOfWeek.includes(now.getDay())) return `day ${now.getDay()} is not allowed`;
	if (conditions.timeWindows?.length && !conditions.timeWindows.some((window) => inTimeWindow(now, window))) return "outside allowed time window";
	for (const item of conditions.requireFiles ?? []) {
		if (!existsSync(resolveTaskPath(cwd, item))) return `required file does not exist: ${item}`;
	}
	for (const item of conditions.skipIfFilesExist ?? []) {
		if (existsSync(resolveTaskPath(cwd, item))) return `skip file exists: ${item}`;
	}
	for (const item of conditions.requireEnv ?? []) {
		if (!process.env[item]) return `required env is missing: ${item}`;
	}
	for (const item of conditions.skipIfEnv ?? []) {
		if (process.env[item]) return `skip env is set: ${item}`;
	}
	return undefined;
}

async function skipTask(cwd: string, task: Task, reason: string, nowMs = Date.now()): Promise<RunRecord> {
	const now = new Date(nowMs).toISOString();
	const state = await loadState(cwd);
	const old = state.tasks[task.id] ?? {};
	const retryAfterMs = task.conditions.retryAfterMs ?? 5 * 60_000;
	const record: RunRecord = {
		runId: runId(task.id),
		taskId: task.id,
		taskTitle: task.title,
		taskKind: task.kind,
		trigger: "auto",
		status: "skipped",
		message: reason,
		createdAt: now,
		startedAt: now,
		finishedAt: now,
		durationMs: 0,
		projectCwd: cwd,
		projectKey: projectKey(cwd),
		delivery: "none",
	};
	state.tasks[task.id] = {
		...old,
		nextRunAt: new Date(nowMs + retryAfterMs).toISOString(),
		lastStatus: "skipped",
		lastError: reason,
		updatedAt: now,
	};
	await saveState(cwd, state);
	await appendRun(cwd, record);
	return record;
}

function runId(taskId: string): string {
	return `${taskId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function taskMessage(task: Task, trigger: "auto" | "manual", cwd: string): string {
	const lines = [
		`[pi-tasks] ${trigger === "auto" ? "自动" : "手动"}触发计划任务：${task.id} - ${task.title}`,
		`任务类型：${task.kind}`,
		`执行策略：${task.executionMode === "loop" ? `长任务，最多 ${task.loop.maxSteps} 轮 / ${task.loop.maxMinutes} 分钟` : "普通执行"}`,
		`项目：${cwd}`,
		`项目Key：${projectKey(cwd)}`,
	];
	if (task.kind === "dream" && task.dreamModes) {
		lines.push(`dream 模式：整理记忆=${task.dreamModes.govern ? "开" : "关"}，挖掘信息=${task.dreamModes.discover ? "开" : "关"}`);
	}
	lines.push("", task.prompt);
	return lines.join("\n");
}

function sendChannelReminder(pi: ExtensionAPI, request: Omit<ChannelNotifyRequest, "respond">): Promise<ChannelNotifyResult> {
	return new Promise((resolve) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			resolve({
				delivered: false,
				message: "channel notification timed out",
				deliveries: [],
			});
		}, CHANNEL_NOTIFY_TIMEOUT_MS);
		const respond = (result: ChannelNotifyResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		const emitted = pi.events.emit(CHANNEL_NOTIFY_EVENT, { ...request, respond });
		if (!emitted) {
			settled = true;
			clearTimeout(timer);
			resolve({
				delivered: false,
				message: "channel plugin is not enabled",
				deliveries: [],
			});
		}
	});
}

async function triggerTask(pi: ExtensionAPI, cwd: string, config: LoadedConfig, task: Task, trigger: "auto" | "manual"): Promise<RunRecord> {
	const now = isoNow();
	const state = await loadState(cwd);
	const old = state.tasks[task.id] ?? {};
	const displayMessage = trigger === "manual" || config.displayTriggeredMessages;
	const triggersAgentTurn = task.kind !== "reminder" && task.delivery !== "none";
	if (!triggersAgentTurn) {
		const notification: ChannelNotifyResult = config.dryRun
			? { delivered: false, message: "dry-run: channel reminder not sent", deliveries: [] }
			: await sendChannelReminder(pi, {
				cwd,
				text: `[pi-tasks] 提醒：${task.title}`,
				channelId: task.channelTarget,
				target: task.channelNotificationTarget,
				taskId: task.id,
			});
		const status = config.dryRun ? "dry-run" : notification.delivered ? "success" : "skipped";
		const record: RunRecord = {
			runId: runId(task.id),
			taskId: task.id,
			taskTitle: task.title,
			taskKind: task.kind,
			trigger,
			status,
			message: notification.message,
			createdAt: now,
			startedAt: now,
			finishedAt: now,
			durationMs: 0,
			projectCwd: cwd,
			projectKey: projectKey(cwd),
			delivery: config.dryRun ? "none" : "channel",
			executionMode: task.executionMode,
			displayed: false,
		};

		state.tasks[task.id] = {
			...old,
			lastRunAt: now,
			nextRunAt: computeFollowingRun(task),
			lastStatus: status,
			lastError: status === "skipped" ? notification.message : undefined,
			failureCount: old.failureCount ?? 0,
			triggerCount: (old.triggerCount ?? 0) + 1,
			updatedAt: now,
		};
		await saveState(cwd, state);
		await appendRun(cwd, record);
		return record;
	}
	const record: RunRecord = {
		runId: runId(task.id),
		taskId: task.id,
		taskTitle: task.title,
		taskKind: task.kind,
		trigger,
		status: config.dryRun ? "dry-run" : "queued",
		message: config.dryRun ? "dry-run: not sent to agent" : "sent to current session as followUp message",
		createdAt: now,
		startedAt: now,
		projectCwd: cwd,
		projectKey: projectKey(cwd),
		delivery: config.dryRun ? "none" : "current-session",
		executionMode: task.executionMode,
		displayed: displayMessage,
	};

	state.tasks[task.id] = {
		...old,
		lastRunAt: now,
		nextRunAt: computeFollowingRun(task),
		lastStatus: config.dryRun ? "dry-run" : "queued",
		lastError: undefined,
		failureCount: old.failureCount ?? 0,
		triggerCount: (old.triggerCount ?? 0) + 1,
		updatedAt: now,
	};
	await saveState(cwd, state);
	await appendRun(cwd, record);

	if (!config.dryRun) {
		const message = {
			customType: MESSAGE_TYPE,
			content: taskMessage(task, trigger, cwd),
			display: displayMessage,
			details: { taskId: task.id, taskTitle: task.title, taskKind: task.kind, trigger, runId: record.runId, projectCwd: cwd, projectKey: projectKey(cwd) },
		};
		pi.sendMessage(message, { triggerTurn: true, deliverAs: "followUp" });
	}
	return record;
}

function limitOutput(text: string): string {
	if (text.length <= MAX_SUBPROCESS_OUTPUT_CHARS) return text;
	return `${text.slice(0, MAX_SUBPROCESS_OUTPUT_CHARS)}\n...[truncated ${text.length - MAX_SUBPROCESS_OUTPUT_CHARS} chars]`;
}

function piCliPath(): string {
	const explicit = process.env.PI_TASKS_PI_CLI?.trim();
	const candidates = [
		explicit,
		path.join(process.cwd(), "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js"),
		process.argv[1] ? path.join(path.dirname(path.dirname(path.dirname(path.dirname(process.argv[1])))), "@earendil-works", "pi-coding-agent", "dist", "cli.js") : "",
	].filter((item): item is string => Boolean(item));
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return candidates[candidates.length - 1];
}

function taskWorkerPrompt(task: Task, cwd: string): string {
	return [
		taskMessage(task, "auto", cwd),
		"",
		"执行环境要求：这是 pi-tasks 后台计划任务，由该项目自己的 headless Pi runtime 执行。",
		"不要尝试关闭 Pi-Web 或父进程；不要影响用户当前正在进行的其他会话。",
		"任务完成后输出简洁结果摘要。",
	].join("\n");
}

function taskSessionId(cwd: string, task: Task, runIdValue: string, isolateRun: boolean): string {
	if (task.delivery === "new-session" || isolateRun) {
		return `pi-tasks-${safeId(projectKey(cwd))}-${safeId(task.id)}-${safeId(runIdValue)}`;
	}
	return `pi-tasks-${safeId(projectKey(cwd))}-${safeId(task.id)}`;
}

async function runPiPrint(cwd: string, task: Task, runIdValue: string, prompt: string, options: PiPrintOptions = {}): Promise<{ ok: boolean; message: string; durationMs: number; exitCode: number | null; signal: string | null }> {
	const cli = piCliPath();
	const args = [cli, "--print", "--mode", "text", "--session-id", taskSessionId(cwd, task, runIdValue, Boolean(options.isolateRun)), prompt];
	const env = {
		...process.env,
		[ENV_WORKER]: "1",
		[ENV_AGENT_DIR]: agentDir(cwd),
		PI_CODING_AGENT_SESSION_DIR: path.join(agentDir(cwd), "sessions"),
	};
	return new Promise((resolve) => {
		let stdout = "";
		let stderr = "";
		let settled = false;
		let timedOut = false;
		let cancelCheckRunning = false;
		let cancelTimer: ReturnType<typeof setInterval> | null = null;
		const startedAt = Date.now();
		const child = spawn(process.execPath, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
		const finish = (ok: boolean, message: string, exitCode: number | null = null, signal: string | null = null) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			if (cancelTimer) clearInterval(cancelTimer);
			resolve({ ok, message, durationMs: Date.now() - startedAt, exitCode, signal });
		};
		const timeout = setTimeout(() => {
			timedOut = true;
			try {
				child.kill();
			} catch {
				// Child process may already be gone.
			}
		}, SUBPROCESS_TIMEOUT_MS);
		const isCancelRequested = options.isCancelRequested;
		cancelTimer = isCancelRequested
			? setInterval(() => {
				if (settled || cancelCheckRunning) return;
				cancelCheckRunning = true;
				void isCancelRequested()
					.then((cancelled) => {
						if (!cancelled || settled) return;
						try {
							child.kill();
						} catch {
							// Child process may already be gone.
						}
						finish(false, "用户已取消长任务", null, "SIGTERM");
					})
					.finally(() => {
						cancelCheckRunning = false;
					});
			}, 1_000)
			: null;
		child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
		child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
		child.on("error", (error) => finish(false, `spawn failed: ${error.message}`));
		child.on("close", (code, signal) => {
			const output = limitOutput([stdout.trim(), stderr.trim()].filter(Boolean).join("\n\n[stderr]\n"));
			if (timedOut) return finish(false, `timeout after ${SUBPROCESS_TIMEOUT_MS}ms${output ? `\n${output}` : ""}`, code, signal);
			if (code === 0) return finish(true, output || "completed", code, signal);
			return finish(false, `exit code ${code}${signal ? ` signal ${signal}` : ""}${output ? `\n${output}` : ""}`, code, signal);
		});
	});
}

async function runTaskExecution(cwd: string, task: Task, runIdValue: string): Promise<{ ok: boolean; message: string; durationMs: number; exitCode: number | null; signal: string | null; loopStepCount?: number; loopOutcome?: string }> {
	const prompt = taskWorkerPrompt(task, cwd);
	if (task.executionMode !== "loop") return runPiPrint(cwd, task, runIdValue, prompt);
	const result = await runLoop({
		runId: runIdValue,
		initialPrompt: prompt,
		maxSteps: task.loop.maxSteps,
		maxMinutes: task.loop.maxMinutes,
		runStep: (stepPrompt) => runPiPrint(cwd, task, runIdValue, stepPrompt, {
			isolateRun: true,
			isCancelRequested: async () => (await readLoopControl(cwd, runIdValue)) === "cancel",
		}),
		writeEvent: (event) => appendLoopEvent(cwd, event),
		readControl: () => readLoopControl(cwd, runIdValue),
	});
	return {
		ok: result.ok,
		message: result.message,
		durationMs: result.durationMs,
		exitCode: result.exitCode,
		signal: result.signal,
		loopStepCount: result.stepCount,
		loopOutcome: result.outcome,
	};
}

async function triggerTaskSubprocess(cwd: string, config: LoadedConfig, task: Task): Promise<RunRecord> {
	const now = isoNow();
	const state = await loadState(cwd);
	const old = state.tasks[task.id] ?? {};
	const recordRunId = runId(task.id);
	const record: RunRecord = {
		runId: recordRunId,
		taskId: task.id,
		taskTitle: task.title,
		taskKind: task.kind,
		trigger: "auto",
		status: config.dryRun ? "dry-run" : "queued",
		message: config.dryRun ? "dry-run: subprocess not started" : task.executionMode === "loop" ? "started isolated headless pi loop" : "started isolated headless pi subprocess",
		createdAt: now,
		startedAt: now,
		projectCwd: cwd,
		projectKey: projectKey(cwd),
		delivery: config.dryRun ? "none" : task.delivery === "new-session" ? "new-session" : "headless",
		executionMode: task.executionMode,
	};

	state.tasks[task.id] = {
		...old,
		lastRunAt: now,
		nextRunAt: computeFollowingRun(task),
		lastStatus: config.dryRun ? "dry-run" : "running",
		lastError: undefined,
		failureCount: old.failureCount ?? 0,
		triggerCount: (old.triggerCount ?? 0) + 1,
		updatedAt: now,
	};
	await saveState(cwd, state);
	await saveRunRecord(cwd, record);

	if (!config.dryRun) {
		const result = await runTaskExecution(cwd, task, recordRunId);
		const cancelled = result.loopOutcome === "cancelled";
		record.status = result.ok ? "success" : cancelled ? "skipped" : "error";
		record.message = result.message;
		record.finishedAt = isoNow();
		record.durationMs = result.durationMs;
		record.exitCode = result.exitCode;
		record.signal = result.signal;
		record.loopStepCount = result.loopStepCount;
		record.loopOutcome = result.loopOutcome;
		const latest = await loadState(cwd);
		const previous = latest.tasks[task.id] ?? state.tasks[task.id] ?? {};
		latest.tasks[task.id] = {
			...previous,
			lastStatus: result.ok ? "success" : cancelled ? "skipped" : "error",
			lastError: result.ok || cancelled ? undefined : result.message,
			failureCount: result.ok || cancelled ? (previous.failureCount ?? 0) : (previous.failureCount ?? 0) + 1,
			updatedAt: isoNow(),
		};
		await saveState(cwd, latest);
	}
	await clearLoopControl(cwd, recordRunId);
	await saveRunRecord(cwd, record);
	return record;
}

function currentSessionBusy(): boolean {
	try {
		return Boolean(lastContext && (!lastContext.isIdle() || lastContext.hasPendingMessages()));
	} catch {
		return false;
	}
}

async function schedulerTick(pi: ExtensionAPI, cwd: string): Promise<void> {
	const scheduler = getScheduler(cwd);
	if (scheduler.running) return;
	scheduler.running = true;
	try {
		const config = await loadConfig(scheduler.cwd);
		scheduler.config = config;
		if (!config.enabled) return;
		const state = await loadState(scheduler.cwd);
		const tasks = await allTasks(scheduler.cwd, config);
		let changed = false;
		const nowMs = Date.now();
		for (const task of tasks) {
			const s = state.tasks[task.id] ?? {};
			if (task.enabled && !s.nextRunAt) {
				state.tasks[task.id] = { ...s, nextRunAt: nextRunFor(task, s, nowMs), updatedAt: isoNow() };
				changed = true;
			}
		}
		if (changed) await saveState(scheduler.cwd, state);

		const due = tasks.filter((task) => isDue(task, state.tasks[task.id], nowMs));
		let triggered = 0;
		for (const task of due) {
			const skipReason = conditionSkipReason(task, scheduler.cwd, scheduler.context, nowMs);
			if (skipReason) {
				await skipTask(scheduler.cwd, task, skipReason, nowMs);
				continue;
			}
			if (task.kind === "reminder") {
				await triggerTask(pi, scheduler.cwd, config, task, "auto");
			} else if (task.delivery === "current-session") {
				if (!scheduler.context) {
					await skipTask(scheduler.cwd, task, "current session delivery requires this project to be open; postponed", nowMs);
					continue;
				}
				if (currentSessionBusy()) {
					await skipTask(scheduler.cwd, task, "current interactive session is busy; postponed", nowMs);
					continue;
				}
				await triggerTask(pi, scheduler.cwd, config, task, "auto");
			} else if (task.delivery === "none") {
				await skipTask(scheduler.cwd, task, "task delivery is none; logged only", nowMs);
				continue;
			} else {
				if (activeSubprocessCount > 0) {
					await skipTask(scheduler.cwd, task, "another background pi task is running; postponed", nowMs);
					continue;
				}
				activeSubprocessCount += 1;
				try {
					await triggerTaskSubprocess(scheduler.cwd, config, task);
				} finally {
					activeSubprocessCount = Math.max(0, activeSubprocessCount - 1);
				}
			}
			triggered += 1;
			if (task.deleteAfterRun && !task.builtIn) {
				const custom = await loadCustomTasks(scheduler.cwd);
				await saveCustomTasks(scheduler.cwd, custom.filter((item) => item.id !== task.id));
			}
			if (triggered >= config.maxDuePerTick) break;
		}
		if (scheduler.context) {
			const next = await nextDueSummary(scheduler.cwd, config);
			setStatusSafe(scheduler.context, config.enabled ? `tasks: on | ${path.basename(scheduler.cwd)} | ${next}` : `tasks: off | ${path.basename(scheduler.cwd)}`);
		}
	} catch (error) {
		setStatusSafe(scheduler.context ?? lastContext, `tasks error: ${path.basename(scheduler.cwd)}: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		scheduler.running = false;
	}
}

async function nextDueSummary(cwd: string, config: LoadedConfig): Promise<string> {
	const state = await loadState(cwd);
	const tasks = await allTasks(cwd, config);
	const enabled = tasks.filter((task) => task.enabled);
	const nextItems = enabled
		.map((task) => ({ task, next: nextRunFor(task, state.tasks[task.id]) }))
		.filter((item) => item.next)
		.sort((a, b) => Date.parse(a.next!) - Date.parse(b.next!));
	if (!enabled.length) return "no enabled tasks";
	if (!nextItems.length) return `${enabled.length} enabled | no next run`;
	return `next ${nextItems[0].task.id} ${formatTime(nextItems[0].next!)}`;
}

function formatTime(iso: string): string {
	const ms = Date.parse(iso);
	if (!Number.isFinite(ms)) return iso;
	return new Date(ms).toLocaleString();
}

function formatDuration(ms: number | undefined): string {
	if (!ms || !Number.isFinite(ms)) return "-";
	const sec = Math.round(ms / 1000);
	if (sec < 60) return `${sec}s`;
	const min = Math.round(sec / 60);
	if (min < 60) return `${min}m`;
	const hour = Math.round(min / 60);
	if (hour < 48) return `${hour}h`;
	const day = Math.round(hour / 24);
	return `${day}d`;
}

function scheduleText(task: Task): string {
	if (task.schedule.kind === "once") return `once @ ${task.schedule.at ?? "-"}`;
	if (task.schedule.kind === "preset") return `preset ${task.schedule.preset ?? "-"}`;
	if (task.schedule.kind === "cron") return `cron ${task.schedule.expr ?? "-"}`;
	return `every ${formatDuration(task.schedule.everyMs)}`;
}

async function dashboard(cwd: string, config: LoadedConfig): Promise<string> {
	const state = await loadState(cwd);
	const tasks = await allTasks(cwd, config);
	const lines = [
		"# Pi Tasks 计划任务看板",
		"",
		`插件：${config.enabled ? "enabled" : "disabled"} | tickInterval: ${formatDuration(config.tickIntervalMs)} | dryRun: ${config.dryRun ? "true" : "false"}`,
		`数据目录：${dataDir(cwd).replace(/\\/g, "/")}`,
		"",
		"| ID | 内置 | 类型 | 状态 | 计划 | 上次运行 | 下次运行 | 最近状态 |",
		"|---|---:|---|---|---|---|---|---|",
	];
	for (const task of tasks) {
		const s = state.tasks[task.id] ?? {};
		lines.push(
			`| ${task.id} | ${task.builtIn ? "yes" : "no"} | ${task.kind} | ${task.enabled ? "enabled" : "paused"} | ${scheduleText(task)} | ${s.lastRunAt ? formatTime(s.lastRunAt) : "-"} | ${nextRunFor(task, s) ? formatTime(nextRunFor(task, s)!) : "-"} | ${s.lastStatus ?? "-"} |`,
		);
	}
	lines.push("", "特殊内置任务 `heartbeat` 和 `dream` 可以启停、编辑 prompt/周期/失败阈值等配置，但不能删除、改名或改成普通任务。开关、周期和失败阈值写入项目 `.pi/settings.json`，prompt 写入项目 `.pi/data/pi-tasks/prompts-override.json`。自定义任务可通过对话工具或命令添加、修改、删除。");
	return lines.join("\n");
}

async function showMessage(pi: ExtensionAPI, content: string, details: JsonObject = {}): Promise<void> {
	pi.sendMessage({ customType: MESSAGE_TYPE, content, display: true, details });
}

function parseJsonArgs(args: string): JsonObject | null {
	try {
		const parsed = JSON.parse(args.trim());
		return isObject(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function taskFromAddPayload(payload: JsonObject): Task {
	const id = safeId(stringValue(payload.id, ""));
	if (!id) throw new Error("task id is required");
	if (BUILTIN_TASK_IDS.has(id)) throw new Error("heartbeat/dream are special built-in tasks and cannot be added, replaced, renamed, or converted");
	const prompt = stringValue(payload.prompt, "");
	if (!prompt) throw new Error("task prompt is required");
	const intervalMs = numberInRange(payload.intervalMs, 60 * 60_000, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000);
	const onceAt = typeof payload.onceAt === "string" && payload.onceAt.trim() ? payload.onceAt.trim() : "";
	const schedule = isObject(payload.schedule)
		? normalizeSchedule(payload.schedule, intervalMs)
		: onceAt
			? { kind: "once" as const, at: onceAt }
			: { kind: "interval" as const, everyMs: intervalMs, firstDelayMs: numberInRange(payload.firstDelayMs, intervalMs, 0, 365 * 24 * 60 * 60_000) };
	const executionMode = normalizeExecutionMode(payload.executionMode, "agent");
	return {
		id,
		title: stringValue(payload.title, id),
		kind: "agent",
		enabled: boolValue(payload.enabled, true),
		builtIn: false,
		prompt,
		schedule,
		delivery: normalizeDeliveryForExecution(payload.delivery, "agent", executionMode),
		channelTarget: "",
		executionMode,
		loop: normalizeLoopPolicy(payload.loop),
		maxFailures: numberInRange(payload.maxFailures, 3, 0, 100),
		conditions: normalizeConditions(payload.conditions),
		deleteAfterRun: boolValue(payload.deleteAfterRun, false),
	};
}

async function addTask(cwd: string, payload: JsonObject): Promise<Task> {
	const task = taskFromAddPayload(payload);
	const tasks = await loadCustomTasks(cwd);
	if (tasks.some((item) => item.id === task.id)) throw new Error(`task already exists: ${task.id}`);
	await saveCustomTasks(cwd, [...tasks, task]);
	return task;
}

async function updateBuiltInTask(cwd: string, id: string, patch: JsonObject): Promise<Task> {
	if (patch.id !== undefined && safeId(String(patch.id)) !== id) throw new Error("heartbeat/dream cannot be renamed");
	if (patch.title !== undefined) throw new Error("heartbeat/dream cannot be renamed; title is fixed");
	if (patch.kind !== undefined || patch.builtIn !== undefined || patch.deleteAfterRun !== undefined) throw new Error("heartbeat/dream cannot be converted to ordinary tasks");
	if (patch.onceAt !== undefined) throw new Error("heartbeat/dream are interval tasks; onceAt is not allowed");
	const schedulePatch = isObject(patch.schedule) ? patch.schedule : {};
	if (schedulePatch.kind !== undefined && schedulePatch.kind !== "interval") throw new Error("heartbeat/dream are interval tasks; schedule.kind cannot be changed");

	const config = await loadConfig(cwd);
	const current = id === "heartbeat" ? config.heartbeat : config.dream;
	const projectPath = projectSettingsPath(cwd);
	const settingsFile = await readJsonObject(projectPath);
	const settings = settingsFile.value;
	if (!isObject(settings.plugins)) settings.plugins = {};
	const plugins = settings.plugins as JsonObject;
	if (!isObject(plugins.entries)) plugins.entries = {};
	const entries = plugins.entries as JsonObject;
	if (!isObject(entries[PLUGIN_NAME])) entries[PLUGIN_NAME] = {};
	const entry = entries[PLUGIN_NAME] as JsonObject;
	if (!isObject(entry.config)) entry.config = {};
	const plugin = entry.config as JsonObject;
	if (!isObject(plugin[id])) plugin[id] = {};
	const target = plugin[id] as JsonObject;

	if (typeof patch.enabled === "boolean") target.enabled = patch.enabled;
	// prompt 存到数据目录，不写进 settings.json
	if (patch.resetPrompt === true) {
		const prompts = await readPromptsOverride(cwd);
		delete prompts[id];
		await savePromptsOverride(cwd, prompts);
		delete target.prompt;
	} else if (typeof patch.prompt === "string") {
		if (!patch.prompt.trim()) throw new Error("prompt cannot be empty");
		const prompts = await readPromptsOverride(cwd);
		prompts[id] = patch.prompt.trim();
		await savePromptsOverride(cwd, prompts);
		delete target.prompt;
	}
	// dream 特有配置项
	if (id === "dream") {
		if (typeof patch.govern === "boolean") (target as JsonObject).govern = patch.govern;
		if (typeof patch.discover === "boolean") (target as JsonObject).discover = patch.discover;
	}
	if (patch.intervalMs !== undefined || schedulePatch.everyMs !== undefined) {
		target.intervalMs = numberInRange(patch.intervalMs ?? schedulePatch.everyMs, current.intervalMs, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000);
	}
	if (patch.firstDelayMs !== undefined || schedulePatch.firstDelayMs !== undefined) {
		target.firstDelayMs = numberInRange(patch.firstDelayMs ?? schedulePatch.firstDelayMs, current.firstDelayMs, 0, 365 * 24 * 60 * 60_000);
	}
	if (patch.maxFailures !== undefined) {
		target.maxFailures = numberInRange(patch.maxFailures, current.maxFailures, 0, 100);
	}
	if (patch.conditions !== undefined) {
		target.conditions = normalizeConditions(patch.conditions) as unknown as JsonObject;
	}

	// 如果 target 只剩空对象，不写 settings.json（避免污染）
	const hasConfig = Object.keys(target).length > 0;
	if (hasConfig) {
		await mkdir(path.dirname(projectPath), { recursive: true });
		await writeFile(projectPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
	}
	const state = await loadState(cwd);
	delete state.tasks[id]?.nextRunAt;
	await saveState(cwd, state);
	const updatedConfig = await loadConfig(cwd);
	return builtInTasks(updatedConfig).find((task) => task.id === id)!;
}

async function updateTask(cwd: string, id: string, patch: JsonObject): Promise<Task> {
	const safe = safeId(id);
	if (!safe) throw new Error("task id is required");
	if (BUILTIN_TASK_IDS.has(safe)) return updateBuiltInTask(cwd, safe, patch);
	const tasks = await loadCustomTasks(cwd);
	const index = tasks.findIndex((item) => item.id === safe);
	if (index < 0) throw new Error(`task not found: ${safe}`);
	const old = tasks[index];
	const merged: JsonObject = {
		...old,
		...patch,
		schedule: isObject(patch.schedule) ? patch.schedule : old.schedule,
		id: old.id,
		builtIn: false,
		kind: "agent",
	};
	if (typeof patch.intervalMs === "number" || typeof patch.firstDelayMs === "number" || typeof patch.onceAt === "string") {
		const onceAt = typeof patch.onceAt === "string" && patch.onceAt.trim() ? patch.onceAt.trim() : "";
		merged.schedule = onceAt
			? { kind: "once", at: onceAt }
			: {
				kind: "interval",
				everyMs: numberInRange(patch.intervalMs, old.schedule.everyMs ?? 60 * 60_000, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000),
				firstDelayMs: numberInRange(patch.firstDelayMs, old.schedule.firstDelayMs ?? old.schedule.everyMs ?? 60 * 60_000, 0, 365 * 24 * 60 * 60_000),
			};
	}
	const updated = normalizeCustomTask(merged);
	if (!updated) throw new Error("updated task is invalid; id and prompt are required");
	tasks[index] = updated;
	await saveCustomTasks(cwd, tasks);
	const state = await loadState(cwd);
	delete state.tasks[safe]?.nextRunAt;
	await saveState(cwd, state);
	return updated;
}

async function deleteTask(cwd: string, id: string): Promise<void> {
	const safe = safeId(id);
	if (BUILTIN_TASK_IDS.has(safe)) throw new Error("heartbeat/dream are special built-in tasks and cannot be deleted or renamed");
	const tasks = await loadCustomTasks(cwd);
	const next = tasks.filter((item) => item.id !== safe);
	if (next.length === tasks.length) throw new Error(`task not found: ${safe}`);
	await saveCustomTasks(cwd, next);
	const state = await loadState(cwd);
	delete state.tasks[safe];
	await saveState(cwd, state);
	removeTaskRuns(cwd, safe);
}

async function setTaskEnabled(cwd: string, id: string, enabled: boolean): Promise<Task> {
	const safe = safeId(id);
	return updateTask(cwd, safe, { enabled });
}

async function commandRunTask(pi: ExtensionAPI, cwd: string, config: LoadedConfig, id: string): Promise<RunRecord> {
	if (!config.enabled) throw new Error("当前项目未启用 pi-tasks，请先在 Skill/插件 里打开项目启用");
	const safe = safeId(id);
	const tasks = await allTasks(cwd, config);
	const task = tasks.find((item) => item.id === safe);
	if (!task) throw new Error(`task not found: ${safe}`);
	return triggerTask(pi, cwd, config, task, "manual");
}

function toolResult(text: string, details: JsonObject = {}) {
	return { content: [{ type: "text" as const, text }], details };
}

function setStatusSafe(ctx: ExtensionContext | null | undefined, text: string | undefined): void {
	try {
		ctx?.ui?.setStatus(PLUGIN_NAME, text);
	} catch {
		// Status UI is best-effort; never let it break scheduling.
	}
}

function startProjectScheduler(pi: ExtensionAPI, cwd: string, config: LoadedConfig, ctx?: ExtensionContext | null): ProjectScheduler {
	const scheduler = getScheduler(cwd);
	scheduler.context = ctx ?? scheduler.context;
	scheduler.config = config;
	if (scheduler.timer) clearInterval(scheduler.timer);
	if (!config.enabled) {
		scheduler.timer = null;
		return scheduler;
	}
	scheduler.timer = setInterval(() => {
		void schedulerTick(pi, scheduler.cwd);
	}, config.tickIntervalMs);
	void schedulerTick(pi, scheduler.cwd);
	return scheduler;
}

async function startRegisteredProjectSchedulers(pi: ExtensionAPI, activeCwd: string, ctx: ExtensionContext): Promise<{ registered: number; started: number; errors: string[] }> {
	await registerProject(activeCwd);
	const registry = await loadProjectRegistry(activeCwd);
	let started = 0;
	const errors: string[] = [];
	for (const project of registry.projects) {
		try {
			if (!existsSync(projectSettingsPath(project.cwd))) continue;
			const config = await loadConfig(project.cwd);
			const isActive = schedulerKey(project.cwd) === schedulerKey(activeCwd);
			startProjectScheduler(pi, project.cwd, config, isActive ? ctx : null);
			if (config.enabled) started += 1;
		} catch (error) {
			errors.push(`${project.cwd}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { registered: registry.projects.length, started, errors };
}

function stopAllProjectSchedulers(): void {
	for (const scheduler of schedulers.values()) {
		if (scheduler.timer) clearInterval(scheduler.timer);
		scheduler.timer = null;
		scheduler.running = false;
		scheduler.context = null;
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		lastContext = ctx;
		currentCwd = normalizeCwd(ctx.cwd ?? process.cwd());
		if (process.env[ENV_WORKER]) {
			setStatusSafe(ctx, `tasks: worker | ${path.basename(currentCwd)} | scheduler disabled`);
			return;
		}
		stopAllProjectSchedulers();
		const summary = await startRegisteredProjectSchedulers(pi, currentCwd, ctx);
		setStatusSafe(ctx, `tasks: on | active ${path.basename(currentCwd)} | background schedulers ${summary.started}/${summary.registered}`);
		if (summary.errors.length) {
			await showMessage(pi, `[pi-tasks] 部分已登记项目启动 scheduler 失败：\n${summary.errors.slice(0, 10).join("\n")}`, { command: "session_start", errors: summary.errors });
		}
	});

	pi.on("session_shutdown", () => {
		stopAllProjectSchedulers();
		lastContext = null;
	});

	pi.registerCommand("tasks", {
		description: "Show Pi Tasks scheduled tasks dashboard",
		handler: async (_args, ctx) => {
			lastContext = ctx;
			const cwd = ctx.cwd ?? currentCwd;
			const config = await loadConfig(cwd);
			await showMessage(pi, await dashboard(cwd, config), { command: "tasks" });
		},
	});

	pi.registerCommand("tasks-status", {
		description: "Show Pi Tasks status",
		handler: async (_args, ctx) => {
			lastContext = ctx;
			const cwd = ctx.cwd ?? currentCwd;
			const config = await loadConfig(cwd);
			await showMessage(pi, await dashboard(cwd, config), { command: "tasks-status" });
		},
	});

	pi.registerCommand("task-add", {
		description: "Add a custom scheduled task. Usage: /task-add {json}",
		handler: async (args, ctx) => {
			const payload = parseJsonArgs(args);
			if (!payload) return showMessage(pi, "用法：`/task-add {\"id\":\"my-task\",\"title\":\"...\",\"prompt\":\"...\",\"intervalMs\":3600000}`");
			const task = await addTask(ctx.cwd ?? currentCwd, payload);
			await showMessage(pi, `已添加计划任务：${task.id}`);
		},
	});

	pi.registerCommand("task-update", {
		description: "Update a custom scheduled task. Usage: /task-update <id> {json}",
		handler: async (args, ctx) => {
			const [id, ...rest] = args.trim().split(/\s+/);
			const payload = parseJsonArgs(rest.join(" "));
			if (!id || !payload) return showMessage(pi, "用法：`/task-update my-task {\"enabled\":false}`");
			const task = await updateTask(ctx.cwd ?? currentCwd, id, payload);
			await showMessage(pi, `已更新计划任务：${task.id}`);
		},
	});

	pi.registerCommand("task-delete", {
		description: "Delete a custom scheduled task. Built-in heartbeat/dream cannot be deleted.",
		handler: async (args, ctx) => {
			await deleteTask(ctx.cwd ?? currentCwd, args.trim());
			await showMessage(pi, `已删除计划任务：${safeId(args)}`);
		},
	});

	pi.registerCommand("task-pause", {
		description: "Pause a custom scheduled task",
		handler: async (args, ctx) => {
			const task = await setTaskEnabled(ctx.cwd ?? currentCwd, args.trim(), false);
			await showMessage(pi, `已暂停计划任务：${task.id}`);
		},
	});

	pi.registerCommand("task-resume", {
		description: "Resume a custom scheduled task",
		handler: async (args, ctx) => {
			const task = await setTaskEnabled(ctx.cwd ?? currentCwd, args.trim(), true);
			await showMessage(pi, `已恢复计划任务：${task.id}`);
		},
	});

	pi.registerCommand("task-run", {
		description: "Run any scheduled task now by id",
		handler: async (args, ctx) => {
			const cwd = ctx.cwd ?? currentCwd;
			const config = await loadConfig(cwd);
			const record = await commandRunTask(pi, cwd, config, args.trim());
			await showMessage(pi, `已手动触发计划任务：${record.taskId}`, { run: record });
		},
	});

	pi.registerCommand("dream-now", {
		description: "Run built-in dream task now",
		handler: async (_args, ctx) => {
			const cwd = ctx.cwd ?? currentCwd;
			const config = await loadConfig(cwd);
			const record = await commandRunTask(pi, cwd, config, "dream");
			await showMessage(pi, `已手动触发 dream：${record.runId}`, { run: record });
		},
	});

	pi.registerCommand("heartbeat-now", {
		description: "Run built-in heartbeat task now",
		handler: async (_args, ctx) => {
			const cwd = ctx.cwd ?? currentCwd;
			const config = await loadConfig(cwd);
			const record = await commandRunTask(pi, cwd, config, "heartbeat");
			await showMessage(pi, `已手动触发 heartbeat：${record.runId}`, { run: record });
		},
	});

	pi.registerTool({
		name: "pi_tasks",
		label: "Pi Tasks Manager",
		description: "List, add, update, delete, pause, resume, or run PiAgent scheduled tasks. Special built-in tasks heartbeat and dream can be paused/resumed and edited, but cannot be deleted or renamed.",
		parameters: Type.Object({
			action: Type.Union([
				Type.Literal("list"),
				Type.Literal("add"),
				Type.Literal("update"),
				Type.Literal("delete"),
				Type.Literal("pause"),
				Type.Literal("resume"),
				Type.Literal("run"),
			]),
			id: Type.Optional(Type.String()),
			title: Type.Optional(Type.String()),
			prompt: Type.Optional(Type.String()),
			intervalMs: Type.Optional(Type.Number()),
			firstDelayMs: Type.Optional(Type.Number()),
			onceAt: Type.Optional(Type.String()),
			enabled: Type.Optional(Type.Boolean()),
			maxFailures: Type.Optional(Type.Number()),
			conditions: Type.Optional(Type.Any()),
			deleteAfterRun: Type.Optional(Type.Boolean()),
			executionMode: Type.Optional(Type.Union([Type.Literal("single"), Type.Literal("loop")])),
			loop: Type.Optional(Type.Object({
				maxSteps: Type.Optional(Type.Number()),
				maxMinutes: Type.Optional(Type.Number()),
			})),
			resetPrompt: Type.Optional(Type.Boolean()),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const cwd = ctx.cwd ?? currentCwd;
			const config = await loadConfig(cwd);
			if (params.action === "list") return toolResult(await dashboard(cwd, config));
			if (params.action === "add") {
				const task = await addTask(cwd, params as JsonObject);
				return toolResult(`已添加计划任务：${task.id}`, { task });
			}
			if (params.action === "update") {
				if (!params.id) throw new Error("id is required");
				const task = await updateTask(cwd, params.id, params as JsonObject);
				return toolResult(`已更新计划任务：${task.id}`, { task });
			}
			if (params.action === "delete") {
				if (!params.id) throw new Error("id is required");
				await deleteTask(cwd, params.id);
				return toolResult(`已删除计划任务：${safeId(params.id)}`);
			}
			if (params.action === "pause") {
				if (!params.id) throw new Error("id is required");
				const task = await setTaskEnabled(cwd, params.id, false);
				return toolResult(`已暂停计划任务：${task.id}`, { task });
			}
			if (params.action === "resume") {
				if (!params.id) throw new Error("id is required");
				const task = await setTaskEnabled(cwd, params.id, true);
				return toolResult(`已恢复计划任务：${task.id}`, { task });
			}
			if (params.action === "run") {
				if (!params.id) throw new Error("id is required");
				const record = await commandRunTask(pi, cwd, config, params.id);
				return toolResult(`已触发计划任务：${record.taskId}`, { run: record });
			}
			return toolResult("unknown action");
		},
	});
}
