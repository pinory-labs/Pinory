import assert from "node:assert/strict";
import test from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { estimateTextTokens } from "../ui/app/token-breakdown.ts";
import {
  installLargeToolResultPruning,
  pruneLargeHistoricalToolResults
} from "./context-pruning.ts";

test("compresses only old, large, successful tool results with a reloadable artifact", async () => {
  const history = [
    toolResult("old-a", "x".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" }),
    toolResult("old-b", "y".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000002.json" }),
    toolResult("recent-a", "z".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000003.json" }),
    toolResult("recent-b", "q".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000004.json" }),
    { role: "user", content: "continue", timestamp: 10 }
  ] as AgentMessage[];
  const before = JSON.stringify(history);
  const result = await pruneLargeHistoricalToolResults(history);

  assert.equal(JSON.stringify(history), before, "stored history must not be mutated");
  assert.equal(result.stats.changedResults, 2);
  assert.equal(result.messages[0]?.role, "toolResult");
  assert.equal(result.messages[2]?.role, "toolResult");
  if (result.messages[0]?.role !== "toolResult") assert.fail("expected the original tool-result pair");
  assert.equal(result.messages[0].toolCallId, "old-a");
  assert.equal(result.messages[0].content[0]?.type, "text");
  assert.match(result.messages[0].content[0]?.type === "text" ? result.messages[0].content[0].text : "", /mcp-result-00000000-0000-4000-8000-000000000001\.json/);
  assert.ok(result.stats.projectedTextChars < result.stats.originalTextChars * 0.05);

  const estimatedBefore = estimateTextTokens("x".repeat(result.stats.originalTextChars));
  const estimatedAfter = estimateTextTokens("x".repeat(result.stats.projectedTextChars));
  assert.ok(estimatedBefore - estimatedAfter > 25_000, "test fixture should demonstrate substantial estimated input-token reduction");
});

test("leaves recent, short, failed, and non-reloadable results unchanged", async () => {
  const history = [
    toolResult("failed", "x".repeat(20_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" }, true),
    toolResult("not-saved", "x".repeat(20_000), {}),
    toolResult("short", "x".repeat(100), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000002.json" }),
    { role: "user", content: "continue", timestamp: 10 }
  ] as AgentMessage[];
  assert.equal((await pruneLargeHistoricalToolResults(history)).messages, history);
});

test("does not compress results from the current turn", async () => {
  const history = [
    { role: "user", content: "current request", timestamp: 1 },
    toolResult("current", "x".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" })
  ] as AgentMessage[];
  assert.equal((await pruneLargeHistoricalToolResults(history)).messages, history);
});

test("a zero recent-result allowance leaves no historical results protected", async () => {
  const history = [
    toolResult("old", "x".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" }),
    { role: "user", content: "continue", timestamp: 2 }
  ] as AgentMessage[];
  const result = await pruneLargeHistoricalToolResults(history, { recentToolResultsToKeep: 0 });
  assert.equal(result.stats.changedResults, 1);
});

test("archives ordinary results and missing MCP artifacts, preserving Unicode and non-text blocks", async () => {
  const text = "中文😀结果\n".repeat(2500);
  const image = { type: "image", data: "fixture", mimeType: "image/png" } as const;
  const messages = [
    toolResult("read", text, {}),
    toolResult("powershell", text, { fullOutputPath: "untrusted-metadata-path" }),
    toolResult("codemode", text, { calls: [] }),
    toolResult("mcp-medium", text, {}),
    toolResult("mcp-missing", text, { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" }),
    toolResult("error", text, {}, true),
    toolResult("short", "small", {}),
    toolResult("recent-1", text, {}), toolResult("recent-2", text, {}),
    { role: "user", content: "next", timestamp: 2 },
    toolResult("current", text, {})
  ] as AgentMessage[];
  if (messages[0].role !== "toolResult") assert.fail();
  messages[0].content.push(image);
  const before = JSON.stringify(messages);
  const archived: string[] = [];
  const result = await pruneLargeHistoricalToolResults(messages, {
    artifactIsAvailable: async () => false,
    archiveResult: async text => { archived.push(text); return ".pi/tmp/tool-results/fixture.txt"; }
  });
  assert.equal(result.stats.changedResults, 5);
  assert.deepEqual(archived, Array(5).fill(text));
  assert.equal(JSON.stringify(messages), before);
  const first = result.messages[0];
  if (first.role !== "toolResult") assert.fail();
  assert.equal(first.content[1], image);
  assert.match(first.content[0].type === "text" ? first.content[0].text : "", /fixture\.txt/);
  assert.doesNotMatch(first.content[0].type === "text" ? first.content[0].text : "", /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  for (let index = 5; index < messages.length; index++) assert.equal(result.messages[index], messages[index]);
});

test("an archive failure retains that result and still compresses other eligible results", async () => {
  const history = [toolResult("unwritable", "x".repeat(20_000), {}), toolResult("ok", "y".repeat(20_000), {}),
    { role: "user", content: "next", timestamp: 2 }] as AgentMessage[];
  const result = await pruneLargeHistoricalToolResults(history, { recentToolResultsToKeep: 0,
    archiveResult: async text => { if (text.startsWith("x")) throw new Error("disk unavailable"); return "saved.txt"; }
  });
  assert.equal(result.messages[0], history[0]);
  assert.notEqual(result.messages[1], history[1]);
  assert.equal(result.stats.changedResults, 1);
});

test("reports actual projection statistics, clears disabled state, and tolerates reporting failures", async () => {
  let enabled = true;
  const reports: unknown[] = [];
  const agent = { transformContext: async (messages: AgentMessage[]) => messages };
  installLargeToolResultPruning(agent, () => enabled, { recentToolResultsToKeep: 0,
    archiveResult: async () => "saved.txt", onPruned: stats => { reports.push(stats); throw new Error("subscriber failed"); }
  });
  const history = [toolResult("old", "x".repeat(20_000), {}), { role: "user", content: "next", timestamp: 2 }] as AgentMessage[];
  assert.notEqual(await agent.transformContext(history), history);
  assert.equal((reports[0] as { changedResults: number }).changedResults, 1);
  enabled = false;
  assert.equal(await agent.transformContext(history), history);
  assert.equal(reports[1], null);
  enabled = true;
  await agent.transformContext([]);
  assert.deepEqual(reports[2], { changedResults: 0, originalTextChars: 0, projectedTextChars: 0 });
});

test("installs dynamically enabled request projection", async () => {
  let enabled = false;
  const agent: { transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]> } = {
    transformContext: async messages => messages
  };
  installLargeToolResultPruning(agent, () => enabled);
  const history = [toolResult("old", "x".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" }),
    toolResult("recent-1", "y", { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000002.json" }),
    toolResult("recent-2", "z", { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000003.json" }),
    { role: "user", content: "next", timestamp: 2 }] as AgentMessage[];

  assert.equal(await agent.transformContext!(history), history);
  enabled = true;
  const projected = await agent.transformContext!(history);
  assert.notEqual(projected, history);
  assert.equal(history[0]?.role, "toolResult");
});

test("a previous context transformer error is propagated instead of sending raw history", async () => {
  const failure = new Error("previous transform failed");
  const agent: { transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]> } = {
    transformContext: async () => { throw failure; }
  };
  installLargeToolResultPruning(agent, () => false);
  await assert.rejects(agent.transformContext!([]), error => error === failure);
});

test("Pi sends the shorter projection while retaining the full result in session history", async () => {
  const model = createModel();
  const originalResult = toolResult("old", "x".repeat(60_000), {
    mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json"
  });
  const originalText = originalResult.role === "toolResult" ? originalResult.content[0] : undefined;
  let providerResult: AgentMessage | undefined;
  const reply = assistantReply(model);
  const agent = new Agent({
    initialState: {
      model,
      messages: [assistantToolCall("old", model), originalResult,
        assistantToolCall("recent-1", model), toolResult("recent-1", "recent one", {}),
        assistantToolCall("recent-2", model), toolResult("recent-2", "recent two", {})]
    },
    streamFn: async (_model, context) => {
      providerResult = context.messages.find(message => message.role === "toolResult");
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: reply });
        stream.push({ type: "done", reason: "stop", message: reply });
        stream.end();
      });
      return stream;
    }
  });
  installLargeToolResultPruning(agent, () => true, { artifactIsAvailable: () => true });

  await agent.prompt("continue");

  assert.equal(providerResult?.role, "toolResult");
  if (providerResult?.role !== "toolResult") assert.fail("expected a paired tool result in provider context");
  assert.ok(providerResult.content[0]?.type === "text" && providerResult.content[0].text.length < 3_000);
  assert.equal(agent.state.messages.find(message => message.role === "toolResult" && message.toolCallId === "old")?.role, "toolResult");
  const persistedResult = agent.state.messages.find(message => message.role === "toolResult" && message.toolCallId === "old");
  assert.equal(persistedResult?.role === "toolResult" && persistedResult.content[0]?.type === "text" ? persistedResult.content[0].text.length : 0, 60_000);
  assert.equal(originalText?.type === "text" ? originalText.text.length : 0, 60_000);
});

function toolResult(id: string, text: string, details: object, isError = false): AgentMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "read",
    content: [{ type: "text", text }],
    details: details as never,
    isError,
    timestamp: 1
  };
}

function createModel(): Model<"openai-completions"> {
  return {
    id: "fixture-model",
    name: "Fixture model",
    api: "openai-completions",
    provider: "fixture",
    baseUrl: "http://127.0.0.1/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 1024
  };
}

function assistantToolCall(id: string, model: Model<"openai-completions">): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id, name: "mcp__fixture__search", arguments: { query: "fixture" } }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "toolUse",
    timestamp: 1
  };
}

function assistantReply(model: Model<"openai-completions">): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "done" }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: 2
  };
}
