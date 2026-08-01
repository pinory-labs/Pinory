import assert from "node:assert/strict";
import test from "node:test";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEvent,
  type Model
} from "@earendil-works/pi-ai";
import { generateSummary } from "@earendil-works/pi-coding-agent";

test("compaction summaries retry one transient upstream failure", async () => {
  let requests = 0;
  const lifecycle: string[] = [];
  const summary = await generateSummary(
    [{ role: "user", content: [{ type: "text", text: "Keep this detail." }], timestamp: Date.now() }],
    model(),
    1024,
    "test-key",
    undefined,
    undefined,
    undefined,
    undefined,
    "off",
    async () => {
      requests += 1;
      return requests === 1
        ? eventStream({ type: "error", reason: "error", error: message("error", "HTTP 503 service unavailable") })
        : eventStream({ type: "done", reason: "stop", message: message("stop", undefined, "Stable summary") });
    },
    undefined,
    { enabled: true, maxRetries: 1, baseDelayMs: 0 },
    {
      onRetryScheduled: () => {
        lifecycle.push("scheduled");
      },
      onRetryAttemptStart: () => {
        lifecycle.push("started");
      },
      onRetryFinished: (success) => {
        lifecycle.push(success ? "finished" : "failed");
      }
    }
  );

  assert.equal(summary, "Stable summary");
  assert.equal(requests, 2);
  assert.deepEqual(lifecycle, ["scheduled", "started", "finished"]);
});

function eventStream(event: AssistantMessageEvent) {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => stream.push(event));
  return stream;
}

function message(
  stopReason: AssistantMessage["stopReason"],
  errorMessage?: string,
  text?: string
): AssistantMessage {
  return {
    role: "assistant",
    content: text ? [{ type: "text", text }] : [],
    api: "openai-responses",
    provider: "test",
    model: "test-model",
    usage: {
      input: 1,
      output: text ? 2 : 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: text ? 3 : 1,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason,
    ...(errorMessage ? { errorMessage } : {}),
    timestamp: Date.now()
  };
}

function model(): Model<string> {
  return {
    id: "test-model",
    name: "Test model",
    api: "openai-responses",
    provider: "test",
    baseUrl: "http://127.0.0.1:3000/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 8192
  };
}
