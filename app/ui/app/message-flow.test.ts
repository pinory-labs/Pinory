import assert from "node:assert/strict";
import test from "node:test";
import { activeMediaTasks, appendRuntimeMessageToList, applyMessagePageToList, latestActiveMediaTask, mergeToolResultMediaBlocks, normalizeRuntimeMessageRole, preserveMessageDisplayIds, reconcileRecentHistory, restoreConversationPage, shouldParseMessageTextMedia } from "./message-flow.ts";

test("settling a reply retains loaded earlier pages only on an overlapping history", () => {
  const row = (entryId: string) => ({ ...message(entryId, "user"), entryId });
  const current = [row("old"), row("boundary"), row("recent")];
  const page = { messages: [row("recent"), row("reply")], total: 9, limit: 2, hasMoreBefore: true, nextCursor: "new-tail" };
  const result = reconcileRecentHistory(current, page, { hasMoreBefore: true, nextCursor: "older" });
  assert.deepEqual(result.messages.map(item => item.entryId), ["old", "boundary", "recent", "reply"]);
  assert.equal(result.nextCursor, "older");
  const different = { ...page, messages: [row("different")] };
  assert.equal(reconcileRecentHistory(current, different, { hasMoreBefore: false }), different);
});
import { isSettledMessagePageReady, persistedUserEntryId, unpersistedUserClientMessageIds } from "./conversation-turn.ts";
import type { ChatMessage, ChatMessageBlock } from "./types.ts";

const message = (id: string, role: ChatMessage["role"], extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role,
  text: "",
  ...extra
});

test("late history restores earlier messages and only appends the unseen end of a replay", () => {
  const saved = message("saved", "assistant", { blocks: [{ type: "toolCall", toolCallId: "call", toolName: "read", input: {} }] });
  const replay = [{ ...saved, id: "runtime:1" }, message("runtime:2", "tool", { toolCallId: "call", text: "result" })];
  const history = { messages: [message("earlier", "user"), saved], total: 120, limit: 2, hasMoreBefore: true, nextCursor: "previous" };
  const restored = restoreConversationPage(history, replay);
  assert.deepEqual(restored.messages.map(row => row.id), ["earlier", "saved", "runtime:2"]);
  assert.equal(restored.total, 121);
  assert.equal(restored.nextCursor, "previous");
  assert.equal(restoreConversationPage(restored, replay), restored);
  assert.equal(history.messages.length, 2);
});

test("an immediate stop reconciles the saved user entry without counting empty abort events", () => {
  let live = [message("local-user-1", "user", { text: "stop immediately", clientMessageId: "client-1" })];
  live = appendRuntimeMessageToList(live, message("message-end", "assistant", { stopReason: "aborted" }));
  live = appendRuntimeMessageToList(live, message("agent-end", "assistant", { errorMessage: "Request was aborted." }));
  const page = {
    messages: [message("saved-user", "user", { entryId: "entry-user", text: "stop immediately", clientMessageId: "client-1" })],
    total: 1, limit: 100, hasMoreBefore: false
  };

  assert.equal(isSettledMessagePageReady(page, live.length, unpersistedUserClientMessageIds(live), live), true);
  const reconciled = applyMessagePageToList(live, page, "replace", true);
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].id, "local-user-1");
  assert.equal(persistedUserEntryId(reconciled[0]), "entry-user");
});

test("a completed turn is ready when the live window already includes user and reply", () => {
  const live = [
    message("local-user", "user", { text: "edit this", clientMessageId: "client-edit" }),
    message("local-reply", "assistant", { text: "updated" })
  ];
  const page = {
    messages: [
      message("saved-user", "user", {
        entryId: "entry-user", text: "edit this", clientMessageId: "client-edit"
      }),
      message("saved-reply", "assistant", { entryId: "entry-reply", text: "updated" })
    ],
    total: 2, limit: 100, hasMoreBefore: false
  };

  assert.equal(isSettledMessagePageReady(page, live.length, unpersistedUserClientMessageIds(live), live), true);
  const reconciled = applyMessagePageToList(live, page, "replace", true);
  assert.equal(persistedUserEntryId(reconciled[0]), "entry-user");
  assert.equal(reconciled[0].id, "local-user");
});

