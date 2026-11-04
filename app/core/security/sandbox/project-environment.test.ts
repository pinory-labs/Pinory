import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { mergeProjectEnvironmentMounts, projectEnvironmentMounts } from "./project-environment.ts";
import { packageMountTarget } from "./mount-identity.ts";

test("an explicit prepared package overrides both source and access of project defaults", () => {
  const target = "/pinory/packages/fixture", data = { source: "/project/data", target: "/workspace/.pi/data/app.fixture" };
  const prepared = { source: "/pinory/extension-data/owner/dependencies/node/generation/package", target,
    preparedArtifact: { token: "12345678-1234-1234-1234-123456789012", fingerprint: "a".repeat(64) } };
  const result = mergeProjectEnvironmentMounts({
    readOnlyMounts: [{ source: "/sdk", target: "/pinory/sdk" }],
    writableMounts: [{ source: "/host-package", target }, data],
  }, { readOnlyMounts: [prepared] });
  assert.deepEqual(result.readOnlyMounts, [{ source: "/sdk", target: "/pinory/sdk" }, prepared]);
  assert.deepEqual(result.writableMounts, [data]);
});

test("explicit writable mounts also replace read-only defaults without duplicate targets", () => {
  const mount = { source: "/private-data", target: "/pinory/data/owner" };
  const result = mergeProjectEnvironmentMounts({ readOnlyMounts: [{ source: "/defaults", target: mount.target }], writableMounts: [] },
    { writableMounts: [mount] });
  assert.deepEqual(result, { readOnlyMounts: [], writableMounts: [mount] });
});

test("owned executions prepare only their assigned package and data, without discovering sibling extensions", t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-owned-environment-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const sibling = join(project, ".pi/extensions/sibling");
  mkdirSync(sibling, { recursive: true });
  writeFileSync(join(sibling, "plugin.json"), JSON.stringify({ id: "sibling" }));
  writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { sibling: { enabled: true } } } }));
  for (const kind of ["app", "plugin", "skill"] as const) {
    const packagePath = join(project, `.pi/${kind}s/selected`);
    // The host may have narrowed storage to an instance or job. Do not restore
    // the whole extension data tree from its manifest during runner startup.
    const data = join(project, `.pi/data/${kind}.selected/jobs/current`);
    mkdirSync(packagePath, { recursive: true }); mkdirSync(data, { recursive: true });
    const plan = projectEnvironmentMounts(project, {
      extensionStorage: { id: "selected", kind, packagePath, data: { project: data, default: data } }
    });
    assert.ok(plan.writableMounts.some(mount => mount.source === packagePath && mount.target === packageMountTarget(packagePath)));
    assert.ok(plan.writableMounts.some(mount => mount.source === data && mount.target === `/workspace/.pi/data/${kind}.selected/jobs/current`));
    assert.ok(![...plan.readOnlyMounts, ...plan.writableMounts].some(mount => mount.source === sibling));
    assert.ok(!existsSync(join(project, ".pi/data/plugin.sibling")), "starting an owned execution must not prepare unrelated data");
    assert.ok(!plan.writableMounts.some(mount => mount.source === join(project, `.pi/data/${kind}.selected`)));
  }
});

test("a data-only execution does not rediscover a package or widen its storage", t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-data-environment-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const data = join(project, ".pi/data/plugin.selected");
  mkdirSync(data, { recursive: true });
  const plan = projectEnvironmentMounts(project, { extensionStorage: { id: "selected", kind: "plugin", data: { project: data } } });
  assert.deepEqual(plan.writableMounts, [{ source: data, target: "/workspace/.pi/data/plugin.selected" }]);
  assert.ok(!plan.readOnlyMounts.some(mount => mount.target.startsWith("/pinory/packages/")));
});
