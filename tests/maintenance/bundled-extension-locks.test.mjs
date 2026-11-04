import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledExtensionLockIssues } from "../../scripts/check-bundled-extension-locks.mjs";

test("bundled packages with runtime dependencies require matching npm lockfiles", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-bundled-lock-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packageRoot = join(root, "resources/apps/example");
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "example", dependencies: { sample: "1.2.3" } }));
  assert.match(bundledExtensionLockIssues(root).join("\n"), /no package-lock\.json/);

  writeFileSync(join(packageRoot, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": {
    name: "example", dependencies: { sample: "1.0.0" }
  } } }));
  assert.match(bundledExtensionLockIssues(root).join("\n"), /dependencies\.sample does not match/);

  writeFileSync(join(packageRoot, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": {
    name: "example", dependencies: { sample: "1.2.3" }
  } } }));
  assert.deepEqual(bundledExtensionLockIssues(root), []);
});
