import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveHistoricalToolText } from "./context-pruning-artifacts.ts";

test("archive retains the exact historical text, reuses identical content, and repairs missing or altered copies", async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-pruning-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const text = "原来的文件内容 😀\r\n".repeat(2000);
  const path = await archiveHistoricalToolText(root, text);
  assert.match(path, /^\.pi\/tmp\/tool-results\/tool-result-[0-9a-f]{64}\.txt$/);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  assert.equal(await archiveHistoricalToolText(root, text), path);
  assert.equal((await readdir(join(root, ".pi/tmp/tool-results"))).length, 1);
  await writeFile(join(root, path), "changed");
  await archiveHistoricalToolText(root, text);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  await rm(join(root, path));
  await archiveHistoricalToolText(root, text);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  assert.notEqual(await archiveHistoricalToolText(root, "new content"), path);
});

test("unwritable archive location rejects without leaving an incomplete result", async t => {
  const root = await mkdtemp(join(tmpdir(), "pinory-pruning-unwritable-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, ".pi"), "a file blocks the archive directory");
  await assert.rejects(archiveHistoricalToolText(root, "original text"));
  assert.deepEqual(await readdir(root), [".pi"]);
});
