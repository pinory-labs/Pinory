import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantTimelineBlocks, buildAssistantRenderProjection } from "./conversation-turn.ts";
import { modelFailureDetail, projectModelFailures } from "./model-failure.ts";
import { appendRuntimeMessageToList } from "./message-flow.ts";
import { groupAssistantDisplayBlocks } from "./tool-activity.ts";
import type { ChatMessage } from "./types.ts";

const user: ChatMessage = { id: "user", role: "user", text: "test" };
const failure = (id: string, errorMessage = id): ChatMessage => ({ id, role: "assistant", text: "", stopReason: "error", errorMessage });
const reply: ChatMessage = { id: "done", role: "assistant", text: "Done", stopReason: "stop", blocks: [{ type: "text", text: "Done" }] };
const project = (messages: ChatMessage[], running = false) => projectModelFailures(messages, message => message.blocks ?? [], running);

test("defers only the running turn's unresolved attempts and emits one terminal notice after settlement", () => {
  const before = failure("previous");
  const first = failure("first");
  const last = failure("last");
  const messages = [user, before, { ...user, id: "next" }, first, last];
  const active = project(messages, true);
  assert.deepEqual([...active.terminal], [[before.id, [before]]]);
  assert.deepEqual([...active.hidden], [first.id, last.id]);
  const settled = project(messages);
  assert.deepEqual([...settled.terminal], [[before.id, [before]], [last.id, [first, last]]]);
  assert.deepEqual([...settled.hidden], [first.id]);
});

test("keeps recovered errors and summaries between tool iterations and preserves the reply", () => {
  const tool: ChatMessage = {
    id: "tool", role: "assistant", text: "", stopReason: "toolUse",
    blocks: [{ type: "toolCall", toolCallId: "call", toolName: "read", input: {} }],
  };
  const summary: ChatMessage = { id: "summary", role: "system", text: "", compaction: { tokensBefore: 1000 } };
  const attempt = failure("attempt");
  const messages = [user, tool, summary, attempt, reply];
  const failures = project(messages);
  assert.deepEqual([...failures.recovered], [attempt.id]);
  assert.equal(failures.terminal.size, 0);
  const result = buildAssistantRenderProjection(messages, undefined, failures);
  const items = groupAssistantDisplayBlocks(assistantTimelineBlocks(result.blocksByAssistantId.get(tool.id)!, result.eventsByRowId.get(tool.id)));
  assert.deepEqual(items.map(item => item.kind), ["processGroup", "block"]);
  assert.deepEqual(items[0]?.kind === "processGroup" && items[0].entries.map(entry => entry.kind), ["toolGroup", "compaction", "modelRecovery"]);
  assert.equal(result.renderAnchorByAssistantId.get(reply.id), tool.id);
});

test("a cancellation, truncated answer, or streamed draft is not evidence of model recovery", () => {
  const attempt = failure("attempt");
  const messages = [user, attempt,
    { ...reply, id: "abort", stopReason: "aborted" },
    { ...reply, id: "length", stopReason: "length" },
    { ...reply, id: "draft", status: "pending" as const }];
  const result = project(messages);
  assert.equal(result.recovered.size, 0);
  assert.deepEqual(result.terminal.get(attempt.id), [attempt]);
});

test("terminal event replay does not duplicate an error-only model attempt", () => {
  const error = { ...failure("message-end", "invalid_prompt"), timestamp: "2027-01-01T00:00:00.000Z", provider: "fixture", model: "test" };
  const live = appendRuntimeMessageToList([user, error], { ...error, id: "agent-end" });
  assert.equal(live.length, 2);
  assert.equal(project(live).terminal.values().next().value?.length, 1);
  const retry = { ...error, timestamp: "2027-01-01T00:00:05.000Z", id: "retry" };
  assert.equal(project(appendRuntimeMessageToList(live, retry)).terminal.get(retry.id)?.length, 2);
});

test("provides brief reasons while preserving recorded error codes and request IDs", () => {
  for (const [raw, key] of [
    ['local API error (403): {"code":"insufficient_user_quota","message":"request id: example"}', "chatFailureQuota"],
    ["invalid_prompt: invalid_prompt", "chatFailurePrompt"],
    ["Upstream Responses stream ended without response.completed: Model stream idle timeout: 120", "chatFailureTimeout"],
    ["local API error (503)", "chatFailureUnavailable"],
    ["Input budget exceeded; compaction did not complete", "chatFailureContext"],
  ] as const) {
    assert.deepEqual(modelFailureDetail({ ...failure("attempt", raw), provider: "fixture", model: "test" }, key => key), {
      reason: key, detail: raw, model: "fixture / test",
    });
  }
});
