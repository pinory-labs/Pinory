import assert from "node:assert/strict";
import test from "node:test";
import { CollaborationController, type CollaborationContext, type CollaborationTaskSummary } from "./collaboration-controller.ts";
import type { CollaborationTask } from "../../shared/collaboration.ts";
const context = (sessionId = "s", hasActivities = true): CollaborationContext => ({ projectId: "p", agentId: "a", sessionId, hasActivities, agentRunning: false });
const summary = { id: "task", sourceProjectId: "p", sourceAgentId: "a", sourceSessionId: "s", messageId: "call", status: "running" } as CollaborationTaskSummary;
const task = { ...summary, branches: [] } as unknown as CollaborationTask;
const activity = { callId: "call", agentIds: [], keys: ["check"], instruction: "check" };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test("no collaboration makes no requests; current session uses one filtered query and no Agent discovery", async () => {
  const calls: string[] = [];
  const controller = new CollaborationController((async url => { calls.push(String(url)); return Response.json({ tasks: [] }); }) as typeof fetch);
  try {
    controller.start(); controller.setContext(context("s", false)); await flush(); assert.equal(calls.length, 0);
    controller.setContext(context()); await controller.refresh();
    assert.equal(calls.length, 1);
    const query = new URL(calls[0], "http://fixture").searchParams;
    assert.equal(query.get("sessionId"), "s"); assert.equal(query.get("agentId"), "a");
    controller.setContext({ ...context() }); await flush(); assert.equal(calls.length, 1);
  } finally { controller.stop(); }
});

test("details are read only on click, then collapse drops them and does not reload the list", async () => {
  const calls: string[] = [];
  const controller = new CollaborationController((async url => { calls.push(String(url)); return Response.json(String(url).includes("&id=") ? { task } : { tasks: [summary] }); }) as typeof fetch);
  try {
    controller.start(); controller.setContext(context()); await controller.refresh();
    assert.deepEqual(controller.getSnapshot().details, {}); assert.equal(calls.length, 1);
    await controller.openActivity(activity);
    assert.equal(calls.length, 2); assert.equal(controller.getSnapshot().details.call.task?.id, "task");
    controller.closeDetail("call"); assert.deepEqual(controller.getSnapshot().details, {});
    await controller.openActivity({ ...activity, taskId: "task" }); assert.equal(calls.length, 3);
  } finally { controller.stop(); }
});

test("a conversation switch aborts old requests and ignores late detail responses", async () => {
  let respond!: (response: Response) => void;
  let signal!: AbortSignal;
  const controller = new CollaborationController((async (url, options) => String(url).includes("&id=")
    ? new Promise<Response>(resolve => { respond = resolve; signal = options!.signal as AbortSignal; }) : Response.json({ tasks: [] })) as typeof fetch);
  try {
    controller.start(); controller.setContext(context()); await controller.refresh();
    const pending = controller.openActivity({ ...activity, taskId: "task" });
    controller.setContext(context("other")); assert.equal(signal.aborted, true);
    respond(Response.json({ task })); await pending;
    assert.deepEqual(controller.getSnapshot().details, {});
  } finally { controller.stop(); }
});

test("record ownership is checked before presenting a detail", async () => {
  const controller = new CollaborationController((async url => Response.json(String(url).includes("&id=")
    ? { task: { ...task, sourceSessionId: "other" } } : { tasks: [] })) as typeof fetch);
  try {
    controller.start(); controller.setContext(context()); await controller.openActivity({ ...activity, taskId: "task" });
    assert.equal(controller.getSnapshot().details.call.task, null); assert.match(controller.getSnapshot().details.call.error, /does not belong to the current conversation/);
  } finally { controller.stop(); }
});

test("only unfinished visible work polls; closing, hiding, finishing and disposal release reads", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0, status = "running";
  const controller = new CollaborationController((async url => { reads++; return Response.json(String(url).includes("&id=")
    ? { task: { ...task, status } } : { tasks: [{ ...summary, status }] }); }) as typeof fetch);
  try {
    controller.start(); controller.setContext(context()); await controller.refresh(); assert.equal(reads, 1);
    await controller.openActivity(activity); assert.equal(reads, 2);
    controller.closeDetail("call"); t.mock.timers.tick(5000); await flush(); assert.equal(reads, 3, "collapsed work only reads summaries");
    controller.setVisible(false); t.mock.timers.tick(20000); await flush(); assert.equal(reads, 3);
    controller.setVisible(true); await controller.refresh(); assert.equal(reads, 4);
    status = "completed"; t.mock.timers.tick(5000); await flush(); assert.equal(reads, 5);
    t.mock.timers.tick(20000); await flush(); assert.equal(reads, 5, "finished work stops polling");
    controller.stop(); t.mock.timers.tick(20000); await flush(); assert.equal(reads, 5);
  } finally { controller.stop(); }
});

