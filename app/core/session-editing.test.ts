import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CURRENT_SESSION_VERSION, SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { setMessageBookmark } from "./session-editing.ts";
import { exportSessionJsonl, importSessionJsonl, validateSessionJsonl } from "./session-transfer.ts";
import { projectSessionTreeForTransport } from "./history-images.ts";

test("bookmarks survive linear compression without changing context; JSONL reopens in a new project", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-session-edit-"));
  try {
    const manager = SessionManager.create(root, root);
    const user = manager.appendMessage({ role: "user", content: "Keep decision", timestamp: 1 });
    manager.appendMessage(fauxAssistantMessage("Decision accepted"));
    const original = JSON.stringify(manager.buildSessionContext().messages);
    setMessageBookmark(manager, user, "Accepted contract");
    assert.equal(JSON.stringify(manager.buildSessionContext().messages), original);
    const tree = projectSessionTreeForTransport(manager.getTree()) as { entry: { id: string }; label?: string }[];
    assert.equal(tree[0]?.entry.id, user); assert.equal(tree[0]?.label, "Accepted contract");
    const output = join(root, "export.jsonl");
    exportSessionJsonl(manager, output);
    const text = readFileSync(output, "utf8");
    validateSessionJsonl(text);
    const imported = importSessionJsonl(text, root, join(root, "imports"));
    assert.notEqual(imported.sessionId, manager.getSessionId());
    const reopened = SessionManager.open(imported.sessionFile);
    assert.equal(JSON.stringify(reopened.buildSessionContext().messages), original);
    assert.equal(reopened.getLabel(user), "Accepted contract");
    assert.equal(reopened.getHeader()?.parentSession, undefined);
    setMessageBookmark(manager, user, ""); assert.equal(manager.getLabel(user), undefined);
    assert.throws(() => validateSessionJsonl(text + text), /无效/);
    assert.throws(() => validateSessionJsonl("{}\n{}"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("session import rejects assistant strings and incomplete tool results", () => {
  const header = JSON.stringify({ type: "session", version: CURRENT_SESSION_VERSION, id: "fixture" });
  const invalidSession = (message: object) => `${header}\n${JSON.stringify({ type: "message", id: "entry", parentId: null, message })}\n`;
  assert.throws(() => validateSessionJsonl(invalidSession({ role: "assistant", content: "not an array", timestamp: 1 })), /会话消息格式无效/);
  assert.throws(() => validateSessionJsonl(invalidSession({ role: "toolResult", content: [], timestamp: 1, isError: false })), /会话消息格式无效/);
});
