import { isAbortMessage } from "../../shared/abort-message.ts";
import { displayModelError, displayModelProvider } from "../../shared/model-display.ts";
import type { InterfaceMessage, UiText } from "./interface-catalogs.ts";
import type { ChatMessage, ChatMessageBlock } from "./types.ts";

export type ModelFailureDetail = { reason: string; detail: string; model: string };

export function isModelFailure(message: ChatMessage): boolean {
  return message.role === "assistant" && !isAbortMessage(message.stopReason, message.errorMessage)
    && (message.stopReason === "error" || Boolean(message.errorMessage));
}

export function projectModelFailures(
  messages: readonly ChatMessage[],
  blocks: (message: ChatMessage) => readonly ChatMessageBlock[],
  running: boolean,
) {
  const recovered = new Set<string>();
  const hidden = new Set<string>();
  const terminal = new Map<string, readonly ChatMessage[]>();
  let pending: ChatMessage[] = [];
  const flush = (defer: boolean) => {
    const last = pending.at(-1);
    if (!last) return;
    if (!defer) terminal.set(last.id, pending);
    for (const attempt of pending) if (defer || attempt !== last) hidden.add(attempt.id);
    pending = [];
  };

  for (const message of messages) {
    if (message.role === "user") flush(false);
    if (isModelFailure(message)) {
      pending.push(message);
    } else if (pending.length && message.role === "assistant" && !message.mediaTask
      && message.status !== "pending" && message.status !== "failed"
      && !message.error && !isAbortMessage(message.stopReason, message.errorMessage)
      // A draft, an aborted retry or a length-limited response is not proof of recovery.
      && ((message.stopReason === "toolUse" && blocks(message).some(block => block.type === "toolCall"))
        || (message.stopReason === "stop" && blocks(message).some(block =>
          block.type === "text" && block.phase !== "commentary" && Boolean(block.text.trim())
          || block.type === "image" || block.type === "video")))) {
      for (const attempt of pending) recovered.add(attempt.id);
      pending = [];
    }
  }
  flush(running);
  return { recovered, hidden, terminal };
}

const reasons: ReadonlyArray<readonly [RegExp, InterfaceMessage]> = [
  [/\binsufficient_(?:user_)?quota\b|not enough quota/i, "chatFailureQuota"],
  [/\bno usable credentials\b|模型未配置可用的凭据|\binvalid_api_key\b|\bmissing_model_credentials\b/i, "chatFailureCredentials"],
  [/\binput budget exceeded\b|\bcontext_length_exceeded\b|\bcontext window exceeded\b/i, "chatFailureContext"],
  [/\binvalid_prompt\b/i, "chatFailurePrompt"],
  [/\brate[_ ]limit(?:ed|_exceeded)?\b|\b(?:HTTP|status(?: code)?|API error)\s*\(?429\b/i, "chatFailureRateLimit"],
  [/\bidle timeout\b|\btimed out\b|\bETIMEDOUT\b/i, "chatFailureTimeout"],
  [/\bservice (?:is )?(?:temporarily )?unavailable\b|\b(?:HTTP|status(?: code)?|API error)\s*\(?503\b/i, "chatFailureUnavailable"],
];

export function modelFailureDetail(message: ChatMessage, text: UiText): ModelFailureDetail {
  const detail = displayModelError(message.errorMessage?.trim() || text("chatErrorMissingDetail"));
  const reason = reasons.find(([pattern]) => pattern.test(detail))?.[1];
  return {
    reason: text(reason ?? "chatModelError"),
    detail,
    model: [message.provider && displayModelProvider(message.provider), message.model].filter(Boolean).join(" / "),
  };
}
