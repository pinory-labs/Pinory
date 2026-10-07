import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-auth-settings-"));
process.env.PINORY_HOME = root;
const { readAppAuthSettings, authSettingsFile, verifyAuthToken } = await import("./auth-settings.ts");
after(() => rmSync(root, { recursive: true, force: true }));

test("authentication initialization persists credentials atomically and retains them across reads", () => {
  const first = readAppAuthSettings();
  assert.equal(verifyAuthToken(first, first.token), true);
  assert.deepEqual(readAppAuthSettings(), first);
});

test("corrupt authentication settings fail instead of resetting credentials", () => {
  const original = readFileSync(authSettingsFile, "utf8");
  try {
    writeFileSync(authSettingsFile, '{"mode":"password",');
    assert.throws(() => readAppAuthSettings(), /Cannot read JSON file/);
    assert.equal(readFileSync(authSettingsFile, "utf8"), '{"mode":"password",');
  } finally { writeFileSync(authSettingsFile, original); }
});
