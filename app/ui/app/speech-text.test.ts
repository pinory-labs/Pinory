import assert from "node:assert/strict";
import test from "node:test";
import { assistantSpeechText, splitSpeechText } from "./speech-text.ts";

test("speech extraction prefers final replies and removes code and link noise", () => {
  assert.equal(assistantSpeechText([
    { type: "text", text: "正在检查", phase: "commentary" },
    { type: "toolCall", toolCallId: "tool-1", toolName: "read", input: {} },
    { type: "text", text: "结果见 [说明](https://example.test/docs)。\n```ts\nconst secret = true;\n```", phase: "final_answer" }
  ]), "结果见 说明。\nCode block omitted.");
});

test("speech extraction falls back to plain text and omits commentary", () => {
  assert.equal(assistantSpeechText([{ type: "text", text: "只用于进度", phase: "commentary" }], "原始结果"), "");
  assert.equal(assistantSpeechText([], "普通回复"), "普通回复");
});

test("speech splitting respects punctuation and Unicode character boundaries", () => {
  assert.deepEqual(splitSpeechText("Yes. Yes.", 8), ["Yes.", "Yes."]);
  assert.deepEqual(splitSpeechText("第一句。第二句！第三句？", 8), ["第一句。第二句！", "第三句？"]);
  assert.deepEqual(splitSpeechText("😀😀😀😀😀😀😀😀😀", 4), ["😀😀😀😀", "😀😀😀😀", "😀"]);
  assert.throws(() => splitSpeechText("text", 0), /positive integer/);
});
