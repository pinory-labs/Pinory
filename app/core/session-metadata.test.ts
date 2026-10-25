import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sessionListMetadata, flushSessionMetadata, forgetSessionMetadata } from "./session-metadata.ts";

test("list returns a bounded sample immediately, then caches the exact latest title", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-metadata-")), file = join(dir, "session.jsonl");
  let samples = 0, refreshed = 0;
  const sample = () => { samples++; return { name: undefined, firstMessage: "x".repeat(10000) }; };
  try {
    writeFileSync(file, JSON.stringify({ type: "session_info", name: "Older title" }) + "\n"
      + (JSON.stringify({ type: "message", text: "中".repeat(1000) }) + "\n").repeat(1000));
    const first = sessionListMetadata(file, sample, () => refreshed++);
    assert.equal(first.name, undefined); assert.equal(first.firstMessage?.length, 512);
    await flushSessionMetadata();
    assert.equal(refreshed, 1);
    assert.equal(sessionListMetadata(file, sample, () => refreshed++).name, "Older title");
    assert.equal(samples, 1);
    appendFileSync(file, JSON.stringify({ type: "session_info", name: "Newest title" }) + "\n");
    sessionListMetadata(file, sample, () => refreshed++); await flushSessionMetadata();
    assert.equal(sessionListMetadata(file, sample, () => refreshed++).name, "Newest title");
    writeFileSync(file, JSON.stringify({ type: "session", id: "fresh" }) + "\n");
    assert.equal(sessionListMetadata(file, sample, () => refreshed++).name, undefined);
    await flushSessionMetadata();
    assert.equal(sessionListMetadata(file, sample, () => refreshed++).name, undefined);
  } finally { await flushSessionMetadata(); await forgetSessionMetadata(file); rmSync(dir, { recursive: true, force: true }); }
});

test("a changing source and an invalid marker at byte zero cannot poison or stall repair", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-metadata-race-")), file = join(dir, "session.jsonl");
  const sample = () => ({ firstMessage: "fallback" });
  try {
    writeFileSync(file, '"session_info" malformed\n' + JSON.stringify({ type: "session_info", name: "old" }) + "\n");
    sessionListMetadata(file, sample, () => {});
    writeFileSync(file, '"session_info" malformed\n' + JSON.stringify({ type: "session_info", name: "new" }) + "\n");
    await flushSessionMetadata(); sessionListMetadata(file, sample, () => {}); await flushSessionMetadata();
    assert.equal(sessionListMetadata(file, sample, () => {}).name, "new");
    writeFileSync(file, '"session_info" malformed\n');
    sessionListMetadata(file, sample, () => {}); await flushSessionMetadata();
    assert.equal(sessionListMetadata(file, sample, () => {}).name, undefined);
  } finally { await flushSessionMetadata(); await forgetSessionMetadata(file); rmSync(dir, { recursive: true, force: true }); }
});
