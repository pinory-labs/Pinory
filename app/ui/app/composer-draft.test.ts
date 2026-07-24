import assert from "node:assert/strict";
import test from "node:test";
import { mergeRejectedComposerDraft } from "./composer-draft.ts";
import type { Attachment } from "./types.ts";

const attachment = (id: string): Attachment => ({ id, name: `${id}.png`, path: `${id}.png`, mimeType: "image/png" });

test("restores a rejected draft without sharing attachment objects", () => {
  const rejected = { text: "first", attachments: [attachment("a")], editTargetId: "entry-1" };
  const restored = mergeRejectedComposerDraft(rejected, { text: "", attachments: [], editTargetId: null });
  assert.deepEqual(restored, rejected);
  assert.notEqual(restored.attachments[0], rejected.attachments[0]);
});

test("preserves text and attachments typed while the request was pending", () => {
  const restored = mergeRejectedComposerDraft(
    { text: "rejected", attachments: [attachment("a")], editTargetId: "entry-1" },
    { text: "new draft", attachments: [attachment("b")], editTargetId: null }
  );
  assert.equal(restored.text, "rejected\n\nnew draft");
  assert.deepEqual(restored.attachments.map((value) => value.id), ["a", "b"]);
  assert.equal(restored.editTargetId, "entry-1");
});
