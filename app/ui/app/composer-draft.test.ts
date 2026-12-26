import assert from "node:assert/strict";
import test from "node:test";
import { mergeRejectedComposerDraft } from "./composer-draft.ts";
import type { Attachment } from "./types.ts";

const attachment = (id: string): Attachment => ({ id, name: `${id}.png`, path: `${id}.png`, mimeType: "image/png" });

test("restores a rejected draft without sharing attachment objects", () => {
  const rejected = { text: "first", attachments: [attachment("a")], editTargetId: "entry-1", capabilities: [] };
  const restored = mergeRejectedComposerDraft(rejected, { text: "", attachments: [], capabilities: [] });
  assert.deepEqual(restored, rejected);
  assert.notEqual(restored.attachments[0], rejected.attachments[0]);
});

test("preserves text and attachments typed while the request was pending", () => {
  const restored = mergeRejectedComposerDraft(
    { text: "rejected", attachments: [attachment("a")], editTargetId: "entry-1", capabilities: [] },
    { text: "new draft", attachments: [attachment("b")], capabilities: [] }
  );
  assert.equal(restored.text, "rejected\n\nnew draft");
  assert.deepEqual(restored.attachments.map((value) => value.id), ["a", "b"]);
  assert.equal(restored.editTargetId, "entry-1");
});

test("an edit at the root is distinct from an ordinary draft", () => {
  const draft = { text: "edit", attachments: [], capabilities: [] };
  assert.equal(mergeRejectedComposerDraft({ ...draft, editTargetId: null }, draft).editTargetId, null);
  assert.equal(mergeRejectedComposerDraft({ ...draft, editTargetId: "entry-1" }, { ...draft, editTargetId: null }).editTargetId, null);
});

test("merges submitted and newly selected capabilities when send preparation is rejected", () => {
  const capability = {
    id: "skill:sample",
    kind: "skill" as const,
    label: "Sample",
    description: "Sample Skill",
    skillName: "sample",
    manualOnly: true,
    toolSets: ["sample:default"],
    availability: "plugin-disabled" as const
  };
  const nextCapability = { ...capability, id: "skill:next", label: "Next", skillName: "next" };
  const restored = mergeRejectedComposerDraft(
    { text: "run", attachments: [], capabilities: [capability] },
    { text: "", attachments: [], capabilities: [nextCapability] }
  );
  assert.deepEqual(restored.capabilities, [capability, nextCapability]);
});
