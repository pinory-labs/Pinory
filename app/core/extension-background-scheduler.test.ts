import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BackgroundStorage } from "./extension-background-storage.ts";
import { ExtensionBackgroundScheduler } from "./extension-background-scheduler.ts";
import type { StoredBackgroundPlan } from "./extension-background-store.ts";

test("a slow project cannot block others; concurrency is bounded and idle registry has no clock", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-background-queue-"));
  const storage = new BackgroundStorage(join(root, "work.sqlite"));
  const entered: string[] = [], releases: Array<() => void> = [];
  const scheduler = new ExtensionBackgroundScheduler(storage, async work => { entered.push(work.key); await new Promise<void>(done => releases.push(done)); }, async () => true);
  const plan = (project: string, n: number): Omit<StoredBackgroundPlan, "generation"> => ({ key: `${project}${n}`, projectKey: project, projectDir: project,
    extensionId: "fixture", extensionKind: "plugin", packagePath: "package", revision: "1", serviceId: "tick", planId: String(n), dueAt: 1, payload: {}, retry: "never" });
  try {
    await scheduler.start(); assert.equal(scheduler.status().ticking, false);
    for (let n = 0; n < 6; n++) await storage.call("upsert", plan("a", n));
    for (let n = 0; n < 2; n++) await storage.call("upsert", plan("b", n));
    await scheduler.reconcile(); await delay(25);
    assert.equal(scheduler.status().running, 4);
    assert.equal(entered.filter(key => key.startsWith("a")).length, 2);
    assert.equal(entered.filter(key => key.startsWith("b")).length, 2);
    const stop = scheduler.stop(); for (const release of releases) release(); await stop;
    assert.equal(scheduler.status().running, 0);
    assert.equal(scheduler.status().ticking, false);
  } finally { await scheduler.stop().catch(() => {}); rmSync(root, { recursive: true, force: true }); }
});

