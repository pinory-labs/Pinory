import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJsonGrantStore } from "./store.ts";

test("corrupt or invalid grant stores cannot discard persisted deny rules", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-grant-store-"));
  try {
    const file = join(root, "grants.json");
    const store = createJsonGrantStore(file);
    assert.deepEqual(store.load(), []);
    for (const bytes of ['{"unfinished":', '[{"effect":"deny"}]', '{}']) {
      writeFileSync(file, bytes);
      assert.throws(() => store.load());
      assert.equal(readFileSync(file, "utf8"), bytes);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
