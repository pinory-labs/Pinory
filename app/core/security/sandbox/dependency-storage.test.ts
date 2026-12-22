import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { captureDependencyUse, reserveExtensionDependencyChanges, retainDependencyUses } from "../../extension-dependency-lifecycle.ts";
import { dependencyStorage } from "./dependency-storage.ts";
import { extensionDependencyPath, extensionDependencyTarget } from "./extension-data-storage.ts";

for (const [platform, filesystem, external] of [
  ["win32", 0, true], ["darwin", 0, true], ["linux", 0xef53, false], ["linux", 0x01021997, true]
] as const) {
  test(`${platform} ${filesystem}: native and isolated stores share identity, not foreign leases`, t => {
    const root = mkdtempSync(join(tmpdir(), "pinory-store-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const options = { platform, statfs: () => filesystem };
    const native = dependencyStorage(root, "native", options).extension("test", "app");
    const project = dependencyStorage(root, "container", options);
    const isolated = project.extension("test", "app");
    const other = dependencyStorage(join(root, "other"), "container", options).extension("test", "app");
    const path = extensionDependencyPath(root, "test", "app");
    const key = `linux-${process.arch}`;
    assert.deepEqual(native.mount, { source: path, target: path });
    assert.equal(isolated.mount.target, extensionDependencyTarget("test", "app"));
    assert.equal(isolated.path, path);
    assert.equal(project.images, external);
    assert.equal(isolated.mount.source !== path, external);
    assert.equal(isolated.matches(isolated.mount.source), true);
    assert.equal(isolated.owns(project.extension("test", "skill").mount.source), false);
    assert.equal(isolated.owns(isolated.mount.source + "/../sibling"), false);
    assert.notEqual(other.slot(), isolated.slot());
    assert.notEqual(isolated.slot(key, "python"), isolated.slot(key, "node"));
    assert.equal(existsSync(path), false, "planning a launch cannot mutate the filesystem");
    native.ensure(true);
    assert.equal(native.localDirectory(), path);
    assert.equal(isolated.localDirectory(), external ? undefined : path);
    assert.equal(native.slot() === isolated.slot(), !external);
    const node = isolated.nodeModules(key);
    const fromBot = project.resolveMount(node, true, key)!.location;
    assert.equal(fromBot.slot(key, "node"), isolated.slot(key, "node"));
    assert.equal(fromBot.slot(), isolated.slot());
    assert.equal(project.resolveMount(isolated.mount.source, false, key)!.location.slot(key, "python"),
      isolated.slot(key, "python"));
    assert.equal(project.resolveMount(node, false, key), undefined);
    assert.equal(project.resolveMount(node + "/else", true, key), undefined);
    assert.equal(project.resolveMount(node, true, "linux-other"), undefined);
    const opposite = dependencyStorage(root, "container", { platform: external ? "linux" : "win32", statfs: () => 0xef53 });
    assert.equal(opposite.resolveMount(node, true, key), undefined);
    assert.equal(opposite.resolveMount(isolated.mount.source, false, key), undefined);
    if (!external) assert.equal(project.resolveMount(other.nodeModules(key), true, key), undefined);
    const slots = isolated.removalSlots();
    for (const binding of [native, fromBot]) {
      const release = retainDependencyUses([captureDependencyUse(binding.slot())]);
      try { assert.throws(() => reserveExtensionDependencyChanges(slots), /正在使用/); }
      finally { release(); }
    }
    reserveExtensionDependencyChanges(slots)();
  });
}

test("image writes are serialized for one extension only, and a failed writer releases the queue", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-image-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const create = (id: string) => dependencyStorage(root, "container", { platform: "win32" }).extension(id, "app");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  const first = create("demo").publish(async () => { order.push("node"); await gate; throw new Error("interrupted"); });
  const second = create("demo").publish(async () => { order.push("python"); });
  await create("other").publish(async () => { order.push("other"); });
  assert.deepEqual(order, ["node", "other"]);
  release();
  await assert.rejects(first, /interrupted/);
  await second;
  assert.deepEqual(order, ["node", "other", "python"]);
});
