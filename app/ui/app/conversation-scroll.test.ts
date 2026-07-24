import assert from "node:assert/strict";
import test from "node:test";
import { conversationDistanceFromBottom, isConversationNearBottom } from "./conversation-scroll.ts";

test("calculates distance from the conversation bottom", () => {
  assert.equal(conversationDistanceFromBottom({ scrollHeight: 1200, scrollTop: 700, clientHeight: 400 }), 100);
  assert.equal(conversationDistanceFromBottom({ scrollHeight: 900, scrollTop: 600, clientHeight: 400 }), 0);
});

test("uses a small bottom threshold to keep streaming attached", () => {
  assert.equal(isConversationNearBottom({ scrollHeight: 1200, scrollTop: 755, clientHeight: 400 }), true);
  assert.equal(isConversationNearBottom({ scrollHeight: 1200, scrollTop: 700, clientHeight: 400 }), false);
});