test("stopping a branch submits once and late responses cannot affect another conversation", async () => {
  let respond!: (response: Response) => void, writes = 0;
  const controller = new CollaborationController((async (url, options) => {
    if (options?.method === "POST") { writes++; return new Promise<Response>(resolve => { respond = resolve; }); }
    return Response.json(String(url).includes("&id=") ? { task } : { tasks: [summary] });
  }) as typeof fetch);
  try {
    controller.start(); controller.setContext(context()); await controller.refresh(); await controller.openActivity(activity);
    const pending = controller.cancel("call", "branch"); await controller.cancel("call", "branch"); assert.equal(writes, 1);
    controller.setContext(context("other")); respond(Response.json({ task })); await pending;
    assert.deepEqual(controller.getSnapshot().details, {}); assert.equal(controller.getSnapshot().busy, false);
  } finally { controller.stop(); }
});

test("several expanded calls keep independent records; collapse aborts only that detail", async () => {
  let late!: (response: Response) => void, signal!: AbortSignal;
  const controller = new CollaborationController((async (url, options) => {
    const id = new URL(String(url), "http://fixture").searchParams.get("id");
    if (id === "slow") return new Promise<Response>(resolve => { late = resolve; signal = options!.signal as AbortSignal; });
    return Response.json(id ? { task: { ...task, id } } : { tasks: [] });
  }) as typeof fetch);
  try {
    controller.start(); controller.setContext(context()); await controller.refresh();
    await controller.openActivity({ ...activity, taskId: "one" });
    const pending = controller.openActivity({ ...activity, callId: "second", taskId: "slow" });
    controller.closeDetail("second"); assert.equal(signal.aborted, true);
    late(Response.json({ task: { ...task, id: "slow" } })); await pending;
    assert.equal(controller.getSnapshot().details.call.task?.id, "one");
    assert.equal(controller.getSnapshot().details.second, undefined);
    await controller.openActivity({ ...activity, callId: "second", taskId: "two" });
    assert.equal(controller.getSnapshot().details.call.task?.id, "one");
    assert.equal(controller.getSnapshot().details.second.task?.id, "two");
  } finally { controller.stop(); }
});

test("expanded work refreshes through the shared timer and stops after the final record", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0, status = "running";
  const controller = new CollaborationController((async url => {
    reads++;
    return Response.json(String(url).includes("&id=") ? { task: { ...task, status } } : { tasks: [{ ...summary, status }] });
  }) as typeof fetch);
  try {
    controller.start(); controller.setContext(context()); await controller.refresh(); await controller.openActivity(activity);
    assert.equal(reads, 2); assert.equal(controller.getSnapshot().details.call.revision, 1);
    t.mock.timers.tick(5000); await flush(); assert.equal(reads, 4);
    assert.equal(controller.getSnapshot().details.call.revision, 2);
    status = "completed"; t.mock.timers.tick(5000); await flush();
    assert.equal(reads, 6); assert.equal(controller.getSnapshot().details.call.task?.status, "completed");
    t.mock.timers.tick(20000); await flush(); assert.equal(reads, 6);
  } finally { controller.stop(); }
});

test("hiding an unfinished first detail cancels the read and reopening resumes it without a stale loading state", async () => {
  let late!: (response: Response) => void, signal!: AbortSignal, detailReads = 0;
  const controller = new CollaborationController((async (url, options) => {
    if (!String(url).includes("&id=")) return Response.json({ tasks: [summary] });
    if (++detailReads > 1) return Response.json({ task });
    return new Promise<Response>(resolve => { late = resolve; signal = options!.signal as AbortSignal; });
  }) as typeof fetch);
  try {
    controller.start(); controller.setContext(context()); await controller.refresh();
    const pending = controller.openActivity(activity); controller.setVisible(false);
    assert.equal(signal.aborted, true); assert.equal(controller.getSnapshot().details.call.loading, false);
    late(Response.json({ task: { ...task, id: "stale" } })); await pending;
    assert.equal(controller.getSnapshot().details.call.task, null);
    controller.setVisible(true); await controller.refresh();
    assert.equal(controller.getSnapshot().details.call.task?.id, "task"); assert.equal(detailReads, 2);
  } finally { controller.stop(); }
});
