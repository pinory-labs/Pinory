import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getEventListeners } from "node:events";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cacheStatus } from "../shared/cache-usage.ts";
import { normalizeRpcMessages } from "./session-message-projection.ts";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEvent,
  type Message,
  normalizeContext,
  type Model
} from "@earendil-works/pi-ai";
import {
  createModelStreamGuard,
  emptyModelResponseError,
  incompleteResponsesStreamError,
  projectToolTranscript,
  stripResponsesReasoningStatus
} from "./model-stream-guard.ts";
import { Agent } from "@earendil-works/pi-agent-core";
import { streamSimple as streamOpenAICompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as streamGoogle } from "@earendil-works/pi-ai/api/google-generative-ai";
import { flushModelStreamDiagnostics } from "./model-stream-diagnostics.ts";
import { onSessionRuntimeEvent } from "./session-events.ts";
import { hostStateDir } from "./paths.ts";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/compat";

test("request diagnostics forward native callbacks and persist timing and usage without payload text", async () => {
  const sessionId = `timeline-${crypto.randomUUID()}`;
  const secret = `private-${crypto.randomUUID()}`, callbacks: string[] = [], stages: unknown[] = [], requestIds = new Set<string>();
  const payload = { messages: [{ content: secret }] }, transformed = { ...payload, extra: true };
  const response = { status: 200, headers: {} }, raw = { type: "response.created", usage: { prompt_tokens_details: { cached_tokens: 5 } }, text: secret };
  const message = createMessage({ content: [{ type: "text", text: secret }], totalTokens: 10 });
  const unsubscribe = onSessionRuntimeEvent(event => {
    if (event.sessionId !== sessionId) return;
    stages.push(event.event.stage);
    if (typeof event.event.requestId === "string") requestIds.add(event.event.requestId);
  });
  try {
    const guarded = createModelStreamGuard(async (model, _context, options) => {
      assert.equal(await options?.onPayload?.(payload, model), transformed);
      await options?.onResponse?.(response, model);
      await options?.onProviderStreamEvent?.(raw, model);
      return createEventStream([
        { type: "thinking_delta", contentIndex: 0, delta: secret, partial: createMessage({ content: [{ type: "thinking", thinking: secret }], totalTokens: 10 }) },
        { type: "text_delta", contentIndex: 0, delta: secret, partial: message },
        { type: "done", reason: "stop", message }
      ]);
    });
    await (await guarded(completionsModel(), context, {
      sessionId,
      onPayload: value => { assert.equal(value, payload); callbacks.push("payload"); return transformed; },
      onResponse: value => { assert.equal(value, response); callbacks.push("response"); },
      onProviderStreamEvent: value => { assert.equal(value, raw); callbacks.push("provider"); }
    })).result();
    await flushModelStreamDiagnostics();
    assert.deepEqual(callbacks, ["payload", "response", "provider"]);
    assert.deepEqual(stages, ["payload_ready", "response_headers", "provider_first_event", "first_thinking_delta"]);
    const records = readFileSync(join(hostStateDir, "diagnostics/model-stream.jsonl"), "utf8").trim().split("\n")
      .map(line => JSON.parse(line)).filter(row => requestIds.has(row.requestId));
    assert.equal(records.length, 1);
    const record = records[0];
    assert.equal(Object.hasOwn(record, "sessionId"), false);
    assert.equal(record.type, "request_timeline"); assert.equal(record.status, 200);
    assert.equal(record.providerEvents, 1); assert.equal(record.normalizedEvents, 3);
    assert.equal(record.firstProviderEventType, "response.created");
    assert.equal(record.usage.input, 10); assert.equal(record.usage.cacheStatus, "reported");
    assert.deepEqual(Object.keys(record.timing), ["payload_ready", "response_headers", "provider_first_event", "normalized_first_delta", "first_thinking_delta", "first_text_delta", "finished"]);
    assert.equal(JSON.stringify(records).includes(secret), false);
  } finally { unsubscribe(); }
});

const context = normalizeContext({ messages: [] });

