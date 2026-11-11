import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { withProjectAgent } from "./agent-context.ts";
import { captureOutbound, enableSnapshotCapture, forgetOutbound, inferFromSnapshot, preemptBackground, registerForegroundSession, wantsSnapshot, withBackgroundInference } from "./outbound-snapshot.ts";

const model = { id: "fixture", provider: "fixture", api: "openai-completions", baseUrl: "http://fixture", contextWindow: 100000 } as Parameters<StreamFn>[0];
const assistant = (content: any[] = [{ type: "text", text: "review" }]) => ({ role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: 1,
  usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as any);

test("snapshot fork preserves prefix/model/tools/cache options and appends only its review request", async t => {
  const id = "snapshot-prefix"; t.after(() => forgetOutbound(id));
  const tools = [{ name: "existing-tool", description: "unchanged", parameters: { type: "object", properties: {} } }];
  const context = { systemPrompt: "stable-prefix", messages: [{ role: "user", content: "original", timestamp: 1 }], tools } as unknown as Parameters<StreamFn>[1];
  const options = { sessionId: "cache-session", temperature: 0.2, onProviderStreamEvent: () => { throw new Error("foreground callback must not run"); } };
  let captured: any;
  const stream: StreamFn = async (selected, input, settings) => {
    captured = { selected, input, settings }; const value = createAssistantMessageEventStream();
    value.push({ type: "done", reason: "stop", message: assistant() }); return value;
  };
  enableSnapshotCapture("F:/project", id, true);
  const finish = captureOutbound(id, { projectDir: "F:/project", model, context, options, stream, busy: () => false });
  finish(assistant([{ type: "text", text: "original answer" }]));
  context.messages[0] = { role: "user", content: "later mutation", timestamp: 2 };
  let authorization = "";
  const result = await inferFromSnapshot("F:/project", { sessionId: id, prompt: "review only" }, async url => { authorization = url; });
  assert.equal(result.text, "review"); assert.equal(authorization, model.baseUrl); assert.equal(captured.selected, model);
  assert.equal(captured.input.systemPrompt, "stable-prefix"); assert.deepEqual(captured.input.tools, tools);
  assert.equal(captured.input.messages[0].content, "original"); assert.equal(captured.input.messages[1].content[0].text, "original answer");
  assert.equal(captured.input.messages[2].content, "review only"); assert.equal(captured.settings.sessionId, "cache-session");
  assert.equal(captured.settings.onProviderStreamEvent, undefined); assert.equal(captured.settings.maxTokens, 2000);
  await assert.rejects(inferFromSnapshot("F:/other", { sessionId: id, prompt: "review" }, async () => {}), /NOT_STARTED/);
  await assert.rejects(inferFromSnapshot("F:/project", { sessionId: id, prompt: "review", maxInputTokens: 10 }, async () => {}), /TOO_LARGE/);
});

test("turning capture off retains foreground priority and preempts active excerpt inference", async t => {
  const id = "excerpt-priority"; t.after(() => forgetOutbound(id));
  let busy = false;
  registerForegroundSession(id, "F:/project", () => busy);
  enableSnapshotCapture("F:/project", id, true); enableSnapshotCapture("F:/project", id, false);
  assert.equal(wantsSnapshot("F:/project", id), false);
  const pending = withBackgroundInference("F:/project", id, undefined, signal => new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })));
  preemptBackground(id); await assert.rejects(pending, /前台/);
  busy = true;
  await assert.rejects(withBackgroundInference("F:/project", id, undefined, async () => "unexpected"), /NOT_STARTED/);
  busy = false;
  await assert.rejects(withBackgroundInference("F:/other", id, undefined, async () => "unexpected"), /NOT_STARTED/);
  forgetOutbound(id);
  assert.equal(await withBackgroundInference("F:/project", id, undefined, async () => "closed-session excerpt"), "closed-session excerpt");
});

test("snapshot text review never executes returned tool calls", async t => {
  const id = "snapshot-no-tools"; t.after(() => forgetOutbound(id));
  captureOutbound(id, { projectDir: "F:/project", model, context: { messages: [] } as unknown as Parameters<StreamFn>[1], options: {}, busy: () => false,
    stream: async () => { const stream = createAssistantMessageEventStream(); stream.push({ type: "done", reason: "stop", message: assistant([{ type: "toolCall", id: "call", name: "danger", arguments: {} }]) }); return stream; } });
  await assert.rejects(inferFromSnapshot("F:/project", { sessionId: id, prompt: "review" }, async () => {}), /未执行任何工具/);
});

test("same session ID cannot read, clear or preempt another Agent's snapshot", async () => {
  const projectDir = "F:/same-project", id = "same-session";
  const run = <T>(agentId: string, action: () => T) => withProjectAgent({ projectDir, projectId: "project", agentId }, action);
  try {
    await run("a", async () => {
      enableSnapshotCapture(projectDir, id, true);
      captureOutbound(id, { projectDir, model, context: { messages: [] } as unknown as Parameters<StreamFn>[1], options: {}, busy: () => false,
        stream: async () => { const value = createAssistantMessageEventStream(); value.push({ type: "done", reason: "stop", message: assistant() }); return value; } });
    });
    await run("b", async () => {
      assert.equal(wantsSnapshot(projectDir, id), false);
      await assert.rejects(inferFromSnapshot(projectDir, { sessionId: id, prompt: "read other's context" }, async () => {}), /UNAVAILABLE/);
      forgetOutbound(id);
    });
    await run("a", async () => {
      assert.equal(wantsSnapshot(projectDir, id), true);
      assert.equal((await inferFromSnapshot(projectDir, { sessionId: id, prompt: "review" }, async () => {})).sessionId, id);
      const pending = withBackgroundInference(projectDir, id, undefined, signal => new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })));
      run("b", () => preemptBackground(id));
      preemptBackground(id); await assert.rejects(pending, /前台/);
    });
  } finally { for (const agentId of ["a", "b"]) run(agentId, () => forgetOutbound(id)); }
});
