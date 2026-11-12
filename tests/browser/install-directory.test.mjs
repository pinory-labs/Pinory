import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishBrowserDirectory } from "../../resources/apps/pinory-browser/lib/install-directory.mjs";
test("a failed browser replacement restores the previous installation", () => {
  const root = mkdtempSync(join(tmpdir(), "browser-publish-"));
  try {
    const target = join(root, "linux-x64"), stage = `${target}.extracting`;
    mkdirSync(target); writeFileSync(join(target, "chrome"), "previous");
    assert.throws(() => publishBrowserDirectory(stage, target));
    assert.equal(readFileSync(join(target, "chrome"), "utf8"), "previous");
    mkdirSync(stage); writeFileSync(join(stage, "chrome"), "verified-new");
    publishBrowserDirectory(stage, target);
    assert.equal(readFileSync(join(target, "chrome"), "utf8"), "verified-new");
    assert.equal(existsSync(`${target}.replaced`), false); assert.equal(existsSync(stage), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
