import { setTimeout as delay } from "node:timers/promises";

export type LoopStepResult = {
	ok: boolean;
	message: string;
	durationMs: number;
	exitCode: number | null;
	signal: string | null;
};

export type LoopEvent = {
	runId: string;
	step: number;
	status: "running" | "success" | "error" | "waiting" | "paused" | "cancelled" | "budget-exhausted";
	message: string;
	createdAt: string;
	durationMs?: number;
	exitCode?: number | null;
	signal?: string | null;
};

export type LoopRunResult = {
	ok: boolean;
	message: string;
	durationMs: number;
	exitCode: number | null;
	signal: string | null;
	stepCount: number;
	outcome: "done" | "waiting" | "paused" | "cancelled" | "budget-exhausted" | "error";
};

export type LoopControlAction = "none" | "pause" | "resume" | "cancel";

export type LoopRunOptions = {
	runId: string;
	initialPrompt: string;
	maxSteps: number;
	maxMinutes: number;
	runStep: (prompt: string, step: number) => Promise<LoopStepResult>;
	writeEvent: (event: LoopEvent) => Promise<void>;
	readControl?: () => Promise<LoopControlAction>;
	signal?: AbortSignal;
};

const DONE_MARKER = /^\s*PI_LOOP_DONE\s*$/im;
const CONTINUE_MARKER = /^\s*PI_LOOP_CONTINUE(?::\s*(.*))?\s*$/im;
const WAIT_MARKER = /^\s*PI_LOOP_WAIT(?::\s*(.*))?\s*$/im;
const MAX_CONTEXT_CHARS = 4_000;

export async function runLoop(options: LoopRunOptions): Promise<LoopRunResult> {
	const maxSteps = Math.max(1, Math.floor(options.maxSteps));
	const maxMinutes = Math.max(1, Math.floor(options.maxMinutes));
	const deadlineMs = Date.now() + maxMinutes * 60_000;
	const startedAt = Date.now();
	let prompt = withLoopInstruction(options.initialPrompt, 1, maxSteps);
	let lastResult: LoopStepResult | undefined;

	for (let step = 1; step <= maxSteps; step += 1) {
		if (Date.now() >= deadlineMs) {
			return budgetExhausted(step - 1, startedAt, lastResult);
		}
		const control = await waitWhilePaused(options, step, startedAt, deadlineMs);
		if (control) return control;
		await options.writeEvent({
			runId: options.runId,
			step,
			status: "running",
			message: "开始执行",
			createdAt: new Date().toISOString(),
		});
		const result = await options.runStep(prompt, step);
		lastResult = result;
		const cancelled = await isCancelRequested(options);
		if (!result.ok || cancelled) {
			await options.writeEvent({
				runId: options.runId,
				step,
				status: cancelled ? "cancelled" : "error",
				message: result.message,
				createdAt: new Date().toISOString(),
				durationMs: result.durationMs,
				exitCode: result.exitCode,
				signal: result.signal,
			});
			return {
				ok: false,
				message: formatLoopSummary(cancelled ? "cancelled" : "error", step, result.message),
				durationMs: Date.now() - startedAt,
				exitCode: result.exitCode,
				signal: result.signal,
				stepCount: step,
				outcome: cancelled ? "cancelled" : "error",
			};
		}

		const decision = parseLoopDecision(result.message);
		await options.writeEvent({
			runId: options.runId,
			step,
			status: decision.kind === "waiting" ? "waiting" : "success",
			message: result.message,
			createdAt: new Date().toISOString(),
			durationMs: result.durationMs,
			exitCode: result.exitCode,
			signal: result.signal,
		});

		if (decision.kind === "done") {
			return {
				ok: true,
				message: formatLoopSummary("done", step, stripLoopMarkers(result.message)),
				durationMs: Date.now() - startedAt,
				exitCode: result.exitCode,
				signal: result.signal,
				stepCount: step,
				outcome: "done",
			};
		}
		if (decision.kind === "waiting") {
			return {
				ok: true,
				message: formatLoopSummary("waiting", step, decision.reason || stripLoopMarkers(result.message)),
				durationMs: Date.now() - startedAt,
				exitCode: result.exitCode,
				signal: result.signal,
				stepCount: step,
				outcome: "waiting",
			};
		}
		if (step === maxSteps) {
			return budgetExhausted(step, startedAt, result);
		}
		prompt = buildContinuationPrompt({
			step: step + 1,
			maxSteps,
			previousOutput: stripLoopMarkers(result.message),
			nextGoal: decision.nextGoal,
		});
	}

	return budgetExhausted(maxSteps, startedAt, lastResult);
}

async function isCancelRequested(options: LoopRunOptions): Promise<boolean> {
	return options.signal?.aborted === true || (options.readControl ? (await options.readControl()) === "cancel" : false);
}

