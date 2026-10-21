import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cacheSessionPath, resolveSessionPath } from "./session-reader.ts";

test("session lookup rejects path-shaped IDs and cached files outside the session directory", async () => {
  const outside = mkdtempSync(join(tmpdir(), "pinory-session-path-"));
  const outsideFile = join(outside, "session-probe.jsonl");
  const id = "session-path-probe";
  const cache = globalThis.__piSessionPathCache ??= new Map();
  writeFileSync(outsideFile, "{}\n");
  try {
    assert.equal(await resolveSessionPath("../outside-review"), null);
    assert.equal(await resolveSessionPath("..\\outside-review"), null);
    assert.throws(() => cacheSessionPath(id, outsideFile), /outside the session directory/);
    cache.set(id, outsideFile);
    assert.equal(await resolveSessionPath(id), null);
  } finally {
    cache.delete(id);
    rmSync(outside, { recursive: true, force: true });
  }
});
