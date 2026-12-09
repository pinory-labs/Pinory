import assert from "node:assert/strict";
import test from "node:test";
import { assistantOutputStatus } from "./assistant-output-status.ts";

test("chat status reflects PiAgent output blocks without guessing from silence", () => {
  assert.equal(assistantOutputStatus("thinking", false), "thinkingInProgress");
  assert.equal(assistantOutputStatus("text", true), "assistantGenerating");
  assert.equal(assistantOutputStatus("toolCall", false), null);
  assert.equal(assistantOutputStatus(undefined, false), null);
});
