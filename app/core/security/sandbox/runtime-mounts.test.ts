import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { planRuntimeAssetMounts } from "./runtime-mounts.ts";

test("runtime components get only selected directories with the same access on mapped and host layouts", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-mounts-"));
  try {
    const directories = [{ directory: "components/demo", access: "write" }, { directory: "downloads/demo", access: "write" }] as const;
    const mapped = planRuntimeAssetMounts(root, "container", directories);
    assert.deepEqual(mapped.writableMounts.map(mount => mount.target), ["/pinory/runtime/components/demo", "/pinory/runtime/downloads/demo"]);
    assert.ok(mapped.writableMounts.every(mount => mount.source !== root && existsSync(mount.source)));
    assert.equal(existsSync(join(root, "node")), false);
    const host = planRuntimeAssetMounts(root, "macos-sandbox", directories);
    assert.ok(host.writableMounts.every(mount => mount.source === mount.target));
    const read = planRuntimeAssetMounts(root, "container", [{ directory: "", access: "read" }], "/pinory/shared-runtime");
    assert.deepEqual(read.readOnlyMounts, [{ source: root, target: "/pinory/shared-runtime" }]);
    assert.deepEqual(read.writableMounts, []);
    const installation = planRuntimeAssetMounts(root, "container", [{ directory: "python/3.12.15", access: "write" }]);
    assert.deepEqual(installation.writableMounts, [{ source: join(root, "python", "3.12.15"), target: "/pinory/runtime/python/3.12.15" }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("runtime components reject whole-runtime writes, escaping paths, overlapping access and junctions", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-boundary-"));
  try {
    for (const directory of ["", "..", "a/../outside", "/outside", "C:/outside"])
      assert.throws(() => planRuntimeAssetMounts(root, "container", [{ directory, access: "write" }]));
    assert.throws(() => planRuntimeAssetMounts(root, "container", [{ directory: "", access: "read" }, { directory: "components", access: "write" }]), /overlap/);
    const outside = join(root, "outside"); mkdirSync(outside);
    symlinkSync(outside, join(root, "redirect"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => planRuntimeAssetMounts(root, "container", [{ directory: "redirect/component", access: "write" }]), /link/);
    assert.equal(existsSync(join(outside, "component")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
