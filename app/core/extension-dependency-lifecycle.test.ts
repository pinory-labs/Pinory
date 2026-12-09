import assert from "node:assert/strict";
import test from "node:test";
import { captureDependencyUse, changeExtensionDependencies, extensionDependencySlot, retainDependencyUses } from "./extension-dependency-lifecycle.ts";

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
