import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deleteProjectData, normalizeRpcMessages, readSessionFileInfo } from "./project-store.ts";
import type { JsonValue } from "./types.ts";
import { appHomeDir } from "./paths.ts";

test("keeps Pi prompt and tool updates in raw context but out of chat projection", () => {
  const raw: JsonValue = {
    messages: [
      { role: "system", content: "", sections: { preamble: "internal instructions" }, toolsAdded: [{ name: "read" }] },
      { role: "user", content: "question" },
      { role: "system", content: "", sections: { preamble: null }, toolsRemoved: [{ name: "read" }] },
      { role: "system", content: "additional model instructions" },
      { role: "assistant", content: [{ type: "text", text: "answer" }] }
    ]
  };
  const snapshot = JSON.stringify(raw);
  const projected = normalizeRpcMessages(raw);

  assert.deepEqual(projected.map(message => message.role), ["user", "assistant"]);
  assert.deepEqual(projected.map(message => message.text), ["question", "answer"]);
  assert.equal(JSON.stringify(raw), snapshot);
});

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
  mkdirSync(appHomeDir, { recursive: true });
  const testRoot = mkdtempSync(join(appHomeDir, "pinory-project-delete-"));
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
  const testRoot = mkdtempSync(join(tmpdir(), "pinory-session-title-"));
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
