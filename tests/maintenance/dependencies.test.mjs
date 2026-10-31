import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkDependencies, dependencyIssues } from "../../scripts/check-dependencies.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pinory-dependencies-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const patch = "diff --git a/index.js b/index.js\n--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-old\n+new\n";
  const hash = createHash("sha256").update(patch).digest("hex");
  const installedLock = `lockfileVersion: '9.0'\n\npatchedDependencies:\n  'fixture@1.0.0': ${hash}\n\nimporters:\n\n  .:\n    dependencies:\n      fixture:\n        specifier: ^1.0.0\n        version: 1.0.0(patch_hash=${hash})\n\npackages:\n`;
  const lock = `---\nlockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    packageManagerDependencies:\n      pnpm:\n        specifier: 12.16.1\n        version: 12.16.1\n\npackages:\n\n---\n${installedLock}`;
  function put(file, value) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), value);
  }
  put("package.json", JSON.stringify({ packageManager: "pnpm@12.16.1", dependencies: { fixture: "^1.0.0" } }));
  put("pnpm-workspace.yaml", "packages: []\n\npatchedDependencies:\n  fixture@1.0.0: patches/fixture.patch\n");
  put("patches/fixture.patch", patch);
  put("pnpm-lock.yaml", lock);
  put("node_modules/.pnpm/lock.yaml", installedLock);
  put("node_modules/.modules.yaml", "packageManager: pnpm@12.16.1\n");
  put("node_modules/fixture/package.json", JSON.stringify({ name: "fixture", version: "1.0.0", main: "index.js" }));
  put("node_modules/fixture/index.js", "module.exports = {};\n");
  return { root, put, lock, installedLock, patch };
}

test("Windows checkout line endings do not invalidate a correct installation", t => {
  const { root, put, lock, patch } = fixture(t);
  put("pnpm-lock.yaml", lock.replaceAll("\n", "\r\n"));
  put("patches/fixture.patch", patch.replaceAll("\n", "\r\n"));
  assert.deepEqual(dependencyIssues(root), []);
  assert.equal(checkDependencies(root), true);
});

test("the installed package manager must match the version pinned by package.json", t => {
  const { root, put } = fixture(t);
  put("node_modules/.modules.yaml", "packageManager: pnpm@11.25.0\n");
  assert.match(dependencyIssues(root).join("\n"), /expected pnpm@12\.16\.1/);
});

test("missing patches fail before dependency replacement is allowed", t => {
  const { root } = fixture(t);
  rmSync(join(root, "patches/fixture.patch"));
  assert.match(dependencyIssues(root, { installation: false }).join("\n"), /patch is missing/);
  assert.match(readFileSync(join(root, "node_modules/fixture/index.js"), "utf8"), /module.exports/);
});

test("changing a patch requires a matching lock hash", t => {
  const { root, put, patch } = fixture(t);
  put("patches/fixture.patch", patch + "\n");
  assert.match(dependencyIssues(root, { installation: false }).join("\n"), /Patch changed without updating/);
});

test("matching metadata does not hide an incorrect installed version or missing entry", t => {
  const { root, put } = fixture(t);
  put("node_modules/fixture/package.json", JSON.stringify({ name: "fixture", version: "1.1.0", main: "index.js" }));
  assert.match(dependencyIssues(root).join("\n"), /Installed version differs/);
  put("node_modules/fixture/package.json", JSON.stringify({ name: "fixture", version: "1.0.0", main: "index.js" }));
  rmSync(join(root, "node_modules/fixture/index.js"));
  assert.match(dependencyIssues(root).join("\n"), /missing or incomplete/);
});

test("source input checks work before installation and stale metadata requires reinstall", t => {
  const { root, put, installedLock } = fixture(t);
  put("node_modules/.pnpm/lock.yaml", installedLock.replace("version: 1.0.0", "version: 0.9.0"));
  assert.match(dependencyIssues(root).join("\n"), /Installed dependencies differ/);
  rmSync(join(root, "node_modules"), { recursive: true });
  assert.deepEqual(dependencyIssues(root, { installation: false }), []);
});

test("manifest dependency changes cannot pass with an unchanged lock", t => {
  const { root, put } = fixture(t);
  put("package.json", JSON.stringify({ dependencies: { fixture: "2.0.0" } }));
  assert.match(dependencyIssues(root, { installation: false }).join("\n"), /Dependency configuration differs/);
});
