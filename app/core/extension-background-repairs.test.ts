import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BackgroundRegistrationRepairs } from "./extension-background-repairs.ts";

test("a failed registration database has an independent durable repair outbox, survives restart, and retries no business write", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-repair-outbox-")); let now = Date.now(), calls = 0, failed = true;
  t.mock.method(Date, "now", () => now);
  const owner = { projectDir: root, extensionId: "fixture", extensionKind: "plugin" as const };
  const enqueue = async () => { calls++; if (failed) throw new Error("registry unavailable"); };
  let repairs = new BackgroundRegistrationRepairs(root, enqueue);
  try {
    await repairs.start(); repairs.defer(owner, "registry unavailable"); await repairs.stop();
    repairs = new BackgroundRegistrationRepairs(root, enqueue); await repairs.start();
    now += 1000; await repairs.drain(); assert.equal(calls, 1); assert.equal(readdirSync(root).length, 1);
    await repairs.drain(); assert.equal(calls, 1, "respect backoff");
    failed = false; now += 2000; await repairs.drain(); assert.equal(calls, 2);
    assert.deepEqual(readdirSync(root), []);
    now += 100000; await repairs.drain(); assert.equal(calls, 2, "an empty outbox never polls extensions");
  } finally { await repairs.stop(); rmSync(root, { recursive: true, force: true }); }
});

test("forgetting an in-flight repair waits for enqueue and cannot recreate the repair on failure", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-repair-forget-")); let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let release!: () => void, entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const owner = { projectDir: root, extensionId: "fixture", extensionKind: "plugin" as const };
  const repairs = new BackgroundRegistrationRepairs(root, async () => { entered(); await gate; throw new Error("late failure"); });
  try {
    await repairs.start(); repairs.defer(owner, "unavailable"); now += 1000;
    const drain = repairs.drain(); await started;
    let forgotten = false;
    const forget = repairs.forget(owner).then(() => { forgotten = true; });
    await Promise.resolve(); assert.equal(forgotten, false);
    release(); await Promise.all([drain, forget]);
    assert.deepEqual(readdirSync(root), []);
    now += 600_000; await repairs.drain(); assert.deepEqual(readdirSync(root), []);
  } finally { release(); await repairs.stop(); rmSync(root, { recursive: true, force: true }); }
});