test("Google HTTP diagnostics reflect the final SDK request without changing transport or logging custom names", async () => {
  const sessionId = crypto.randomUUID(), secret = `private_${crypto.randomUUID().replaceAll("-", "")}`;
  const model = { ...completionsModel(), api: "google-generative-ai" as const, id: "gemini-test" };
  const requestContext = normalizeContext({
    messages: [{ role: "user", content: secret, timestamp: 1 }],
    tools: ["read", "bash", "edit", "write", secret].map(name => ({
      name, description: secret, parameters: { type: "object" as const, properties: {} }
    }))
  });
  const bodies: string[] = [];
  const options = { apiKey: secret, sessionId, fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(String(init?.body));
    const chunk = { candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { "content-type": "text/event-stream" } });
  } };
  let requestId: unknown;
  const unsubscribe = onSessionRuntimeEvent(event => {
    if (event.sessionId === sessionId) requestId = event.event.requestId;
  });
  try {
    await streamGoogle(model, requestContext, options).result();
    const guarded = createModelStreamGuard((model, context, options) => streamGoogle(model as Model<"google-generative-ai">, context, options));
    const result = await (await guarded(model, requestContext, options)).result();
    assert.equal(result.stopReason, "stop");
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0], bodies[1]);
    assert.equal(JSON.parse(bodies[1]!).tools[0].functionDeclarations.length, 5);
    await flushModelStreamDiagnostics();
    assert.ok(requestId);
    const record = readFileSync(join(hostStateDir, "diagnostics/model-stream.jsonl"), "utf8").trim().split("\n")
      .map(line => JSON.parse(line)).find(row => row.requestId === requestId);
    assert.equal(record.status, 200);
    assert.deepEqual(record.httpTools, { count: 5, core: ["read", "bash", "edit", "write"], disabled: false });
    assert.equal(JSON.stringify(record).includes(secret), false);
  } finally { unsubscribe(); }
});

