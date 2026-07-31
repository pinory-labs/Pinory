import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readLatestTurnReview, readLatestTurnReviewDiff } from "./turn-review.ts";

function entry(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "message", message });
}

test("reviews successful edit and write tools from only the latest user turn", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-turn-review-"));
  const sessionFile = join(root, "session.jsonl");
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    const outside = join(tmpdir(), "outside-review.txt");
    writeFileSync(sessionFile, [
      entry({ role: "user", content: [{ type: "text", text: "old turn" }] }),
      entry({ role: "assistant", content: [{ type: "toolCall", id: "old", name: "write", arguments: { path: "old.txt", content: "old" } }] }),
      entry({ role: "toolResult", toolCallId: "old", toolName: "write", isError: false, content: [{ type: "text", text: "ok" }] }),
      entry({ role: "user", content: [{ type: "text", text: "latest turn" }] }),
      entry({ role: "assistant", content: [
        { type: "toolCall", id: "edit-1", name: "edit", arguments: { path: "src/app.ts", edits: [{ oldText: "before", newText: "after" }] } },
        { type: "toolCall", id: "write-1", name: "write", arguments: { path: "notes.txt", content: "one\ntwo\n" } },
        { type: "toolCall", id: "failed", name: "write", arguments: { path: "failed.txt", content: "no" } },
        { type: "toolCall", id: "outside", name: "write", arguments: { path: outside, content: "no" } }
      ] }),
      entry({
        role: "toolResult",
        toolCallId: "edit-1",
        toolName: "edit",
        isError: false,
        details: { patch: "--- src/app.ts\n+++ src/app.ts\n@@ -1 +1 @@\n-before\n+after\n" }
      }),
      entry({ role: "toolResult", toolCallId: "write-1", toolName: "write", isError: false }),
      entry({ role: "toolResult", toolCallId: "failed", toolName: "write", isError: true }),
      entry({ role: "toolResult", toolCallId: "outside", toolName: "write", isError: false }),
      entry({ role: "assistant", content: [{ type: "text", text: "done" }] })
    ].join("\n") + "\n", "utf8");

    const summary = readLatestTurnReview(root, "session-1", sessionFile);
    assert.deepEqual(summary.files.map((file) => [file.path, file.operation]), [
      ["src/app.ts", "edited"],
      ["notes.txt", "written"]
    ]);
    assert.equal(summary.additions, 3);
    assert.equal(summary.deletions, 1);
    assert.equal(summary.truncated, false);

    const editDiff = readLatestTurnReviewDiff(root, "session-1", sessionFile, "src/app.ts");
    assert.match(editDiff.content, /-before/);
    assert.match(editDiff.content, /\+after/);
    const writeDiff = readLatestTurnReviewDiff(root, "session-1", sessionFile, "notes.txt");
    assert.match(writeDiff.content, /不伪造写入前版本/);
    assert.match(writeDiff.content, /\+one\n\+two/);
    assert.throws(() => readLatestTurnReviewDiff(root, "session-1", sessionFile, "../outside.txt"), /边界/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("invalidates the turn review cache when the session grows", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-turn-review-cache-"));
  const sessionFile = join(root, "session.jsonl");
  try {
    writeFileSync(sessionFile, [
      entry({ role: "user", content: "first" }),
      entry({ role: "assistant", content: [{ type: "text", text: "none" }] })
    ].join("\n") + "\n", "utf8");
    assert.equal(readLatestTurnReview(root, "session-2", sessionFile).files.length, 0);

    writeFileSync(sessionFile, [
      entry({ role: "user", content: "second" }),
      entry({ role: "assistant", content: [{ type: "toolCall", id: "write", name: "write", arguments: { path: "new.txt", content: "new" } }] }),
      entry({ role: "toolResult", toolCallId: "write", toolName: "write", isError: false })
    ].join("\n") + "\n", { encoding: "utf8", flag: "a" });
    assert.deepEqual(readLatestTurnReview(root, "session-2", sessionFile).files.map((file) => file.path), ["new.txt"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
