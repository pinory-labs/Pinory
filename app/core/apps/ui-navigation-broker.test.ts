import assert from "node:assert/strict";
import test from "node:test";
import { AppUiNavigationBroker, type AppUiScope } from "./ui-navigation-broker.ts";
import { appUiNavigationPreviousVersion, appUiNavigationVersion, type AppUiOpenEvent, type AppUiRequestEvent } from "../../shared/app-ui-navigation.ts";

const scope: AppUiScope = { instanceId: "host", userId: "owner", ownerSessionId: "login", projectId: "project",
  agentId: "agent", sessionId: "chat", clientId: "window-1234567890" };
const target = { projectId: "project", packageId: "notes", viewId: "main" };

test("close is scoped, deduplicated and distinct from open; only actual close statuses complete it", async () => {
  const broker = new AppUiNavigationBroker(), events: AppUiRequestEvent[] = [];
  const stop = broker.register(scope, event => { if (event.type !== "app_ui_cancel") events.push(event); });
  const stopOther = broker.register({ ...scope, clientId: "other-window" }, () => assert.fail("wrong window"));
  try {
    const opening = broker.open(scope, target), closing = broker.close(scope, target);
    assert.equal(closing, broker.close(scope, target)); assert.equal(events.length, 2);
    const requestId = events[1]!.requestId;
    for (const key of Object.keys(scope) as Array<keyof AppUiScope>)
      assert.equal(broker.acknowledge({ ...scope, [key]: "wrong" }, { requestId, status: "closed" }, () => assert.fail()), false, key);
    assert.throws(() => broker.acknowledge(scope, { requestId, instanceId: "view" }, () => {}), /关闭回执/);
    assert.throws(() => broker.acknowledge(scope, { requestId: events[0]!.requestId, status: "closed" }, () => {}), /打开回执/);
    broker.acknowledge(scope, { requestId, status: "confirmation_required" }, () => assert.fail("closed views have no live connection"));
    assert.deepEqual(await closing, { status: "confirmation_required", packageId: target.packageId, viewId: target.viewId });
    broker.acknowledge(scope, { requestId: events[0]!.requestId, instanceId: "view" }, () => {}); await opening;
    for (const status of ["closed", "already_closed"] as const) {
      const next = broker.close(scope, target);
      broker.acknowledge(scope, { requestId: events.at(-1)!.requestId, status }, () => assert.fail());
      assert.equal((await next).status, status);
    }
    const controller = new AbortController(), cancelled = assert.rejects(broker.close(scope, target, controller.signal), /已取消/);
    controller.abort(); await cancelled;
    const disconnected = assert.rejects(broker.close(scope, target), /已断开/); stop(); await disconnected;
  } finally { stop(); stopOther(); }
});

