import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import test from "node:test";
import { resourcesDir } from "../../paths.ts";
import { planExtensionCodeMounts } from "../worker-client.ts";
import { extensionSdkMounts } from "./sdk-mounts.ts";
import { packageMountTarget } from "./mount-identity.ts";

test("relocated App and plugin entries retain their shared SDK imports", () => {
  for (const kind of ["apps", "extensions"]) {
    const packageDir = join(resourcesDir, kind, "sdk-fixture");
    const mounts = planExtensionCodeMounts(packageDir, "container");
    const entry = posix.join(mounts[0].target, "runtime/mcp.ts");
    for (const name of ["app-server.ts", "app-data-changed.ts", "pinory-host.ts"]) {
      const imported = new URL(`../../../extension-runtime/${name}`, `file://${entry}`).pathname;
      const mount = mounts.find(item => imported.startsWith(`${item.target}/`));
      assert.ok(mount, `SDK import ${imported} is not mounted`);
      assert.equal(join(mount.source, posix.relative(mount.target, imported)), join(resourcesDir, "extension-runtime", name));
      assert.ok(existsSync(join(mount.source, name)));
    }
    assert.deepEqual(mounts.slice(1), extensionSdkMounts("mapped"));
  }
});

test("host execution retains one physical SDK directory", () => {
  const sdk = join(resourcesDir, "extension-runtime");
  assert.deepEqual(extensionSdkMounts("host"), [{ source: sdk, target: sdk }]);
  assert.equal(new Set(extensionSdkMounts("mapped").map(mount => mount.target)).size, 3);
});

test("Linux extension Workers mount prepared dependencies at the package's own Node resolution root", () => {
  const packageDir = join(resourcesDir, "extensions", "cache-fixture");
  const packageTarget = packageMountTarget(packageDir);
  const dependencies = "/host/project/.pi/data/extensions/cache-fixture/dependencies/node/hash/package/node_modules";
  const mounts = planExtensionCodeMounts(packageDir, "container", packageDir, dependencies);
  assert.deepEqual(mounts.slice(0, 2), [
    { source: packageDir, target: packageTarget },
    { source: dependencies, target: `${packageTarget}/node_modules` }
  ]);
  assert.equal(mounts.some(mount => mount.source === dependencies && mount.target.includes(".pi")), false);
});
