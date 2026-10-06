import assert from "node:assert/strict";
import test from "node:test";
import { getSessionReplayEvents, notifySessionFileChanged, notifySessionRuntimeEvent } from "./session-events.ts";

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
  assert.deepEqual(getSessionReplayEvents(sessionId, 2, true).map(event => event.event.type),
    ["message_end", "agent_end", "agent_settled"]);
});

test("initial replay retains external file changes after settlement", () => {
  const sessionId = "file-change-replay";
  notifySessionRuntimeEvent({ sessionId, event: { type: "agent_settled" } });
  notifySessionFileChanged({ sessionId, reason: "channel" });
  assert.deepEqual(getSessionReplayEvents(sessionId, 0, true).map(event => event.event.type), ["session_file_changed"]);
});
