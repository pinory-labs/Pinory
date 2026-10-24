import {
	APP_ID, dataDir, loadTaskConfig,
	readCustomTasks, writeCustomTasks, builtInTasks,
	safeId,
	stringValue, isObject,
	type Task, type TaskKind, type TaskDelivery, type TaskExecutionMode, type Schedule,
	type SchedulePreset, type TimeWindow, type JsonObject,
} from "./lib/task-domain.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { notifyAppDataChanged } from "../../../extension-runtime/app-data-changed.ts";
import path from "node:path";
import { getPinoryHostApi, withExtensionLock, type ChannelNotifyResult, type ExtensionServerApiRequest } from "../../../extension-runtime/pinory-host.ts";
import { runLoop, type LoopControlAction, type LoopEvent } from "./lib/loop.ts";
import { runSessionTask } from "./lib/agent-execution.ts";

const MAX_RUN_LOG_ITEMS = 200;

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
	sessionId?: string;
	agentWorkId?: string;
	executionMode?: TaskExecutionMode;
	loopStepCount?: number;
	loopOutcome?: string;
	displayed?: boolean;
	exitCode?: number | null;
	signal?: string | null;
};

type BackgroundAgentOptions = {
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
	running: boolean;
	config: LoadedConfig | null;
	stopController: AbortController | null;
	tickPromise: Promise<void> | null;
};

const schedulers = new Map<string, ProjectScheduler>();

function normalizeCwd(cwd = process.cwd()): string {
	return path.resolve(cwd || process.cwd());
}

function schedulerKey(cwd: string): string {
	const value = normalizeCwd(cwd); return process.platform === "win32" ? value.toLowerCase() : value;
}

function getScheduler(cwd: string): ProjectScheduler {
	const normalized = normalizeCwd(cwd);
	const key = schedulerKey(normalized);
	let scheduler = schedulers.get(key);
	if (!scheduler) {
		scheduler = { cwd: normalized, running: false, config: null, stopController: null, tickPromise: null };
		schedulers.set(key, scheduler);
	}
	return scheduler;
}

function projectKeyBase(cwd: string): string {
	return path.basename(cwd).replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "pi-project";
}

function projectKey(cwd: string): string {
	const base = projectKeyBase(cwd).slice(0, 48) || "pi-project";
	const hash = createHash("sha1").update(schedulerKey(cwd)).digest("hex").slice(0, 10);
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
	await replaceTaskFile(statePath(cwd), `${JSON.stringify(state, null, 2)}\n`);
	notifyAppDataChanged(APP_ID, cwd);
}

async function replaceTaskFile(file: string, content: string): Promise<void> {
	const stage = `${file}.${randomUUID()}.tmp`;
	try {
		await writeFile(stage, content, "utf8");
		await rename(stage, file);
	} finally { await rm(stage, { force: true }); }
}

async function appendRun(cwd: string, record: RunRecord): Promise<void> {
	await mkdir(dataDir(cwd), { recursive: true });
	await appendFile(runsPath(cwd), `${JSON.stringify(record)}\n`, "utf8");
	notifyAppDataChanged(APP_ID, cwd);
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
	await replaceTaskFile(filePath, `${next.slice(-MAX_RUN_LOG_ITEMS).join("\n")}\n`);
	notifyAppDataChanged(APP_ID, cwd);
}