test("status survives a missing lease; reload needs a validated replacement or an explicit refusal in the originating window", async () => {
  const broker = new AppUiNavigationBroker(), events: AppUiRequestEvent[] = [];
  const stop = broker.register(scope, event => { if (event.type !== "app_ui_cancel") events.push(event); }, appUiNavigationVersion);
  const unrelated = broker.register({ ...scope, clientId: "other-window" }, () => assert.fail("wrong window"));
  try {
    const reading = broker.status(scope, target), reloading = broker.reload(scope, target);
    assert.deepEqual(events.map(event => event.type), ["app_ui_status", "app_ui_reload"]);
    const statusId = events[0]!.requestId, reloadId = events[1]!.requestId;
    const view = { status: "reload_required", dirty: true, busy: false } as const;
    const read = { requestId: statusId, view };
    assert.equal(broker.acknowledge({ ...scope, clientId: "other-window" }, read, () => assert.fail()), false);
    assert.throws(() => broker.acknowledge(scope, { ...read, requestId: reloadId }, () => assert.fail()), /回执/);
    broker.acknowledge(scope, read, () => assert.fail("status does not need a valid lease"));
    assert.deepEqual(await reading, { packageId: "notes", viewId: "main", ...view });
    assert.throws(() => broker.acknowledge(scope, { requestId: reloadId, status: "closed" }, () => assert.fail()), /重载回执/);
    broker.acknowledge(scope, { requestId: reloadId, status: "busy" }, () => assert.fail());
    assert.equal((await reloading).status, "busy");
    const ready = broker.reload(scope, target);
    const requestId = events.at(-1)!.requestId;
    assert.throws(() => broker.acknowledge(scope, { requestId, instanceId: "replacement" }, () => assert.fail()), /尚未开始/);
    assert.equal(broker.claimReload({ ...scope, clientId: "other-window" }, requestId, target), false);
    assert.equal(broker.claimReload(scope, requestId, { ...target, viewId: "another" }), false);
    assert.equal(broker.claimReload(scope, reloadId, target), false);
    assert.equal(broker.claimReload(scope, requestId, target), true);
    assert.equal(broker.claimReload(scope, requestId, target), false, "a reload claim can only be used once");
    broker.acknowledge(scope, { requestId, instanceId: "replacement" }, (id, received) => {
      assert.equal(id, "replacement");
      assert.deepEqual(received, target);
    });
    assert.deepEqual(await ready, { status: "ready", instanceId: "replacement", packageId: "notes", viewId: "main" });
  } finally { stop(); unrelated(); }
});

test("a pre-upgrade workspace cannot silently ignore an action or downgrade a close request", { timeout: 1000 }, async () => {
  const broker = new AppUiNavigationBroker(), events: AppUiRequestEvent[] = [];
  const stop = broker.register(scope, event => { if (event.type !== "app_ui_cancel") events.push(event); });
  const controller = new AbortController();
  try {
    const rejectsWithoutSending = /未操作 App.*刷新 Pinory 网页/;
    await Promise.all([
      assert.rejects(broker.status(scope, target, controller.signal), rejectsWithoutSending),
      assert.rejects(broker.reload(scope, target, controller.signal), rejectsWithoutSending),
      assert.rejects(broker.close(scope, target, controller.signal, undefined, { mode: "save" }), rejectsWithoutSending),
      assert.rejects(broker.close(scope, target, controller.signal, undefined, { mode: "discard" }), rejectsWithoutSending),
    ]);
    assert.equal(events.length, 0);
    const closing = broker.close(scope, target, controller.signal);
    assert.equal(events[0]?.type, "app_ui_close");
    broker.acknowledge(scope, { requestId: events[0]!.requestId, status: "confirmation_required" }, () => assert.fail());
    assert.equal((await closing).status, "confirmation_required");
  } finally { stop(); }
});

test("a workspace with the old reload dialog still supports status but does not receive a direct reload", async t => {
  const broker = new AppUiNavigationBroker(), events: AppUiRequestEvent[] = [];
  t.after(broker.register(scope, event => { if (event.type !== "app_ui_cancel") events.push(event); }, appUiNavigationPreviousVersion));
  await assert.rejects(broker.reload(scope, target), /未操作 App.*刷新 Pinory 网页/);
  assert.equal(events.length, 0);
  const reading = broker.status(scope, target);
  assert.equal(events[0]?.type, "app_ui_status");
  const view = { status: "ready", dirty: true, busy: false } as const;
  broker.acknowledge(scope, { requestId: events[0]!.requestId, view }, () => assert.fail());
  assert.deepEqual(await reading, { packageId: "notes", viewId: "main", ...view });
});

test("only an actual UI request waits for a new conversation's event channel, without polling", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const broker = new AppUiNavigationBroker();
  let connected = false;
  const waiting = broker.waitForClient(scope).then(() => { connected = true; });
  await Promise.resolve(); assert.equal(connected, false);
  const stop = broker.register(scope, () => {}); await waiting; assert.equal(connected, true);
  await broker.waitForClient(scope); stop();
  const timedOut = assert.rejects(broker.waitForClient(scope), /未连接/); t.mock.timers.tick(5_000); await timedOut;
  const controller = new AbortController();
  const cancelled = assert.rejects(broker.waitForClient(scope, controller.signal), /取消/); controller.abort(); await cancelled;
});

