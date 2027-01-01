import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAssistantRenderProjection,
  assistantSnapshotIdentity,
  assistantTimelineBlocks,
  projectLiveAssistant,
  reconcileConversationTurnKeys,
  buildConversationTurnProjection,
  formatTurnDuration,
  hasPersistedUserClientMessageIds,
  isSettledMessagePageReady,
  persistedUserEntryId,
  unpersistedUserClientMessageIds
} from "./conversation-turn.ts";
import { applyMessagePageToList } from "./message-flow.ts";
import { assistantFinalReplyBlocks, buildAssistantTurnProcessLayout, groupAssistantDisplayBlocks } from "./tool-activity.ts";
import type { ChatMessage } from "./types.ts";

const message = (id: string, role: ChatMessage["role"], extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role,
  text: "",
  ...extra
});

const compaction = (id: string, tokensBefore = 1000) => message(`compaction-${id}`, "system", {
  entryId: id, compaction: { tokensBefore }
});

test("identifies persisted user messages independently of streaming state", () => {
  assert.equal(persistedUserEntryId(message("u1", "user", { entryId: "entry-user-1" })), "entry-user-1");
  assert.equal(persistedUserEntryId(message("pending-1", "user", { entryId: "pending-1" })), null);
  assert.equal(persistedUserEntryId(message("local-user-1", "user")), null);
  assert.equal(persistedUserEntryId(message("a1", "assistant", { entryId: "entry-assistant-1" })), null);
});

test("waits for local user messages to reconcile with persisted entries", () => {
  const localMessages = [
    message("local-user-1", "user", { clientMessageId: "client-user-1", text: "hello" }),
    message("assistant-1", "assistant", { entryId: "entry-assistant-1", text: "hi" })
  ];
  const expectedClientMessageIds = unpersistedUserClientMessageIds(localMessages);

  assert.deepEqual(expectedClientMessageIds, ["client-user-1"]);
  assert.equal(hasPersistedUserClientMessageIds(localMessages, expectedClientMessageIds), false);
  assert.equal(hasPersistedUserClientMessageIds([
    message("local-user-1", "user", {
      entryId: "entry-user-1",
      clientMessageId: "client-user-1",
      text: "hello"
    }),
    localMessages[1]
  ], expectedClientMessageIds), true);
});

test("accepts a settled paginated page only after the current user turn is persisted", () => {
  const incompletePage = {
    messages: [message("assistant-old", "assistant", { entryId: "entry-assistant-old" })],
    total: 120,
    limit: 100,
    hasMoreBefore: true
  };
  const completePage = {
    ...incompletePage,
    messages: [
      message("user-current", "user", { entryId: "entry-user-current", clientMessageId: "client-current" }),
      ...incompletePage.messages
    ],
    total: 121
  };

  assert.equal(isSettledMessagePageReady(incompletePage, 121, ["client-current"]), false);
  assert.equal(isSettledMessagePageReady(completePage, 121, ["client-current"]), true);
});

test("accepts a persisted user entry when the reader omitted its client id", () => {
  const localMessage = message("local-user-1", "user", { clientMessageId: "client-current", text: "hello" });
  const page = {
    messages: [message("user-current", "user", { entryId: "entry-user-current", text: "hello" })],
    total: 1,
    limit: 100,
    hasMoreBefore: false
  };

  assert.equal(isSettledMessagePageReady(page, 1, ["client-current"], [localMessage]), true);
});

test("projects one assistant header and footer across a tool loop", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant", { provider: "newapi", model: "gpt-5.6-sol" }),
    message("t1", "tool"),
    message("a2", "assistant", { provider: "newapi", model: "gpt-5.6-sol" })
  ];

  const projection = buildConversationTurnProjection(messages);
  assert.equal(projection.get("a1")?.firstAssistantId, "a1");
  assert.equal(projection.get("a1")?.lastAssistantId, "a2");
  assert.deepEqual(projection.get("a1")?.mediaTaskIds, []);
  assert.equal(projection.get("a2")?.modelLabel, "newapi / gpt-5.6-sol");
});

