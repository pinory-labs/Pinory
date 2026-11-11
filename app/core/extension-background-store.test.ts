import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ExtensionBackgroundStore, type StoredBackgroundPlan } from "./extension-background-store.ts";

const plan = (key = "a", retry: "safe" | "never" = "never"): Omit<StoredBackgroundPlan, "generation"> => ({ key, projectKey: key, projectDir: key,
  extensionId: "fixture", extensionKind: "plugin", packagePath: "package", revision: "revision", serviceId: "tick", planId: "main", dueAt: 1, payload: {}, retry });

test("old Agent ownership schemas require manual offline upgrade and are never rewritten", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-schema-")), file = join(root, "work.sqlite");
  const store = new ExtensionBackgroundStore(file); store.close();
  try {
    const db = new DatabaseSync(file); db.exec("PRAGMA user_version=2"); db.close();
    assert.throws(() => new ExtensionBackgroundStore(file), /offline data upgrade/);
    const check = new DatabaseSync(file);
    try { assert.equal(check.prepare("PRAGMA user_version").get()!.user_version, 2); } finally { check.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("durable plans deduplicate work and stale completion cannot overwrite a newer schedule", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-background-store-")), store = new ExtensionBackgroundStore(join(root, "work.sqlite"));
  try {
    store.upsert(plan()); assert.equal(store.enqueue("a", 2), true); assert.equal(store.enqueue("a", 2), false);
    const work = store.queued()[0]!; assert.equal(store.claim(work.executionId), true);
    assert.equal(store.claim(work.executionId), false);
    store.upsert({ ...plan(), dueAt: 400 });
    store.finish({ id: work.executionId, status: "succeeded", nextRunAt: 500 });
    assert.equal(store.index()[0]!.dueAt, 400);
    store.remove(["a"]); store.upsert(plan());
    store.finish({ id: work.executionId, status: "succeeded", nextRunAt: 999 });
    assert.equal(store.index()[0]!.dueAt, 1);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
test("restart preserves safe execution identity and interrupts uncertain side effects", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-background-restart-")), file = join(root, "work.sqlite");
  let store = new ExtensionBackgroundStore(file);
  try {
    for (const [key, retry] of [["a", "safe"], ["b", "never"]] as const) { store.upsert(plan(key, retry)); store.enqueue(key, 2); }
    const works = store.queued(); for (const work of works) store.claim(work.executionId);
    store.close(); store = new ExtensionBackgroundStore(file);
    assert.equal(store.queued().length, 1);
    assert.equal(store.queued()[0]!.executionId, works.find(work => work.key === "a")!.executionId);
    assert.equal(store.queued()[0]!.attempt, 1);
    assert.ok(store.status().some(row => row.state === "interrupted" && row.count === 1));
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
test("one account belongs to one project even across restart and pause", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-background-account-")), file = join(root, "work.sqlite");
  let store = new ExtensionBackgroundStore(file);
  const a = { key: "account-x", projectKey: "a", projectDir: "Project A", namespace: "service", accountId: "x" };
  try {
    const binding = store.bind(a); assert.deepEqual(store.bind(a), binding);
    store.close(); store = new ExtensionBackgroundStore(file);
    assert.throws(() => store.bind({ ...a, projectKey: "b", projectDir: "Project B" }), /already bound.*Project A/);
    store.unbind({ key: a.key, projectKey: "b" }); assert.deepEqual(store.bind(a), binding);
    store.unbind(a); assert.equal(store.bind({ ...a, projectKey: "b", projectDir: "Project B" }).projectDir, "Project B");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("safe retry waits before reusing the same identity; terminal plans and registry ownership are released", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-background-retry-")), file = join(root, "work.sqlite");
  const store = new ExtensionBackgroundStore(file); let now = 100000;
  t.mock.method(Date, "now", () => now);
  try {
    assert.throws(() => new ExtensionBackgroundStore(file), /owned/);
    store.upsert(plan("safe", "safe")); store.enqueue("safe", now);
    const work = store.queued()[0]!;
    for (const [attempt, wait] of [[0, 1000], [1, 10000]] as const) {
      assert.equal(store.claim(work.executionId), true);
      store.finish({ id: work.executionId, status: "failed", error: "temporary" });
      assert.equal(store.queued().length, 0); now += wait;
      assert.equal(store.queued()[0]!.executionId, work.executionId);
      assert.equal(store.queued()[0]!.attempt, attempt + 1);
    }
    store.claim(work.executionId); store.finish({ id: work.executionId, status: "failed" });
    assert.equal(store.plans().length, 0); assert.equal(store.index().length, 0);
    const account = { key: "same", projectKey: "a", projectDir: "a", namespace: "example", accountId: "same" };
    const old = store.bind(account); store.unbind(account); const next = store.bind(account);
    assert.ok(next.generation > old.generation, "same millisecond must not reuse a revoked generation");
  } finally { store.close(); const reopened = new ExtensionBackgroundStore(file); reopened.close(); rmSync(root, { recursive: true, force: true }); }
});

test("accepted Agent steps survive crashes before waiting is saved and never submit the same logical step twice", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-receipt-")), file = join(root, "work.sqlite");
  let store = new ExtensionBackgroundStore(file);
  try {
    store.upsert(plan()); store.enqueue("a", 2); const work = store.queued()[0]!; store.claim(work.executionId);
    const input = { agentId: "agent-one", executionId: work.executionId, stepId: "reply", projectKey: "a", extensionId: "fixture", extensionKind: "plugin" as const, fingerprint: "same", state: { businessId: "one" } };
    const accepted = store.reserveReceipt(input); assert.equal(accepted.created, true);
    assert.equal(store.reserveReceipt(input).receipt.id, accepted.receipt.id);
    assert.equal(store.reserveReceipt(input).created, false);
    assert.throws(() => store.reserveReceipt({ ...input, fingerprint: "changed" }), /cannot be changed/);
    store.close(); store = new ExtensionBackgroundStore(file);
    const resumed = store.queued()[0]!;
    assert.equal(resumed.executionId, work.executionId);
    assert.equal(resumed.continuation?.work.id, accepted.receipt.id);
    assert.equal(resumed.continuation?.work.status, "failed");
    assert.match(resumed.continuation?.work.error ?? "", /Host stopped/);
    assert.deepEqual(resumed.continuation?.state, { businessId: "one" });
    store.claim(work.executionId);
    assert.equal(store.reserveReceipt(input).created, false, "interrupted acceptance cannot start a second Agent");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("waiting releases execution, resumes from a bounded receipt, and stale or cancelled work cannot revive a plan", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-wait-")), store = new ExtensionBackgroundStore(join(root, "work.sqlite"));
  try {
    store.upsert(plan()); store.enqueue("a", 2); const work = store.queued()[0]!; store.claim(work.executionId);
    const receipt = store.reserveReceipt({ agentId: "agent-one", executionId: work.executionId, stepId: "one", projectKey: "a", extensionId: "fixture", extensionKind: "plugin", fingerprint: "one", state: { ref: 1 } }).receipt;
    assert.throws(() => store.suspend({ id: work.executionId, requestId: "someone-else" }), /execution's accepted/);
    store.suspend({ id: work.executionId, requestId: receipt.id }); assert.equal(store.waiting().length, 1);
    assert.equal(store.queued().length, 0);
    store.updateReceipt(receipt.id, { ...receipt.work, status: "completed", text: "a".repeat(100_000) });
    store.resumeWaiting(Date.now());
    const continuation = store.queued()[0]!.continuation!;
    assert.equal(continuation.work.text.length, 65_536); assert.deepEqual(continuation.work.result, { text: continuation.work.text, truncated: true });
    store.claim(work.executionId);
    const second = store.reserveReceipt({ agentId: "agent-one", executionId: work.executionId, stepId: "two", projectKey: "a", extensionId: "fixture", extensionKind: "plugin", fingerprint: "two", state: {} }).receipt;
    store.suspend({ id: work.executionId, requestId: second.id });
    assert.deepEqual(store.remove(["a"]), [second.id]);
    assert.equal(store.waiting()[0]!.cancelling, true, "a cancellation request is not completed cancellation");
    store.updateReceipt(second.id, { ...second.work, status: "cancelled" }); store.resumeWaiting(Date.now());
    assert.equal(store.waiting().length, 0); assert.equal(store.queued().length, 0); assert.equal(store.plans().length, 0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("registration repair keeps its identity and bounded backoff beyond ordinary retry limits and a restart", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-repair-")), file = join(root, "work.sqlite"); let now = 1_000_000;
  t.mock.method(Date, "now", () => now); let store = new ExtensionBackgroundStore(file);
  try {
    store.upsert({ ...plan("repair", "safe"), registration: true }); store.enqueue("repair", now);
    const work = store.queued()[0]!;
    for (let n = 0; n < 12; n++) {
      assert.equal(store.claim(work.executionId), true); store.finish({ id: work.executionId, status: "failed", error: "temporary storage failure" });
      assert.equal(store.queued().length, 0); now += Math.min(300_000, 1000 * 2 ** Math.min(n, 9));
      assert.equal(store.queued()[0]!.executionId, work.executionId);
    }
    store.close(); store = new ExtensionBackgroundStore(file);
    assert.equal(store.queued()[0]!.executionId, work.executionId);
    store.claim(work.executionId); store.finish({ id: work.executionId, status: "succeeded" });
    assert.equal(store.plans().length, 0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("rescheduling preserves an already queued Agent finalizer without overwriting the new schedule", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bg-finalizer-update-")), store = new ExtensionBackgroundStore(join(root, "work.sqlite"));
  try {
    store.upsert(plan()); store.enqueue("a", Date.now()); const work = store.queued()[0]!; store.claim(work.executionId);
    const receipt = store.reserveReceipt({ agentId: "agent-one", executionId: work.executionId, stepId: "one", projectKey: "a", extensionId: "fixture", extensionKind: "plugin", fingerprint: "one", state: { runId: "original" } }).receipt;
    store.suspend({ id: work.executionId, requestId: receipt.id });
    store.updateReceipt(receipt.id, { ...receipt.work, status: "completed", text: "done" }); store.resumeWaiting(Date.now());
    store.upsert({ ...plan(), dueAt: Date.now() + 60_000 });
    const resumed = store.queued(); assert.equal(resumed.length, 1); assert.equal(resumed[0]!.executionId, work.executionId);
    assert.equal(resumed[0]!.continuation?.state.runId, "original");
    assert.ok(store.claim(work.executionId));
    assert.throws(() => store.reserveReceipt({ agentId: "agent-one", executionId: work.executionId, stepId: "unexpected", projectKey: "a", extensionId: "fixture", extensionKind: "plugin", fingerprint: "new", state: {} }), /replaced or cancelled/);
    const newTime = store.get("a")!.dueAt;
    store.finish({ id: work.executionId, status: "succeeded", nextRunAt: null });
    assert.equal(store.get("a")!.dueAt, newTime); assert.equal(store.queued().length, 0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
