import assert from "node:assert/strict";
import test from "node:test";
import { extractMessage } from "../../core/session-message-projection.ts";
import { createDisplayBlocks, extractRecentMediaReferencesFromText, formatAttachmentsForPrompt, messageDisplayBlocks, normalizeEventMessage, promptImageReferencePaths } from "./workspace-message-format.ts";

const internalImage = { type: "text", text: `![图片](<.pi/media-cache/${"a".repeat(24)}.jpg>)` };
const messageText = "请查看\n<file name=\"Attachments/参考图 &amp; 2.jpg\">参考图路径</file>\n<file name=\"Attachments/清单.txt\">@secret.png</file>";

test("shows uploaded images consistently before send, after confirmation and in saved history", () => {
  const expected = [
    { type: "text", text: "请查看" },
    { type: "attachment", name: "参考图 & 2.jpg", path: "Attachments/参考图 & 2.jpg" },
    { type: "attachment", name: "清单.txt", path: "Attachments/清单.txt" },
    { type: "image", source: { type: "url", url: "Attachments/参考图 & 2.jpg" } }
  ];
  assert.deepEqual(createDisplayBlocks(messageText), expected);
  for (const content of [[{ type: "text", text: messageText }], [{ type: "text", text: messageText }, internalImage]]) {
    const input = { role: "user", content };
    const live = normalizeEventMessage(input, "live");
    const history = extractMessage(input);
    assert.ok(live && history);
    assert.deepEqual(messageDisplayBlocks(live), expected);
    assert.deepEqual(messageDisplayBlocks(history), expected);
  }
  assert.deepEqual(promptImageReferencePaths(messageText), ["Attachments/参考图 & 2.jpg"]);
});

test("all explicit project image sources are previewed regardless of their parent directory", () => {
  const text = `${messageText}\n@Assets/图一.png\n<file name="Attachments/图二.png">参考图路径</file>`;
  const input = { role: "user", content: [{ type: "text", text }] };
  const message = normalizeEventMessage(input, "mixed");
  assert.ok(message);
  assert.deepEqual(messageDisplayBlocks(message).flatMap(block => block.type === "image" ? [block.source?.url] : []),
    ["Attachments/参考图 & 2.jpg", "Assets/图一.png", "Attachments/图二.png"]);
});

test("new browser formats do not change prompt image selection", () => {
  const names = ["Attachments/diagram.svg", "Attachments/favicon.ico", "Attachments/picture.avif"];
  const references = names.map(name => `<file name="${name}">Image</file>`).join("\n");
  assert.deepEqual(promptImageReferencePaths(references), [names[2]]);
  assert.deepEqual(createDisplayBlocks(references)?.flatMap(block => block.type === "image" ? [block.source?.url] : []), names);
  const recentText = [...names, "Attachments/previous.jpeg"].map(name => `\`${name}\``).join("\n");
  assert.deepEqual(extractRecentMediaReferencesFromText(recentText).map(ref => ref.path), ["Attachments/previous.jpeg"]);
});

test("private project paths never substitute for a user image, but ordinary and remote Markdown images still render", () => {
  for (const text of ["请查看", '<file name=".pi/tmp/压缩图.jpg">参考图路径</file>', "![图片](<./.pi/private/image.png>)"]) {
    const message = normalizeEventMessage({ role: "user", content: [{ type: "text", text }, internalImage,
      { type: "text", text: "![外部](https://example.invalid/.pi/photo.jpg)\n![项目](<照片/原件.png>)" }] }, "preview");
    assert.ok(message);
    assert.deepEqual(messageDisplayBlocks(message).flatMap(block => block.type === "image" ? [block.source?.url] : []),
      ["https://example.invalid/.pi/photo.jpg", "照片/原件.png"]);
  }
});

test("large text attachments keep their project references without inlining partial files", () => {
  const make = (name: string, textContent: string, textTruncated = false) => ({
    id: name, name, path: `Attachments/${name}`, mimeType: "text/csv", textContent, textTruncated,
  });
  const prompt = formatAttachmentsForPrompt([
    make("small.csv", "existing values\r\n" + "1".repeat(15_000)),
    make("other.csv", "excess values\n" + "2".repeat(15_000)),
    make("large.csv", "partial values", true),
  ]);
  assert.match(prompt, /existing values\n/);
  assert.match(prompt, /Attachments\/other\.csv.*内容未内联/);
  assert.match(prompt, /Attachments\/large\.csv.*内容未内联/);
  assert.doesNotMatch(prompt, /excess values|partial values/);
});
