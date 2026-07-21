import assert from "node:assert/strict";
import test from "node:test";
import { replacePersistedImageDataWithReferences } from "./session-message-projection.ts";

test("projects persisted read images as paths without returning base64", () => {
  const projected = replacePersistedImageDataWithReferences({
    role: "toolResult",
    toolCallId: "call-1",
    content: [
      { type: "text", text: "Image Size: 1254x1254." },
      { type: "image", data: "very-large-base64", mimeType: "image/png" }
    ]
  }, new Map([["call-1", "Attachments/z4.png"]]));

  assert.equal(JSON.stringify(projected).includes("very-large-base64"), false);
  assert.equal(JSON.stringify(projected).includes("Attachments/z4.png"), true);
});

test("drops unrecoverable persisted base64 from web projection", () => {
  const projected = replacePersistedImageDataWithReferences({
    role: "assistant",
    content: [{ type: "image", source: { type: "base64", data: "payload", media_type: "image/png" } }]
  });

  assert.equal(JSON.stringify(projected).includes("payload"), false);
  assert.equal(JSON.stringify(projected).includes("image data omitted"), true);
});