async function appendLoopEvent(cwd: string, event: LoopEvent): Promise<void> {
	await mkdir(loopEventsDir(cwd), { recursive: true });
	await appendFile(loopEventsPath(cwd, event.runId), `${JSON.stringify(event)}\n`, "utf8");
	notifyAppDataChanged(APP_ID, cwd);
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

function conditionSkipReason(task: Task, cwd: string, nowMs = Date.now()): string | undefined {
	const conditions = task.conditions ?? {};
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

function taskMessage(task: Task): string {
	const lines = [`计划任务：${task.title}`];
	lines.push("", task.prompt);
	return lines.join("\n");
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

function taskWorkerPrompt(task: Task): string {
	return [
		taskMessage(task),
		"",
		"这是后台计划任务，在独立会话中执行。",
		"任务完成后输出简洁结果摘要。",
	].join("\n");
}

function taskSessionId(cwd: string, task: Task, runIdValue: string, isolateRun: boolean): string {
	if (isolateRun) {
		return `pi-tasks-${safeId(projectKey(cwd))}-${safeId(task.id)}-${safeId(runIdValue)}`;
	}
	return `pi-tasks-${safeId(projectKey(cwd))}-${safeId(task.id)}`;
}

/**
 * Run background work through the same Agent host boundary as every other
 * extension request. This keeps headless work on the Core RPC/model pipeline,
 * including model-stream validation and session persistence.
 */
async function runHeadlessAgent(cwd: string, task: Task, runIdValue: string, prompt: string, options: BackgroundAgentOptions = {}): Promise<{ ok: boolean; postponed?: boolean; message: string; durationMs: number; exitCode: number | null; signal: string | null }> {
	const startedAt = Date.now();
	const sessionId = taskSessionId(cwd, task, runIdValue, Boolean(options.isolateRun));
	const api = getPinoryHostApi(APP_ID, cwd, "app");
	const result = await runSessionTask(api, {
		...task,
		delivery: "new-session",
		sessionTarget: { sessionId, createSession: true },
	}, prompt, options.signal, options.isCancelRequested);
	return { ...result, durationMs: Date.now() - startedAt, exitCode: null };
}

async function runTaskExecution(cwd: string, task: Task, runIdValue: string, signal?: AbortSignal): Promise<{ ok: boolean; postponed?: boolean; message: string; durationMs: number; exitCode: number | null; signal: string | null; loopStepCount?: number; loopOutcome?: string }> {
	const sessionDelivery = task.delivery === "current-session" || task.delivery === "new-session";
	const prompt = sessionDelivery ? taskMessage(task) : taskWorkerPrompt(task);
	if (signal?.aborted) return { ok: false, message: "task stopped", durationMs: 0, exitCode: null, signal: "SIGTERM", loopOutcome: "cancelled" };
	const execute = (text: string, loop = false) => sessionDelivery
		? runSessionTask(getPinoryHostApi(APP_ID, cwd, "app"), task, text, signal, loop ? async () => (await readLoopControl(cwd, runIdValue)) === "cancel" : undefined)
		: runHeadlessAgent(cwd, task, runIdValue, text, { isolateRun: loop, signal, isCancelRequested: loop ? async () => (await readLoopControl(cwd, runIdValue)) === "cancel" : undefined });
	if (task.executionMode !== "loop") return execute(prompt);
	const result = await runLoop({
		signal,
		runId: runIdValue,
		initialPrompt: prompt,
		maxSteps: task.loop.maxSteps,
		maxMinutes: task.loop.maxMinutes,
		runStep: (stepPrompt) => execute(stepPrompt, true),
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

async function beginTaskAgent(cwd: string, config: LoadedConfig, task: Task, trigger: "auto" | "manual", recordRunId = runId(task.id)) {
	const now = isoNow();
	const state = await loadState(cwd);
	const old = state.tasks[task.id] ?? {};
	// A new conversation is owned by this run, never by the calling chat or a CLI process.
	if (task.delivery === "new-session") task = { ...task, sessionTarget: { sessionId: randomUUID(), createSession: true } };
	const record: RunRecord = {
		runId: recordRunId,
		taskId: task.id,
		taskTitle: task.title,
		taskKind: task.kind,
		trigger,
		status: config.dryRun ? "dry-run" : "queued",
		message: config.dryRun ? "dry-run: Agent not started" : task.delivery === "current-session" || task.delivery === "new-session" ? "等待授权并执行会话任务" : task.executionMode === "loop" ? "等待授权并执行后台长任务" : "等待授权并执行后台任务",
		createdAt: now,
		startedAt: now,
		projectCwd: cwd,
		projectKey: projectKey(cwd),
		delivery: config.dryRun ? "none" : task.delivery === "current-session" ? "current-session" : task.delivery === "new-session" ? "new-session" : "headless",
		sessionId: task.delivery === "current-session" || task.delivery === "new-session" ? task.sessionTarget?.sessionId : undefined,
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
	return { task, record };
}

async function finishTaskAgent(cwd: string, task: Task, record: RunRecord, result?: Awaited<ReturnType<typeof runTaskExecution>>, updateState = true) {
	if (result) {
		const cancelled = result.loopOutcome === "cancelled" || result.signal === "SIGTERM";
		record.status = cancelled || result.postponed ? "skipped" : result.ok ? "success" : "error";
		record.message = cancelled ? "task stopped" : result.message;
		record.finishedAt = isoNow();
		record.durationMs = result.durationMs;
		record.exitCode = result.exitCode;
		record.signal = result.signal;
		record.loopStepCount = result.loopStepCount;
		record.loopOutcome = result.loopOutcome;
		if (updateState) {
		const latest = await loadState(cwd);
		const previous = latest.tasks[task.id] ?? {};
		latest.tasks[task.id] = {
			...previous,
			nextRunAt: result.postponed ? new Date(Date.now() + (task.conditions?.retryAfterMs ?? 5 * 60_000)).toISOString() : previous.nextRunAt,
			lastStatus: record.status,
			lastError: result.ok || cancelled ? undefined : result.message,
			failureCount: result.ok || cancelled || result.postponed ? (previous.failureCount ?? 0) : (previous.failureCount ?? 0) + 1,
			updatedAt: isoNow(),
		};
		await saveState(cwd, latest);
		}
	}
	await clearLoopControl(cwd, record.runId);
	await saveRunRecord(cwd, record);
	return record;
}

async function triggerTaskAgent(cwd: string, config: LoadedConfig, task: Task, signal?: AbortSignal, trigger: "auto" | "manual" = "auto"): Promise<RunRecord> {
  const begun = await beginTaskAgent(cwd, config, task, trigger);
  const result = config.dryRun ? undefined : await runTaskExecution(cwd, begun.task, begun.record.runId, signal).catch(error => ({
    ok: false, message: error instanceof Error ? error.message : String(error), durationMs: Date.now() - Date.parse(begun.record.startedAt), exitCode: null,
    signal: signal?.aborted ? "SIGTERM" : null
  }));
  return finishTaskAgent(cwd, begun.task, begun.record, result);
}

async function schedulerTick(cwd: string, signal?: AbortSignal): Promise<void> {
	const scheduler = getScheduler(cwd);
	if (scheduler.running || signal?.aborted) return;
	scheduler.running = true;
	try {
		const config = loadTaskConfig(scheduler.cwd);
		if (signal?.aborted) return;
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
			let record: RunRecord | undefined;
			if (signal?.aborted) break;
			const skipReason = conditionSkipReason(task, scheduler.cwd, nowMs);
			if (skipReason) {
				await skipTask(scheduler.cwd, task, skipReason, nowMs);
				continue;
			}
			if (task.kind === "reminder") {
				record = await triggerTaskReminder(scheduler.cwd, config, task, "auto");
			} else if (task.delivery === "current-session" || task.delivery === "new-session") {
				record = await triggerTaskAgent(scheduler.cwd, config, task, signal);
			} else if (task.delivery === "none") {
				await skipTask(scheduler.cwd, task, "task delivery is none; logged only", nowMs);
				continue;
			} else {
				record = await triggerTaskAgent(scheduler.cwd, config, task, signal);
			}
			if (signal?.aborted) break;
			triggered += 1;
			if (task.deleteAfterRun && !task.builtIn && record?.status === "success") {
				const custom = readCustomTasks(scheduler.cwd);
				writeCustomTasks(scheduler.cwd, custom.filter((item) => item.id !== task.id));
			}
			if (triggered >= config.maxDuePerTick) break;
		}
	} catch (error) {
		console.error(`tasks error: ${path.basename(scheduler.cwd)}: ${error instanceof Error ? error.message : String(error)}`);
		throw error;
	} finally {
		scheduler.running = false;
	}
}

async function nextTaskWake(cwd: string): Promise<number | undefined> {
  const config = loadTaskConfig(cwd); if (!config.enabled) return;
  const state = await loadState(cwd), tasks = await allTasks(cwd, config), times: number[] = [];
  let changed = false;
  for (const task of tasks) {
    const previous = state.tasks[task.id] ?? {}, next = nextRunFor(task, previous);
    if (!next) continue;
    const dueAt = Date.parse(next); if (!Number.isFinite(dueAt)) continue;
    times.push(dueAt);
    if (!previous.nextRunAt) { state.tasks[task.id] = { ...previous, nextRunAt: next }; changed = true; }
  }
  if (changed) await saveState(cwd, state);
  return times.length ? Math.min(...times) : undefined;
}
export async function synchronizePiTasksSchedule(cwd: string): Promise<void> {
  await withExtensionLock(getPinoryHostApi(APP_ID, cwd, "app"), "task-state", () => synchronizeTaskScheduleLocked(cwd));
}
async function synchronizeTaskScheduleLocked(cwd: string): Promise<void> {
  const host = getPinoryHostApi(APP_ID, cwd, "app"), dueAt = await nextTaskWake(cwd);
  if (dueAt === undefined) await host.background.cancel({ serviceId: "scheduler", planId: "project" });
  else await host.background.schedule({ serviceId: "scheduler", planId: "project", dueAt, resourceKey: `tasks:${schedulerKey(cwd)}` });
  await rm(path.join(dataDir(cwd), "background-status.json"), { force: true });
}
export async function startPiTasksProject(request: ExtensionServerApiRequest): Promise<void> {
  await withExtensionLock(request.context.pinory, "task-state", async () => {
    await recoverTaskAgentRuns(request.context.pinory);
    await synchronizeTaskScheduleLocked(request.context.projectDir);
  }, { signal: request.signal });
}
async function recoverTaskAgentRuns(host: import("../../../extension-runtime/pinory-host.ts").PinoryHostApi): Promise<void> {
  const cwd = host.cwd, file = runsPath(cwd); if (!existsSync(file)) return;
  const tasks = await allTasks(cwd, loadTaskConfig(cwd));
  for (const line of readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean)) {
    const record = JSON.parse(line) as RunRecord;
    if (!record.agentWorkId || record.finishedAt) continue;
    const work = await host.agent.read(record.agentWorkId).catch(error => ({ status: "failed", error: `无法读取原任务回执；未自动重试：${String(error)}`, text: "" }));
    if (!["completed", "failed", "cancelled"].includes(work.status)) continue;
    const task = tasks.find(row => row.id === record.taskId);
    await finishTaskAgent(cwd, task ?? { id: record.taskId } as Task, record, { ok: work.status === "completed", message: work.error || work.text || "task stopped",
      durationMs: Date.now() - Date.parse(record.startedAt), exitCode: null, signal: work.status === "cancelled" ? "SIGTERM" : null }, Boolean(task));
  }
}
export async function runScheduledPiTasks(request: ExtensionServerApiRequest) {
  return withExtensionLock(request.context.pinory, "task-state", () => typeof request.body.executionId === "string"
    ? runDurableScheduledTasks(request) : runScheduledTasksLocked(request), { signal: request.signal });
}
async function runDurableScheduledTasks(request: ExtensionServerApiRequest): Promise<import("../../../extension-runtime/background-contract.ts").BackgroundPlanResult> {
  const cwd = request.context.projectDir, host = request.context.pinory, config = loadTaskConfig(cwd);
  const continuation = request.body.continuation as unknown as import("../../../extension-runtime/background-contract.ts").BackgroundContinuation | undefined;
  if (continuation) {
    const runIdValue = String(continuation.state.runId ?? ""), taskId = String(continuation.state.taskId ?? "");
    const rows = existsSync(runsPath(cwd)) ? readFileSync(runsPath(cwd), "utf8").trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as RunRecord) : [];
    const record = rows.find(row => row.runId === runIdValue);
    const task = (await allTasks(cwd, config)).find(row => row.id === taskId);
    if (record && !record.finishedAt) {
      const work = continuation.work, postponed = work.status === "failed" && /该会话已有 App 工作正在执行|会话正在执行，请等待完成/.test(work.error ?? "");
      const completed = await finishTaskAgent(cwd, task ?? { id: taskId } as Task, record, { ok: work.status === "completed", postponed,
        message: work.error || work.text || "task stopped", durationMs: Date.now() - Date.parse(record.startedAt), exitCode: null,
        signal: work.status === "cancelled" ? "SIGTERM" : null }, Boolean(task));
      if (task?.deleteAfterRun && !task.builtIn && completed.status === "success") writeCustomTasks(cwd, readCustomTasks(cwd).filter(row => row.id !== task.id));
      if (task?.delivery === "current-session" && task.sessionTarget?.createSession && work.status === "completed") {
        const stored = readCustomTasks(cwd).find(row => row.id === taskId);
        if (stored?.sessionTarget?.sessionId === work.sessionId) writeCustomTasks(cwd, readCustomTasks(cwd).map(row => row.id === taskId ? { ...row, sessionTarget: { ...row.sessionTarget!, createSession: false } } : row));
      }
    }
    return { nextRunAt: await nextTaskWake(cwd) ?? null };
  }
  if (!config.enabled) return {};
  await nextTaskWake(cwd);
  const state = await loadState(cwd), tasks = (await allTasks(cwd, config)).filter(task => isDue(task, state.tasks[task.id]));
  let count = 0;
  for (const task of tasks) {
    request.signal?.throwIfAborted();
    const skipReason = conditionSkipReason(task, cwd);
    if (skipReason) { await skipTask(cwd, task, skipReason, Date.now()); continue; }
    if (task.kind === "reminder") await triggerTaskReminder(cwd, config, task, "auto");
    else if (task.delivery === "none") await skipTask(cwd, task, "task delivery is none; logged only", Date.now());
    else if (task.executionMode === "loop" || config.dryRun) {
      // A loop's live JS state is not safely serializable. It keeps its bounded
      // execution slot instead of pretending it can be killed and resumed.
      await triggerTaskAgent(cwd, config, task, request.signal);
    } else {
      const begun = await beginTaskAgent(cwd, config, task, "auto", `${request.body.executionId}-${safeId(task.id)}`);
      const sessionId = begun.task.delivery === "current-session" || begun.task.delivery === "new-session"
        ? begun.task.sessionTarget?.sessionId : taskSessionId(cwd, begun.task, begun.record.runId, false);
      try {
        if (!sessionId) throw new Error("会话任务缺少目标会话，请重新确认任务设置");
        await host.security.enforceExecution({ capability: "background-task", source: "task", operation: "task.run", resourceKind: "task",
          resource: task.id, taskId: task.id, sessionId, background: true, signal: request.signal });
        const work = await host.agent.start({ sessionId, createSession: begun.task.delivery === "current-session" ? begun.task.sessionTarget?.createSession : true,
          text: begun.task.delivery === "current-session" || begun.task.delivery === "new-session" ? taskMessage(begun.task) : taskWorkerPrompt(begun.task),
          background: { stepId: `task:${task.id}`, state: { taskId: task.id, runId: begun.record.runId } } });
        begun.record.agentWorkId = work.id; begun.record.sessionId = work.sessionId ?? sessionId;
        await saveRunRecord(cwd, begun.record);
        return { waitFor: { requestId: work.id } };
      } catch (error) {
        await finishTaskAgent(cwd, begun.task, begun.record, { ok: false, message: String(error), durationMs: Date.now() - Date.parse(begun.record.startedAt),
          exitCode: null, signal: request.signal?.aborted ? "SIGTERM" : null });
        throw error;
      }
    }
    if (++count >= config.maxDuePerTick) break;
  }
  return { nextRunAt: await nextTaskWake(cwd) ?? null };
}
async function runScheduledTasksLocked(request: ExtensionServerApiRequest) {
  const cwd = request.context.projectDir, scheduler = getScheduler(cwd);
  const pending = schedulerTick(cwd, request.signal); scheduler.tickPromise = pending;
  try { await pending; return { nextRunAt: await nextTaskWake(cwd) ?? null }; }
  finally { if (scheduler.tickPromise === pending) scheduler.tickPromise = null; }
}
export async function runPiTask(request: { cwd: string; taskId: string; signal?: AbortSignal }): Promise<RunRecord> {
  return withExtensionLock(getPinoryHostApi(APP_ID, request.cwd, "app"), "task-state", () => runTaskLocked(request), { signal: request.signal, wait: false });
}
async function runTaskLocked(request: { cwd: string; taskId: string; signal?: AbortSignal }): Promise<RunRecord> {
  const config = loadTaskConfig(request.cwd);
  if (!config.enabled) throw new Error("任务 App 已停用");
  const task = (await allTasks(request.cwd, config)).find(item => item.id === safeId(request.taskId));
  if (!task || task.kind === "todo") throw new Error("找不到可执行任务");
  const scheduler = getScheduler(request.cwd);
  if (scheduler.tickPromise) throw new Error("当前项目已有任务运行，请等待完成");
  const ownsController = !scheduler.stopController, controller = scheduler.stopController ?? new AbortController();
  const signal = AbortSignal.any([controller.signal, ...(request.signal ? [request.signal] : [])]); signal.throwIfAborted();
  scheduler.stopController = controller;
  const pending = task.kind === "reminder" || task.delivery === "none" ? triggerTaskReminder(request.cwd, config, task, "manual") : triggerTaskAgent(request.cwd, config, task, signal, "manual");
  const tracked = pending.then(() => {}, () => {}); scheduler.tickPromise = tracked;
  try { return await pending; }
  finally { if (scheduler.tickPromise === tracked) scheduler.tickPromise = null; if (ownsController && scheduler.stopController === controller) scheduler.stopController = null; }
}
