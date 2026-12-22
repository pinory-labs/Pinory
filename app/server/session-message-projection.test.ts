import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { createMessagePage, firstUserMessageText, normalizeSessionPathMessagePage, normalizeSessionPathMessages, replacePersistedImageDataWithReferences } from "./session-message-projection.ts";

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
  assert.deepEqual(messages[2]?.compaction, { tokensBefore: 1200 });
  assert.equal(messages[2]?.timestamp, timestamp);
  assert.equal(messages[2]?.text, "");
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

test("keeps session metadata's first message when the chat page is truncated", () => {
  const entries = [
    sessionMessage("first-user", null, "user", "the original question"),
    ...Array.from({ length: 31 }, (_, index) => sessionMessage(
      `user-${index}`,
      index === 0 ? "first-user" : `user-${index - 1}`,
      "user",
      `follow-up ${index}`
    ))
  ];
  const messages = normalizeSessionPathMessages(entries as unknown as SessionEntry[], "user-30", []);
  const page = createMessagePage(messages, undefined, 30, 1000);

  assert.equal(page.messages.some((message) => message.text === "the original question"), false);
  assert.equal(firstUserMessageText(messages), "the original question");
});

test("paged projection matches full projection across hidden messages, media, compaction, and branches", () => {
  const timestamp = new Date().toISOString();
  const entries = [
    sessionMessage("user-1", null, "user", "original question"),
    {
      type: "message", id: "assistant-1", parentId: "user-1", timestamp,
      message: { role: "assistant", content: [
        { type: "thinking", thinking: "private reasoning" },
        { type: "toolCall", id: "read-1", name: "read", arguments: { path: "Attachments/scan.png" } }
      ], stopReason: "toolUse" }
    },
    {
      type: "message", id: "tool-1", parentId: "assistant-1", timestamp,
      message: { role: "toolResult", toolCallId: "read-1", content: [
        { type: "text", text: "image result" },
        { type: "image", data: "large-base64-image", mimeType: "image/png" }
      ] }
    },
    {
      type: "message", id: "hidden-image", parentId: "tool-1", timestamp,
      message: { role: "assistant", content: [{ type: "image", data: "image-only" }] }
    },
    {
      type: "message", id: "hidden-abort", parentId: "hidden-image", timestamp,
      message: { role: "assistant", content: "", stopReason: "aborted" }
    },
    { type: "compaction", id: "summary", parentId: "hidden-abort", timestamp, summary: "private model summary", tokensBefore: 1200 },
    sessionMessage("user-2", "summary", "user", "follow-up"),
    {
      type: "custom_message", id: "media-result", parentId: "user-2", timestamp,
      customType: "pinory.media-task", content: "![result](<Attachments/result.png>)", display: true,
      details: { mediaTask: true, taskId: "media-1", kind: "image", status: "succeeded", model: "provider/image", filePath: "Attachments/result.png" }
    },
    sessionMessage("assistant-2", "media-result", "assistant", "follow-up answer"),
    sessionMessage("other-user", "assistant-1", "user", "other branch"),
    sessionMessage("other-answer", "other-user", "assistant", "other branch answer")
  ];
  const contextMessages = entries.flatMap((entry) => {
    if (entry.type !== "message") return [];
    return [{ ...entry.message, id: entry.id, entryId: entry.id, timestamp: entry.timestamp }];
  });
  const sessionEntries = entries as unknown as SessionEntry[];

  for (const [leafId, cursor, limit] of [
    ["assistant-2", undefined, 3],
    ["assistant-2", "seq:3", 3],
    ["other-answer", undefined, 2]
  ] as const) {
    const fullMessages = normalizeSessionPathMessages(sessionEntries, leafId, contextMessages);
    const expected = createMessagePage(fullMessages, cursor, limit, 1000);
    const actual = normalizeSessionPathMessagePage(sessionEntries, leafId, contextMessages, cursor, limit, 1000, true);
    assert.deepEqual(actual.messagePage, expected, `leaf ${leafId} cursor ${cursor ?? "latest"}`);
    assert.deepEqual(actual.entryIds, fullMessages.map((message) => message.entryId ?? message.id));
    assert.equal(actual.firstMessage, "original question");
  }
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
      customType: "pinory.media-task",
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
