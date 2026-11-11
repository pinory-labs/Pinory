import assert from "node:assert/strict";
import test from "node:test";
import { AssistantLiveBlocks } from "./assistant-live-blocks.ts";

test("updates only the active content block and preserves message order", () => {
  const projection = new AssistantLiveBlocks();
  projection.reset([]);
  projection.applyDelta({ type: "thinking_start", contentIndex: 0, block: { type: "thinking", thinking: "" } });
  projection.applyDelta({ type: "thinking_delta", contentIndex: 0, delta: "plan" });
  projection.applyDelta({ type: "text_start", contentIndex: 1, block: { type: "text", text: "" } });
  const beforeText = projection.snapshot()[0];
  projection.applyDelta({ type: "text_delta", contentIndex: 1, delta: "answer" });

  assert.deepEqual(projection.snapshot(), [
    { type: "thinking", thinking: "plan" },
    { type: "text", text: "answer" }
  ]);
  assert.strictEqual(projection.snapshot()[0], beforeText);
  assert.deepEqual(beforeText, { type: "thinking", thinking: "plan" });
});

test("keeps sparse provider content indexes when resetting a replay checkpoint", () => {
  const projection = new AssistantLiveBlocks();
  projection.reset([{ type: "thinking", thinking: "plan" }, null, { type: "text", text: "answer" }]);

  assert.equal(projection.getBlock(2)?.text, "answer");
  assert.deepEqual(projection.snapshot().map((block) => block.type), ["thinking", "text"]);
});

test("reconciles terminal block values and tool-call snapshots", () => {
  const projection = new AssistantLiveBlocks();
  projection.reset([]);
  projection.applyDelta({ type: "text_start", contentIndex: 0, block: { type: "text", text: "" } });
  projection.applyDelta({ type: "text_delta", contentIndex: 0, delta: "partial" });
  projection.applyDelta({ type: "text_end", contentIndex: 0, content: "canonical" });
  projection.applyDelta({ type: "toolcall_start", contentIndex: 1, block: { type: "toolCall", id: "call-1", name: "read", arguments: {} } });
  projection.applyDelta({ type: "toolcall_delta", contentIndex: 1, block: { type: "toolCall", id: "call-1", name: "read", arguments: { path: "a" } } });
  projection.applyDelta({ type: "toolcall_end", contentIndex: 1, toolCall: { type: "toolCall", id: "call-1", name: "read", arguments: { path: "a" } } });

  assert.deepEqual(projection.snapshot(), [
    { type: "text", text: "canonical" },
    { type: "toolCall", id: "call-1", name: "read", arguments: { path: "a" } }
  ]);
});
