import assert from "node:assert/strict";
import test from "node:test";

test("built-in tasks extension imports against the current Pi runtime", async () => {
  const taskDraftUrl = new URL("../../resources/apps/pinory-tasks/runtime/lib/task-draft.ts", import.meta.url).href;
  const taskDraft = await import(taskDraftUrl);
  assert.equal(typeof taskDraft.createTaskDraft, "function");
});