async function waitWhilePaused(options: LoopRunOptions, step: number, startedAt: number, deadlineMs: number): Promise<LoopRunResult | null> {
	const readControl = options.readControl;
	let pausedEventWritten = false;
	for (;;) {
		const action = options.signal?.aborted ? "cancel" : readControl ? await readControl() : "none";
		if (action === "cancel") {
			await options.writeEvent({
				runId: options.runId,
				step,
				status: "cancelled",
				message: "用户已取消长任务",
				createdAt: new Date().toISOString(),
			});
			return {
				ok: false,
				message: formatLoopSummary("cancelled", Math.max(0, step - 1), "用户已取消长任务"),
				durationMs: Date.now() - startedAt,
				exitCode: null,
				signal: null,
				stepCount: Math.max(0, step - 1),
				outcome: "cancelled",
			};
		}
		if (Date.now() >= deadlineMs) return budgetExhausted(step - 1, startedAt, undefined);
		if (action !== "pause") return null;
		if (!pausedEventWritten) {
			pausedEventWritten = true;
			await options.writeEvent({
				runId: options.runId,
				step,
				status: "paused",
				message: "已暂停，等待继续或取消",
				createdAt: new Date().toISOString(),
			});
		}
		try {
			await delay(Math.min(1_000, deadlineMs - Date.now()), undefined, { signal: options.signal });
		} catch (error) {
			if (!options.signal?.aborted) throw error;
		}
	}
}

function withLoopInstruction(prompt: string, step: number, maxSteps: number): string {
	return [
		prompt,
		"",
		loopInstruction(step, maxSteps),
	].join("\n");
}

function buildContinuationPrompt(params: {
	step: number;
	maxSteps: number;
	previousOutput: string;
	nextGoal: string;
}): string {
	const output = params.previousOutput.trim();
	return [
		"继续执行同一个 PiAgentUI 长任务。",
		params.nextGoal ? `下一轮目标：${params.nextGoal}` : "根据当前会话状态继续推进未完成部分。",
		output ? `上一轮输出：\n${limitContext(output)}` : "",
		"",
		loopInstruction(params.step, params.maxSteps),
	].filter(Boolean).join("\n");
}

function loopInstruction(step: number, maxSteps: number): string {
	return [
		`这是长任务第 ${step}/${maxSteps} 轮。`,
		"每轮尽量完成一个明确推进步骤，不要无限展开。",
		"如果任务已经完成，最后一行只写 PI_LOOP_DONE。",
		"如果还需要继续，最后一行写 PI_LOOP_CONTINUE: 下一轮要做什么。",
		"如果需要用户确认或缺少关键输入，最后一行写 PI_LOOP_WAIT: 需要确认的问题。",
	].join("\n");
}

function parseLoopDecision(message: string): { kind: "done" } | { kind: "continue"; nextGoal: string } | { kind: "waiting"; reason: string } {
	if (DONE_MARKER.test(message)) return { kind: "done" };
	const wait = WAIT_MARKER.exec(message);
	if (wait) return { kind: "waiting", reason: wait[1]?.trim() ?? "" };
	const next = CONTINUE_MARKER.exec(message);
	if (next) return { kind: "continue", nextGoal: next[1]?.trim() ?? "" };
	return { kind: "done" };
}

function stripLoopMarkers(message: string): string {
	return message
		.replace(DONE_MARKER, "")
		.replace(CONTINUE_MARKER, "")
		.replace(WAIT_MARKER, "")
		.trim();
}

function limitContext(text: string): string {
	if (text.length <= MAX_CONTEXT_CHARS) return text;
	return text.slice(text.length - MAX_CONTEXT_CHARS);
}

function budgetExhausted(stepCount: number, startedAt: number, lastResult: LoopStepResult | undefined): LoopRunResult {
	return {
		ok: false,
		message: formatLoopSummary("budget-exhausted", stepCount, lastResult ? stripLoopMarkers(lastResult.message) : "长任务未完成。"),
		durationMs: Date.now() - startedAt,
		exitCode: lastResult?.exitCode ?? null,
		signal: lastResult?.signal ?? null,
		stepCount,
		outcome: "budget-exhausted",
	};
}

function formatLoopSummary(outcome: LoopRunResult["outcome"], stepCount: number, message: string): string {
	const label = outcome === "done"
		? "已完成"
		: outcome === "waiting"
			? "等待确认"
			: outcome === "paused"
				? "已暂停"
				: outcome === "cancelled"
					? "已取消"
					: outcome === "budget-exhausted"
						? "达到预算停止"
						: "执行失败";
	return [`[长任务] ${label} · ${stepCount} 轮`, message.trim()].filter(Boolean).join("\n\n");
}