test("future-only clock does no database work, and fast completions drain the queue without waiting for another tick", { timeout: 30000 }, async t => {
  // Suppress the periodic wakeup so completion callbacks must drain the queue.
  // The observation deadline only bounds the test on a loaded build machine.
  const interval = globalThis.setInterval;
  t.mock.method(globalThis, "setInterval", (callback: (...args: any[]) => void) => interval(callback, 60_000));
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-fast-"));
  const storage = new BackgroundStorage(join(root, "work.sqlite"));
  const entered: string[] = [];
  const scheduler = new ExtensionBackgroundScheduler(storage, async work => { entered.push(work.key); }, async () => true);
  const plan = (key: string, dueAt: number): Omit<StoredBackgroundPlan, "generation"> => ({ key, projectKey: "a", projectDir: "a", extensionId: "fixture", extensionKind: "plugin", packagePath: "package", revision: "1", serviceId: "tick", planId: key, dueAt, payload: {}, retry: "never" });
  try {
    await scheduler.upsert(plan("future", Date.now() + 3600000));
    const call = t.mock.method(storage, "call", storage.call.bind(storage));
    await scheduler.pulse(); await scheduler.pulse(); assert.equal(call.mock.callCount(), 0);
    for (let n = 0; n < 20; n++) await storage.call("upsert", plan(`fast-${n}`, 1));
    await scheduler.reconcile();
    const end = Date.now() + 15000;
    while (entered.length < 20 || scheduler.status().running) { assert.ok(Date.now() < end, "completion must kick dispatch"); await delay(5); }
    assert.equal(new Set(entered).size, 20);
    await scheduler.remove(["future"]); assert.equal(scheduler.status().ticking, false);
  } finally { await scheduler.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("registration acknowledges storage while a dispatch validation is blocked", { timeout: 15000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-register-busy-"));
  const storage = new BackgroundStorage(join(root, "work.sqlite"));
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  const scheduler = new ExtensionBackgroundScheduler(storage, async () => {}, async () => { entered(); await gate; return true; });
  const plan = (key: string, dueAt: number): Omit<StoredBackgroundPlan, "generation"> => ({ key, projectKey: "a", projectDir: "a", extensionId: "fixture", extensionKind: "plugin", packagePath: "package", revision: "1", serviceId: "tick", planId: key, dueAt, payload: {}, retry: "never" });
  try {
    await scheduler.upsert(plan("active", 1)); await started;
    await scheduler.upsert(plan("future", Date.now() + 60_000));
    assert.ok(await storage.call("get", "future"), "a durable acknowledgement must not wait for an unrelated dispatch");
  } finally { release(); await scheduler.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("an invalid old Agent finalizer cannot delete a valid replacement package plan", { timeout: 15000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-stale-finalizer-")), storage = new BackgroundStorage(join(root, "work.sqlite"));
  const scheduler = new ExtensionBackgroundScheduler(storage, async () => { assert.fail("Obsolete package must not run"); }, async work => work.revision === "new");
  const plan: Omit<StoredBackgroundPlan, "generation"> = { key: "a", projectKey: "a", projectDir: "a", extensionId: "fixture", extensionKind: "plugin", packagePath: "package", revision: "old", serviceId: "tick", planId: "a", dueAt: 1, payload: {}, retry: "never" };
  try {
    await storage.call("upsert", plan); await storage.call("enqueue", "a", Date.now());
    const work = (await storage.call("queued"))[0]!; await storage.call("claim", work.executionId);
    const {receipt} = await storage.call("reserveReceipt", { agentId: "agent-one", executionId: work.executionId, stepId: "reply", projectKey: "a", extensionId: "fixture", extensionKind: "plugin", fingerprint: "one", state: {} });
    await storage.call("suspend", { id: work.executionId, requestId: receipt.id });
    await storage.call("updateReceipt", receipt.id, { ...receipt.work, status: "completed", text: "done" }); await storage.call("resumeWaiting", Date.now());
    const replacement = await storage.call("upsert", { ...plan, revision: "new", dueAt: Date.now() + 60_000 });
    await scheduler.start();
    assert.equal((await storage.call("get", "a"))!.generation, replacement.generation);
    assert.equal((await storage.call("queued")).length, 0);
  } finally { await scheduler.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("durable Agent waits release dispatch slots, remain bounded, resume without a second start and cancel outside the queue", { timeout: 15000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-wait-queue-")), storage = new BackgroundStorage(join(root, "work.sqlite"));
  const starts: string[] = [], resumed: string[] = [], cancelled: string[] = [];
  const scheduler = new ExtensionBackgroundScheduler(storage, async work => {
    if (work.continuation) { resumed.push(work.key); return; }
    if (work.projectKey === "b") { resumed.push("short-b"); return; }
    const saved = await storage.call("reserveReceipt", { agentId: "agent-one", executionId: work.executionId, stepId: "reply", projectKey: work.projectKey,
      extensionId: work.extensionId, extensionKind: work.extensionKind, fingerprint: work.key, state: {} });
    starts.push(work.key); return { waitFor: { requestId: saved.receipt.id } };
  }, async () => true, undefined, { read: async id => (await storage.call("receipt", id))?.work, cancel: async id => {
    cancelled.push(id); const receipt = (await storage.call("receipt", id))!; return { ...receipt.work, status: "cancelled" };
  } });
  const plan = (project: string, n: number): Omit<StoredBackgroundPlan, "generation"> => ({ key: `${project}${n}`, projectKey: project, projectDir: project,
    extensionId: "fixture", extensionKind: "plugin", packagePath: "package", revision: "1", serviceId: "tick", planId: String(n), dueAt: 1, payload: {}, retry: "never" });
  const until = async (condition: () => boolean | Promise<boolean>) => { const end = Date.now() + 7000;
    while (!await condition()) { assert.ok(Date.now() < end, "queue must make progress"); await delay(10); } };
  try {
    await scheduler.start();
    for (let n = 0; n < 6; n++) await storage.call("upsert", plan("a", n));
    await storage.call("upsert", plan("b", 0)); await scheduler.reconcile();
    await until(async () => (await storage.call("waiting")).length === 4 && scheduler.status().running === 0);
    assert.equal(starts.length, 4); assert.ok(resumed.includes("short-b"));
    const [waiting] = await storage.call("waiting"), receipt = (await storage.call("receipt", waiting!.requestId))!;
    await storage.call("updateReceipt", receipt.id, { ...receipt.work, status: "completed", text: "finished" });
    await delay(1100); await scheduler.pulse();
    await until(() => resumed.includes(waiting!.key) && starts.length === 5);
    assert.equal(starts.filter(key => key === waiting!.key).length, 1);
    const waits = await storage.call("waiting"); await scheduler.remove(waits.map(item => item.key));
    assert.ok(cancelled.length >= 1);
    await scheduler.remove(["a0", "a1", "a2", "a3", "a4", "a5", "b0"]);
  } finally { await scheduler.stop(); rmSync(root, { recursive: true, force: true }); }
});
