import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installRuntimeComponent, runtimeComponent, runtimeComponentDirectory, runtimeComponents, runtimeComponentSupports } from "./runtime-catalog.mjs";

test("the managed runtime catalog is the source of supported targets, official origins and destinations", () => {
  assert.deepEqual(runtimeComponents.map(component => component.id), [
    "node", "python", "go", "dotnet", "dotnet-aspnetcore", "dotnet-sdk", "tools/rg", "tools/fd"
  ]);
  for (const component of runtimeComponents) {
    assert.ok(Object.isFrozen(component));
    assert.ok(Object.isFrozen(component.origins));
    assert.ok(component.origins.every(origin => /^https:\/\/[a-z0-9.-]+$/.test(origin)));
    assert.ok(component.targets.length > 0);
    for (const target of component.targets) {
      const [platform, arch] = target.split("-");
      assert.equal(runtimeComponentSupports(component.id, platform, arch), true);
      assert.equal(runtimeComponentDirectory(component.id, "1.2.3", platform, arch),
        `${component.directory}/1.2.3/${target}`);
    }
  }
  assert.equal(runtimeComponent("not-allowlisted"), undefined);
});

test("component destinations reject unknown targets and unresolved version requirements", () => {
  assert.throws(() => runtimeComponentDirectory("node", "latest", "linux", "x64"), /version/);
  assert.throws(() => runtimeComponentDirectory("tools/rg", "1.2.3", "freebsd", "x64"), /Unsupported runtime component target/);
});

test("Go toolchain installation uses the caller's allowlisted downloader", async () => {
  const runtime = mkdtempSync(join(tmpdir(), "pinory-catalog-go-"));
  const requested = [];
  const blocked = new Error("blocked by catalog download policy");
  try {
    await assert.rejects(installRuntimeComponent({
      id: "go", version: "1.0.0", platform: "linux", arch: "x64",
      layout: { runtime }, env: {},
      download: async input => {
        requested.push(String(input));
        throw blocked;
      }
    }), error => error === blocked);
    assert.deepEqual(requested, ["https://go.dev/dl/?mode=json&include=all"]);
  } finally {
    rmSync(runtime, { recursive: true, force: true });
  }
});
