import assert from "node:assert/strict";
import test from "node:test";
import { mergeToolResultMediaBlocks, shouldParseMessageTextMedia } from "./message-flow.ts";
import type { ChatMessageBlock } from "./types.ts";

test("projects media from paired tool results into the assistant flow", () => {
  const call: ChatMessageBlock = { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} };
  const image: ChatMessageBlock = { type: "image", data: "image-data", mimeType: "image/png" };
  const blocks = mergeToolResultMediaBlocks([call], (toolCallId) => (
    toolCallId === "call-1" ? [{ type: "text", text: "Read image file" }, image] : undefined
  ));

  assert.deepEqual(blocks, [call, image]);
});

test("projects generated media paths and removes duplicate media", () => {
  const call: ChatMessageBlock = { type: "toolCall", toolCallId: "call-2", toolName: "image_generate", input: {} };
  const image: ChatMessageBlock = { type: "image", source: { type: "url", url: "Attachments/output.png" } };
  const blocks = mergeToolResultMediaBlocks([call, image], () => [image]);

  assert.deepEqual(blocks, [call, image]);
});

test("does not parse repository markdown images from ordinary tool text", () => {
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "read" }), false);
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "bash" }), false);
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "web_search" }), false);
});

test("keeps markdown media parsing for assistants and media-producing tools", () => {
  assert.equal(shouldParseMessageTextMedia({ role: "assistant" }), true);
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "image_generate" }), true);
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "video_generate" }), true);
});
