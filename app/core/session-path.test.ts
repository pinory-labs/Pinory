import assert from "node:assert/strict";
import test from "node:test";
import { resolveSessionEntryPath } from "./session-path.ts";

test("keeps a complete session path unchanged", () => {
  const entries = [
    { id: "user", parentId: null },
    { id: "assistant", parentId: "user" }
  ];

  assert.deepEqual(resolveSessionEntryPath(entries, "assistant"), {
    path: entries,
    continuationLeafId: "assistant",
    recovered: false
  });
});

test("recovers visible history and a safe continuation leaf from an orphaned write", () => {
  const entries = [
    { id: "user-1", parentId: null },
    { id: "assistant-1", parentId: "user-1" },
    { id: "user-2", parentId: "assistant-1" },
    { id: "error", parentId: "missing-user" },
    { id: "title", parentId: "error" }
  ];

  assert.deepEqual(resolveSessionEntryPath(entries, "title"), {
    path: entries,
    continuationLeafId: "user-2",
    recovered: true,
    missingParentId: "missing-user"
  });
});
