import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";

test("private data is flat, type-separated, and App instances are within their package", () => {
  const owner = resolve("fixture");
  assert.equal(extensionDataPath(owner, "sample"), join(owner, ".pi", "data", "plugin.sample"));
  assert.equal(extensionDataPath(owner, "sample", "app"), join(owner, ".pi", "data", "app.sample"));
  assert.equal(extensionDataPath(owner, "sample:editor", "app"), join(owner, ".pi", "data", "app.sample", "editor"));
  assert.notEqual(extensionDataPath(owner, "a:b"), extensionDataPath(owner, "a_b"));
  assert.notEqual(extensionDataPath(owner, "sample", "skill"), extensionDataPath(owner, "sample"));
  assert.match(extensionDataPath(owner, "淘宝零食店利润统计", "skill"), /skill\.%E6%B7%98%E5%AE%9D/);
  for (const id of ["", "../escape", "sample:..", "sample:", "sample:/escape"]) {
    assert.throws(() => extensionDataPath(owner, id, "app"));
  }
  for (const id of ["", "../escape", "淘宝/零食", "淘宝\\零食", "淘宝零食 ", "淘宝零食."]) {
    assert.throws(() => extensionDataPath(owner, id, "skill"));
  }
});
