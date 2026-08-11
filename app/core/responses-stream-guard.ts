import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions
} from "@earendil-works/pi-ai";
import type { AgentSessionLike } from "./pi-types.ts";

type AgentStreamFn = AgentSessionLike["agent"]["streamFunction"];

export const incompleteResponsesStreamError = "Upstream Responses stream ended without response.completed";

export function installResponsesStreamGuard(session: AgentSessionLike): void {
  session.agent.streamFunction = createResponsesStreamGuard(session.agent.streamFunction);
}

export function createResponsesStreamGuard(streamFn: AgentStreamFn): AgentStreamFn {
  return async (model, context, options) => {
    if (!isResponsesApi(model.api)) return streamFn(model, context, options);

    const upstream = await streamFn(model, context, {
      ...options,
      onPayload: async (payload, requestModel) => {
        const transformed = await options?.onPayload?.(payload, requestModel);
        return stripResponsesReasoningStatus(transformed === undefined ? payload : transformed);
      }
    });

    const guarded = createAssistantMessageEventStream();
    void forwardResponsesEvents(upstream, guarded, model, options);
    return guarded;
  };
}

export function stripResponsesReasoningStatus(payload: unknown): unknown {
  if (!isRecord(payload) || !Array.isArray(payload.input)) return payload;
  let changed = false;
  const input = payload.input.map((item) => {
    if (!isRecord(item) || item.type !== "reasoning" || !("status" in item)) return item;
    const { status: _status, ...cleaned } = item;
    changed = true;
    return cleaned;
  });
  return changed ? { ...payload, input } : payload;
}

async function forwardResponsesEvents(
  upstream: AsyncIterable<AssistantMessageEvent>,
  guarded: AssistantMessageEventStream,
  model: Model<string>,
  options?: SimpleStreamOptions
): Promise<void> {
  let lastMessage: AssistantMessage | undefined;

  try {
    for await (const event of upstream) {
      lastMessage = messageFromEvent(event) ?? lastMessage;

      if (event.type === "done") {
        if (isUnconfirmedCompletion(event)) {
          guarded.push(createTerminalError(event.message, options?.signal));
        } else {
          guarded.push(event);
        }
        return;
      }

      if (event.type === "error") {
        guarded.push(event);
        return;
      }

      guarded.push(event);
    }

    guarded.push(createTerminalError(lastMessage ?? createEmptyMessage(model), options?.signal));
  } catch (error) {
    guarded.push(createTerminalError(
      lastMessage ?? createEmptyMessage(model),
      options?.signal,
      error instanceof Error ? error.message : String(error)
    ));
  }
}

function isResponsesApi(api: string): boolean {
  return api === "openai-responses"
    || api === "azure-openai-responses"
    || api === "openai-codex-responses";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnconfirmedCompletion(event: Extract<AssistantMessageEvent, { type: "done" }>): boolean {
  return event.reason === "stop"
    && event.message.stopReason === "stop"
    && event.message.usage.totalTokens === 0;
}

function messageFromEvent(event: AssistantMessageEvent): AssistantMessage | undefined {
  if (event.type === "done") return event.message;
  if (event.type === "error") return event.error;
  return event.partial;
}

function createTerminalError(
  message: AssistantMessage,
  signal?: AbortSignal,
  upstreamError?: string
): Extract<AssistantMessageEvent, { type: "error" }> {
  const aborted = signal?.aborted === true;
  const detail = upstreamError?.trim();
  const errorMessage = aborted
    ? (detail || "Request was aborted")
    : detail
      ? `${incompleteResponsesStreamError}: ${detail}`
      : incompleteResponsesStreamError;

  return {
    type: "error",
    reason: aborted ? "aborted" : "error",
    error: {
      ...message,
      stopReason: aborted ? "aborted" : "error",
      errorMessage
    }
  };
}

function createEmptyMessage(model: Model<string>): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: "error",
    timestamp: Date.now()
  };
}
