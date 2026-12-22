import assert from "node:assert/strict";
import test from "node:test";
import { ComposerUploadQueue } from "./workspace-attachments.ts";

test("switching composers cancels old batches and isolates pending counts even during a file read", async () => {
  const counts: number[] = [], attached: string[] = [];
  const queue = new ComposerUploadQueue(count => counts.push(count));
  let releaseOld!: () => void, releaseNext!: () => void;
  const old = new Promise<void>(resolve => { releaseOld = resolve; });
  const next = new Promise<void>(resolve => { releaseNext = resolve; });
  const reading = queue.enqueue(2, async signal => {
    await old;
    if (!signal.aborted) attached.push("old");
  });
  const queued = queue.enqueue(1, async () => { attached.push("queued"); });
  await Promise.resolve();
  queue.reset();
  const fresh = queue.enqueue(1, async () => { attached.push("new"); await next; });
  await Promise.resolve();
  assert.deepEqual(attached, ["new"]);
  releaseOld();
  await Promise.all([reading, queued]);
  assert.deepEqual(counts, [2, 3, 0, 1]);
  releaseNext();
  await fresh;
  assert.deepEqual(counts, [2, 3, 0, 1, 0]);
  assert.deepEqual(attached, ["new"]);
});

test("a failed batch does not prevent later uploads", async () => {
  const counts: number[] = [];
  const queue = new ComposerUploadQueue(count => counts.push(count));
  const failed = queue.enqueue(1, async () => { throw new Error("offline"); });
  const next = queue.enqueue(2, async signal => { assert.equal(signal.aborted, false); });
  await assert.rejects(failed, /offline/);
  await next;
  assert.deepEqual(counts, [1, 3, 2, 0]);
});
