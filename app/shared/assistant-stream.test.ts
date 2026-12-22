import assert from "node:assert/strict";
import test from "node:test";
import { AssistantStreamAccumulator, AssistantUpdateProjector } from "./assistant-stream.ts";

test("wire deltas reconstruct thinking, text and completed tools without SDK snapshots", () => {
  const state = new AssistantStreamAccumulator();
  for (const [type, contentIndex, extra] of [
    ["thinking_start", 0, {}], ["thinking_delta", 0, { delta: "考虑" }], ["thinking_end", 0, { content: "考虑完毕" }],
    ["text_start", 1, {}], ["text_delta", 1, { delta: "hello" }], ["text_delta", 1, { delta: " world" }],
    ["toolcall_start", 2, { block: { type: "toolCall", id: "tool-1", name: "read", arguments: {} } }],
    ["toolcall_end", 2, { toolCall: { type: "toolCall", id: "tool-1", name: "read", arguments: { path: "one" } } }]
  ] as const) state.applyDelta({ type, contentIndex, ...extra });
  const message = state.snapshot();
  assert.deepEqual(message.content, [
    { type: "thinking", thinking: "考虑完毕" }, { type: "text", text: "hello world" },
    { type: "toolCall", id: "tool-1", name: "read", arguments: { path: "one" } }
  ]);
  const projected = new AssistantUpdateProjector().project({ type: "message_update", message,
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "!", partial: message } });
  assert.equal(projected.message, undefined);
  assert.equal((projected.assistantMessageEvent as any).partial, undefined);
  state.applyDelta({ type: "text_delta", contentIndex: -1, delta: "bad" });
  assert.deepEqual(state.snapshot().content, message.content);
  state.reset(); assert.deepEqual(state.snapshot().content, []);
});

test("tool argument deltas carry only the changed PiAgent block and replay reconstructs it", () => {
  const partial = { role: "assistant", content: [{ type: "toolCall", id: "tool-2", name: "search", arguments: { query: "weather" } }] };
  const projected = new AssistantUpdateProjector().project({ type: "message_update", message: partial,
    assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: "} ", partial } });
  const event = projected.assistantMessageEvent as Record<string, unknown>;
  assert.deepEqual(event.block, partial.content[0]);
  assert.equal(event.partial, undefined);
  const replay = new AssistantStreamAccumulator();
  replay.applyDelta({ type: "toolcall_start", contentIndex: 0, block: { type: "toolCall", id: "tool-2", name: "search", arguments: {} } });
  replay.applyDelta(event);
  assert.deepEqual((replay.snapshot().content as any[])[0], partial.content[0]);
});

test("nonempty starts are visible immediately and queued deltas never append already sent text", () => {
  const thinking = { type: "thinking", thinking: "plan" };
  const text = { type: "text", text: "seed + buffered" };
  const partial = { role: "assistant", content: [
    thinking, text,
    { type: "thinking", thinking: "[Reasoning redacted]", redacted: true }
  ] };
  const projector = new AssistantUpdateProjector();
  const replay = new AssistantStreamAccumulator();
  function feed(type: string, contentIndex: number, delta?: string) {
    const update = projector.project({ type: "message_update", assistantMessageEvent: { type, contentIndex, delta, partial } });
    replay.applyDelta(update.assistantMessageEvent);
  }
  feed("thinking_start", 0);
  feed("text_start", 1);
  assert.deepEqual(replay.snapshot().content, [thinking, text]);
  thinking.thinking += " ahead";
  text.text += " + live";
  feed("thinking_delta", 0, " ahead");
  feed("text_delta", 1, " + buffered");
  feed("text_delta", 1, " + live");
  feed("thinking_start", 2);
  assert.deepEqual(replay.snapshot().content, [
    { type: "thinking", thinking: "plan ahead" },
    { type: "text", text: "seed + buffered + live" },
    { type: "thinking", thinking: "[Reasoning redacted]" }
  ]);
});

test("apply keeps its full-snapshot behavior for boundary and compatibility callers", () => {
  const state = new AssistantStreamAccumulator();
  state.apply({ type: "text_start", contentIndex: 0, block: { type: "text", text: "" } });
  assert.equal((state.apply({ type: "text_delta", contentIndex: 0, delta: "hello" }).content as any[])[0].text, "hello");
  assert.equal((state.apply({ type: "text_delta", contentIndex: 0, delta: " world" }).content as any[])[0].text, "hello world");
});
