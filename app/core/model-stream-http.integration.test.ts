import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeContext, type Model } from "@earendil-works/pi-ai";
import { streamSimple as responses } from "@earendil-works/pi-ai/api/openai-responses";
import { streamSimple as completions } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as anthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { AssistantStreamAccumulator, AssistantUpdateProjector } from "../shared/assistant-stream.ts";
import { createModelStreamGuard } from "./model-stream-guard.ts";

for (const api of ["openai-responses", "openai-completions"] as const) for (const keepalive of [false, true]) {
  test(`${api}: ${keepalive ? "whitespace deltas" : "an open HTTP body"} cannot hold a provisional tool call indefinitely`, { timeout: 5000 }, async () => {
    const sockets = new Set<Socket>();
    let closed = 0;
    const server = createServer(async (request, response) => {
      for await (const _chunk of request) { /* consume the SDK request */ }
      response.on("close", () => { closed++; });
      response.writeHead(200, { "content-type": "text/event-stream" });
      const events = api === "openai-responses" ? [
        { type: "response.created", response: { id: "resp_fixture", status: "in_progress" } },
        { type: "response.output_item.added", output_index: 0, item: { type: "function_call", id: "fc_fixture", call_id: "call_fixture", name: "account_list", arguments: "" } },
        { type: "response.function_call_arguments.delta", output_index: 0, delta: "{}" }
      ] : [
        { id: "fixture", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [
          { index: 0, id: "call_fixture", type: "function", function: { name: "account_list", arguments: "{}" } }
        ] }, finish_reason: null }] }
      ];
      for (const event of events) response.write(`data: ${JSON.stringify(event)}\n\n`);
      if (keepalive) {
        const timer = setInterval(() => {
          const event = api === "openai-responses" ? { type: "response.function_call_arguments.delta", output_index: 0, delta: " \n" }
            : { id: "fixture", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: " \n" } }] }, finish_reason: null }] };
          response.write(`data: ${JSON.stringify(event)}\n\n`);
        }, 5);
        response.once("close", () => clearInterval(timer));
      }
      // Intentionally no terminal event, EOF, or additional data.
    });
    server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const model: Model<typeof api> = { id: "fixture", name: "Fixture", api, provider: "fixture",
      baseUrl: `http://127.0.0.1:${address.port}/v1`, reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 64,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
    const context = normalizeContext({ messages: [{ role: "user", content: "List fixture accounts", timestamp: 1 }] });
    const stream = api === "openai-responses" ? responses : completions;
    const rawAbort = new AbortController();
    try {
      // Prove why SDK HTTP timeouts alone were insufficient after headers.
      let finished = false;
      const raw = stream(model as never, context, { apiKey: "fixture", timeoutMs: 100, maxRetries: 0, signal: rawAbort.signal });
      const result = raw.result().then(message => { finished = true; return message; });
      await delay(220);
      assert.equal(finished, false, "the raw SDK leaves the body open beyond its HTTP timeout");
      rawAbort.abort();
      assert.equal((await result).stopReason, "aborted");

      const guarded = createModelStreamGuard((model, context, options) => stream(model as never, context, options));
      const message = await (await guarded(model, context, { apiKey: "fixture", timeoutMs: 100, maxRetries: 0 })).result();
      assert.equal(message.stopReason, "error");
      assert.match(message.errorMessage!, /Model stream idle timeout/);
      assert.equal(message.content.some(block => block.type === "toolCall"), false);
      await delay(50);
      assert.equal(closed, 2, "both aborted HTTP response bodies release the server connection");
    } finally {
      rawAbort.abort();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}

test("Anthropic text in the first content event is available before the next event", { timeout: 5000 }, async () => {
  let releaseRemainder!: () => void;
  const remainder = new Promise<void>(resolve => { releaseRemainder = resolve; });
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* consume the SDK request */ }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (event: { type: string } & Record<string, unknown>) => {
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    emit({ type: "message_start", message: { id: "msg_fixture", model: "fixture", role: "assistant", type: "message",
      content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    emit({ type: "content_block_start", index: 0, content_block: { type: "text", text: "first" } });
    await remainder;
    emit({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " next" } });
    emit({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " last" } });
    emit({ type: "content_block_stop", index: 0 });
    emit({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } });
    emit({ type: "message_stop" });
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const model: Model<"anthropic-messages"> = { id: "fixture", name: "Fixture", api: "anthropic-messages", provider: "fixture",
    baseUrl: `http://127.0.0.1:${address.port}`, reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 64,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const projector = new AssistantUpdateProjector();
  const display = new AssistantStreamAccumulator();
  let sawTextStart = false;
  try {
    const context = normalizeContext({ messages: [{ role: "user", content: "Reply in fragments", timestamp: 1 }] });
    const stream = anthropic(model, context, { apiKey: "fixture", maxRetries: 0, signal: AbortSignal.timeout(3000) });
    for await (const event of stream) {
      const update = projector.project({ type: "message_update", assistantMessageEvent: event });
      display.applyDelta(update.assistantMessageEvent);
      if (event.type === "text_start") {
        sawTextStart = true;
        assert.deepEqual(display.snapshot().content, [{ type: "text", text: "first" }]);
        releaseRemainder();
      }
    }
    assert.equal(sawTextStart, true);
    assert.deepEqual(display.snapshot().content, [{ type: "text", text: "first next last" }]);
    assert.equal((await stream.result()).stopReason, "stop");
  } finally {
    releaseRemainder();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