test("associates detached media tasks with their originating visible turn", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant"),
    message("t1", "tool", {
      mediaTask: { taskId: "media-1", kind: "image", status: "running", phase: "waiting_upstream" }
    }),
    message("u2", "user"),
    message("a2", "assistant")
  ];

  const projection = buildConversationTurnProjection(messages);
  assert.deepEqual(projection.get("a1")?.mediaTaskIds, ["media-1"]);
  assert.deepEqual(projection.get("a2")?.mediaTaskIds, []);
});

test("aggregates model usage once for the whole turn", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant", { usage: { input: 100, output: 20, cacheRead: 80, cacheWrite: 0 } }),
    message("a2", "assistant", { usage: { input: 30, output: 10, cacheRead: 15, cacheWrite: 5 } })
  ];

  const meta = buildConversationTurnProjection(messages).get("a2");
  assert.deepEqual(meta?.usage, { input: 130, output: 30, cacheRead: 95, cacheWrite: 5, cacheStatus: "reported", cacheCoverage: {reported:2,missing:0,input:130,cacheRead:95,cacheWrite:5} });
  assert.equal(meta?.usageCalls, 2);
});

test("derives and formats the completed turn duration from persisted timestamps", () => {
  const messages = [
    message("u1", "user", { timestamp: "2026-08-11T00:00:00.000Z" }),
    message("a1", "assistant", { timestamp: "2026-08-11T01:16:17.900Z" })
  ];

  const meta = buildConversationTurnProjection(messages).get("a1");
  assert.equal(meta?.durationMs, 4_577_900);
  assert.equal(formatTurnDuration(meta?.durationMs), "1h 16m 17s");
  assert.equal(formatTurnDuration(null), "");
});

test("surfaces an actual model fallback once in the turn header", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant", { provider: "newapi", model: "gpt-5.6-sol" }),
    message("a2", "assistant", { provider: "newapi", model: "gpt-5.6-luna" })
  ];

  assert.equal(
    buildConversationTurnProjection(messages).get("a1")?.modelLabel,
    "newapi / gpt-5.6-sol -> newapi / gpt-5.6-luna"
  );
});

test("keeps adjacent user turns independent", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant"),
    message("u2", "user"),
    message("a2", "assistant")
  ];

  const projection = buildConversationTurnProjection(messages, "fallback");
  assert.equal(projection.get("a1")?.key, "u1");
  assert.equal(projection.get("a2")?.key, "u2");
  assert.equal(projection.get("a2")?.modelLabel, "fallback");
});

test("keeps turn state attached when a submitted user message receives its persisted id", () => {
  const user = message("local-user-1", "user", { clientMessageId: "submitted-1" });
  const live = buildConversationTurnProjection([user, message("live-assistant", "assistant")]);
  const saved = buildConversationTurnProjection([
    { ...user, id: "saved-user", entryId: "saved-user" }, message("saved-assistant", "assistant")
  ]);
  assert.equal(live.get("live-assistant")?.key, saved.get("saved-assistant")?.key);
  const next = buildConversationTurnProjection([
    { ...user, id: "next-user", clientMessageId: "submitted-2" }, message("next-assistant", "assistant")
  ]);
  assert.notEqual(live.get("live-assistant")?.key, next.get("next-assistant")?.key);
});

test("attaches replayed process choices to history only through the same tool call", () => {
  const tool = message("replayed-assistant", "assistant", {
    blocks: [{ type: "toolCall", toolCallId: "read-1", toolName: "read", input: {} }]
  });
  const before = [tool];
  const after = [message("saved-user", "user", { clientMessageId: "submitted-1" }), { ...tool, id: "saved-assistant" }];
  const previous = buildConversationTurnProjection(before);
  const next = buildConversationTurnProjection(after);
  const key = previous.get(tool.id)!.key;
  assert.deepEqual([...reconcileConversationTurnKeys(before, after, previous, next, [key])], [[key, next.get("saved-assistant")!.key]]);
  const unrelated = [message("other-user", "user"), message("other-assistant", "assistant", {
    blocks: [{ type: "toolCall", toolCallId: "read-2", toolName: "read", input: {} }]
  })];
  assert.equal(reconcileConversationTurnKeys(before, unrelated, previous, buildConversationTurnProjection(unrelated), [key]).size, 0);
});

