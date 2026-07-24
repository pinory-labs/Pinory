import assert from "node:assert/strict";
import test from "node:test";
import { idsOutsideRecentTurns, selectRecentConversationTurns } from "./conversation-window.ts";

type Item = { id: string; role: "user" | "assistant"; parts: number };
const item = (id: string, role: Item["role"], parts = 1): Item => ({ id, role, parts });
const isUser = (value: Item) => value.role === "user";

test("selects complete recent turns within the part budget", () => {
  const items = [
    item("u1", "user"), item("a1", "assistant", 8),
    item("u2", "user"), item("a2", "assistant", 3),
    item("u3", "user"), item("a3", "assistant", 2)
  ];

  const window = selectRecentConversationTurns(items, 8, isUser, (value) => value.parts);
  assert.deepEqual(window.items.map((value) => value.id), ["u2", "a2", "u3", "a3"]);
  assert.equal(window.hiddenItemCount, 2);
  assert.equal(window.hiddenTurnCount, 1);
});

test("always keeps the newest complete turn when it exceeds the budget", () => {
  const items = [item("u1", "user"), item("a1", "assistant", 2), item("u2", "user"), item("a2", "assistant", 40)];
  const window = selectRecentConversationTurns(items, 10, isUser, (value) => value.parts);
  assert.deepEqual(window.items.map((value) => value.id), ["u2", "a2"]);
});

test("marks only turns older than the recent render allowance", () => {
  const items = [
    item("u1", "user"), item("a1", "assistant"),
    item("u2", "user"), item("a2", "assistant"),
    item("u3", "user"), item("a3", "assistant")
  ];
  assert.deepEqual(
    [...idsOutsideRecentTurns(items, 2, isUser, (value) => value.id)],
    ["u1", "a1"]
  );
});
