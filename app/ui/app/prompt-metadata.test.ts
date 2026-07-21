import assert from "node:assert/strict";
import test from "node:test";
import { stripPromptMetadataBlocks } from "./prompt-metadata.ts";

test("removes hidden recent media metadata from editable prompt text", () => {
  assert.equal(
    stripPromptMetadataBlocks([
      "install this skill globally",
      "",
      "<recent_media>",
      "1. image screenshots/step-1.png",
      "</recent_media>"
    ].join("\n")),
    "install this skill globally"
  );
});

test("preserves visible text around metadata blocks", () => {
  assert.equal(
    stripPromptMetadataBlocks("before\n\n<recent_media>\n1. image a.png\n</recent_media>\n\nafter"),
    "before\n\nafter"
  );
});
