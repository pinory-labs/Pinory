import assert from "node:assert/strict";
import test from "node:test";
import { AssistantStreamAccumulator } from "../shared/assistant-stream.ts";
import { getSessionReplayEvents, notifySessionFileChanged, notifySessionRuntimeEvent, clearSessionReplayEvents, sessionEventCursor, sessionReplayCacheStatus, onSequencedSessionEvent } from "./session-events.ts";

test("initial replay omits settled turns without altering raw replay", () => {
  const sessionId = "settled-replay";
  for (const type of ["agent_start", "message_end", "agent_end", "agent_settled"]) {
    notifySessionRuntimeEvent({ sessionId, event: { type } });
  }
  assert.deepEqual(getSessionReplayEvents(sessionId, 0, true), []);
  assert.equal(getSessionReplayEvents(sessionId).length, 4);
});

test("initial replay restores in-flight messages including retries", () => {
  const sessionId = "active-replay";
  for (const type of ["agent_start", "agent_settled", "agent_start", "message_start", "message_update", "agent_end", "auto_retry_start"]) {
    notifySessionRuntimeEvent({ sessionId, event: { type } });
  }
  assert.deepEqual(getSessionReplayEvents(sessionId, 0, true).map(event => event.event.type),
    ["agent_start", "message_start", "message_update", "agent_end", "auto_retry_start"]);
});

test("reconnection from a known cursor keeps missed completion events", () => {
  const sessionId = "reconnect-replay";
  for (const type of ["agent_start", "message_update", "message_end", "agent_end", "agent_settled"]) {
    notifySessionRuntimeEvent({ sessionId, event: { type } });
  }
  const cursor = getSessionReplayEvents(sessionId)[1]!.seq;
  assert.deepEqual(getSessionReplayEvents(sessionId, cursor, true).map(event => event.event.type),
    ["message_end", "agent_end", "agent_settled"]);
});

test("large events have per-session and global byte budgets; oversized events still deliver live", () => {
  const ids: string[] = [];
  try {
    for (let session = 0; session < 12; session++) {
      const sessionId = `bounded-${session}`; ids.push(sessionId);
      for (let i = 0; i < 12; i++) notifySessionRuntimeEvent({ sessionId, event: { type: "message_update", text: "x".repeat(512 * 1024) } });
      const events = getSessionReplayEvents(sessionId);
      assert.ok(events.length < 12);
      assert.ok(events.reduce((sum, event) => sum + Buffer.byteLength(event.serializedEvent!), 0) <= 4 * 1024 * 1024);
      assert.ok(sessionEventCursor(sessionId).discardedThroughSeq > 0);
      assert.ok(sessionReplayCacheStatus().bytes <= 32 * 1024 * 1024);
    }
    const sessionId = ids[0]!;
    let liveBytes = 0;
    const stop = onSequencedSessionEvent(event => { if (event.sessionId === sessionId) liveBytes = event.serializedEvent!.length; });
    try { notifySessionRuntimeEvent({ sessionId, event: { type: "tool_execution_end", text: "x".repeat(5 * 1024 * 1024) } }); }
    finally { stop(); }
    assert.ok(liveBytes > 5 * 1024 * 1024);
    assert.equal(getSessionReplayEvents(sessionId).length, 0);
  } finally { for (const id of ids) clearSessionReplayEvents(id); }
});

test("event snapshots cannot retain later SDK mutations; clearing replay does not reuse sequence numbers", () => {
  const sessionId = "immutable-replay";
  const event = { type: "message_update", message: { text: "original" } };
  notifySessionRuntimeEvent({ sessionId, event });
  const before = sessionEventCursor(sessionId).latestEventSeq;
  event.message.text = "mutated".repeat(1000);
  assert.equal((getSessionReplayEvents(sessionId)[0]!.event.message as any).text, "original");
  clearSessionReplayEvents(sessionId);
  assert.equal(getSessionReplayEvents(sessionId).length, 0);
  assert.equal(sessionEventCursor(sessionId).latestEventSeq, 0);
  notifySessionRuntimeEvent({ sessionId, event: { type: "message_end" } });
  assert.ok(sessionEventCursor(sessionId).latestEventSeq > before);
  clearSessionReplayEvents(sessionId);
});

test("idle replay expires and session identifiers have a global cap", context => {
  context.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (let i = 0; i < 300; i++) notifySessionRuntimeEvent({ sessionId: `ttl-${i}`, event: { type: "small" } });
  assert.ok(sessionReplayCacheStatus().sessions <= 256);
  context.mock.timers.tick(10 * 60_000 + 1);
  assert.deepEqual(sessionReplayCacheStatus().sessions, 0);
  assert.equal(sessionReplayCacheStatus().bytes, 0);
});

test("a rebuilt replay window signals the gap to a previously connected client", () => {
  const sessionId = "rebuilt-replay";
  const record = (id: string) => notifySessionRuntimeEvent({ sessionId: id, event: { type: "message_end" } });
  record(sessionId);
  const clientCursor = sessionEventCursor(sessionId).latestEventSeq;
  record(sessionId);
  clearSessionReplayEvents(sessionId);
  record("unrelated-replay");
  record(sessionId);
  const cursor = sessionEventCursor(sessionId);
  assert.ok(clientCursor < cursor.discardedThroughSeq);
  assert.ok(cursor.discardedThroughSeq < cursor.latestEventSeq);
  clearSessionReplayEvents(sessionId);
  clearSessionReplayEvents("unrelated-replay");
});

test("initial replay retains external file changes after settlement", () => {
  const sessionId = "file-change-replay";
  notifySessionRuntimeEvent({ sessionId, event: { type: "agent_settled" } });
  notifySessionFileChanged({ sessionId, reason: "channel" });
  assert.deepEqual(getSessionReplayEvents(sessionId, 0, true).map(event => event.event.type), ["session_file_changed"]);
});

test("long live streams stay linear; fresh replay and cursor replay reconstruct without duplication", () => {
  const sessionId = "delta-recovery", ui = new AssistantStreamAccumulator();
  let wireBytes = 0, cursor = 0, text = "";
  const stop = onSequencedSessionEvent(item => {
    if (item.sessionId !== sessionId) return;
    wireBytes += Buffer.byteLength(item.serializedEvent!);
    ui.applyDelta(item.event.assistantMessageEvent);
  });
  try {
    for (let i = 0; i < 1000; i++) {
      const delta = "x".repeat(100); text += delta;
      notifySessionRuntimeEvent({ sessionId, event: { type: "message_update", message: { content: text },
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta, partial: { role: "assistant", content: [{ type: "text", text }] } } } });
      if (i === 949) cursor = sessionEventCursor(sessionId).latestEventSeq;
    }
    assert.ok(wireBytes < 400_000, `wire bytes: ${wireBytes}`);
    assert.equal((ui.snapshot().content as any[])[0].text, text);
    const fresh = getSessionReplayEvents(sessionId);
    assert.equal(fresh.length, 1); assert.equal((fresh[0]!.event.message as any).content[0].text, text);
    const reconnect = new AssistantStreamAccumulator(); reconnect.reset({ role: "assistant", content: [{ type: "text", text: text.slice(0, 95000) }] });
    for (const event of getSessionReplayEvents(sessionId, cursor)) reconnect.applyDelta(event.event.assistantMessageEvent);
    assert.equal((reconnect.snapshot().content as any[])[0].text, text);
    assert.ok(sessionReplayCacheStatus().bytes < 1024 * 1024);
  } finally { stop(); clearSessionReplayEvents(sessionId); }
});
