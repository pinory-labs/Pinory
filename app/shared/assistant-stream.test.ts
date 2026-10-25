import assert from "node:assert/strict";
import test from "node:test";
import { AssistantStreamAccumulator, projectAssistantUpdate } from "./assistant-stream.ts";

test("wire deltas reconstruct thinking, text and completed tools without SDK snapshots", () => {
  const state = new AssistantStreamAccumulator();
  for (const [type, contentIndex, extra] of [
    ["thinking_start", 0, {}], ["thinking_delta", 0, { delta: "考虑" }], ["thinking_end", 0, { content: "考虑完毕" }],
    ["text_start", 1, {}], ["text_delta", 1, { delta: "hello" }], ["text_delta", 1, { delta: " world" }],
    ["toolcall_start", 2, { block: { type: "toolCall", id: "tool-1", name: "read", arguments: {} } }],
    ["toolcall_end", 2, { toolCall: { type: "toolCall", id: "tool-1", name: "read", arguments: { path: "one" } } }]
  ] as const) state.apply({ type, contentIndex, ...extra });
  const message = state.apply(undefined);
  assert.deepEqual(message.content, [
    { type: "thinking", thinking: "考虑完毕" }, { type: "text", text: "hello world" },
    { type: "toolCall", id: "tool-1", name: "read", arguments: { path: "one" } }
  ]);
  const projected = projectAssistantUpdate({ type: "message_update", message,
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "!", partial: message } });
  assert.equal(projected.message, undefined);
  assert.equal((projected.assistantMessageEvent as any).partial, undefined);
  assert.equal(state.apply({ type: "text_delta", contentIndex: -1, delta: "bad" }).content, message.content);
  state.reset(); assert.deepEqual(state.apply(undefined).content, []);
});
