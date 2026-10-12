import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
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

export function summarizeProviderStreamEvent(event: unknown): {
  responseId?: string;
  finishReason?: string | null;
  toolCalls?: ProviderToolCallDiagnostic[];
} | undefined {
  if (!isRecord(event)) return undefined;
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
  try {
    mkdirSync(diagnosticsDir, { recursive: true });
    try {
      if (statSync(diagnosticsFile).size >= maxDiagnosticsBytes) return;
    } catch {
      // The file does not exist yet.
    }
    appendFileSync(diagnosticsFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, {
      encoding: "utf8",
      mode: 0o600
    });
  } catch {
    // Diagnostics must never turn a model request into an outage.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
