import test from "node:test";
import assert from "node:assert/strict";
import { AgentWorkLimits } from "./agent-work-limits.ts";

test("a coordinator yields its slot to collaborators and reacquires before continuing", { timeout: 5000 }, async () => {
  const limits = new AgentWorkLimits(1, 1), signal = new AbortController().signal;
  await limits.run(process.cwd(), signal, async () => {
    assert.equal(limits.status().running, 1);
    await limits.yieldWhile(() => limits.run(process.cwd(), signal, async () => { assert.equal(limits.status().running, 1); }));
    assert.equal(limits.status().running, 1);
  });
  assert.deepEqual(limits.status(), { running: 0, queued: 0 });
});
test("queued cancellation and errors return capacity without another model run", async () => {
  const limits = new AgentWorkLimits(1, 1), controller = new AbortController(), release = await limits.acquire(process.cwd(), new AbortController().signal);
  let called = false;
  const queued = limits.run(process.cwd(), controller.signal, async () => { called = true; });
  controller.abort(new Error("cancel queued")); await assert.rejects(queued, /cancel queued/); release();
  assert.equal(called, false);
  await assert.rejects(limits.run(process.cwd(), new AbortController().signal, async () => { throw new Error("failed model"); }), /failed model/);
  assert.deepEqual(limits.status(), { running: 0, queued: 0 });
});

test("detached background waits never release the coordinator's lease", async () => {
  const limits = new AgentWorkLimits(2, 2), signal = new AbortController().signal;
  await limits.run(process.cwd(), signal, async () => {
    await limits.detached(() => limits.yieldWhile(async () => { assert.equal(limits.status().running, 1); }));
    assert.equal(limits.status().running, 1);
  });
  assert.equal(limits.status().running, 0);
});
