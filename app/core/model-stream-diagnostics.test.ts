import assert from "node:assert/strict";
import test from "node:test";
import { summarizeProviderStreamEvent } from "./model-stream-diagnostics.ts";

test("summarizes tool stream shape without retaining arguments", () => {
  const summary = summarizeProviderStreamEvent({
    id: "response_fixture",
    choices: [{
      delta: {
        tool_calls: [{
          index: 0,
          id: "call_fixture",
          type: "function",
          function: { name: "image_generate", arguments: '{"prompt":"secret"}' }
        }]
      },
      finish_reason: null
    }]
  });
  assert.deepEqual(summary, {
    responseId: "response_fixture",
    finishReason: null,
    toolCalls: [{
      index: 0,
      hasId: true,
      hasName: true,
      argumentChars: 19,
      keys: ["function", "id", "index", "type"],
      functionKeys: ["arguments", "name"]
    }]
  });
  assert.equal(JSON.stringify(summary).includes("secret"), false);
});

test("records missing identity in the summary instead of guessing it", () => {
  const summary = summarizeProviderStreamEvent({
    choices: [{ delta: { tool_calls: [{ index: -1, function: { arguments: "{}" } }] }, finish_reason: "tool_calls" }]
  });
  assert.equal(summary?.toolCalls?.[0]?.index, -1);
  assert.equal(summary?.toolCalls?.[0]?.hasId, false);
  assert.equal(summary?.toolCalls?.[0]?.hasName, false);
  assert.equal(summary?.finishReason, "tool_calls");
});
