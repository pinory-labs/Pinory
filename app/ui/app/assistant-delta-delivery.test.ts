import assert from "node:assert/strict";
import test from "node:test";
import { AssistantDeltaDelivery } from "./assistant-delta-delivery.ts";

const text = (delta: string, contentIndex = 0) => ({ type: "text_delta", contentIndex, delta });

test("the first fragment is immediate and continuous input cannot move the flush deadline", context => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const sent: unknown[] = [];
  const stream = new AssistantDeltaDelivery(update => sent.push(update));
  stream.push(text("first"));
  const second = Object.freeze(text(" next"));
  stream.push(second);
  context.mock.timers.tick(74);
  stream.push(text(" one"));
  assert.deepEqual(sent, [text("first")]);
  context.mock.timers.tick(1);
  assert.deepEqual(sent, [text("first"), text(" next one")]);
  context.mock.timers.tick(500);
  stream.push(text("after pause"));
  assert.deepEqual(sent.at(-1), text("after pause"));
});

test("a change of block, tool call or message boundary drains the previous suffix in order", context => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const sent: unknown[] = [];
  const stream = new AssistantDeltaDelivery(update => sent.push(update));
  const events = [
    { type: "thinking_delta", contentIndex: 0, delta: "check" },
    { type: "thinking_delta", contentIndex: 0, delta: " this" },
    text("step", 1), text(" one", 1), text("step", 2), text(" two", 2),
    { type: "toolcall_start", contentIndex: 3, block: { type: "toolCall", name: "read" } },
    text("answer", 4), text("!", 4)
  ];
  for (const event of events) stream.push(event);
  stream.boundary();
  context.mock.timers.tick(500);
  assert.deepEqual(sent, events);
});

test("a late timer cannot make a busy event queue hold the next update", context => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const sent: unknown[] = [];
  const stream = new AssistantDeltaDelivery(update => sent.push(update));
  stream.push(text("first"));
  stream.push(text(" second"));
  context.mock.timers.setTime(Date.now() + 100);
  stream.push(text(" third"));
  assert.deepEqual(sent, [text("first"), text(" second third")]);
  context.mock.timers.tick(0);
  assert.equal(sent.length, 2);
});

test("discarding a view cancels queued text and lets the next view start immediately", context => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const sent: unknown[] = [];
  const stream = new AssistantDeltaDelivery(update => sent.push(update));
  stream.push(text("old"));
  stream.push(text(" discarded"));
  stream.reset();
  stream.push(text("new"));
  assert.deepEqual(sent, [text("old"), text("new")]);
  context.mock.timers.tick(500);
  assert.equal(sent.length, 2);
});
