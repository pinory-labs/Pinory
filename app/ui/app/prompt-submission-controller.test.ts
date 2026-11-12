import assert from "node:assert/strict";
import test from "node:test";
import { PromptSubmissionController, type SubmissionView, type PromptSubmissionPorts, type PromptSubmissionRequest } from "./prompt-submission-controller.ts";

test("the send pipeline restores rejected drafts to their origin and never mutates the newly selected conversation", async () => {
  let view: SubmissionView = { projectId: "p", agentId: "a", sessionId: "", revision: 1 };
  const owner = new PromptSubmissionController(() => view);
  const request: PromptSubmissionRequest = { view, rawMessage: "hello", model: { id: "m", provider: "p", modelId: "m", input: ["text"], label: "m" },
    draft: { text: "hello", attachments: [], editTargetId: null, capabilities: [] }, thinking: "auto", cwd: ".", blank: true, clientSessionId: "new", targetId: null, contextTargetId: null, compressOldToolResults: false };
  let create!: (value: { sessionId: string }) => void;
  const events: string[] = [];
  const ports: PromptSubmissionPorts = {
    prepare: { message: async message => ({ message, images: [], optimizedCount: 0, skippedCount: 0, recentMediaCount: 0 }), capabilities: async () => [], context: async () => {} },
    transport: { create: async () => new Promise(resolve => { create = resolve; }), send: async (input, id) => { assert.equal(input.view.agentId, "a"); assert.equal(id, "created"); throw new Error("offline"); } },
    display: { preparing() {}, preparationFailed() { assert.fail("unexpected preparation failure"); }, optimistic: () => "optimistic",
      created(_request, _session, _message, current) { events.push("created:" + current); }, connect() { events.push("connect"); }, sent() { events.push("sent"); },
      failed(input, id, optimistic, error, current) { assert.equal(input.draft.text, "hello"); assert.equal(id, "created"); assert.equal(optimistic, "optimistic"); assert.match(String(error), /offline/); events.push("restore:" + current); } }
  };
  const sent = owner.submit(request, ports);
  await new Promise(resolve => setImmediate(resolve));
  view = { projectId: "different", agentId: "b", sessionId: "other", revision: 2 };
  create({ sessionId: "created" }); await sent;
  assert.deepEqual(events, ["created:false", "restore:false"]); owner.dispose();
});

test("one submission owns a view; switching Agent prevents stale publication and permits a new send", async () => {
  let view: SubmissionView = { projectId: "p", agentId: "a", sessionId: "s", revision: 1 };
  const owner = new PromptSubmissionController(() => view);
  let release!: () => void, calls = 0, stale = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = owner.run(view, async submission => { calls++; await gate; stale = !submission.current(); submission.dispatched(); });
  const pending = owner.pending(1)!;
  await owner.run(view, async () => { calls++; }); assert.equal(calls, 1);
  view = { ...view, agentId: "b", revision: 2 };
  await owner.run(view, async submission => { calls++; assert.ok(submission.current()); });
  release(); await first; assert.equal(await pending, true); assert.equal(stale, true);
  assert.equal(calls, 2); assert.equal(owner.pending(1), undefined);
  owner.dispose();
});

test("new-session identity is adopted and disposal releases stop/reconcile waiters", async () => {
  let view: SubmissionView = { projectId: "p", agentId: "a", sessionId: "", revision: 1 };
  const owner = new PromptSubmissionController(() => view);
  let release!: () => void;
  const run = owner.run(view, async submission => {
    view = { ...view, sessionId: "created" }; submission.setSession("created"); assert.ok(submission.current());
    await new Promise<void>(resolve => { release = resolve; }); assert.equal(submission.current(), false);
  });
  const pending = owner.pending(1)!; owner.dispose(); assert.equal(await pending, false);
  release(); await run;
});
