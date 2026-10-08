import {
	APP_ID, BUILTIN_TASK_IDS, MIN_TICK_INTERVAL_MS, dataDir, loadTaskConfig,
	readCustomTasks, writeCustomTasks, addStoredTask, updateStoredTask, writeTaskConfig, deleteStoredTask, builtInTasks,
	safeId, normalizeSchedule, normalizeDeliveryForExecution, normalizeExecutionMode,
	normalizeLoopPolicy, normalizeConditions, numberInRange, boolValue, stringValue, isObject,
	type Task, type TaskKind, type TaskDelivery, type TaskExecutionMode, type Schedule,
	type SchedulePreset, type TimeWindow, type JsonObject,
} from "./lib/task-domain.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { getPinoryHostApi, type ChannelNotifyResult } from "../../../plugin-runtime/pinory-host.ts";
import { runLoop, type LoopControlAction, type LoopEvent } from "./lib/loop.ts";

const MESSAGE_TYPE = "pinory-tasks";
const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";
const ENV_WORKER = "PI_TASKS_WORKER";
const MAX_RUN_LOG_ITEMS = 200;
const SUBPROCESS_TIMEOUT_MS = 30 * 60_000;
const MAX_SUBPROCESS_OUTPUT_CHARS = 12_000;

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
	signal?: AbortSignal;
};

type StateStore = {
	tasks: Record<string, TaskState>;
};

type LoadedConfig = ReturnType<typeof loadTaskConfig>;

type ProjectScheduler = {
	cwd: string;
	timer: ReturnType<typeof setInterval> | null;
	running: boolean;
	config: LoadedConfig | null;
	stopController: AbortController | null;
	tickPromise: Promise<void> | null;
};

const schedulers = new Map<string, ProjectScheduler>();
const lifecycleTransitions = new Map<string, Promise<void>>();
let lastContext: ExtensionContext | null = null;
let currentCwd = process.cwd();
let activeSubprocessCount = 0;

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
		scheduler = { cwd: normalized, timer: null, running: false, config: null, stopController: null, tickPromise: null };
		schedulers.set(key, scheduler);
	}
	return scheduler;
}

function agentDir(cwd = currentCwd): string {
	return getPinoryHostApi(APP_ID, cwd, "app").paths.agentDir;
}

function projectKeyBase(cwd: string): string {
	return path.basename(cwd).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "pi-project";
}

