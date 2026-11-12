import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-jobs-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const { JobManager } = await import(`../../resources/apps/pinory-browser/lib/jobs.mjs?jobs=${Date.now()}`);
const { executionNamespace } = await import("../../resources/apps/pinory-browser/lib/file-lock.mjs");
const manager = new JobManager();

test.after(async () => {
  await manager.shutdown();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("persistent browser job reports progress and result", async () => {
  const started = manager.start("test-job", { confirm: true, value: 7 }, async (context) => {
    context.reportProgress({ progress: 1, total: 2, message: "Halfway" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    context.reportProgress({ progress: 2, total: 2, message: "Done" });
    return { value: 7 };
  });
  const completed = await waitForStatus(manager, started.id, "completed");
  assert.equal(completed.progress, 2);
  assert.deepEqual(manager.status(started.id, true).result, { value: 7 });
});

test("persistent browser job can be cancelled", async () => {
  const started = manager.start("cancel-job", {}, async (context) => {
    while (true) {
      if (context.signal.aborted) {
        const error = new Error("cancelled");
        error.name = "AbortError";
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
  manager.cancel(started.id);
  const cancelled = await waitForStatus(manager, started.id, "cancelled");
  assert.equal(cancelled.message, "Cancelled");
});

test("starting another Worker does not interrupt or cancel a live owner's job", async () => {
  let finish;
  const started = manager.start("owned", {}, () => new Promise(resolve => { finish = resolve; }));
  const other = new JobManager();
  assert.equal(other.status(started.id).status, "running");
  assert.throws(() => other.cancel(started.id), { code: "BROWSER_JOB_OWNER_UNAVAILABLE" });
  finish("done");
  await waitForStatus(manager, started.id, "completed");
});

test("only proven-dead same-namespace jobs become interrupted", () => {
  for (const [suffix, owner, expected] of [
    ["dead", { pid: -1, namespace: executionNamespace() }, "interrupted"],
    ["unknown", { pid: -1, namespace: "another-container" }, "unverified"]
  ]) {
    const id = `owner-${suffix}`;
    manager.write({ id, type: "fixture", owner, status: "running" });
    const other = new JobManager();
    assert.equal(other.status(id).status, expected);
  }
});

test("failed background jobs expose actionable sanitized failure details", async () => {
  const started = manager.start("fingerprint-seed-search", {}, async () => {
    throw Object.assign(new Error("fingerprint program is missing"), { code: "BROWSER_PROGRAM_UNAVAILABLE" });
  });
  const failed = await waitForStatus(manager, started.id, "failed");
  assert.equal(failed.failure.code, "BROWSER_PROGRAM_UNAVAILABLE");
  assert.match(failed.failure.suggestion, /只有确认确实缺少才安装/);
  assert.equal(failed.owner, undefined);
  assert.equal(failed.input, undefined);
});

async function waitForStatus(jobManager, id, expected) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const job = jobManager.status(id);
    if (job.status === expected) return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`job did not reach ${expected}`);
}