test("keeps a settled assistant tool loop in one rendered bubble", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant", {
      blocks: [{ type: "text", text: "Planning." }]
    }),
    message("a2", "assistant", {
      blocks: [
        { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} },
        { type: "toolCall", toolCallId: "call-2", toolName: "bash", input: {} }
      ]
    }),
    message("a3", "assistant", {
      blocks: [{ type: "thinking", thinking: "check results" }, { type: "text", text: "Done." }]
    })
  ];
  const render = buildAssistantRenderProjection(messages);
  const turns = buildConversationTurnProjection(messages, "", render.renderAnchorByAssistantId);

  assert.equal(render.renderAnchorByAssistantId.get("a2"), "a1");
  assert.equal(render.renderAnchorByAssistantId.get("a3"), "a1");
  assert.equal(render.hiddenAssistantIds.has("a2"), true);
  assert.equal(render.hiddenAssistantIds.has("a3"), true);
  assert.deepEqual(
    render.blocksByAssistantId.get("a1")?.map((block) => block.type),
    ["text", "toolCall", "toolCall", "thinking", "text"]
  );
  assert.equal(turns.get("a3")?.lastAssistantId, "a1");
});

test("live tool continuation retains the settled bubble anchor and block order", () => {
  const history = [message("u", "user"), message("a", "assistant", {
    blocks: [{ type: "text", text: "Before" }, { type: "toolCall", toolCallId: "call", toolName: "read", input: {} }]
  })];
  const live = message("live", "assistant", { blocks: [{ type: "thinking", thinking: "Checking" }] });
  const projection = buildAssistantRenderProjection(history);
  const active = projectLiveAssistant(history, projection, live)!;
  const complete = buildAssistantRenderProjection([...history, live]);
  assert.equal(active.id, complete.renderAnchorByAssistantId.get(live.id));
  assert.deepEqual(active.blocks, complete.blocksByAssistantId.get("a"));
  assert.equal(projection.blocksByAssistantId.get("a")?.length, 2, "cached history is not mutated by a delta");
  assert.equal(projectLiveAssistant([...history, message("next", "user")], projection, live), live);
});

test("repeated compaction stays in the tool loop across streaming, settlement, and older history", () => {
  const before = message("a1", "assistant", {
    blocks: [{ type: "toolCall", toolCallId: "first", toolName: "read", input: {} }]
  });
  const middle = message("a2", "assistant", {
    blocks: [{ type: "thinking", thinking: "check" }, { type: "toolCall", toolCallId: "second", toolName: "read", input: {} }]
  });
  const reply = message("a3", "assistant", { blocks: [{ type: "text", text: "Done.", phase: "final_answer" }] });
  const first = compaction("first");
  const second = compaction("second", 2000);
  const history = [message("u", "user"), before, first, middle, second];
  const projection = buildAssistantRenderProjection(history);
  const live = projectLiveAssistant(history, projection, reply)!;
  const settled = buildAssistantRenderProjection([...history, reply]);
  assert.equal(live.id, before.id);
  assert.equal(settled.renderAnchorByAssistantId.get(reply.id), before.id);
  assert.deepEqual([...settled.hiddenEventIds], [first.id, second.id]);
  const items = groupAssistantDisplayBlocks(assistantTimelineBlocks(live.blocks!, projection.eventsByRowId.get(live.id)));
  assert.deepEqual(items, groupAssistantDisplayBlocks(assistantTimelineBlocks(settled.blocksByAssistantId.get(before.id)!, settled.eventsByRowId.get(before.id))));
  assert.equal(items.length, 2);
  assert.equal(items[0]?.kind, "processGroup");
  if (items[0]?.kind !== "processGroup") return;
  assert.deepEqual(items[0].entries.map(entry => entry.kind), ["toolGroup", "compaction", "thinkingGroup", "toolGroup", "compaction"]);
  const layout = buildAssistantTurnProcessLayout([{ messageId: before.id, items }]);
  assert.equal(layout.finalIndex, 1);
  assert.equal(layout.latestTool?.entryKey, "tools:second");
  assert.deepEqual(assistantFinalReplyBlocks(items), reply.blocks);

  const paged = applyMessagePageToList([middle, second, reply], { messages: [history[0]!, before, first], total: 6, limit: 3, hasMoreBefore: false }, "prepend");
  const restored = buildAssistantRenderProjection(paged);
  assert.deepEqual(restored.eventsByRowId, settled.eventsByRowId);
  assert.deepEqual(restored.blocksByAssistantId, settled.blocksByAssistantId);
});

