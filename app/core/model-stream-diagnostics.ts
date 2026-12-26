import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { AssistantMessageEvent, Model, ProviderResponse } from "@earendil-works/pi-ai";
import { notifySessionRuntimeEvent } from "./session-events.ts";
import { dirname, join } from "node:path";
import { hostStateDir } from "./paths.ts";

/**
 * Provider stream diagnostics deliberately record only protocol shape. They
 * must never contain prompts, tool arguments, credentials, or response text.
 */
export type ProviderToolCallDiagnostic = {
  index: number | null;
  hasId: boolean;
  hasName: boolean;
  argumentChars: number;
  keys: string[];
  functionKeys: string[];
};

const diagnosticsDir = join(hostStateDir, "diagnostics");
const diagnosticsFile = join(diagnosticsDir, "model-stream.jsonl");
const maxDiagnosticsBytes = 5 * 1024 * 1024;
let queue: string[] = [];
let queuedBytes = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let writing = Promise.resolve();
let flushing = false;

const coreToolNames = ["read", "bash", "edit", "write"];

/** Inspect only bounded, already serialized SDK requests. Never consume a stream or retain the body. */
export function summarizeHttpTools(body: unknown) {
  if (typeof body !== "string" || body.length > 2 * 1024 * 1024) return;
  let request: unknown;
  try { request = JSON.parse(body); } catch { return; }
  if (!isRecord(request) || !(Array.isArray(request.contents) || Array.isArray(request.messages)
    || Array.isArray(request.input) || typeof request.input === "string")) return;
  if (request.tools !== undefined && !Array.isArray(request.tools)) return;
  const names = new Set<string>();
  for (const tool of request.tools ?? []) {
    if (!isRecord(tool)) continue;
    const declarations = tool.functionDeclarations ?? tool.function_declarations;
    if (Array.isArray(declarations)) {
      for (const fn of declarations) if (isRecord(fn) && typeof fn.name === "string") names.add(fn.name);
    } else if (tool.type === "function" || "input_schema" in tool) {
      const fn = isRecord(tool.function) ? tool.function : tool;
      if (typeof fn.name === "string") names.add(fn.name);
    }
  }
  const config = isRecord(request.toolConfig) ? request.toolConfig.functionCallingConfig : undefined;
  const choice = request.tool_choice;
  const disabled = choice === "none" || (isRecord(choice) && choice.type === "none")
    || (isRecord(config) && config.mode === "NONE");
  return { count: names.size, core: coreToolNames.filter(name => names.has(name)), disabled };
}

