import assert from "node:assert/strict";
import test from "node:test";
import { splitMarkdownMediaBlocks } from "./markdown-media.ts";

test("keeps bracketed filename comparisons as text", () => {
  assert.deepEqual(splitMarkdownMediaBlocks("[0.png → z0.png]"), [
    { type: "text", text: "[0.png → z0.png]" }
  ]);
});

test("does not preview ambiguous bare filenames", () => {
  assert.deepEqual(splitMarkdownMediaBlocks("输出文件是 `z0.png`。"), [
    { type: "text", text: "输出文件是 `z0.png`。" }
  ]);
});

test("renders explicit Markdown media destinations", () => {
  assert.deepEqual(splitMarkdownMediaBlocks("![生成图片](Attachments/z0.png)"), [
    { type: "image", source: { type: "url", url: "Attachments/z0.png" } }
  ]);
});

test("previews an explicit absolute project path written as code", () => {
  assert.deepEqual(splitMarkdownMediaBlocks("查看 `F:/PiAgentUI/userdata/default/z4.png`"), [
    { type: "text", text: "查看 `F:/PiAgentUI/userdata/default/z4.png`" },
    { type: "image", source: { type: "url", url: "F:/PiAgentUI/userdata/default/z4.png" } }
  ]);
});
