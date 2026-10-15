import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "./paths.ts";
import { pruneSessionTrash } from "./session-trash.ts";

const day = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-10-15T08:00:00.000Z");
mkdirSync(tempDir, { recursive: true });

test("session trash uses file timestamps, including the seven-day boundary, regardless of filename", t => {
  const directory = mkdtempSync(join(tempDir, "session-retention-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const recent = join(directory, "2020-01-01T00-00-00-000Z-recent.jsonl");
  const boundary = join(directory, "boundary.jsonl");
  const expired = join(directory, "2099-01-01T00-00-00-000Z-expired.jsonl");
  const future = join(directory, "future.jsonl");
  for (const [path, modifiedAt] of [[recent, now], [boundary, now - 7 * day], [expired, now - 7 * day - 1], [future, now + day]] as const) {
    writeFileSync(path, "session history");
    utimesSync(path, new Date(modifiedAt), new Date(modifiedAt));
  }

  pruneSessionTrash(directory, now);

  assert.equal(existsSync(expired), false);
  for (const path of [recent, boundary, future]) assert.equal(readFileSync(path, "utf8"), "session history");
  pruneSessionTrash(directory, now + 1);
  assert.equal(existsSync(boundary), false);
});

test("cleanup ignores other file types, directories and links to other data", t => {
  const root = mkdtempSync(join(tempDir, "session-trash-boundaries-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "trash"), outside = join(root, "outside");
  mkdirSync(directory); mkdirSync(outside);
  const keep = ["notes.txt", "session.jsonl.bak"];
  for (const name of keep) {
    const path = join(directory, name);
    writeFileSync(path, "keep");
    utimesSync(path, new Date(now - 30 * day), new Date(now - 30 * day));
  }
  const nested = join(directory, "directory.jsonl");
  mkdirSync(nested); writeFileSync(join(nested, "session.jsonl"), "nested history");
  writeFileSync(join(outside, "session.jsonl"), "outside history");
  const link = join(directory, "link.jsonl");
  symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");

  pruneSessionTrash(directory, now);

  for (const name of keep) assert.equal(readFileSync(join(directory, name), "utf8"), "keep");
  assert.equal(readFileSync(join(nested, "session.jsonl"), "utf8"), "nested history");
  assert.equal(readFileSync(join(link, "session.jsonl"), "utf8"), "outside history");
  assert.doesNotThrow(() => pruneSessionTrash(join(root, "missing"), now));
});
