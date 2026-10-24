import assert from "node:assert/strict";
import { test } from "node:test";
import { acquireExtensionLock, releaseExtensionLock } from "./extension-resource-locks.ts";

test("cancellation removes waiters but never unlocks a writer that has not finished", async () => {
  const controller = new AbortController();
  const first = await acquireExtensionLock("project-a/app/test", "state", controller.signal);
  let entered = false;
  const second = acquireExtensionLock("project-a/app/test", "state").then(lease => { entered = true; return lease; });
  controller.abort();
  await Promise.resolve(); assert.equal(entered, false);
  await assert.rejects(acquireExtensionLock("project-a/app/test", "state", undefined, false), /正在执行/);
  assert.throws(() => releaseExtensionLock(first, "project-b/app/test"), /another extension/);
  releaseExtensionLock(first); releaseExtensionLock(await second);
  const blocked = await acquireExtensionLock("project-a/app/test", "state");
  const waiting = new AbortController();
  const cancelled = acquireExtensionLock("project-a/app/test", "state", waiting.signal);
  waiting.abort(); await assert.rejects(cancelled);
  const other = await acquireExtensionLock("project-b/app/test", "state", undefined, false);
  releaseExtensionLock(other); releaseExtensionLock(blocked);
  releaseExtensionLock(await acquireExtensionLock("project-a/app/test", "state", undefined, false));
});
