import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sessionListMetadata, flushSessionMetadata, forgetSessionMetadata, forgetProjectSessionMetadata, sessionMetadataStats } from "./session-metadata.ts";

test("a complete small transcript needs no disk index and an edit replaces its cached title", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-complete-")), file = join(dir, "short.jsonl");
  let samples = 0;
  const read = (name: string) => sessionListMetadata(file, () => { samples++; return { name }; }, () => assert.fail("unnecessary repair"), undefined, true);
  try {
    writeFileSync(file, "first".repeat(16_384)); assert.equal(read("first").name, "first");
    assert.equal(read("unused").name, "first"); assert.equal(samples, 1);
    appendFileSync(file, "second"); assert.equal(read("second").name, "second");
    await flushSessionMetadata();
    assert.equal(existsSync(join(dirname(dir), "session-index", createHash("sha256").update(file).digest("hex") + ".json")), false);
  } finally { forgetProjectSessionMetadata(dir); rmSync(dir, { recursive: true, force: true }); }
});

test("forgetting queued or running metadata work cannot resurrect deleted indexes or callbacks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-forget-metadata-"));
  const files = Array.from({ length: 5 }, (_, index) => join(dir, "sessions", index + ".jsonl"));
  const { mkdirSync } = await import("node:fs"); mkdirSync(join(dir, "sessions"));
  let callbacks = 0;
  try {
    for (const file of files) {
      writeFileSync(file, JSON.stringify({ type: "session_info", name: "exact" }) + "\n");
      sessionListMetadata(file, () => ({ firstMessage: "sample" }), () => { callbacks++; });
    }
    const forgotten = forgetSessionMetadata(files[0]);
    forgetProjectSessionMetadata(dir);
    await forgotten;
    await flushSessionMetadata();
    assert.equal(callbacks, 0);
    for (const file of files) assert.equal(existsSync(join(dirname(dirname(file)), "session-index", createHash("sha256").update(file).digest("hex") + ".json")), false);
    sessionListMetadata(files[0], () => ({ firstMessage: "fresh" }), () => { callbacks++; });
    await flushSessionMetadata(); assert.equal(callbacks, 1);
  } finally { forgetProjectSessionMetadata(dir); rmSync(dir, { recursive: true, force: true }); }
});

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
    const bytes = sessionMetadataStats().scannedBytes;
    appendFileSync(file, JSON.stringify({ type: "message", text: "another message" }) + "\n");
    sessionListMetadata(file, sample, () => refreshed++); await flushSessionMetadata();
    assert.equal(sessionListMetadata(file, sample, () => refreshed++).name, "Older title");
    assert.ok(sessionMetadataStats().scannedBytes - bytes < 32 * 1024, "an ordinary append never repeats the multi-MiB title scan");
    appendFileSync(file, JSON.stringify({ type: "session_info", name: "Newest title" }) + "\n");
    sessionListMetadata(file, sample, () => refreshed++); await flushSessionMetadata();
    assert.equal(sessionListMetadata(file, sample, () => refreshed++).name, "Newest title");
    writeFileSync(file, JSON.stringify({ type: "session", id: "fresh" }) + "\n");
    assert.equal(sessionListMetadata(file, sample, () => refreshed++).name, undefined);
    await flushSessionMetadata();
    assert.equal(sessionListMetadata(file, sample, () => refreshed++).name, undefined);
  } finally { await flushSessionMetadata(); await forgetSessionMetadata(file); rmSync(dir, { recursive: true, force: true }); }
});

test("reuses a same-revision metadata refresh already queued by another request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-metadata-queued-")), file = join(dir, "session.jsonl");
  let samples = 0;
  try {
    writeFileSync(file, JSON.stringify({ type: "session", id: "queued" }) + "\n");
    const sample = () => { samples++; return { firstMessage: "queued" }; };
    sessionListMetadata(file, sample, () => {});
    sessionListMetadata(file, sample, () => {});
    assert.equal(samples, 1);
  } finally {
    await flushSessionMetadata();
    await forgetSessionMetadata(file);
    rmSync(dir, { recursive: true, force: true });
  }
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
