import assert from "node:assert/strict";
import test from "node:test";
import { captureDependencyUse, changeExtensionDependencies, extensionDependencySlot, retainDependencyUses, pendingDependencyChange } from "./extension-dependency-lifecycle.ts";

test("waiting for the same project install is cancellable and never shares another launch plan", async () => {
  const slot = extensionDependencySlot("/store/linux-x64/node", "a");
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const first = changeExtensionDependencies(slot, async () => {
    await gate;
    return { privateLaunch: true };
  });
  const controller = new AbortController();
  const cancelled = pendingDependencyChange(slot, controller.signal)!;
  const waiting = pendingDependencyChange(slot)!;
  assert.ok(waiting);
  assert.equal(pendingDependencyChange(extensionDependencySlot("/store/linux-x64/node", "b")), undefined);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  finish();
  assert.equal(await waiting, undefined);
  assert.deepEqual(await first, { privateLaunch: true });
  assert.equal(pendingDependencyChange(slot), undefined);
  await assert.rejects(changeExtensionDependencies(slot, async () => { throw Error("install failed"); }), /install failed/);
  assert.equal(pendingDependencyChange(slot), undefined);
});

test("dependency updates cannot replace an active process's files and stale launch plans cannot start", async () => {
  const slot = extensionDependencySlot("/pinory/extension-data/fixture/dependencies/linux-x64/node", "project-a");
  const old = captureDependencyUse(slot);
  const finishA = retainDependencyUses([old, old]);
  const finishB = retainDependencyUses([old]);
  await assert.rejects(changeExtensionDependencies(slot, async () => assert.fail("active consumers exist")), /正在使用/);
  finishA(); finishA();
  await assert.rejects(changeExtensionDependencies(slot, async () => assert.fail("second consumer still active")), /正在使用/);
  finishB();

  let next;
  await changeExtensionDependencies(slot, async () => {
    next = captureDependencyUse(slot);
    assert.throws(() => retainDependencyUses([next!]), { code: "PREPARED_ARTIFACT_UNAVAILABLE" });
    // The same volume path physically belongs to a different project here.
    const other = extensionDependencySlot("/pinory/extension-data/fixture/dependencies/linux-x64/node", "project-b");
    retainDependencyUses([captureDependencyUse(other)])();
  });
  assert.throws(() => retainDependencyUses([old]), { code: "PREPARED_ARTIFACT_UNAVAILABLE" });
  retainDependencyUses([next!])();
});
