import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CURRENT_SESSION_VERSION, SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { exportSessionJsonl, importSessionJsonl, validateSessionJsonl } from "./session-transfer.ts";

test("session JSONL round-trip preserves conversation context", () => {
  const root = mkdtempSync(join(process.cwd(), ".tmp-session-transfer-"));
  try {
    const manager = SessionManager.create(root, root);
    manager.appendMessage({ role: "user", content: "Keep decision", timestamp: 1 });
    manager.appendMessage(fauxAssistantMessage("Decision accepted"));
    const original = JSON.stringify(manager.buildSessionContext().messages);
    const output = join(root, "export.jsonl");
    exportSessionJsonl(manager, output);
    const text = readFileSync(output, "utf8");
    validateSessionJsonl(text);
    const imported = importSessionJsonl(text, root, join(root, "imports"));
    assert.notEqual(imported.sessionId, manager.getSessionId());
    const reopened = SessionManager.open(imported.sessionFile);
    assert.equal(JSON.stringify(reopened.buildSessionContext().messages), original);
    assert.equal(reopened.getHeader()?.parentSession, undefined);
    assert.throws(() => validateSessionJsonl(text + text));
    assert.throws(() => validateSessionJsonl("{}\n{}"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("session import rejects invalid assistant messages and incomplete tool results", () => {
  const header = JSON.stringify({ type: "session", version: CURRENT_SESSION_VERSION, id: "fixture" });
  const invalidSession = (message: object) => `${header}\n${JSON.stringify({ type: "message", id: "entry", parentId: null, message })}\n`;
  assert.throws(() => validateSessionJsonl(invalidSession({ role: "assistant", content: "not an array", timestamp: 1 })));
  assert.throws(() => validateSessionJsonl(invalidSession({ role: "toolResult", content: [], timestamp: 1, isError: false })));
});
