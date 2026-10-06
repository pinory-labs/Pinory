import assert from "node:assert/strict";
import test from "node:test";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEvent,
  normalizeContext,
  type Model
} from "@earendil-works/pi-ai";
import {
  createResponsesStreamGuard,
  incompleteResponsesStreamError,
  stripResponsesReasoningStatus
} from "./responses-stream-guard.ts";

const context = normalizeContext({ messages: [] });

test("passes through a normal Responses completion", async () => {
  const message = createMessage({ content: [], totalTokens: 12 });
  const events = await collectGuardedEvents(responsesModel(), [
    { type: "start", partial: message },
    { type: "done", reason: "stop", message }
  ]);

  assert.equal(events.at(-1)?.type, "done");
  assert.equal((events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>).message, message);
});

test("allows a valid zero-content completion when usage confirms completion", async () => {
  const message = createMessage({ content: [], totalTokens: 1 });
  const events = await collectGuardedEvents(responsesModel(), [
    { type: "start", partial: message },
    { type: "done", reason: "stop", message }
  ]);

  assert.equal(events.at(-1)?.type, "done");
});

test("turns a zero-usage Responses success after thinking into an error", async () => {
  const message = createMessage({
    content: [{ type: "thinking", thinking: "partial plan" }],
    totalTokens: 0
  });
  const events = await collectGuardedEvents(responsesModel(), [
    { type: "start", partial: message },
    { type: "thinking_start", contentIndex: 0, partial: message },
    { type: "thinking_delta", contentIndex: 0, delta: "partial plan", partial: message },
    { type: "done", reason: "stop", message }
  ]);

  const terminal = events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
  assert.equal(terminal.type, "error");
  assert.equal(terminal.reason, "error");
  assert.equal(terminal.error.stopReason, "error");
  assert.equal(terminal.error.errorMessage, incompleteResponsesStreamError);
  assert.deepEqual(terminal.error.content, message.content);
});

test("turns a Responses EOF without a terminal event into an error", async () => {
  const message = createMessage({ content: [{ type: "text", text: "partial" }], totalTokens: 0 });
  const events = await collectGuardedEvents(
    responsesModel(),
    [{ type: "start", partial: message }],
    true
  );

  const terminal = events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
  assert.equal(terminal.type, "error");
  assert.equal(terminal.error.errorMessage, incompleteResponsesStreamError);
});

test("preserves explicit upstream failures", async () => {
  const message = createMessage({ content: [], totalTokens: 0, stopReason: "error", errorMessage: "upstream rejected" });
  const failure: Extract<AssistantMessageEvent, { type: "error" }> = {
    type: "error",
    reason: "error",
    error: message
  };
  const events = await collectGuardedEvents(responsesModel(), [failure]);

  assert.equal(events.at(-1), failure);
});

test("preserves aborted streams", async () => {
  const message = createMessage({ content: [], totalTokens: 0, stopReason: "aborted", errorMessage: "Request was aborted" });
  const aborted: Extract<AssistantMessageEvent, { type: "error" }> = {
    type: "error",
    reason: "aborted",
    error: message
  };
  const events = await collectGuardedEvents(responsesModel(), [aborted]);

  assert.equal(events.at(-1), aborted);
});

test("returns non-Responses streams without per-event wrapping", async () => {
  const source = createEventStream([
    { type: "done", reason: "stop", message: createMessage({ content: [], totalTokens: 0, api: "openai-completions" }) }
  ]);
  const guarded = createResponsesStreamGuard(async () => source);
  const result = await guarded(completionsModel(), context, {});

  assert.equal(result, source);
});

test("removes output-only status from replayed Responses reasoning items", () => {
  const payload = {
    model: "test-model",
    input: [
      { type: "reasoning", id: "rs_1", status: "completed", encrypted_content: "ciphertext" },
      { type: "message", role: "assistant", status: "completed", content: [] },
      { type: "function_call_output", call_id: "call_1", output: "ok" }
    ]
  };

  assert.deepEqual(stripResponsesReasoningStatus(payload), {
    model: "test-model",
    input: [
      { type: "reasoning", id: "rs_1", encrypted_content: "ciphertext" },
      { type: "message", role: "assistant", status: "completed", content: [] },
      { type: "function_call_output", call_id: "call_1", output: "ok" }
    ]
  });
});

test("sanitizes a Responses payload after extension request transforms", async () => {
  const source = createEventStream([
    { type: "done", reason: "stop", message: createMessage({ content: [], totalTokens: 1 }) }
  ]);
  let receivedPayload: unknown;
  const guarded = createResponsesStreamGuard(async (_model, _context, options) => {
    receivedPayload = await options?.onPayload?.({
      input: [{ type: "reasoning", status: "completed" }]
    }, responsesModel());
    return source;
  });

  await guarded(responsesModel(), context, {
    onPayload: (payload) => ({ ...(payload as Record<string, unknown>), extensionMarker: true })
  });

  assert.deepEqual(receivedPayload, {
    input: [{ type: "reasoning" }],
    extensionMarker: true
  });
});

async function collectGuardedEvents(
  model: Model<string>,
  sourceEvents: AssistantMessageEvent[],
  endWithoutTerminal = false
): Promise<AssistantMessageEvent[]> {
  const source = createEventStream(sourceEvents, endWithoutTerminal);
  const guardedFn = createResponsesStreamGuard(async () => source);
  const guarded = await guardedFn(model, context, {});
  const events: AssistantMessageEvent[] = [];
  for await (const event of guarded) events.push(event);
  return events;
}

function createEventStream(events: AssistantMessageEvent[], endWithoutTerminal = false) {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    for (const event of events) stream.push(event);
    if (endWithoutTerminal) stream.end();
  });
  return stream;
}

function createMessage(options: {
  content: AssistantMessage["content"];
  totalTokens: number;
  api?: string;
  stopReason?: AssistantMessage["stopReason"];
  errorMessage?: string;
}): AssistantMessage {
  return {
    role: "assistant",
    content: options.content,
    api: options.api ?? "openai-responses",
    provider: "newapi",
    model: "test-model",
    usage: {
      input: options.totalTokens,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: options.totalTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: options.stopReason ?? "stop",
    ...(options.errorMessage ? { errorMessage: options.errorMessage } : {}),
    timestamp: Date.now()
  };
}

function responsesModel(): Model<string> {
  return createModel("openai-responses");
}

function completionsModel(): Model<string> {
  return createModel("openai-completions");
}

function createModel(api: string): Model<string> {
  return {
    id: "test-model",
    name: "Test model",
    api,
    provider: "newapi",
    baseUrl: "http://127.0.0.1:3000/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 8192
  };
}
