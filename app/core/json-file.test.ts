import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readJsonFile, writeJsonAtomic } from "./json-file.ts";

test("JSON storage distinguishes missing files from corrupt persisted data", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-json-"));
  try {
    const path = join(root, "settings.json");
    assert.equal(readJsonFile(path), undefined);
    writeFileSync(path, '{"unfinished":');
    assert.throws(() => readJsonFile(path), /Cannot read JSON file/);
    assert.equal(readFileSync(path, "utf8"), '{"unfinished":');
    writeJsonAtomic(path, { enabled: false });
    assert.deepEqual(readJsonFile(path), { enabled: false });
    assert.deepEqual(readdirSync(root), ["settings.json"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