test("opening targets one window and completes only on a matching, validated receipt", async () => {
  const broker = new AppUiNavigationBroker(), events: AppUiOpenEvent[] = [], other: AppUiOpenEvent[] = [];
  const stop = broker.register(scope, event => { if (event.type === "app_ui_open") events.push(event); });
  const stopOther = broker.register({ ...scope, clientId: "other-window" }, event => { if (event.type === "app_ui_open") other.push(event); });
  try {
    let ready = false;
    const result = broker.open(scope, target).then(value => { ready = true; return value; });
    await Promise.resolve(); assert.equal(ready, false); assert.equal(other.length, 0);
    const reply = { requestId: events[0]!.requestId, instanceId: "view" };
    for (const key of Object.keys(scope) as Array<keyof AppUiScope>)
      assert.equal(broker.acknowledge({ ...scope, [key]: "wrong" }, reply, () => assert.fail()), false, key);
    assert.throws(() => broker.acknowledge(scope, reply, () => { throw new Error("wrong App connection"); }), /wrong App/);
    assert.equal(ready, false);
    assert.equal(broker.acknowledge(scope, reply, (instanceId, actualTarget) => {
      assert.equal(instanceId, "view"); assert.deepEqual(actualTarget, target);
    }), true);
    assert.deepEqual(await result, { status: "ready", instanceId: "view", packageId: "notes", viewId: "main" });
    assert.equal(broker.acknowledge(scope, reply, () => assert.fail()), false, "late/duplicate receipts do nothing");
  } finally { stop(); stopOther(); }
});

test("duplicates share a pending open; disconnect releases waits and never replays navigation", async () => {
  const broker = new AppUiNavigationBroker(), events: AppUiOpenEvent[] = [];
  const stop = broker.register(scope, event => { if (event.type === "app_ui_open") events.push(event); });
  const first = broker.open(scope, target), second = broker.open(scope, target);
  assert.equal(first, second); assert.equal(events.length, 1);
  const rejected = assert.rejects(first, /已断开/); stop(); await rejected;
  const newEvents: AppUiOpenEvent[] = [], stopNew = broker.register(scope, event => { if (event.type === "app_ui_open") newEvents.push(event); });
  assert.equal(newEvents.length, 0); stopNew();
  await assert.rejects(broker.open(scope, target), /没有可用/);
});

test("abort, timeout, failure and subscriber replacement release pending requests", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const broker = new AppUiNavigationBroker(), events: AppUiOpenEvent[] = [];
  const cancelled: string[] = [];
  const stop = broker.register(scope, event => { if (event.type === "app_ui_open") events.push(event); else cancelled.push(event.requestId); });
  const controller = new AbortController();
  const aborted = assert.rejects(broker.open(scope, target, controller.signal), /已取消/);
  controller.abort(); await aborted;
  assert.deepEqual(cancelled, [events[0]!.requestId], "cancellation also reaches the foreground window");
  assert.equal(broker.acknowledge(scope, { requestId: events[0]!.requestId, instanceId: "late" }, () => assert.fail()), false);
  const timedOut = assert.rejects(broker.open(scope, target, undefined, 50), /超时/);
  t.mock.timers.tick(50); await timedOut;
  const failed = assert.rejects(broker.open(scope, target), /App 初始化失败/);
  broker.acknowledge(scope, { requestId: events.at(-1)!.requestId, error: "App 初始化失败" }, () => assert.fail()); await failed;
  const replaced = assert.rejects(broker.open(scope, target), /已断开/);
  const stopReplacement = broker.register(scope, event => { if (event.type === "app_ui_open") events.push(event); }); await replaced;
  stop(); // A stale subscription cleanup cannot remove its replacement.
  const next = broker.open(scope, target);
  broker.acknowledge(scope, { requestId: events.at(-1)!.requestId, instanceId: "new" }, () => {});
  assert.equal((await next).instanceId, "new"); stopReplacement();
});