test("a replayed PiAgent message matches its REST history copy", () => {
  const timestamp = "2026-11-06T04:00:00.100Z";
  const saved = message("entry-assistant", "assistant", { entryId: "entry-assistant", timestamp,
    seq: 7, provider: "fixture", model: "fixture", text: "completed reply" });
  const replayed = message("stream-assistant", "assistant", { timestamp: "2026-11-06T04:00:00.000Z",
    provider: "fixture", model: "fixture", text: "completed reply" });

  const merged = appendRuntimeMessageToList([saved], replayed);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "entry-assistant");
  assert.equal(merged[0].entryId, "entry-assistant");
  assert.equal(merged[0].seq, 7);
});

test("nearby tool calls keep separate history identities when both have no text", () => {
  const call = (id: string, toolCallId: string, timestamp: string, entryId?: string) => message(id, "assistant", {
    text: "", entryId, timestamp, provider: "fixture", model: "fixture",
    blocks: [{ type: "toolCall", toolCallId, toolName: "app_ui", input: {} }]
  });
  const first = call("first", "call-first", "2026-11-12T01:00:00.000Z", "entry-first");
  const second = call("second", "call-second", "2026-11-12T01:00:00.100Z");
  const separate = appendRuntimeMessageToList([first], second);
  assert.deepEqual(separate, [first, second]);
  const replayed = appendRuntimeMessageToList(separate, { ...second, id: "replayed-second" });
  assert.equal(replayed.length, 2);
  const page = { messages: [first, { ...second, id: "saved-second", entryId: "entry-second" }], total: 2, limit: 100, hasMoreBefore: false };
  const settled = applyMessagePageToList(replayed, page, "replace", true);
  assert.equal(new Set(settled.map(item => item.id)).size, 2);
  const tool = message("result", "tool", { toolCallId: "call-first", timestamp: first.timestamp, text: "ok" });
  assert.equal(appendRuntimeMessageToList([tool], { ...tool, id: "second-result", toolCallId: "call-second" }).length, 2);
});

test("stopping preserves partial replies, thinking, tool calls, media and real errors", () => {
  const replies = [
    message("partial", "assistant", { stopReason: "aborted", text: "Partial reply" }),
    message("thinking", "assistant", { stopReason: "aborted", blocks: [{ type: "thinking", thinking: "Working" }] }),
    message("tool", "assistant", { stopReason: "aborted", blocks: [{ type: "toolCall", toolCallId: "call", toolName: "read", input: {} }] }),
    message("image", "assistant", { stopReason: "aborted", blocks: [{ type: "image", data: "image", mimeType: "image/png" }] }),
    message("error", "assistant", { stopReason: "error", errorMessage: "Connection failed" })
  ];
  assert.deepEqual(replies.reduce(appendRuntimeMessageToList, [] as ChatMessage[]), replies);
});

test("projects media from paired tool results into the assistant flow", () => {
  const call: ChatMessageBlock = { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} };
  const image: ChatMessageBlock = { type: "image", data: "image-data", mimeType: "image/png" };
  const blocks = mergeToolResultMediaBlocks([call], (toolCallId) => (
    toolCallId === "call-1" ? [{ type: "text", text: "Read image file" }, image] : undefined
  ));

  assert.deepEqual(blocks, [call, image]);
});

test("projects generated media paths and removes duplicate media", () => {
  const call: ChatMessageBlock = { type: "toolCall", toolCallId: "call-2", toolName: "image_generate", input: {} };
  const image: ChatMessageBlock = { type: "image", source: { type: "url", url: "Attachments/output.png" } };
  const blocks = mergeToolResultMediaBlocks([call, image], () => [image]);

  assert.deepEqual(blocks, [call, image]);
});

test("does not parse repository markdown images from ordinary tool text", () => {
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "read" }), false);
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "bash" }), false);
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "web_search" }), false);
});

test("keeps markdown media parsing for assistants and media-producing tools", () => {
  assert.equal(shouldParseMessageTextMedia({ role: "assistant" }), true);
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "image_generate" }), true);
  assert.equal(shouldParseMessageTextMedia({ role: "tool", toolName: "video_generate" }), true);
});

test("projects visible media task events as assistant messages in the live flow", () => {
  assert.equal(normalizeRuntimeMessageRole("custom", "pinory.media-task", true), "assistant");
  assert.equal(normalizeRuntimeMessageRole("custom", "pinory.media-task", false), null);
  assert.equal(normalizeRuntimeMessageRole("custom", "unrelated", true), null);
});

