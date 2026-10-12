import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pi-browser-jobs-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const { JobManager } = await import(`../../resources/extensions/pinory-browser/lib/jobs.mjs?jobs=${Date.now()}`);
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

async function waitForStatus(jobManager, id, expected) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const job = jobManager.status(id);
    if (job.status === expected) return job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`job did not reach ${expected}`);
}
