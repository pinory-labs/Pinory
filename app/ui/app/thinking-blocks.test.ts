import assert from "node:assert/strict";
import test from "node:test";
import { splitExplicitThinkingBlocks, splitExplicitThinkingText } from "./thinking-blocks.ts";

test("splits explicit thinking tags without changing surrounding text order", () => {
  assert.deepEqual(splitExplicitThinkingText("before <thinking>plan</thinking> after"), [
    { kind: "text", text: "before " },
    { kind: "thinking", text: "plan" },
    { kind: "text", text: " after" }
  ]);
});

test("treats an unfinished thinking tag as streaming thinking", () => {
  assert.deepEqual(splitExplicitThinkingText("answer\n<thinking>still planning"), [
    { kind: "text", text: "answer\n" },
    { kind: "thinking", text: "still planning" }
  ]);
});

test("converts only text blocks and preserves existing structured blocks", () => {
  assert.deepEqual(splitExplicitThinkingBlocks([
    { type: "text", text: "<thinking>plan</thinking>answer" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} }
  ]), [
    { type: "thinking", thinking: "plan" },
    { type: "text", text: "answer" },
    { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} }
  ]);
});
