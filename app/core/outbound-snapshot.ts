import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { pathKey } from "./path-utils.ts";

type Snapshot = { projectDir: string; model: Parameters<StreamFn>[0]; context: Parameters<StreamFn>[1]; options: Parameters<StreamFn>[2]; stream: StreamFn; capturedAt: number; busy: () => boolean };
const snapshots = new Map<string, Snapshot>();
const enabled = new Map<string, string>();
const active = new Map<string, Set<AbortController>>();
const foreground = new Map<string, { projectDir: string; busy: () => boolean }>();
export function registerForegroundSession(sessionId: string, projectDir: string, busy: () => boolean) { foreground.set(sessionId, { projectDir, busy }); }
export function preemptBackground(sessionId: string) { for (const controller of active.get(sessionId) ?? []) controller.abort(new Error("前台 Agent 已恢复，后台审阅已中止")); }
export async function withBackgroundInference<T>(projectDir: string, sessionId: string, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const owner = foreground.get(sessionId);
  if (owner && (pathKey(owner.projectDir) !== pathKey(projectDir) || owner.busy())) throw new Error("[INFERENCE_NOT_STARTED] 会话不可用或前台正在工作");
  const controller = new AbortController(), controllers = active.get(sessionId) ?? new Set<AbortController>();
  controllers.add(controller); active.set(sessionId, controllers);
  try { return await run(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal); }
  finally { controllers.delete(controller); if (!controllers.size) active.delete(sessionId); }
}
export function enableSnapshotCapture(projectDir: string, sessionId: string, capture: boolean) {
  if (!capture) {
    if (enabled.get(sessionId) === pathKey(projectDir)) { enabled.delete(sessionId); snapshots.delete(sessionId); }
    return;
  }
  enabled.set(sessionId, pathKey(projectDir));
}
export function wantsSnapshot(projectDir: string, sessionId: string) { return enabled.get(sessionId) === pathKey(projectDir); }
export type SnapshotInferenceOptions = { prompt: string; sessionId?: string; maxInputTokens?: number; maxTokens?: number; signal?: AbortSignal };

/** Captured at the model boundary after all context and tool projections. */
export function captureOutbound(sessionId: string, snapshot: Omit<Snapshot, "capturedAt">): (result: AssistantMessage) => void {
  preemptBackground(sessionId);
  snapshots.delete(sessionId);
  // Larger contexts cannot fit a review anyway. Avoid cloning images or large
  // tool transcripts on the foreground path; the caller can use bounded excerpts.
  if (JSON.stringify(snapshot.context).length > 64_000) return () => {};
  const value: Snapshot = { ...snapshot, context: structuredClone(snapshot.context), options: { ...snapshot.options }, capturedAt: Date.now() };
  snapshots.set(sessionId, value);
  while (snapshots.size > 8) snapshots.delete(snapshots.keys().next().value!);
  return result => {
    if (snapshots.get(sessionId) !== value) return;
    if (JSON.stringify(value.context).length + JSON.stringify(result).length > 64_000) { snapshots.delete(sessionId); return; }
    value.context.messages.push(structuredClone(result));
  };
}
export function forgetOutbound(sessionId: string) { preemptBackground(sessionId); active.delete(sessionId); enabled.delete(sessionId); snapshots.delete(sessionId); foreground.delete(sessionId); }

export async function inferFromSnapshot(projectDir: string, options: SnapshotInferenceOptions, authorize: (url: string) => Promise<void>) {
  const candidates = [...snapshots.entries()].reverse();
  const entry = options.sessionId ? candidates.find(([id]) => id === options.sessionId) : candidates.find(([, item]) => pathKey(item.projectDir) === pathKey(projectDir));
  const value = entry?.[1];
  if (!value || pathKey(value.projectDir) !== pathKey(projectDir) || Date.now() - value.capturedAt > 30 * 60_000) throw new Error("[INFERENCE_NOT_STARTED][SNAPSHOT_UNAVAILABLE] 没有可用的前台请求快照");
  if (value.busy()) throw new Error("[INFERENCE_NOT_STARTED] 前台 Agent 正在工作，后台审阅已推迟");
  if (typeof options.prompt !== "string" || !options.prompt.trim() || options.prompt.length > 48_000) throw new Error("[INFERENCE_NOT_STARTED] Invalid fork prompt");
  const context = structuredClone(value.context);
  context.messages.push({ role: "user", content: options.prompt, timestamp: Date.now() });
  // A conservative character upper bound includes schemas and the whole cached prefix.
  const estimatedInputTokens = JSON.stringify(context).length;
  if (estimatedInputTokens > Math.min(64_000, options.maxInputTokens ?? 64_000)) throw new Error("[INFERENCE_NOT_STARTED][SNAPSHOT_TOO_LARGE] 请求快照超出后台输入预算");
  try { await authorize(value.model.baseUrl); options.signal?.throwIfAborted(); }
  catch (error) { throw new Error(`[INFERENCE_NOT_STARTED] ${String(error)}`); }
  if (value.busy()) throw new Error("[INFERENCE_NOT_STARTED] 前台 Agent 正在工作，后台审阅已推迟");
  const controller = new AbortController(), id = entry![0];
  const controllers = active.get(id) ?? new Set<AbortController>(); controllers.add(controller); active.set(id, controllers);
  try {
  const stream = await value.stream(value.model, context, { ...value.options,
    signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal, maxTokens: Math.min(2000, options.maxTokens ?? 2000),
    onProviderStreamEvent: undefined });
  for await (const _event of stream) { /* No tool dispatcher or transcript writer exists in this fork. */ }
  const result = await stream.result();
  if (result.stopReason === "error" || result.stopReason === "aborted") throw new Error(result.errorMessage ?? result.stopReason);
  if (result.content.some(item => item.type === "toolCall")) throw new Error("受限审阅只接受文本结果；未执行任何工具");
  return { text: result.content.filter(item => item.type === "text").map(item => item.text).join(""),
    model: { provider: value.model.provider, id: value.model.id }, usage: result.usage, estimatedInputTokens, sessionId: id };
  } finally { controllers.delete(controller); if (!controllers.size) active.delete(id); }
}
