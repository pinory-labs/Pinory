import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionReadCache } from "./session-read-cache.ts";

test("reuses a projection until the session file changes, then reloads it", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-session-read-cache-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "session.jsonl");
  writeFileSync(file, "first\n");
  const cache = new SessionReadCache<string>();
  let reads = 0;
  const load = async () => {
    reads += 1;
    return readFileSync(file, "utf8");
  };

  assert.equal(await cache.get(file, "default", load), "first\n");
  assert.equal(await cache.get(file, "default", load), "first\n");
  assert.equal(reads, 1);

  appendFileSync(file, "second\n");
  assert.equal(await cache.get(file, "default", load), "first\nsecond\n");
  assert.equal(reads, 2);
});

test("a renamed session path is read as a new file", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-session-read-cache-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const original = join(directory, "original.jsonl");
  const renamed = join(directory, "renamed.jsonl");
  writeFileSync(original, "session\n");
  const cache = new SessionReadCache<string>();
  let reads = 0;
  const load = async () => `read-${++reads}`;

  assert.equal(await cache.get(original, "default", load), "read-1");
  renameSync(original, renamed);
  assert.equal(await cache.get(renamed, "default", load), "read-2");
});

test("concurrent reads of the same session version share one load", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-session-read-cache-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "session.jsonl");
  writeFileSync(file, "session\n");
  const cache = new SessionReadCache<string>();
  let reads = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const load = async () => { reads += 1; await gate; return "projection"; };

  const first = cache.get(file, "default", load);
  const second = cache.get(file, "default", load);
  await Promise.resolve();
  release();
  assert.deepEqual(await Promise.all([first, second]), ["projection", "projection"]);
  assert.equal(reads, 1);
});

test("an append that races with projection loading is retried before caching", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-session-read-cache-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "session.jsonl");
  writeFileSync(file, "first\n");
  const cache = new SessionReadCache<string>();
  let reads = 0;
  const load = async () => {
    reads += 1;
    const content = readFileSync(file, "utf8");
    if (reads === 1) appendFileSync(file, "second\n");
    return content;
  };

  assert.equal(await cache.get(file, "default", load), "first\nsecond\n");
  assert.equal(await cache.get(file, "default", load), "first\nsecond\n");
  assert.equal(reads, 2);
});

test("cache admission uses the retained projection weight", async t => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-session-read-weight-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "session.jsonl");
  writeFileSync(file, "metadata is small");
  const cache = new SessionReadCache<string>(8, 8);
  let reads = 0;
  const load = async () => { reads++; return "large projection"; };
  const weight = (_fileSize: number, value: string) => value.length;
  await cache.get(file, "tree", load, weight);
  await cache.get(file, "tree", load, weight);
  assert.equal(reads, 2);
});

test("an invalidated in-flight projection cannot replace the new projection", async t => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-session-cache-invalidate-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "session.jsonl");
  writeFileSync(file, "same file revision\n");
  const cache = new SessionReadCache<string>();
  let finish!: (value: string) => void;
  const pending = cache.get(file, "tree", () => new Promise(resolve => { finish = resolve; }));
  await Promise.resolve();
  cache.invalidate(file);
  assert.equal(await cache.get(file, "tree", async () => "new"), "new");
  finish("old");
  assert.equal(await pending, "old");
  assert.equal(await cache.get(file, "tree", async () => "unexpected miss"), "new");
});
