import assert from "node:assert/strict";
import test from "node:test";
import { ConversationEventsController } from "./conversation-events-controller.ts";

test("only a reconnect with the original partial resumes from its cursor", () => {
  const view = { key: "p:a:s", sessionId: "s", revision: 1, blank: false, streaming: true };
  const requests: unknown[] = [];
  const controller = new ConversationEventsController({
    view: () => view, url: (_, seq, id) => { requests.push([seq, id]); return ""; },
    message() {}, disconnected() {}, received() {}, opened() {}, sourceChanged() {},
    createSource: () => ({ readyState: 1, close() {}, addEventListener() {} }) as unknown as EventSource
  });
  controller.connect("s");
  controller.accept(view.key, { type: "connected", eventStreamId: "host" });
  controller.accept(view.key, { eventSeq: 12 });
  controller.beginTurn(view.key, "live");
  const unchanged = controller.checkpoint(view.key);
  controller.connect("s", true);
  assert.equal(unchanged(), true);
  controller.disconnect();
  view.revision++;
  assert.equal(unchanged(), false);
  controller.connect("s");
  assert.deepEqual(requests, [[0, undefined], [12, "host"], [0, undefined]]);
  assert.equal(controller.lifecycle(view.key), undefined);
  assert.equal(controller.accept(view.key, { eventSeq: 12 }), true, "the snapshot can repeat the last seen sequence");
  controller.dispose();
});

test("connections deduplicate and old project/Agent/session events cannot publish after a switch", () => {
  let view = { key: "project:a:first", sessionId: "first", revision: 1, blank: false, streaming: true };
  const sources: Array<{ onopen?: () => void; onmessage?: (event: MessageEvent) => void; error?: () => void; closed: number }> = [];
  let messages = 0;
  const controller = new ConversationEventsController({ view: () => view, url: v => v.key,
    received() {}, opened() {}, sourceChanged() {}, disconnected() {}, message() { messages++; },
    createSource() {
      const source = { readyState: 1, closed: 0, onopen: undefined, onmessage: undefined, error: undefined as (() => void) | undefined,
        close() { this.closed++; }, addEventListener(_name: string, callback: () => void) { this.error = callback; } };
      sources.push(source); return source as unknown as EventSource;
    }
  });
  controller.connect("first"); controller.connect("first");
  assert.equal(sources.length, 1);
  view = { ...view, key: "project:b:first", revision: 2 };
  sources[0].onmessage?.({} as MessageEvent); assert.equal(messages, 0);
  controller.connect("first"); assert.equal(sources[0].closed, 1);
  sources[0].onmessage?.({} as MessageEvent); sources[1].onmessage?.({} as MessageEvent);
  assert.equal(messages, 1);
  controller.dispose(); sources[1].error?.(); assert.equal(sources[1].closed, 1);
  controller.connect("first"); assert.equal(sources.length, 2);
});

test("replay stream resets preserve new events and terminal updates settle exactly once", () => {
  const controller = new ConversationEventsController({ view: () => ({ key: "a", sessionId: "a", revision: 0, blank: false, streaming: false }), url: () => "", message() {}, disconnected() {}, received() {}, opened() {}, sourceChanged() {} });
  controller.accept("a", { type: "connected", eventStreamId: "old" });
  assert.equal(controller.accept("a", { eventSeq: 9 }), true);
  assert.equal(controller.accept("a", { eventSeq: 9 }), false);
  controller.beginTurn("a", "turn"); assert.equal(controller.finalize("a", "turn"), true);
  assert.equal(controller.finalize("a", "turn"), false);
  controller.accept("a", { type: "connected", eventStreamId: "new", latestEventSeq: 2 });
  assert.equal(controller.lifecycle("a"), undefined);
  assert.equal(controller.accept("a", { eventSeq: 1 }), true);
  assert.equal(controller.finalize("a", "turn"), true);
  controller.dispose();
});

test("message identities survive replay and never depend on the receive clock", () => {
  const controller = new ConversationEventsController({ view: () => ({ key: "a", sessionId: "a", revision: 0, blank: false, streaming: false }), url: () => "", message() {}, disconnected() {}, received() {}, opened() {}, sourceChanged() {} });
  controller.accept("a", { type: "connected", eventStreamId: "first" });
  assert.equal(controller.messageId("a", 1), controller.messageId("a", 1));
  assert.notEqual(controller.messageId("a", 1), controller.messageId("a", 2));
  assert.notEqual(controller.messageId("a"), controller.messageId("a"));
  const before = controller.messageId("a", 1);
  controller.accept("a", { type: "connected", eventStreamId: "second" });
  assert.notEqual(controller.messageId("a", 1), before);
  controller.dispose();
});

test("history checkpoints expire on new events, stream replacement, eviction and disposal", () => {
  const controller = new ConversationEventsController({ view: () => ({ key: "a", sessionId: "a", revision: 0, blank: false, streaming: false }), url: () => "", message() {}, disconnected() {}, received() {}, opened() {}, sourceChanged() {} });
  const original = controller.checkpoint("a");
  assert.equal(original(), true);
  controller.accept("a", { eventSeq: 1 }); assert.equal(original(), false);
  const current = controller.checkpoint("a");
  controller.accept("a", { eventSeq: 1 }); assert.equal(current(), true, "duplicates do not invalidate work");
  controller.accept("a", { type: "connected", eventStreamId: "new" }); assert.equal(current(), false);
  const evicted = controller.checkpoint("a");
  for (let index = 0; index < 256; index++) controller.sequence(`session-${index}`);
  assert.equal(evicted(), false);
  const disposed = controller.checkpoint("a"); controller.dispose(); assert.equal(disposed(), false);
});