test("raw usage provenance survives guard, Pi JSONL persistence and UI message normalization", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-cache-provenance-"));
  try {
    for (const reported of [false, true]) {
      const raw = Object.freeze({ response: { usage: reported ? { input_tokens_details: { cached_tokens: 0 } } : { input_tokens: 10 } } });
      let forwarded = 0;
      const guarded = createModelStreamGuard(async (model, _context, options) => {
        await options?.onProviderStreamEvent?.(raw, model);
        return createEventStream([{ type: "done", reason: "stop", message: createMessage({ content: [{ type: "text", text: "hello" }], totalTokens: 10 }) }]);
      });
      const message = await (await guarded(responsesModel(), context, { onProviderStreamEvent: event => { assert.equal(event, raw); forwarded++; } })).result();
      assert.equal(forwarded, 1);
      assert.equal(cacheStatus(message.usage), reported ? "reported" : "unknown");
      const session = SessionManager.create(directory, directory);
      session.appendMessage({ role: "user", content: "hello", timestamp: 1 });
      session.appendMessage(message);
      const file = session.getSessionFile()!;
      assert.ok(readFileSync(file, "utf8").includes(`"cacheStatus":"${reported ? "reported" : "unknown"}"`));
      const restored = SessionManager.open(file).getBranch().find(entry => entry.type === "message" && entry.message.role === "assistant");
      assert.ok(restored?.type === "message");
      assert.equal(normalizeRpcMessages({ messages: [JSON.parse(JSON.stringify(restored.message))] })[0]?.usage?.cacheStatus, reported ? "reported" : "unknown");
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("passes through a normal Responses completion", async () => {
  const message = createMessage({ content: [], totalTokens: 12 });
  const events = await collectGuardedEvents(responsesModel(), [
    { type: "start", partial: message },
    { type: "done", reason: "stop", message }
  ]);

  assert.equal(events.at(-1)?.type, "done");
  assert.equal((events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>).message, message);
});

test("stalled tool generation aborts transport, drops provisional calls and ignores late completion", async () => {
  const source = createAssistantMessageEventStream();
  const partial = createMessage({ content: [{ type: "text", text: "Before" }, validCall()], totalTokens: 0, stopReason: "pending" });
  let signal: AbortSignal | undefined;
  const guarded = createModelStreamGuard(async (_model, _context, options) => {
    signal = options!.signal;
    source.push({ type: "toolcall_delta", contentIndex: 1, delta: "{}", partial });
    return source;
  });
  const message = await bounded((await guarded(responsesModel(), context, { timeoutMs: 35 })).result());
  assert.equal(signal!.aborted, true);
  assert.equal(message.stopReason, "error");
  assert.match(message.errorMessage!, /Model stream idle timeout/);
  assert.match(message.errorMessage!, /没有执行/);
  assert.deepEqual(message.content, [{ type: "text", text: "Before" }]);
  partial.content[0] = { type: "text", text: "Late modification" };
  source.push({ type: "done", reason: "toolUse", message: { ...partial, stopReason: "toolUse" } });
  assert.deepEqual(message.content, [{ type: "text", text: "Before" }]);
});

test("setup that never returns is bounded even when an adapter ignores its signal", async () => {
  let signal: AbortSignal | undefined;
  const guarded = createModelStreamGuard(async (_model, _context, options) => {
    signal = options!.signal;
    return new Promise<ReturnType<typeof createAssistantMessageEventStream>>(() => {});
  });
  await assert.rejects(bounded(Promise.resolve(guarded(responsesModel(), context, { timeoutMs: 35 }))), /Model stream idle timeout/);
  assert.equal(signal!.aborted, true);
});

test("manual stop releases a stalled non-cooperative stream immediately", async () => {
  const source = createAssistantMessageEventStream(), controller = new AbortController();
  const guarded = createModelStreamGuard(async () => source);
  const output = await guarded(responsesModel(), context, { signal: controller.signal });
  controller.abort(new Error("User stopped"));
  const message = await bounded(output.result());
  assert.equal(message.stopReason, "aborted");
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("provider reasoning events refresh the idle budget even without visible text", async () => {
  const source = createAssistantMessageEventStream();
  const controller = new AbortController();
  let transportSignal: AbortSignal | undefined, ticks = 0;
  const guarded = createModelStreamGuard(async (model, _context, options) => {
    transportSignal = options!.signal;
    const timer = setInterval(() => {
      void options!.onProviderStreamEvent!({ type: "response.reasoning.delta", delta: "thinking" }, model);
      if (++ticks === 8) {
        clearInterval(timer);
        source.push({ type: "done", reason: "stop", message: createMessage({ content: [{ type: "text", text: "OK" }], totalTokens: 1 }) });
      }
    }, 15);
    return source;
  });
  const message = await bounded((await guarded(responsesModel(), context, { timeoutMs: 65, signal: controller.signal })).result());
  assert.equal(ticks, 8);
  assert.equal(message.stopReason, "stop");
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(transportSignal!.aborted, false, "a finished request must not retain an idle timer");
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("empty and whitespace tool deltas cannot extend a stalled response", async () => {
  for (const delta of ["", " ", "\n\t"]) {
    const source = createAssistantMessageEventStream();
    const partial = createMessage({ content: [validCall()], totalTokens: 0, stopReason: "pending" });
    let timer: ReturnType<typeof setInterval>, signal: AbortSignal | undefined;
    const guarded = createModelStreamGuard(async (model, _context, options) => {
      signal = options!.signal;
      source.push({ type: "toolcall_delta", contentIndex: 0, delta: "{}", partial });
      timer = setInterval(() => {
        void Promise.resolve(options!.onProviderStreamEvent!({ type: "response.function_call_arguments.delta", delta }, model)).catch(() => {});
        source.push({ type: "toolcall_delta", contentIndex: 0, delta, partial });
      }, 5);
      return source;
    });
    try {
      const output = await guarded(responsesModel(), context, { timeoutMs: 60 });
      const events: AssistantMessageEvent[] = [];
      for await (const event of output) events.push(event);
      const message = await output.result();
      assert.equal(signal!.aborted, true);
      assert.equal(message.stopReason, "error");
      assert.match(message.errorMessage!, /有效模型内容/);
      assert.equal(message.content.some(block => block.type === "toolCall"), false);
      assert.equal(events.filter(event => event.type === "toolcall_delta").length, 1);
    } finally { clearInterval(timer!); }
  }
});

test("repeated provider lifecycle events do not count as content progress", async () => {
  const source = createAssistantMessageEventStream();
  let timer: ReturnType<typeof setInterval>;
  const guarded = createModelStreamGuard(async (model, _context, options) => {
    timer = setInterval(() => { void Promise.resolve(options!.onProviderStreamEvent!({ type: "response.in_progress" }, model)).catch(() => {}); }, 5);
    return source;
  });
  try {
    const message = await bounded((await guarded(responsesModel(), context, { timeoutMs: 60 })).result());
    assert.equal(message.stopReason, "error");
    assert.match(message.errorMessage!, /Model stream idle timeout/);
  } finally { clearInterval(timer!); }
});

function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([promise, new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Test waited too long")), 2000);
  })]).finally(() => clearTimeout(timer));
}

test("allows a valid zero-content completion when usage confirms completion", async () => {
  const message = createMessage({ content: [], totalTokens: 1 });
  const events = await collectGuardedEvents(responsesModel(), [
    { type: "start", partial: message },
    { type: "done", reason: "stop", message }
  ]);

  assert.equal(events.at(-1)?.type, "done");
});

test("preserves a completed response when the provider omits usage", async () => {
  const message = createMessage({ content: [{ type: "text", text: "ok" }], totalTokens: 0 });
  const events = await collectGuardedEvents(responsesModel(), [{ type: "done", reason: "stop", message }]);
  assert.equal(events.at(-1)?.type, "done");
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

test("preserves normal non-Responses completions", async () => {
  const source = createEventStream([
    { type: "done", reason: "stop", message: createMessage({ content: [{ type: "text", text: "done" }], totalTokens: 0, api: "openai-completions" }) }
  ]);
  const guarded = createModelStreamGuard(async () => source);
  const result = await guarded(completionsModel(), context, {});

  assert.equal((await result.result()).stopReason, "stop");
});

test("empty zero-usage completions become visible errors recognized by Pi native retry", async () => {
  for (const api of ["openai-responses", "openai-completions", "anthropic-messages", "google-generative-ai"]) {
    for (const content of [[], [{ type: "text" as const, text: " \n" }]]) {
      const message = createMessage({ content, totalTokens: 0, api });
      const events = await collectGuardedEvents(createModel(api), [{ type: "done", reason: "stop", message }]);
      const terminal = events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
      assert.equal(terminal.type, "error");
      assert.equal(terminal.error.errorMessage, emptyModelResponseError);
      assert.equal(isRetryableAssistantError(terminal.error), true);
    }
  }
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
  const guarded = createModelStreamGuard(async (_model, _context, options) => {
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

test("rejects incomplete and ambiguous tool calls before execution for every API", async () => {
  for (const api of ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]) {
    for (const content of [
      [{ type: "toolCall" as const, id: "", name: "image_generate", arguments: {} }],
      [{ type: "toolCall" as const, id: "call_1", name: " ", arguments: {} }],
      [{ type: "toolCall" as const, id: "call_1", name: "image_generate", arguments: null }],
      [validCall(), validCall()],
      []
    ]) {
      const message = createMessage({ content: content as AssistantMessage["content"], totalTokens: 10, api, stopReason: "toolUse" });
      const events = await collectGuardedEvents(createModel(api), [{ type: "done", reason: "toolUse", message }]);
      const terminal = events.at(-1) as Extract<AssistantMessageEvent, { type: "error" }>;
      assert.equal(terminal.type, "error");
      assert.match(terminal.error.errorMessage!, /无效工具调用/);
      assert.equal(terminal.error.content.some(block => block.type === "toolCall"), false);
    }
  }
});

test("waits for completed tool identity instead of rejecting partial streaming blocks", async () => {
  const partial = createMessage({ content: [{ type: "toolCall", id: "", name: "", arguments: {} }], totalTokens: 0, api: "openai-completions" });
  const completed = createMessage({ content: [validCall()], totalTokens: 10, api: "openai-completions", stopReason: "toolUse" });
  const events = await collectGuardedEvents(completionsModel(), [
    { type: "start", partial },
    { type: "toolcall_start", contentIndex: 0, partial },
    { type: "done", reason: "toolUse", message: completed }
  ]);
  assert.equal(events.at(-1)?.type, "done");
  assert.equal((events.at(-1) as Extract<AssistantMessageEvent, { type: "done" }>).message, completed);
});

test("invalid call in a batch stops the whole batch and the next prompt can recover", async () => {
  let requests = 0, executed = 0;
  const agent = new Agent({
    initialState: { model: completionsModel(), tools: [{ name: "image_generate", label: "Generate image", description: "fixture",
      parameters: { type: "object", properties: {} }, execute: async () => { executed++; return { content: [{ type: "text", text: "generated" }], details: {} }; } }] },
    streamFn: createModelStreamGuard(async () => {
      requests++;
      const message = createMessage({ content: requests === 1 ? [validCall(), { type: "toolCall", id: "", name: "", arguments: {} }]
        : [{ type: "text", text: "recovered" }], totalTokens: 10, api: "openai-completions", stopReason: requests === 1 ? "toolUse" : "stop" });
      return createEventStream([{ type: "start", partial: message }, { type: "done", reason: message.stopReason as "stop" | "toolUse", message }]);
    })
  });
  await agent.prompt("generate fixture");
  assert.equal(requests, 1);
  assert.equal(executed, 0);
  assert.equal(agent.state.messages.some(message => message.role === "toolResult"), false);
  assert.equal((agent.state.messages.at(-1) as AssistantMessage).stopReason, "error");
  await agent.prompt("try again");
  assert.equal(requests, 2);
  assert.equal((agent.state.messages.at(-1) as AssistantMessage).stopReason, "stop");
});

test("a valid tool call executes once and its result reaches the next model turn", async () => {
  let requests = 0, executed = 0;
  const agent = new Agent({ initialState: { model: completionsModel(), tools: [{ name: "image_generate", label: "Generate image", description: "fixture",
    parameters: { type: "object", properties: {} }, execute: async () => { executed++; return { content: [{ type: "text", text: "generated" }], details: {} }; } }] },
    streamFn: createModelStreamGuard(async (_model, input) => {
      requests++;
      if (requests === 2) {
        const result = input.messages.find(message => message.role === "toolResult");
        assert.equal(result?.toolCallId, "call_1");
      }
      const message = createMessage({ content: requests === 1 ? [validCall()] : [{ type: "text", text: "finished" }], totalTokens: 10,
        api: "openai-completions", stopReason: requests === 1 ? "toolUse" : "stop" });
      return createEventStream([{ type: "start", partial: message }, { type: "done", reason: message.stopReason as "stop" | "toolUse", message }]);
    })
  });
  await agent.prompt("generate fixture");
  assert.equal(executed, 1);
  assert.equal(requests, 2);
  assert.equal((agent.state.messages.at(-1) as AssistantMessage).stopReason, "stop");
});

test("projects broken histories without changing originals or valid result pairs", () => {
  const valid = createMessage({ content: [validCall()], totalTokens: 10, stopReason: "toolUse" });
  const broken = createMessage({ content: [{ type: "toolCall", id: "", name: "", arguments: {} }], totalTokens: 10, stopReason: "toolUse" });
  const result = toolResult("call_1");
  const invalidResult = toolResult("", "");
  const history: Message[] = [broken, invalidResult, valid, { role: "system", content: "new tool declarations", timestamp: 1 }, result];
  const before = JSON.stringify(history);
  const projected = projectToolTranscript(history);
  assert.equal(JSON.stringify(history), before);
  assert.equal(projected.find(message => message.role === "toolResult"), result);
  assert.equal(projected.find(message => message === valid), valid);
  assert.equal(projected.filter(message => message.role === "toolResult").length, 1);
  assert.equal(projected.some(message => message.role === "user" && JSON.stringify(message.content).includes("Tool not found")), true);
  assert.equal(projectToolTranscript(projected), projected);
  assert.equal(projectToolTranscript([valid, result])[0], valid);
});

test("keeps orphan evidence after a mixed batch so legitimate results stay paired", () => {
  const assistant = createMessage({ content: [validCall(), { type: "toolCall", id: "", name: "", arguments: {} }], totalTokens: 10, stopReason: "toolUse" });
  const result = toolResult("call_1");
  const projected = projectToolTranscript([assistant, toolResult("", ""), { role: "system", content: "fixture", timestamp: 1 }, result,
    { role: "user", content: "continue", timestamp: 1 }]);
  assert.equal(projected[2], result);
  assert.equal(projected[3].role, "user");
  assert.equal(projected[4].role, "user");
});

test("unmatched, duplicate and errored tool results are contextual evidence", () => {
  const failed = createMessage({ content: [validCall()], totalTokens: 10, stopReason: "error" });
  const duplicate = createMessage({ content: [validCall(), validCall()], totalTokens: 10, stopReason: "toolUse" });
  const projected = projectToolTranscript([toolResult("orphan"), failed, toolResult("call_1"), duplicate, toolResult("call_1")]);
  assert.equal(projected.some(message => message.role === "toolResult"), false);
  assert.equal(projected.filter(message => message.role === "user").length, 3);
});

test("real Pi Chat Completions parser rejects blank streamed tool identity and can replay affected history", async () => {
  const requests: Record<string, unknown>[] = [];
  let malformed = true;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(await request.json());
    const tool = malformed ? { index: -1, function: { arguments: "{}" } }
      : { index: 0, id: "call_1", type: "function", function: { name: "image_generate", arguments: "{}" } };
    const chunks = [
      { id: "response_fixture", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [tool] }, finish_reason: null }] },
      { id: "response_fixture", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }
    ];
    return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", {
      headers: { "Content-Type": "text/event-stream" }
    });
  };
  try {
    const guarded = createModelStreamGuard((model, input, options) => streamOpenAICompletions(model as Model<"openai-completions">, input, options));
    const failed = await (await guarded(completionsModel(), normalizeContext({ messages: [{ role: "user", content: "generate", timestamp: 1 }] }), { apiKey: "fixture-key" })).result();
    assert.equal(failed.stopReason, "error");
    assert.match(failed.errorMessage!, /缺少工具调用 ID/);
    const broken = createMessage({ content: [{ type: "toolCall", id: "", name: "", arguments: {} }], totalTokens: 10, api: "openai-completions", stopReason: "toolUse" });
    malformed = false;
    const recovered = await (await guarded(completionsModel(), normalizeContext({ messages: [
      { role: "user", content: "generate", timestamp: 1 }, broken, toolResult("", ""), { role: "user", content: "retry", timestamp: 2 }
    ] }), { apiKey: "fixture-key" })).result();
    assert.equal(recovered.stopReason, "toolUse");
    assert.equal(recovered.content.find(block => block.type === "toolCall")?.id, "call_1");
    for (const body of requests) {
      for (const message of body.messages as Array<{ role: string; tool_call_id?: string; tool_calls?: Array<{ id: string }> }>) {
        if (message.role === "tool") assert.ok(message.tool_call_id);
        for (const call of message.tool_calls ?? []) assert.ok(call.id);
      }
    }
    assert.equal(JSON.stringify(requests[1]).includes("Tool not found"), true);
  } finally { globalThis.fetch = originalFetch; }
});

function validCall() { return { type: "toolCall" as const, id: "call_1", name: "image_generate", arguments: {} }; }
function toolResult(id: string, name = "image_generate"): Extract<Message, { role: "toolResult" }> {
  return { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "Tool not found" }], isError: true, timestamp: 1 };
}

async function collectGuardedEvents(
  model: Model<string>,
  sourceEvents: AssistantMessageEvent[],
  endWithoutTerminal = false
): Promise<AssistantMessageEvent[]> {
  const source = createEventStream(sourceEvents, endWithoutTerminal);
  const guardedFn = createModelStreamGuard(async () => source);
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