test("excludes Pi system messages from the live chat flow", () => {
  assert.equal(normalizeRuntimeMessageRole("system"), null);
  assert.equal(normalizeRuntimeMessageRole("user"), "user");
  assert.equal(normalizeRuntimeMessageRole("assistant"), "assistant");
  assert.equal(normalizeRuntimeMessageRole("toolResult"), "tool");
});

test("hides internal history rows while preserving summaries, cursors and live ids", () => {
  const page = {
    messages: [
      message("internal", "system"),
      message("compaction-summary", "system", { seq: 2 }),
      message("persisted-user", "user", { entryId: "entry-user", seq: 3, clientMessageId: "client-1", text: "hello" })
    ],
    total: 6,
    limit: 3,
    hasMoreBefore: true,
    nextCursor: "entry-before"
  };
  const current = [message("live-user", "user", { clientMessageId: "client-1", text: "hello" })];
  const replaced = applyMessagePageToList(current, page, "replace", true);
  assert.deepEqual(replaced.map((item) => item.id), ["compaction-summary", "live-user"]);
  assert.deepEqual(replaced.map((item) => item.seq), [2, 3]);
  assert.equal(page.nextCursor, "entry-before");
  assert.equal(page.total, 6);

  const prepended = applyMessagePageToList(replaced, page, "prepend");
  assert.deepEqual(prepended.map((item) => item.id), ["compaction-summary", "live-user"]);
});

test("keeps a detached media task visible until its terminal event arrives", () => {
  const running = message("running", "tool", {
    mediaTask: { taskId: "media-1", kind: "image", status: "running", phase: "waiting_upstream" }
  });
  const completed = message("completed", "assistant", {
    mediaTask: { taskId: "media-1", kind: "image", status: "succeeded", phase: "completed" }
  });

  assert.equal(latestActiveMediaTask([running])?.taskId, "media-1");
  assert.equal(latestActiveMediaTask([running, completed]), null);
});

test("tracks multiple detached media tasks independently", () => {
  const image = message("image-running", "tool", {
    mediaTask: { taskId: "media-image", kind: "image", status: "running", phase: "waiting_upstream" }
  });
  const video = message("video-running", "tool", {
    mediaTask: { taskId: "media-video", kind: "video", status: "running", phase: "waiting_upstream" }
  });
  const imageCompleted = message("image-completed", "assistant", {
    mediaTask: { taskId: "media-image", kind: "image", status: "succeeded", phase: "completed" }
  });

  assert.deepEqual(activeMediaTasks([image, video, imageCompleted]).map((task) => task.taskId), ["media-video"]);
});

test("keeps live DOM ids when a generated image turn is replaced by persisted messages", () => {
  const callId = "image-call-1";
  const current = [
    message("live-user", "user", { clientMessageId: "client-user-1", text: "生成图片" }),
    message("live-call", "assistant", {
      blocks: [{ type: "toolCall", toolCallId: callId, toolName: "image_generate", input: {} }]
    }),
    message("live-result", "tool", { toolCallId: callId, toolName: "image_generate", text: "已生成图片" }),
    message("live-final", "assistant", { provider: "newapi", model: "gpt-5.6", text: "图片已生成。" })
  ];
  const persisted = [
    message("entry-user", "user", { entryId: "entry-user", clientMessageId: "client-user-1", text: "生成图片" }),
    message("entry-call", "assistant", {
      entryId: "entry-call",
      blocks: [{ type: "toolCall", toolCallId: callId, toolName: "image_generate", input: {} }]
    }),
    message("entry-result", "tool", { entryId: "entry-result", toolCallId: callId, toolName: "image_generate", text: "已生成图片" }),
    message("entry-final", "assistant", { entryId: "entry-final", provider: "newapi", model: "gpt-5.6", text: "图片已生成。" })
  ];

  const reconciled = preserveMessageDisplayIds(current, persisted);
  assert.deepEqual(reconciled.map((item) => item.id), ["live-user", "live-call", "live-result", "live-final"]);
  assert.deepEqual(reconciled.map((item) => item.entryId), ["entry-user", "entry-call", "entry-result", "entry-final"]);
});
