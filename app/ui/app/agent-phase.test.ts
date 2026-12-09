import assert from "node:assert/strict";
import test from "node:test";
import { pendingToolActivity, transitionAgentPhase, type AgentPhase } from "./agent-phase.ts";

test("PiAgent low-level run completion does not settle the session-level turn", () => {
  const waiting = transitionAgentPhase(null, { type: "agent_start" }, 10);
  assert.deepEqual(waiting, { kind: "waiting_model" });
  assert.deepEqual(transitionAgentPhase(waiting, { type: "agent_end", willRetry: true }, 11), waiting);
  assert.deepEqual(transitionAgentPhase(waiting, { type: "auto_retry_start", attempt: 2, maxAttempts: 3, delayMs: 500 }, 20),
    { kind: "retrying", attempt: 2, maxAttempts: 3, waitUntil: 520 });
  assert.deepEqual(transitionAgentPhase(waiting, { type: "agent_settled" }, 30), null);
});

test("tool execution and MCP progress return to model-waiting state", () => {
  let phase = transitionAgentPhase(null, { type: "tool_execution_start", toolCallId: "1", toolName: "search" }, 100);
  assert.deepEqual(phase, { kind: "running_tools", tools: [{ id: "1", name: "search", startedAt: 100, status: "running" }] });
  phase = transitionAgentPhase(phase, { type: "tool_execution_update", toolCallId: "1", toolName: "search", partialResult: {
    details: { mcp: true, progress: 2, total: 4, message: "Searching" }
  } }, 200);
  assert.deepEqual(phase, { kind: "running_tools", tools: [{ id: "1", name: "search", startedAt: 100, status: "running",
    progress: 2, total: 4, message: "Searching" }] });
  assert.deepEqual(transitionAgentPhase(phase, { type: "tool_execution_end", toolCallId: "1", toolName: "search" }, 300),
    { kind: "waiting_model" });
});

test("hidden plan tool does not replace the user-facing model status", () => {
  const waiting = { kind: "waiting_model" } as const;
  assert.equal(transitionAgentPhase(waiting, { type: "tool_execution_start", toolCallId: "p", toolName: "turn_plan" }, 1, "turn_plan"), waiting);
});

test("provider start events keep waiting status until actual streamed content arrives", () => {
  const waiting = { kind: "waiting_model", stage: "response_headers" } as const;
  assert.deepEqual(transitionAgentPhase(waiting, { type: "message_update", assistantMessageEvent: { type: "start" } }, 1), waiting);
  assert.deepEqual(transitionAgentPhase(waiting, { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "reasoning" } }, 2), waiting);
  assert.deepEqual(transitionAgentPhase(null, { type: "message_end", message: { role: "assistant" } }, 3), { kind: "waiting_model" });
});

test("a partially generated tool call stays waiting until its own execution starts", () => {
  const waiting = transitionAgentPhase({ kind: "waiting_model" }, {
    type: "model_request_stage", stage: "first_toolcall_delta"
  });
  assert.deepEqual(pendingToolActivity(waiting, "account-list", true), { state: "waiting", status: "Waiting to run" });
  const running = transitionAgentPhase(waiting, { type: "tool_execution_start", toolCallId: "environment", toolName: "browser_environment" }, 100);
  assert.deepEqual(pendingToolActivity(running, "account-list", true), { state: "waiting", status: "Waiting to run" });
  assert.deepEqual(pendingToolActivity(running, "environment", true, 2100), { state: "running", status: "Running · 2s" });
  assert.deepEqual(pendingToolActivity(null, "account-list", false), { state: "waiting", status: "No result returned" });
});

test("tool and custom messages do not change the PiAgent model/tool phase", () => {
  const running: AgentPhase = { kind: "running_tools", tools: [{ id: "tool-1", name: "search", startedAt: 10, status: "running" }] };
  assert.equal(transitionAgentPhase(running, { type: "message_start", message: { role: "toolResult" } }, 20), running);
  assert.equal(transitionAgentPhase(running, { type: "message_end", message: { role: "toolResult" } }, 30), running);
  assert.equal(transitionAgentPhase(running, { type: "message_end", message: { role: "custom" } }, 40), running);
  assert.deepEqual(transitionAgentPhase(running, { type: "message_start", message: { role: "assistant" } }, 50),
    { kind: "waiting_model" });
});
