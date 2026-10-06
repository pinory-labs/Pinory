import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { normalizeSessionPathMessages, replacePersistedImageDataWithReferences } from "./session-message-projection.ts";

test("hides persisted Pi system updates while preserving branch order and compaction markers", () => {
  const timestamp = new Date().toISOString();
  const entries = [
    { type: "message", id: "setup", parentId: null, timestamp,
      message: { role: "system", content: "", sections: { preamble: "internal prompt" }, toolsAdded: [{ name: "read" }] } },
    sessionMessage("user", "setup", "user", "question"),
    { type: "message", id: "update", parentId: "user", timestamp,
      message: { role: "system", content: "", sections: { preamble: "updated prompt" }, toolsRemoved: [{ name: "read" }] } },
    sessionMessage("answer", "update", "assistant", "answer"),
    { type: "compaction", id: "summary", parentId: "answer", timestamp,
      summary: "model-only summary", firstKeptEntryId: "user", tokensBefore: 1200 },
    sessionMessage("next-user", "summary", "user", "next question")
  ];
  const snapshot = JSON.stringify(entries);
  const messages = normalizeSessionPathMessages(entries as unknown as SessionEntry[], "next-user", []);

  assert.deepEqual(messages.map(message => message.id), ["user", "answer", "compaction-summary", "next-user"]);
  assert.deepEqual(messages.map(message => message.role), ["user", "assistant", "system", "user"]);
  assert.deepEqual(messages.map(message => message.seq), [1, 2, 3, 4]);
  assert.match(messages[2]?.text ?? "", /Context summary/);
  assert.equal(JSON.stringify(entries), snapshot);
});

test("projects persisted read images as paths without returning base64", () => {
  const projected = replacePersistedImageDataWithReferences({
    role: "toolResult",
    toolCallId: "call-1",
    content: [
      { type: "text", text: "Image Size: 1254x1254." },
      { type: "image", data: "very-large-base64", mimeType: "image/png" }
    ]
  }, new Map([["call-1", "Attachments/z4.png"]]));

  assert.equal(JSON.stringify(projected).includes("very-large-base64"), false);
  assert.equal(JSON.stringify(projected).includes("Attachments/z4.png"), true);
});

test("drops unrecoverable persisted base64 from web projection", () => {
  const projected = replacePersistedImageDataWithReferences({
    role: "assistant",
    content: [{ type: "image", source: { type: "base64", data: "payload", media_type: "image/png" } }]
  });

  assert.equal(JSON.stringify(projected).includes("payload"), false);
  assert.equal(JSON.stringify(projected).includes("image data omitted"), true);
});

test("keeps prior messages visible when a failed write leaves an orphaned error", () => {
  const entries = [
    sessionMessage("user", null, "user", "original question"),
    sessionMessage("answer", "user", "assistant", "original answer"),
    sessionMessage("error", "missing-user", "assistant", "", "ENOSPC"),
    { type: "session_info", id: "title", parentId: "error", timestamp: new Date().toISOString(), name: "session" }
  ];

  const messages = normalizeSessionPathMessages(entries as unknown as SessionEntry[], "title", []);

  assert.deepEqual(messages.map((message) => message.role), ["user", "assistant", "assistant"]);
  assert.equal(messages[0]?.text, "original question");
  assert.equal(messages[1]?.text, "original answer");
  assert.equal(messages[2]?.errorMessage, "ENOSPC");
});

test("projects exact entry timestamps for refresh-safe turn duration", () => {
  const startedAt = "2026-08-11T00:00:00.000Z";
  const finishedAt = "2026-08-11T01:16:17.900Z";
  const entries = [
    { ...sessionMessage("user", null, "user", "question"), timestamp: startedAt },
    { ...sessionMessage("answer", "user", "assistant", "answer"), timestamp: finishedAt }
  ];

  const messages = normalizeSessionPathMessages(entries as unknown as SessionEntry[], "answer", []);
  assert.equal(messages[0]?.timestamp, startedAt);
  assert.equal(messages[1]?.timestamp, finishedAt);
});

test("projects media task completion entries without adding base64 to the session flow", () => {
  const timestamp = new Date().toISOString();
  const entries = [
    sessionMessage("user", null, "user", "generate an image"),
    {
      type: "custom_message",
      id: "media-result",
      parentId: "user",
      timestamp,
      customType: "piagentui.media-task",
      content: "图片生成任务已完成：\n\n![生成图片](<Attachments/result.png>)",
      display: true,
      details: {
        mediaTask: true,
        taskId: "media-1",
        kind: "image",
        status: "succeeded",
        model: "provider/image",
        filePath: "F:/project/Attachments/result.png",
        projectPath: "Attachments/result.png",
        mimeType: "image/png"
      }
    }
  ];

  const messages = normalizeSessionPathMessages(entries as unknown as SessionEntry[], "media-result", []);

  assert.deepEqual(messages.map((message) => message.role), ["user", "assistant"]);
  assert.match(messages[1]?.text ?? "", /Attachments\/result\.png/);
  assert.equal(messages[1]?.toolName, "image_generate");
  assert.equal(messages[1]?.model, "provider/image");
  assert.deepEqual(messages[1]?.mediaTask, {
    taskId: "media-1",
    kind: "image",
    status: "succeeded",
    phase: "",
    model: "provider/image"
  });
  assert.equal(JSON.stringify(messages).includes("base64"), false);
});

test("projects a running media task from tool details for refresh-safe UI state", () => {
  const entries = [
    sessionMessage("user", null, "user", "generate an image"),
    {
      type: "message",
      id: "tool-result",
      parentId: "user",
      timestamp: new Date().toISOString(),
      message: {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "image_generate",
        content: [{ type: "text", text: "后台任务已接管" }],
        details: {
          mediaTask: true,
          taskId: "media-running",
          kind: "image",
          status: "running",
          phase: "waiting_upstream",
          model: "provider/image",
          startedAt: "2026-08-05T00:00:00.000Z"
        }
      }
    }
  ];

  const messages = normalizeSessionPathMessages(entries as unknown as SessionEntry[], "tool-result", []);

  assert.deepEqual(messages[1]?.mediaTask, {
    taskId: "media-running",
    kind: "image",
    status: "running",
    phase: "waiting_upstream",
    model: "provider/image",
    startedAt: "2026-08-05T00:00:00.000Z"
  });
});

function sessionMessage(id: string, parentId: string | null, role: "user" | "assistant", text: string, errorMessage?: string) {
  return {
    type: "message",
    id,
    parentId,
    timestamp: new Date().toISOString(),
    message: {
      role,
      content: [{ type: "text", text }],
      ...(errorMessage ? { stopReason: "error", errorMessage } : {})
    }
  };
}
