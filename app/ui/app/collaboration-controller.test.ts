import assert from "node:assert/strict";
import test from "node:test";
import { CollaborationController, type CollaborationContext, type CollaborationTaskSummary } from "./collaboration-controller.ts";
import type { CollaborationTask } from "../../shared/collaboration.ts";
const context = (projectId = "a", view: CollaborationContext["view"] = null): CollaborationContext => ({ projectId, view, sessionId: "s" });
const summary = { id: "task", sourceProjectId: "a", sourceSessionId: "s", title: "合作", members: [], status: "running" } as unknown as CollaborationTaskSummary;
const task = { ...summary, branches: [{ sessionId: "work-session" }] } as unknown as CollaborationTask;
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test("cooperation renders Agent model preferences as labels for local and API data", async () => {
  const agents = [{ id: "one", name: "默认", model: { mode: "inherit" as const } },
    { id: "two", name: "指定", model: { mode: "select" as const, provider: "provider", modelId: "model" } }];
  for (const supplied of [true, false]) {
    const controller = new CollaborationController(() => {}, (async () => Response.json({ agents })) as typeof fetch);
    try {
      controller.start(); controller.setContext({ ...context("a", "tasks"), ...(supplied ? { agents } : {}) });
      await flush();
      assert.deepEqual(controller.getSnapshot().agents.map(agent => agent.modelLabel), ["使用项目默认模型", "provider / model"]);
    } finally { controller.stop(); }
  }
});

test("one context update loads each resource once and unchanged renders do not reload", async () => {
  const calls: string[] = [];
  const controller = new CollaborationController(() => {}, (async url => {
    calls.push(String(url));
    return Response.json(String(url).includes("/tasks?") ? { tasks: [] } : { agents: [{ id: "a", name: "A" }] });
  }) as typeof fetch);
  controller.start(); controller.setContext(context());
  await controller.refresh(); await flush();
  assert.equal(calls.length, 2);
  controller.setContext({ ...context() });
  await flush(); assert.equal(calls.length, 2);
  controller.stop();
});

test("switching Agents on the same project refreshes ownership; more history loads only on request", async () => {
  const calls: string[] = [];
  const controller = new CollaborationController(() => {}, (async url => {
    const target = String(url); calls.push(target);
    const count = Number(new URL(target, "http://fixture").searchParams.get("limit")) || 64;
    return Response.json(target.includes("/tasks?") ? { tasks: Array.from({ length: count }, (_, n) => ({ ...summary, id: String(n) })) } : { agents: [] });
  }) as typeof fetch);
  try {
    controller.start(); controller.setContext({ ...context("a", "tasks"), agentId: "one" }); await controller.refresh();
    assert.equal(controller.getSnapshot().tasks.length, 64); assert.equal(controller.getSnapshot().hasMore, true);
    controller.loadMore(); await controller.refresh(); assert.equal(controller.getSnapshot().tasks.length, 128);
    controller.setContext({ ...context("a", "tasks"), agentId: "two" }); await controller.refresh();
    assert.equal(controller.getSnapshot().tasks.length, 64);
    assert.ok(calls.some(url => url.includes("agentId=two")));
  } finally { controller.stop(); }
});

test("project switches abort old requests and discard even late successful responses", async () => {
  const pending: Array<{ url: string; signal: AbortSignal; respond: (value: Response) => void }> = [];
  const controller = new CollaborationController(() => {}, ((url, options) => new Promise<Response>(respond => {
    pending.push({ url: String(url), signal: options!.signal as AbortSignal, respond });
  })) as typeof fetch);
  controller.start(); controller.setContext(context("a"));
  controller.setContext(context("b"));
  assert.equal(pending.slice(0, 2).every(request => request.signal.aborted), true);
  for (const request of pending.slice(2)) request.respond(Response.json(request.url.includes("/tasks?") ? { tasks: [] } : { agents: [{ id: "b", name: "B" }] }));
  await controller.refresh(); await flush();
  for (const request of pending.slice(0, 2)) request.respond(Response.json(request.url.includes("/tasks?") ? { tasks: [summary] } : { agents: [{ id: "a", name: "A" }] }));
  await flush();
  assert.equal(controller.getSnapshot().agents[0].id, "b");
  assert.deepEqual(controller.getSnapshot().tasks, []);
  controller.stop();
});