test("keeps summaries before the first reply and groups standalone summaries without crossing turns", () => {
  const leading = compaction("leading"), trailing = compaction("trailing"), repeat = compaction("repeat");
  const answer = message("answer", "assistant", { blocks: [{ type: "text", text: "Reply." }] });
  const history = [message("u", "user"), leading, answer, trailing, repeat];
  const projection = buildAssistantRenderProjection(history);
  assert.deepEqual([...projection.hiddenEventIds], [leading.id, repeat.id]);
  assert.equal(projection.trailingEventRowId, trailing.id);
  assert.deepEqual(projection.eventsByRowId.get(trailing.id)?.map(item => item.block.message.id), [trailing.id, repeat.id]);
  const items = groupAssistantDisplayBlocks(assistantTimelineBlocks(answer.blocks!, projection.eventsByRowId.get(answer.id)));
  assert.deepEqual(items.map(item => item.kind), ["processGroup", "block"]);
  assert.deepEqual(assistantFinalReplyBlocks(items), answer.blocks);
  const laterTurn = buildAssistantRenderProjection([...history, message("next-user", "user"), { ...answer, id: "next-answer" }]);
  assert.equal(laterTurn.trailingEventRowId, undefined);
  assert.equal(laterTurn.eventsByRowId.has("next-answer"), false);
});

test("replayed partial identity is independent of content and persisted entry id", () => {
  const partial = message("live", "assistant", { timestamp: "2026-11-10T01:00:00.123Z", provider: "p", model: "m", text: "half" });
  assert.equal(assistantSnapshotIdentity(partial), assistantSnapshotIdentity({ ...partial, id: "saved", text: "complete" }));
  assert.notEqual(assistantSnapshotIdentity(partial), assistantSnapshotIdentity({ ...partial, timestamp: "2026-11-10T01:00:00.124Z" }));
  assert.equal(assistantSnapshotIdentity(message("a", "assistant")), "id:a");
});

test("preserves thinking and tool order inside a merged assistant tool loop", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant", {
      blocks: [{ type: "thinking", thinking: "first" }, { type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} }]
    }),
    message("a2", "assistant", {
      blocks: [{ type: "thinking", thinking: "second" }, { type: "toolCall", toolCallId: "call-2", toolName: "write", input: {} }]
    })
  ];
  const render = buildAssistantRenderProjection(messages);

  assert.equal(render.hiddenAssistantIds.has("a2"), true);
  assert.deepEqual(
    render.blocksByAssistantId.get("a1")?.map((block) => block.type),
    ["thinking", "toolCall", "thinking", "toolCall"]
  );
});

test("does not merge tool loops across system, live, or failed boundaries", () => {
  const messages = [
    message("u1", "user"),
    message("a1", "assistant", {
      blocks: [{ type: "toolCall", toolCallId: "call-1", toolName: "read", input: {} }]
    }),
    message("system", "system"),
    message("a2", "assistant", { blocks: [{ type: "toolCall", toolCallId: "call-2", toolName: "bash", input: {} }] }),
    message("a3", "assistant", {
      status: "pending",
      blocks: [{ type: "toolCall", toolCallId: "call-3", toolName: "bash", input: {} }]
    }),
    message("a4", "assistant", {
      status: "failed",
      blocks: [{ type: "toolCall", toolCallId: "call-4", toolName: "bash", input: {} }]
    })
  ];
  const render = buildAssistantRenderProjection(messages);

  assert.equal(render.hiddenAssistantIds.size, 0);
  assert.equal(render.renderAnchorByAssistantId.get("a2"), "a2");
  assert.equal(render.renderAnchorByAssistantId.get("a3"), "a3");
  assert.equal(render.renderAnchorByAssistantId.get("a4"), "a4");
});
