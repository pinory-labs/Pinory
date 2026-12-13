import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendBoundedModelDiagnostics, serializeModelStreamDiagnostic, summarizeHttpTools, summarizeProviderStreamEvent } from "./model-stream-diagnostics.ts";

test("HTTP diagnostics distinguish function declarations from prompts, past calls and disabled tools", () => {
  const messages = [{ content: "read bash edit write", tool_calls: [{ function: { name: "read" } }] }];
  for (const request of [
    { messages, tools: [{ type: "function", function: { name: "edit" } }], tool_choice: "none" },
    { input: [], tools: [{ type: "function", name: "edit" }], tool_choice: "none" },
    { messages, tools: [{ name: "edit", input_schema: {} }], tool_choice: { type: "none" } },
    { contents: [], tools: [{ functionDeclarations: [{ name: "edit" }] }], toolConfig: { functionCallingConfig: { mode: "NONE" } } }
  ]) {
    assert.deepEqual(summarizeHttpTools(JSON.stringify(request)), { count: 1, core: ["edit"], disabled: true });
  }
  assert.deepEqual(summarizeHttpTools(JSON.stringify({ messages })), { count: 0, core: [], disabled: false });
  for (const body of [undefined, new ReadableStream(), "not JSON", "{}", JSON.stringify({ messages, tools: {} }),
    JSON.stringify({ messages, image: "x".repeat(2 * 1024 * 1024) })]) {
    assert.equal(summarizeHttpTools(body), undefined);
  }
});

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

test("persisted diagnostics do not retain session identifiers", () => {
  const record = JSON.parse(serializeModelStreamDiagnostic({ type: "request_timeline", sessionId: "session-private", outcome: "stop" }, "2026-01-01T00:00:00.000Z"));
  assert.deepEqual(record, { at: "2026-01-01T00:00:00.000Z", type: "request_timeline", outcome: "stop" });
});

test("records Responses terminal shape without response text or reasoning", () => {
  const summary = summarizeProviderStreamEvent({ type: "response.completed", response: {
    status: "completed", usage: { total_tokens: 10 }, output: [
      { type: "message", content: [{ text: "private answer" }] },
      { type: "reasoning", encrypted_content: "private signature" }
    ]
  } });
  assert.deepEqual(summary, { eventType: "response.completed", responseStatus: "completed",
    outputTypes: ["message", "reasoning"], hasUsage: true });
  assert.deepEqual(summarizeProviderStreamEvent({ type: "response.completed", response: {} }),
    { eventType: "response.completed", outputTypes: [], hasUsage: false });
  assert.equal(JSON.stringify(summary).includes("private"), false);
});

test("full diagnostics rotate and continue recording instead of silently stopping", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pinory-diagnostics-"));
  const file = join(directory, "model-stream.jsonl");
  try {
    const old = "x".repeat(5 * 1024 * 1024);
    await writeFile(file, old);
    await writeFile(`${file}.1`, "older");
    await appendBoundedModelDiagnostics(file, "current\n");
    await appendBoundedModelDiagnostics(file, "next\n");
    assert.equal(await readFile(file, "utf8"), "current\nnext\n");
    assert.equal(await readFile(`${file}.1`, "utf8"), old);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
