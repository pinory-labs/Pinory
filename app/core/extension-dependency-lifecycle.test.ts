import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dependencyStorage } from "./security/sandbox/dependency-storage.ts";
import { dependencyPlatformKey } from "../../resources/extension-runtime/dependency-layout.mjs";
import { captureDependencyUse, changeExtensionDependencies, extensionDependencySlot, retainDependencyUses, pendingDependencyChange, recoverProjectDependencyInstalls, isDependencyUseCurrent } from "./extension-dependency-lifecycle.ts";

test("startup recovery leaves clean plans and active stores valid, reclaiming abandoned downloads only", async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-slot-recovery-"));
  t.after(() => rmSync(project, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(project, ".pi", "dependencies", "a".repeat(32));
  const slot = extensionDependencySlot(root), use = captureDependencyUse(slot);
  const target = join(root, dependencyPlatformKey(), "python");
  const recover = () => recoverProjectDependencyInstalls([{ path: project }]);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, ".ready"), "ready");
  await recover();
  assert.ok(isDependencyUseCurrent(use));
  const release = retainDependencyUses([use]);
  mkdirSync(join(target, ".install"));
  await recover();
  assert.ok(existsSync(join(target, ".install")));
  release();
  await recover();
  assert.equal(existsSync(join(target, ".install")), false);
  assert.ok(existsSync(join(target, ".ready")));
  assert.equal(isDependencyUseCurrent(use), false);
});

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

test("recovery discards an interrupted image write without touching the committed image or neighboring files", async t => {
  const path = mkdtempSync(join(tmpdir(), "pinory-image-recovery-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const directory = join(path, ".pi", "dependencies", "a".repeat(32));
  mkdirSync(directory, { recursive: true });
  const image = join(directory, "linux.squashfs"), partial = image + ".f49bc520-1611-4a45-88dd-159c6a02fd21.partial";
  for (const file of [image, partial, image + ".other.partial"]) writeFileSync(file, "fixture");
  await recoverProjectDependencyInstalls([{ path }]);
  assert.equal(existsSync(partial), false);
  assert.ok(existsSync(image) && existsSync(image + ".other.partial"));
});

test("startup cleanup cannot take over an image publication or a native installer in the same directory", async t => {
  const path = mkdtempSync(join(tmpdir(), "pinory-publishing-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const store = dependencyStorage(path, "container", { platform: "win32" }).extension("demo", "app");
  store.ensure(true);
  const partial = join(store.path, "linux.squashfs.f49bc520-1611-4a45-88dd-159c6a02fd21.partial");
  const target = join(store.path, dependencyPlatformKey(), "node");
  const previous = join(target, "module.previous");
  mkdirSync(previous, { recursive: true });
  writeFileSync(join(target, ".ready"), "ready");
  writeFileSync(join(previous, ".ready"), "ready");
  writeFileSync(partial, "publishing");
  await store.publish(async () => {
    await recoverProjectDependencyInstalls([{ path }]);
    assert.ok(existsSync(partial));
    assert.ok(existsSync(previous));
  });
  await recoverProjectDependencyInstalls([{ path }]);
  assert.ok(!existsSync(partial));
  assert.ok(existsSync(join(target, "module", ".ready")));
});
