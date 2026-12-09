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

test("code examples and paths in prose do not request any media", () => {
  for (const text of ["查看 `F:/PiAgentUI/userdata/default/z4.png`", "copy `en/zh-CN-desktop(-phone).webp`",
    "try `![image](example.png)`", "``![image](example.png)``", "`./demo/clip.mp4`", "[Download](example.png)", "\\![example](example.png)"]) {
    assert.deepEqual(splitMarkdownMediaBlocks(text), [{ type: "text", text }]);
  }
  const mixed = splitMarkdownMediaBlocks("`![example](example.png)`\n![Screenshot](<reports/my screenshot.png>)");
  assert.deepEqual(mixed, [{ type: "text", text: "`![example](example.png)`" },
    { type: "image", source: { type: "url", url: "reports/my screenshot.png" } }]);
});
