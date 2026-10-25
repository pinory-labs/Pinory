import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readTextPrefix } from "../../resources/extension-runtime/text.ts";

test("text previews limit bytes and omit an incomplete UTF-8 character", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-text-"));
  try {
    const file = join(root, "large.txt");
    writeFileSync(file, "中文".repeat(100_000));
    const result = readTextPrefix(file, 7);
    assert.equal(result.content, "中文");
    assert.equal(result.truncated, true);
    assert.deepEqual(readTextPrefix(file, 0), { content: "", truncated: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