/** One bounded record per request; no payload, credentials or generated text. */
export function createRequestTimeline(model: Model<string>, sessionId?: string) {
  const started = Date.now(), requestId = randomUUID();
  const timing: Record<string, number> = {};
  let providerEvents = 0, normalizedEvents = 0, firstProviderEventType: string | undefined;
  let toolArgumentDeltaEvents = 0, emptyToolArgumentDeltas = 0, toolArgumentChars = 0;
  let lastProviderEventType: string | undefined, lastNormalizedEventType: string | undefined;
  let status: number | undefined, finished = false;
  let httpTools: ReturnType<typeof summarizeHttpTools>;
  const mark = (stage: string) => {
    if (stage in timing) return;
    timing[stage] = Date.now() - started;
    if (sessionId && ["payload_ready", "response_headers", "provider_first_event", "first_thinking_delta", "first_toolcall_delta"].includes(stage)) {
      notifySessionRuntimeEvent({ sessionId, event: { type: "model_request_stage", requestId, stage, elapsedMs: timing[stage] } });
    }
  };
  const finish = (outcome: string, usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cacheStatus?: string }) => {
    if (finished) return;
    finished = true; mark("finished");
    recordModelStreamDiagnostic({ type: "request_timeline", requestId, sessionId,
      model: { api: model.api, provider: model.provider, id: model.id }, timing, status, providerEvents, normalizedEvents,
      ...(httpTools ? { httpTools } : {}),
      ...(firstProviderEventType ? { firstProviderEventType } : {}), outcome,
      ...(lastProviderEventType ? { lastProviderEventType } : {}),
      ...(toolArgumentDeltaEvents ? { toolArgumentDeltaEvents, emptyToolArgumentDeltas, toolArgumentChars } : {}),
      ...(lastNormalizedEventType ? { lastNormalizedEventType } : {}),
      ...(usage ? { usage: { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, cacheStatus: usage.cacheStatus } } : {}) });
  };
  return {
    payload: () => mark("payload_ready"),
    acceptedWithoutEvent: () => status !== undefined && status >= 200 && status < 300
      && providerEvents === 0 && !("normalized_first_delta" in timing),
    httpResponse: (code: number, tools: ReturnType<typeof summarizeHttpTools>) => {
      status = code;
      httpTools = tools;
    },
    response: (response: ProviderResponse) => { status = response.status; mark("response_headers"); },
    provider: (event?: unknown) => {
      providerEvents++;
      if (isRecord(event) && event.type === "response.function_call_arguments.delta" && typeof event.delta === "string") {
        toolArgumentDeltaEvents++;
        toolArgumentChars += event.delta.length;
        if (!event.delta.trim()) emptyToolArgumentDeltas++;
      }
      if (isRecord(event) && typeof event.type === "string" && /^[a-zA-Z0-9_.:-]{1,80}$/.test(event.type)) lastProviderEventType = event.type;
      if (providerEvents === 1) {
        const type = isRecord(event) && typeof event.type === "string" ? event.type : undefined;
        if (type && /^[a-zA-Z0-9_.:-]{1,80}$/.test(type)) firstProviderEventType = type;
        mark("provider_first_event");
      }
    },
    event: (event: AssistantMessageEvent) => {
      normalizedEvents++;
      lastNormalizedEventType = event.type;
      if (event.type === "text_delta") { mark("normalized_first_delta"); mark("first_text_delta"); }
      if (event.type === "thinking_delta") { mark("normalized_first_delta"); mark("first_thinking_delta"); }
      if (event.type === "toolcall_delta") { mark("normalized_first_delta"); mark("first_toolcall_delta"); }
      if (event.type === "done") finish(event.message.stopReason, event.message.usage);
      if (event.type === "error") finish(event.error.stopReason, event.error.usage);
    },
    finish
  };
}

export function summarizeProviderStreamEvent(event: unknown): {
  responseId?: string;
  finishReason?: string | null;
  toolCalls?: ProviderToolCallDiagnostic[];
  eventType?: string;
  responseStatus?: string;
  outputTypes?: string[];
  hasUsage?: boolean;
} | undefined {
  if (!isRecord(event)) return undefined;
  if (["response.completed", "response.incomplete", "response.failed"].includes(String(event.type))) {
    const response = isRecord(event.response) ? event.response : {};
    return { eventType: String(event.type),
      ...(typeof response.status === "string" ? { responseStatus: response.status.slice(0, 64) } : {}),
      outputTypes: Array.isArray(response.output)
        ? response.output.filter(isRecord).map(item => String(item.type).slice(0, 64)).slice(0, 64) : [],
      hasUsage: isRecord(response.usage) };
  }
  const choices = Array.isArray(event.choices) ? event.choices : [];
  const choice = isRecord(choices[0]) ? choices[0] : undefined;
  const delta = choice && isRecord(choice.delta) ? choice.delta : undefined;
  const rawToolCalls = delta && Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
  const toolCalls = rawToolCalls.filter(isRecord).map(summarizeToolCall);
  const finishReason = choice && (typeof choice.finish_reason === "string" || choice.finish_reason === null)
    ? choice.finish_reason
    : undefined;
  const responseId = typeof event.id === "string" && event.id.length > 0 ? event.id.slice(0, 160) : undefined;
  if (toolCalls.length === 0 && !finishReason) return undefined;
  return {
    ...(responseId ? { responseId } : {}),
    ...(finishReason !== undefined ? { finishReason } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {})
  };
}

export function recordProviderStreamEvent(
  model: { api: string; provider: string; id: string },
  sessionId: string | undefined,
  event: unknown,
): void {
  const summary = summarizeProviderStreamEvent(event);
  if (!summary) return;
  recordModelStreamDiagnostic({
    type: "provider_event",
    model: { api: model.api, provider: model.provider, id: model.id },
    ...(sessionId ? { sessionId } : {}),
    ...summary
  });
}

