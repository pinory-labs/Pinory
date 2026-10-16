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

test("compresses only old, large, successful tool results with a reloadable artifact", () => {
  const history = [
    toolResult("old-a", "x".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" }),
    toolResult("old-b", "y".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000002.json" }),
    toolResult("recent-a", "z".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000003.json" }),
    toolResult("recent-b", "q".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000004.json" }),
    { role: "user", content: "continue", timestamp: 10 }
  ] as AgentMessage[];
  const before = JSON.stringify(history);
  const result = pruneLargeHistoricalToolResults(history);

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

test("leaves recent, short, failed, and non-reloadable results unchanged", () => {
  const history = [
    toolResult("failed", "x".repeat(20_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" }, true),
    toolResult("not-saved", "x".repeat(20_000), {}),
    toolResult("short", "x".repeat(100), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000002.json" }),
    { role: "user", content: "continue", timestamp: 10 }
  ] as AgentMessage[];
  assert.equal(pruneLargeHistoricalToolResults(history).messages, history);
});

test("does not compress results from the current turn", () => {
  const history = [
    { role: "user", content: "current request", timestamp: 1 },
    toolResult("current", "x".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" })
  ] as AgentMessage[];
  assert.equal(pruneLargeHistoricalToolResults(history).messages, history);
});

test("a zero recent-result allowance leaves no historical results protected", () => {
  const history = [
    toolResult("old", "x".repeat(60_000), { mcpResultArtifactPath: ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json" }),
    { role: "user", content: "continue", timestamp: 2 }
  ] as AgentMessage[];
  const result = pruneLargeHistoricalToolResults(history, { recentToolResultsToKeep: 0 });
  assert.equal(result.stats.changedResults, 1);
});

test("installs dynamically enabled request projection and falls back safely", async () => {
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
