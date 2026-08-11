import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deleteProjectData, normalizeRpcMessages, readSessionFileInfo } from "./project-store.ts";

test("preserves client message ids when projecting persisted messages", () => {
  const messages = normalizeRpcMessages({
    messages: [{
      role: "user",
      content: [{ type: "text", text: "adjust this part" }],
      timestamp: Date.now(),
      clientTurnId: "turn-1",
      clientMessageId: "message-1"
    }]
  });

  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.clientTurnId, "turn-1");
  assert.equal(messages[0]?.clientMessageId, "message-1");
});

test("preserves only the safe Responses text phase for UI grouping", () => {
  const messages = normalizeRpcMessages({
    messages: [{
      role: "assistant",
      content: [
        { type: "text", text: "working", textSignature: JSON.stringify({ id: "opaque-1", phase: "commentary" }) },
        { type: "text", text: "done", textSignature: JSON.stringify({ id: "opaque-2", phase: "final_answer" }) }
      ]
    }]
  });

  assert.deepEqual(messages[0]?.blocks, [
    { type: "text", text: "working", phase: "commentary" },
    { type: "text", text: "done", phase: "final_answer" }
  ]);
  assert.doesNotMatch(JSON.stringify(messages[0]), /opaque-1|opaque-2/);
});

test("complete project deletion removes the project directory itself", () => {
  const testRoot = mkdtempSync(join(tmpdir(), "piagentui-project-delete-"));
  const projectDir = join(testRoot, "project");
  mkdirSync(join(projectDir, "nested"), { recursive: true });
  writeFileSync(join(projectDir, "nested", "data.txt"), "data");

  try {
    deleteProjectData(projectDir);
    assert.equal(existsSync(projectDir), false);
  } finally {
    rmSync(testRoot, { recursive: true, force: true });
  }
});

test("reads the latest session name when large messages exclude it from prefix and tail samples", () => {
  const testRoot = mkdtempSync(join(tmpdir(), "piagentui-session-title-"));
  const sessionPath = join(testRoot, "session.jsonl");
  const records = [
    { type: "session", id: "session-1", cwd: testRoot },
    { type: "session_info", name: "old name" },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "中".repeat(100 * 1024) }] } },
    { type: "session_info", name: "renamed session" },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "b".repeat(96 * 1024) }] } }
  ];
  writeFileSync(sessionPath, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`, "utf8");

  try {
    assert.equal(readSessionFileInfo(sessionPath).name, "renamed session");
  } finally {
    rmSync(testRoot, { recursive: true, force: true });
  }
});