function projectKey(cwd: string): string {
	const base = projectKeyBase(cwd).slice(0, 48) || "pi-project";
	const hash = createHash("sha1").update(normalizeCwd(cwd).toLowerCase()).digest("hex").slice(0, 10);
	return `${base}-${hash}`;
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

async function readJsonObject(filePath: string): Promise<{ exists: boolean; value: JsonObject }> {
	try {
		const raw = await readFile(filePath, "utf8");
		const parsed = JSON.parse(raw) as unknown;
		return { exists: true, value: isObject(parsed) ? parsed : {} };
	} catch {
		return { exists: false, value: {} };
	}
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

async function allTasks(cwd: string, config: LoadedConfig): Promise<Task[]> {
	return [...builtInTasks(config), ...(readCustomTasks(cwd))];
}

function isoNow(): string {
	return new Date().toISOString();
}

function nextRunFor(task: Task, state: TaskState | undefined, nowMs = Date.now()): string | undefined {
	if (task.kind === "todo" || task.completed || !task.schedule) return undefined;
	if (!task.enabled) return undefined;
	if (state?.nextRunAt) return state.nextRunAt;
	if (task.schedule.kind === "once") return state?.lastRunAt ? undefined : task.schedule.at;
	if (task.schedule.kind === "preset" || task.schedule.kind === "cron") return nextCronRun(task.schedule, nowMs);
	const firstDelay = task.schedule.firstDelayMs ?? task.schedule.everyMs ?? 60 * 60_000;
	return new Date(nowMs + firstDelay).toISOString();
}

function computeFollowingRun(task: Task, nowMs = Date.now()): string | undefined {
	if (!task.enabled || !task.schedule) return undefined;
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
	const retryAfterMs = task.conditions?.retryAfterMs ?? 5 * 60_000;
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

async function triggerTask(pi: ExtensionAPI, cwd: string, config: LoadedConfig, task: Task, trigger: "auto" | "manual"): Promise<RunRecord> {
	const now = isoNow();
	const state = await loadState(cwd);
	const old = state.tasks[task.id] ?? {};
	const displayMessage = trigger === "manual" || config.displayTriggeredMessages;
	const triggersAgentTurn = task.kind !== "reminder" && task.delivery !== "none";
	if (!triggersAgentTurn) {
		return triggerTaskReminder(cwd, config, task, trigger);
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

async function triggerTaskReminder(cwd: string, config: LoadedConfig, task: Task, trigger: "auto" | "manual"): Promise<RunRecord> {
	const now = isoNow();
	const state = await loadState(cwd);
	const old = state.tasks[task.id] ?? {};
	const notification: ChannelNotifyResult = config.dryRun
		? { delivered: false, message: "dry-run: channel reminder not sent", deliveries: [] }
		: await getPinoryHostApi(APP_ID, cwd, "app").channel.sendNotification({
			cwd,
			text: `[pi-tasks] ${task.title}`,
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

function limitOutput(text: string): string {
	if (text.length <= MAX_SUBPROCESS_OUTPUT_CHARS) return text;
	return `${text.slice(0, MAX_SUBPROCESS_OUTPUT_CHARS)}\n...[truncated ${text.length - MAX_SUBPROCESS_OUTPUT_CHARS} chars]`;
}

function piCliPath(): string {
	const explicit = process.env.PI_TASKS_PI_CLI?.trim();
	const cli = explicit || path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "cli.js");
	if (!existsSync(cli)) throw new Error("Pi CLI is unavailable: " + cli);
	return cli;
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
	const sessionId = taskSessionId(cwd, task, runIdValue, Boolean(options.isolateRun));
	await getPinoryHostApi(APP_ID, cwd, "app").security.enforceExecution({
		capability: "background-task",
		source: "task",
		operation: "task.run",
		resourceKind: "task",
		resource: task.id,
		taskId: task.id,
		sessionId,
		background: true
	});
	const cli = piCliPath();
	const args = [cli, "--print", "--mode", "text", "--session-id", sessionId, prompt];
	const env = {
		...process.env,
		[ENV_WORKER]: "1",
		[ENV_AGENT_DIR]: agentDir(cwd),
		PI_CODING_AGENT_SESSION_DIR: path.join(agentDir(cwd), "sessions"),
	};
	return new Promise((resolve) => {
		let settled = false;
		let cancelCheckRunning = false;
		let cancelTimer: ReturnType<typeof setInterval> | null = null;
		const startedAt = Date.now();
		const abortController = new AbortController();
		const signal = options.signal ? AbortSignal.any([abortController.signal, options.signal]) : abortController.signal;
		const api = getPinoryHostApi(APP_ID, cwd, "app");
		const finish = (ok: boolean, message: string, exitCode: number | null = null, signal: string | null = null) => {
			if (settled) return;
			settled = true;
			if (cancelTimer) clearInterval(cancelTimer);
			resolve({ ok, message, durationMs: Date.now() - startedAt, exitCode, signal });
		};
		const isCancelRequested = options.isCancelRequested;
		cancelTimer = isCancelRequested
			? setInterval(() => {
				if (settled || cancelCheckRunning) return;
				cancelCheckRunning = true;
				void isCancelRequested()
					.then((cancelled) => {
						if (cancelled && !settled) abortController.abort();
					})
					.finally(() => { cancelCheckRunning = false; });
			}, 1_000)
			: null;
		void api.security.runCommand({
			projectDir: cwd,
			executable: process.execPath,
			arguments: args,
			cwd,
			env: env as Record<string, string>,
			timeoutMs: SUBPROCESS_TIMEOUT_MS,
			maxOutputBytes: MAX_SUBPROCESS_OUTPUT_CHARS * 8,
			capability: "background-task",
			source: "task",
			operation: "task.run",
			resourceKind: "task",
			resource: task.id,
			background: true,
			sessionId,
			taskId: task.id,
			signal
		}).then((result) => {
			const output = limitOutput([result.stdout.trim(), result.stderr.trim()].filter(Boolean).join("\n\n[stderr]\n"));
			if (result.timedOut) return finish(false, `timeout after ${SUBPROCESS_TIMEOUT_MS}ms${output ? `\n${output}` : ""}`, result.code, result.signal);
			if (signal.aborted) return finish(false, "用户已取消长任务", result.code, result.signal ?? "SIGTERM");
			if (result.code === 0) return finish(true, output || "completed", result.code, result.signal);
			return finish(false, `exit code ${result.code}${result.signal ? ` signal ${result.signal}` : ""}${output ? `\n${output}` : ""}`, result.code, result.signal);
		}).catch((error: unknown) => finish(false, error instanceof Error ? error.message : String(error)));
	});
}

async function runTaskExecution(cwd: string, task: Task, runIdValue: string, signal?: AbortSignal): Promise<{ ok: boolean; message: string; durationMs: number; exitCode: number | null; signal: string | null; loopStepCount?: number; loopOutcome?: string }> {
	const prompt = taskWorkerPrompt(task, cwd);
	if (signal?.aborted) return { ok: false, message: "task stopped", durationMs: 0, exitCode: null, signal: "SIGTERM", loopOutcome: "cancelled" };
	if (task.executionMode !== "loop") return runPiPrint(cwd, task, runIdValue, prompt, { signal });
	const result = await runLoop({
		signal,
		runId: runIdValue,
		initialPrompt: prompt,
		maxSteps: task.loop.maxSteps,
		maxMinutes: task.loop.maxMinutes,
		runStep: (stepPrompt) => runPiPrint(cwd, task, runIdValue, stepPrompt, {
			isolateRun: true,
			signal,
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

async function triggerTaskSubprocess(cwd: string, config: LoadedConfig, task: Task, signal?: AbortSignal): Promise<RunRecord> {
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
		const result = await runTaskExecution(cwd, task, recordRunId, signal);
		const cancelled = signal?.aborted === true || result.loopOutcome === "cancelled";
		record.status = cancelled ? "skipped" : result.ok ? "success" : "error";
		record.message = cancelled ? "task stopped" : result.message;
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
			lastStatus: cancelled ? "skipped" : result.ok ? "success" : "error",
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

async function schedulerTick(cwd: string, signal?: AbortSignal): Promise<void> {
	const scheduler = getScheduler(cwd);
	if (scheduler.running || signal?.aborted) return;
	scheduler.running = true;
	try {
		const config = loadTaskConfig(scheduler.cwd);
		if (signal?.aborted) return;
		if (scheduler.timer && scheduler.config?.tickIntervalMs !== config.tickIntervalMs) {
			clearInterval(scheduler.timer);
			scheduler.timer = setInterval(() => launchSchedulerTick(scheduler), config.tickIntervalMs);
		}
		scheduler.config = config;
		if (!config.enabled) return;
		const state = await loadState(scheduler.cwd);
		const tasks = await allTasks(scheduler.cwd, config);
		if (signal?.aborted) return;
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
			if (signal?.aborted) break;
			const skipReason = conditionSkipReason(task, scheduler.cwd, null, nowMs);
			if (skipReason) {
				await skipTask(scheduler.cwd, task, skipReason, nowMs);
				continue;
			}
			if (task.kind === "reminder") {
				await triggerTaskReminder(scheduler.cwd, config, task, "auto");
			} else if (task.delivery === "current-session") {
				await skipTask(scheduler.cwd, task, "current session delivery requires an active interactive session; postponed", nowMs);
				continue;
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
					await triggerTaskSubprocess(scheduler.cwd, config, task, signal);
				} finally {
					activeSubprocessCount = Math.max(0, activeSubprocessCount - 1);
				}
			}
			if (signal?.aborted) break;
			triggered += 1;
			if (task.deleteAfterRun && !task.builtIn) {
				const custom = readCustomTasks(scheduler.cwd);
				writeCustomTasks(scheduler.cwd, custom.filter((item) => item.id !== task.id));
			}
			if (triggered >= config.maxDuePerTick) break;
		}
	} catch (error) {
		setStatusSafe(lastContext, `tasks error: ${path.basename(scheduler.cwd)}: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		scheduler.running = false;
	}
}

function launchSchedulerTick(scheduler: ProjectScheduler): void {
	if (scheduler.tickPromise || !scheduler.stopController || scheduler.stopController.signal.aborted) return;
	const pending = schedulerTick(scheduler.cwd, scheduler.stopController?.signal);
	scheduler.tickPromise = pending;
	void pending.finally(() => {
		if (scheduler.tickPromise === pending) scheduler.tickPromise = null;
	});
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
	if (!task.schedule) return "none";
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
		`任务 App：${config.enabled ? "enabled" : "disabled"} | tickInterval: ${formatDuration(config.tickIntervalMs)} | dryRun: ${config.dryRun ? "true" : "false"}`,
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
	lines.push("", "特殊内置任务 `heartbeat` 和 `dream` 可以启停、编辑 prompt/周期/失败阈值等配置，但不能删除、改名或改成普通任务。开关、周期和失败阈值写入项目 `.pi/settings.json`，prompt 写入项目 `.pi/data/app.pinory-tasks/prompts-override.json`。自定义任务可通过对话工具或命令添加、修改、删除。");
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
		completed: false,
		createdAt: new Date().toISOString(),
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
	return addStoredTask(cwd, taskFromAddPayload(payload));
}

async function updateBuiltInTask(cwd: string, id: string, patch: JsonObject): Promise<Task> {
	if (patch.id !== undefined && safeId(String(patch.id)) !== id) throw new Error("heartbeat/dream cannot be renamed");
	if (patch.title !== undefined) throw new Error("heartbeat/dream cannot be renamed; title is fixed");
	if (patch.kind !== undefined || patch.builtIn !== undefined || patch.deleteAfterRun !== undefined) throw new Error("heartbeat/dream cannot be converted to ordinary tasks");
	if (patch.onceAt !== undefined) throw new Error("heartbeat/dream are interval tasks; onceAt is not allowed");
	const schedulePatch = isObject(patch.schedule) ? patch.schedule : {};
	if (schedulePatch.kind !== undefined && schedulePatch.kind !== "interval") throw new Error("heartbeat/dream are interval tasks; schedule.kind cannot be changed");

	const configPatch: JsonObject = { ...patch };
	if (patch.intervalMs !== undefined || schedulePatch.everyMs !== undefined) configPatch.intervalMs = patch.intervalMs ?? schedulePatch.everyMs;
	if (patch.firstDelayMs !== undefined || schedulePatch.firstDelayMs !== undefined) configPatch.firstDelayMs = patch.firstDelayMs ?? schedulePatch.firstDelayMs;
	writeTaskConfig(cwd, { [id]: configPatch });
	return builtInTasks(loadTaskConfig(cwd)).find(task => task.id === id)!;
}

async function updateTask(cwd: string, id: string, patch: JsonObject): Promise<Task> {
	const safe = safeId(id);
	if (!safe) throw new Error("task id is required");
	if (BUILTIN_TASK_IDS.has(safe)) return updateBuiltInTask(cwd, safe, patch);
	const tasks = readCustomTasks(cwd);
	const index = tasks.findIndex((item) => item.id === safe);
	if (index < 0) throw new Error(`task not found: ${safe}`);
	const old = tasks[index];
	const merged: JsonObject = { ...patch };
	if (typeof patch.intervalMs === "number" || typeof patch.firstDelayMs === "number" || typeof patch.onceAt === "string") {
		const onceAt = typeof patch.onceAt === "string" && patch.onceAt.trim() ? patch.onceAt.trim() : "";
		merged.schedule = onceAt
			? { kind: "once", at: onceAt }
			: {
				kind: "interval",
				everyMs: numberInRange(patch.intervalMs, old.schedule?.everyMs ?? 60 * 60_000, MIN_TICK_INTERVAL_MS, 365 * 24 * 60 * 60_000),
				firstDelayMs: numberInRange(patch.firstDelayMs, old.schedule?.firstDelayMs ?? old.schedule?.everyMs ?? 60 * 60_000, 0, 365 * 24 * 60 * 60_000),
			};
	}
	return updateStoredTask(cwd, safe, merged);
}

async function deleteTask(cwd: string, id: string): Promise<void> {
	deleteStoredTask(cwd, id);
}

async function setTaskEnabled(cwd: string, id: string, enabled: boolean): Promise<Task> {
	const safe = safeId(id);
	return updateTask(cwd, safe, { enabled });
}

async function commandRunTask(pi: ExtensionAPI, cwd: string, config: LoadedConfig, id: string): Promise<RunRecord> {
	if (!config.enabled) throw new Error("当前项目未启用任务 App，请先在扩展的应用设置中启用");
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
		ctx?.ui?.setStatus(APP_ID, text);
	} catch {
		// Status UI is best-effort; never let it break scheduling.
	}
}

export async function startPiTasksProject(request: { cwd: string }): Promise<void> {
	await transitionProjectScheduler(request.cwd, async () => {
		const config = loadTaskConfig(request.cwd);
		startProjectScheduler(request.cwd, config);
	});
}

export async function stopPiTasksProject(request: { cwd: string }): Promise<void> {
	await transitionProjectScheduler(request.cwd, () => stopProjectScheduler(request.cwd));
}

async function transitionProjectScheduler(cwd: string, action: () => Promise<void>): Promise<void> {
	const key = schedulerKey(cwd);
	const pending = (lifecycleTransitions.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
	lifecycleTransitions.set(key, pending);
	try {
		await pending;
	} finally {
		if (lifecycleTransitions.get(key) === pending) lifecycleTransitions.delete(key);
	}
}

function startProjectScheduler(cwd: string, config: LoadedConfig): ProjectScheduler {
	const scheduler = getScheduler(cwd);
	if (scheduler.stopController) return scheduler;
	scheduler.stopController = new AbortController();
	scheduler.config = config;
	if (scheduler.timer) clearInterval(scheduler.timer);
	if (!config.enabled) {
		scheduler.timer = null;
		return scheduler;
	}
	scheduler.timer = setInterval(() => {
		launchSchedulerTick(scheduler);
	}, config.tickIntervalMs);
	launchSchedulerTick(scheduler);
	return scheduler;
}

async function stopProjectScheduler(cwd: string): Promise<void> {
	const scheduler = schedulers.get(schedulerKey(cwd));
	if (!scheduler) return;
	if (scheduler.timer) clearInterval(scheduler.timer);
	scheduler.timer = null;
	scheduler.stopController?.abort();
	const pending = scheduler.tickPromise;
	if (pending) await pending;
	scheduler.running = false;
	scheduler.tickPromise = null;
	scheduler.stopController = null;
	schedulers.delete(schedulerKey(cwd));
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		lastContext = ctx;
		currentCwd = normalizeCwd(ctx.cwd ?? process.cwd());
		if (process.env[ENV_WORKER]) {
			setStatusSafe(ctx, `tasks: worker | ${path.basename(currentCwd)} | scheduler disabled`);
		}
	});

	pi.on("session_shutdown", () => {
		lastContext = null;
	});

	pi.registerCommand("tasks", {
		description: "Show Pi Tasks scheduled tasks dashboard",
		handler: async (_args, ctx) => {
			lastContext = ctx;
			const cwd = ctx.cwd ?? currentCwd;
			const config = loadTaskConfig(cwd);
			await showMessage(pi, await dashboard(cwd, config), { command: "tasks" });
		},
	});

	pi.registerCommand("tasks-status", {
		description: "Show Pi Tasks status",
		handler: async (_args, ctx) => {
			lastContext = ctx;
			const cwd = ctx.cwd ?? currentCwd;
			const config = loadTaskConfig(cwd);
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
			const config = loadTaskConfig(cwd);
			const record = await commandRunTask(pi, cwd, config, args.trim());
			await showMessage(pi, `已手动触发计划任务：${record.taskId}`, { run: record });
		},
	});

	pi.registerCommand("dream-now", {
		description: "Run built-in dream task now",
		handler: async (_args, ctx) => {
			const cwd = ctx.cwd ?? currentCwd;
			const config = loadTaskConfig(cwd);
			const record = await commandRunTask(pi, cwd, config, "dream");
			await showMessage(pi, `已手动触发 dream：${record.runId}`, { run: record });
		},
	});

	pi.registerCommand("heartbeat-now", {
		description: "Run built-in heartbeat task now",
		handler: async (_args, ctx) => {
			const cwd = ctx.cwd ?? currentCwd;
			const config = loadTaskConfig(cwd);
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
			const config = loadTaskConfig(cwd);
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