export function recordNormalizedToolCalls(
  model: { api: string; provider: string; id: string },
  sessionId: string | undefined,
  message: { stopReason: string; content: unknown[]; errorMessage?: string },
): void {
  const calls = message.content.filter(isRecord).filter(block => block.type === "toolCall").map(block => ({
    id: typeof block.id === "string" ? block.id.slice(0, 160) : "",
    name: typeof block.name === "string" ? block.name.slice(0, 160) : "",
    argumentKeys: isRecord(block.arguments) ? Object.keys(block.arguments).slice(0, 64) : []
  }));
  if (calls.length === 0 && message.stopReason !== "error") return;
  recordModelStreamDiagnostic({
    type: "normalized_result",
    model: { api: model.api, provider: model.provider, id: model.id },
    ...(sessionId ? { sessionId } : {}),
    stopReason: message.stopReason,
    calls,
    // Provider errors may echo request bodies. Keep only the presence of an
    // error, never its text, in this protocol-only diagnostic log.
    hasError: Boolean(message.errorMessage)
  });
}

function summarizeToolCall(toolCall: Record<string, unknown>): ProviderToolCallDiagnostic {
  const fn = isRecord(toolCall.function) ? toolCall.function : undefined;
  const custom = isRecord(toolCall.custom) ? toolCall.custom : undefined;
  const argumentValue = fn?.arguments ?? custom?.input;
  return {
    index: typeof toolCall.index === "number" && Number.isFinite(toolCall.index) ? toolCall.index : null,
    hasId: typeof toolCall.id === "string" && toolCall.id.trim().length > 0,
    hasName: typeof fn?.name === "string" && fn.name.trim().length > 0
      || typeof custom?.name === "string" && custom.name.trim().length > 0,
    argumentChars: typeof argumentValue === "string" ? argumentValue.length : 0,
    keys: Object.keys(toolCall).sort().slice(0, 32),
    functionKeys: fn ? Object.keys(fn).sort().slice(0, 32) : []
  };
}

function recordModelStreamDiagnostic(entry: Record<string, unknown>): void {
  if (queue.length >= 256 || queuedBytes >= 512 * 1024) return;
  const line = serializeModelStreamDiagnostic(entry);
  const bytes = Buffer.byteLength(line);
  if (queuedBytes + bytes > 512 * 1024) return;
  queue.push(line); queuedBytes += bytes;
  if (!timer) { timer = setTimeout(() => { timer = undefined; void flushModelStreamDiagnostics(); }, 25); timer.unref(); }
}

export function serializeModelStreamDiagnostic(entry: Record<string, unknown>, at = new Date().toISOString()): string {
  const persisted = { ...entry };
  delete persisted.sessionId;
  return `${JSON.stringify({ at, ...persisted })}\n`;
}

export async function flushModelStreamDiagnostics(): Promise<void> {
  if (flushing) { await writing; if (queue.length) await flushModelStreamDiagnostics(); return; }
  if (timer) { clearTimeout(timer); timer = undefined; }
  const batch = queue.join(""); queue = []; queuedBytes = 0;
  flushing = true;
  writing = writing.then(async () => {
    if (!batch) return;
    try {
      await appendBoundedModelDiagnostics(diagnosticsFile, batch);
    } catch {
      // Diagnostics must never turn a model request into an outage.
    }
  }).finally(() => {
    flushing = false;
    if (queue.length && !timer) { timer = setTimeout(() => { timer = undefined; void flushModelStreamDiagnostics(); }, 25); timer.unref(); }
  });
  await writing;
}

/** Keep the current request records and one bounded previous file. */
export async function appendBoundedModelDiagnostics(file: string, batch: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const size = await stat(file).then(info => info.size, () => 0);
  if (size > 0 && size + Buffer.byteLength(batch) > maxDiagnosticsBytes) {
    await rename(file, `${file}.1`);
  }
  await appendFile(file, batch, { encoding: "utf8", mode: 0o600 });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