test("delete confirmation dispatches once and late results cannot delete sessions in another project", async () => {
  let finish!: (value: Response) => void, writes = 0;
  const deleted: string[][] = [];
  const controller = new CollaborationController(sessions => deleted.push(sessions), (async (url, options) => {
    if (options?.method === "POST") { writes++; return new Promise<Response>(resolve => { finish = resolve; }); }
    return Response.json(String(url).includes("&id=") ? { task } : String(url).includes("/tasks?") ? { tasks: [] } : { agents: [] });
  }) as typeof fetch);
  controller.start(); controller.setContext(context("a", "tasks"));
  await controller.openTask(summary);
  const deleting = controller.remove(); await controller.remove();
  assert.equal(writes, 1);
  controller.setContext(context("b")); finish(Response.json({ ok: true })); await deleting;
  assert.deepEqual(deleted, []); assert.equal(controller.getSnapshot().busy, false);
  controller.stop();
});

test("polling stops while hidden and on disposal; restarting keeps one active generation", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  const controller = new CollaborationController(() => {}, (async url => {
    reads++; return Response.json(String(url).includes("/tasks?") ? { tasks: [summary] } : { agents: [] });
  }) as typeof fetch);
  controller.start(); controller.setContext(context()); await controller.refresh();
  controller.setVisible(false); const hiddenReads = reads;
  t.mock.timers.tick(20_000); await flush(); assert.equal(reads, hiddenReads);
  controller.setVisible(true); await controller.refresh();
  controller.stop(); const stoppedReads = reads;
  t.mock.timers.tick(20_000); await flush(); assert.equal(reads, stoppedReads);
  controller.start(); controller.setContext(context()); await controller.refresh();
  assert.equal(reads, stoppedReads + 2);
  controller.stop();
});

test("age cleanup requires confirmation, sends once with scope and discards results after a switch", async () => {
  let finish!: (value: Response) => void;
  const writes: unknown[] = [], deleted: string[][] = [];
  const controller = new CollaborationController(sessions => deleted.push(sessions), (async (url, options) => {
    if (options?.method === "POST") { writes.push(JSON.parse(String(options.body))); return new Promise<Response>(resolve => { finish = resolve; }); }
    return Response.json(String(url).includes("/tasks?") ? { tasks: [] } : { agents: [] });
  }) as typeof fetch);
  controller.start(); controller.setContext({ ...context("a", "tasks"), agentId: "one" });
  await controller.cleanup(); assert.equal(writes.length, 0);
  controller.setConfirmCleanup(true); controller.setCleanupDays("0"); await controller.cleanup(); assert.equal(writes.length, 0);
  controller.setCleanupDays("45"); const pending = controller.cleanup(); await controller.cleanup();
  assert.deepEqual(writes, [{ projectId: "a", action: "cleanup", days: 45, agentId: "one" }]);
  finish(Response.json({ deleted: 1, sessionIds: ["work"], failed: [] })); await pending;
  assert.deepEqual(deleted, [["work"]]); assert.equal(controller.getSnapshot().busy, false);
  controller.setAll(true); await controller.refresh(); controller.setConfirmCleanup(true);
  const stale = controller.cleanup(); controller.setContext(context("b"));
  finish(Response.json({ deleted: 1, sessionIds: ["stale"], failed: [] })); await stale;
  assert.deepEqual(deleted, [["work"]]); assert.equal(controller.getSnapshot().cleanupNotice, "");
  controller.stop();
});
