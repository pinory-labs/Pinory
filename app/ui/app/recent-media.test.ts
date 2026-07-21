import assert from "node:assert/strict";
import test from "node:test";
import { messageCanProvideRecentMedia, recentMediaReferenceMaxItems, recentMediaReferenceMaxTurns } from "./recent-media.ts";

test("limits automatic media context to one user turn and eight items", () => {
  assert.equal(recentMediaReferenceMaxTurns, 1);
  assert.equal(recentMediaReferenceMaxItems, 8);
});

test("excludes ordinary tool output from recent media candidates", () => {
  assert.equal(messageCanProvideRecentMedia({ role: "tool", toolName: "read" }), false);
  assert.equal(messageCanProvideRecentMedia({ role: "tool", toolName: "bash" }), false);
  assert.equal(messageCanProvideRecentMedia({ role: "tool", toolName: "image_generate" }), true);
  assert.equal(messageCanProvideRecentMedia({ role: "tool", toolName: "video_generate" }), true);
  assert.equal(messageCanProvideRecentMedia({ role: "assistant" }), true);
  assert.equal(messageCanProvideRecentMedia({ role: "user" }), true);
});
