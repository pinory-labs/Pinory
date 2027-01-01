import assert from "node:assert/strict";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { SessionManager, buildSessionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { closeAgentStateAt, projectAgentState } from "../core/agent-state.ts";
import { projectSessionTreeForTransport } from "../core/history-images.ts";
import { recordedSystemPrompt } from "../core/recorded-system-prompt.ts";
import { forgetTranscript, reconcileTranscripts, withTranscript } from "../core/transcript-index.ts";
import { indexedChatProjection, prepareSessionPathMessageProjection, projectSessionPathMessagePage } from "./session-message-projection.ts";
import { TranscriptReader } from "./transcript-reader.ts";
import { SessionHistory } from "./session-history.ts";
import type { SessionTreeNode } from "../ui/app/types.ts";

test("indexed history matches Pi across branches, appends, image references, rewrites and removal", t => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-transcript-"));
  t.after(() => { closeAgentStateAt(join(dir, ".pi", "pinory")); rmSync(dir, { recursive: true, force: true }); });
  const db = projectAgentState(dir);
  const fileFor = (agent: string) => {
    const sessions = join(dir, ".pi", "agents", agent, "sessions");
    mkdirSync(sessions, { recursive: true });
    return join(sessions, "same.jsonl");
  };
  const file = fileFor("a"), other = fileFor("b");
  const header = { type: "session", version: 3, id: "same", cwd: dir, timestamp: new Date(0).toISOString() };
  const message = (id: string, parentId: string | null, data: object) => ({
    id, parentId, type: "message", timestamp: header.timestamp, message: { timestamp: 1, ...data }
  } as SessionEntry);
  const entries: SessionEntry[] = [
    message("s1", null, { role: "system", content: "first" }),
    message("u", "s1", { role: "user", entryId: "u", content: "你好" }),
    message("x", "u", { role: "assistant", content: [{ type: "text", text: "long body".repeat(36000) }] }),
    message("fork", "u", { role: "assistant", content: [{ type: "toolCall", id: "r", name: "read", arguments: { path: "other.png" } }] }),
    message("s2", "x", { role: "system", content: "second" }),
    message("a", "s2", { role: "assistant", provider: "test", model: "model", content: [{ type: "toolCall", id: "r", name: "read", arguments: { path: "photo.png" } }] }),
    message("b", "a", { role: "toolResult", toolName: "read", toolCallId: "r", content: [{ type: "image", data: "YWJj", mimeType: "image/png" }] }),
    { type: "compaction", id: "c", parentId: "b", timestamp: header.timestamp,
      firstKeptEntryId: "x", summary: "checkpoint", tokensBefore: 100, systemMessage: { role: "system", content: "at checkpoint", timestamp: 2 } },
    message("s3", "c", { role: "system", content: "after checkpoint" }),
    message("q", "s3", { role: "user", entryId: "q", content: "question" }),
    { type: "context_edit", id: "edit", parentId: "q", timestamp: header.timestamp, targetId: "q", replacement: { content: "edited" } },
    { type: "thinking_level_change", id: "think", parentId: "edit", timestamp: header.timestamp, thinkingLevel: "high" },
    { type: "model_change", id: "model", parentId: "think", timestamp: header.timestamp, provider: "test", modelId: "after" },
    { type: "session_info", id: "title", parentId: "fork", timestamp: header.timestamp, name: " Title from another branch " }
  ];
  const encode = () => [header, ...entries].map(row => JSON.stringify(row)).join("\r\n") + "\r\n";
  writeFileSync(file, encode()); writeFileSync(other, encode());
  function check(path: string, leaf: string, cursor?: string, limit = 1) {
    const ctx = buildSessionContext(entries, leaf);
    const full = prepareSessionPathMessageProjection(entries, leaf, ctx.messages);
    const indexed = indexedChatProjection(path, leaf, cursor, limit, 1000, buildSessionContext);
    assert.ok(indexed);
    assert.equal(indexed.contextSettings.systemPrompt, recordedSystemPrompt(ctx.messages));
    assert.deepEqual(indexed.contextSettings.model, ctx.model);
    assert.equal(indexed.contextSettings.thinkingLevel, ctx.thinkingLevel);
    assert.equal(indexed.sessionName, "Title from another branch");
    assert.deepEqual(projectSessionPathMessagePage(indexed.pathProjection, cursor, limit, 1000),
      projectSessionPathMessagePage(full, cursor, limit, 1000));
  }
  check(file, "b"); check(file, "b", "4"); check(file, "fork"); check(other, "b");
  check(file, "model"); check(file, "model", "5", 4); check(file, "model", "2"); check(file, "model", "1");
  const count = () => Number(db.prepare("SELECT count(*) AS n FROM transcript_entries").get()!.n);
  const initial = entries.length + 1;
  assert.equal(count(), initial * 2);
  entries.push(message("staged", "model", { role: "user", content: "staged append" }));
  appendFileSync(file, JSON.stringify(entries.at(-1)) + "\n");
  entries.push(message("next", "staged", { role: "user", content: "after append" }));
  const duringAppend = indexedChatProjection(file, undefined, undefined, 1, 1000, (...args) => {
    appendFileSync(file, JSON.stringify(entries.at(-1)) + "\n");
    return buildSessionContext(...args);
  });
  assert.equal(duringAppend?.leafId, "staged", "concurrent append returns the page for the original file size");
  assert.equal(count(), initial * 2, "a changed file does not publish partially updated offsets");
  check(file, "next"); assert.equal(count(), initial * 2 + 2);
  assert.throws(() => indexedChatProjection(file, undefined, undefined, 1, 1000, (...args) => {
    entries.splice(-2);
    writeFileSync(file, encode());
    return buildSessionContext(...args);
  }), /index: changed/, "a rewritten file cannot return the old page");
  check(file, "b"); assert.equal(count(), initial * 2);
  forgetTranscript(file); assert.equal(count(), initial);
  check(file, "b"); assert.equal(count(), initial * 2);
  reconcileTranscripts(dir, "a", []);
  assert.equal(count(), initial * 2, "a file omitted from an older directory snapshot retains its live index");
  rmSync(file); reconcileTranscripts(dir, "a", []); assert.equal(count(), initial);
  rmSync(other); reconcileTranscripts(dir, "b", []); assert.equal(count(), 0);
  assert.equal(db.prepare("SELECT 1 FROM transcript_files").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM transcript_media_calls").get(), undefined);
});

test("a legacy index upgrades by offset; deep pages do not rescan JSONL and appends only index the tail", t => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-transcript-upgrade-"));
  t.after(() => { closeAgentStateAt(join(dir, ".pi", "pinory")); rmSync(dir, { recursive: true, force: true }); });
  const sessions = join(dir, ".pi", "agents", "a", "sessions");
  mkdirSync(sessions, { recursive: true });
  const file = join(sessions, "large.jsonl"), timestamp = new Date(0).toISOString();
  const rows = [{ type: "session", version: 3, id: "large", cwd: dir, timestamp },
    ...Array.from({ length: 6_000 }, (_, i) => ({ type: "message", id: `u${i}`, parentId: i ? `u${i - 1}` : null, timestamp,
      message: { role: "user", timestamp: 1, content: `message ${i}` } }))];
  writeFileSync(file, rows.map(row => JSON.stringify(row) + "\n").join(""));
  assert.ok(indexedChatProjection(file, undefined, undefined, 5, 100, buildSessionContext));
  const db = projectAgentState(dir);
  const fileId = Number(db.prepare("SELECT id FROM transcript_files").get()!.id);
  const offsets = db.prepare(`SELECT entry_id AS id,parent_id AS parentId,position AS start,length,tag,visible
    FROM transcript_entries WHERE file_id=? ORDER BY position`).all(fileId);
  const insert = db.prepare("INSERT INTO transcript_blocks VALUES(?,?,?)");
  for (let i = 0; i < offsets.length; i += 128) {
    insert.run(fileId, offsets[i]!.start!, JSON.stringify(offsets.slice(i, i + 128).map(row => ({ ...row, visible: Boolean(row.visible) }))));
  }
  db.prepare("DELETE FROM transcript_entries WHERE file_id=?").run(fileId);
  const bytes = readFileSync(file);
  const classify = () => assert.fail("unchanged history should use persisted offsets");
  function page(describe: Parameters<typeof withTranscript>[1]) {
    return withTranscript(file, describe, ({ branch, read }) => {
      const selected = branch(undefined)!;
      return { total: selected.total, ids: read(selected.page(146, 150)).map(entry => entry.id) };
    });
  }
  assert.deepEqual(page(classify), { total: 6000, ids: ["u146", "u147", "u148", "u149"] });
  assert.equal(db.prepare("SELECT 1 FROM transcript_blocks").get(), undefined);
  assert.deepEqual(readFileSync(file), bytes, "the old index upgrades without modifying the conversation");
  closeAgentStateAt(join(dir, ".pi", "pinory"));
  assert.deepEqual(page(classify), { total: 6000, ids: ["u146", "u147", "u148", "u149"] });
  const originalParse = JSON.parse;
  let parsed = 0;
  let indexed;
  try {
    JSON.parse = (...args) => { parsed += 1; return originalParse(...args); };
    indexed = indexedChatProjection(file, undefined, "151", 4, 100, buildSessionContext);
  } finally { JSON.parse = originalParse; }
  assert.deepEqual(indexed?.pathProjection.candidates.map(row => row.entryId), ["u146", "u147", "u148", "u149"]);
  assert.ok(parsed < 20, `the reopened index should only parse the page and context, not all records (parsed ${parsed})`);
  appendFileSync(file, JSON.stringify({ ...rows.at(-1), id: "tail", parentId: "u5999" }) + "\n");
  const seen: string[] = [];
  assert.equal(page(entry => { seen.push(entry.id); return { tag: "user", visible: true }; })?.total, 6001);
  assert.deepEqual(seen, ["tail"]);
  appendFileSync(file, "{broken line}\n");
  assert.equal(indexedChatProjection(file, undefined, undefined, 5, 100, buildSessionContext)?.pathProjection.window?.total, 6001,
    "an isolated malformed line does not force a full transcript read");
});

test("the history Worker reads only the selected branch and releases the project before deletion", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-transcript-thread-"));
  const reader = new TranscriptReader();
  t.after(async () => { await reader.close(); rmSync(dir, { recursive: true, force: true }); });
  const sessions = join(dir, ".pi", "agents", "a", "sessions");
  mkdirSync(sessions, { recursive: true });
  const file = join(sessions, "thread.jsonl"), timestamp = new Date(0).toISOString();
  const rows = [{ type: "session", version: 3, id: "thread", cwd: dir, timestamp },
    { type: "message", id: "u", parentId: null, timestamp, message: { role: "user", timestamp: 1, content: "first" } },
    { type: "message", id: "large", parentId: "u", timestamp, message: { role: "user", timestamp: 2, content: "long ".repeat(75_000) } },
    { type: "message", id: "branch", parentId: "u", timestamp, message: { role: "user", timestamp: 3, content: "another branch" } }];
  writeFileSync(file, rows.map(row => JSON.stringify(row) + "\n").join(""));
  const load = (cursor?: string) => reader.read({ file, leaf: "branch", max: 30, limit: 1, cursor });
  const last = await load();
  assert.deepEqual(last?.pathProjection.candidates.map(item => item.entryId), ["branch"]);
  const older = load("2");
  const removal = reader.removeProject(dir, () => rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(load(), /history reader is busy/);
  assert.deepEqual((await older)?.pathProjection.candidates.map(item => item.entryId), ["u"]);
  await removal;
});

test("a stale offset is rebuilt in the worker and branch navigation keeps Pi's order and labels", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-transcript-repair-"));
  const history = new SessionHistory();
  t.after(async () => { await history.close(); closeAgentStateAt(join(dir, ".pi", "pinory")); rmSync(dir, { recursive: true, force: true }); });
  const sessions = join(dir, ".pi", "agents", "a", "sessions");
  mkdirSync(sessions, { recursive: true });
  const file = join(sessions, "repair.jsonl"), timestamp = new Date(0).toISOString();
  const message = (id: string, parentId: string | null, text: string, time = timestamp) => ({
    id, type: "message", parentId, timestamp: time, message: { role: "user", content: text, timestamp: Date.parse(time) },
  });
  const rows = [{ type: "session", version: 3, cwd: dir, id: "repair", timestamp },
    message("start", null, "x".repeat(320 * 1024)), message("fork", "start", "root of branches"),
    message("later", "fork", "second branch ".repeat(20), "2026-01-03T00:00:00.000Z"),
    message("earlier", "fork", "first branch", "2026-01-02T00:00:00.000Z"),
    message("tip", "earlier", "leaf of first branch")];
  const bytes = rows.map(row => JSON.stringify(row) + "\n").join("");
  writeFileSync(file, bytes);
  await history.chat(file, "tip", undefined, 1, 100);
  projectAgentState(dir).prepare("UPDATE transcript_entries SET length=length-1 WHERE entry_id='tip'").run();
  const restored = await history.chat(file, "tip", undefined, 1, 100);
  assert.deepEqual(restored.pathProjection.candidates.map(row => row.entryId), ["tip"]);
  assert.equal(history.stats().reader.retries, 1);
  assert.equal(history.stats().reader.compatibilityReads, 0);
  projectAgentState(dir).prepare("DELETE FROM transcript_entries WHERE position=0").run();
  const withoutHeader = await history.chat(file, "tip", undefined, 1, 100);
  assert.equal(withoutHeader.header?.id, "repair");
  assert.equal(history.stats().reader.compatibilityReads, 0, "a missing index header is rebuilt without Pi's full reader");
  const actual = (await history.tree(file)).tree as SessionTreeNode[];
  const expected = projectSessionTreeForTransport(SessionManager.open(file).getTree()) as SessionTreeNode[];
  const rowsForUi = (nodes: SessionTreeNode[]): unknown[] => nodes.map(({ entry, skipped, children }) => [
    entry.id, entry.message?.role, typeof entry.message?.content === "string" ? entry.message.content.replace(/\s+/g, " ").trim().slice(0, 41) : "",
    skipped, rowsForUi(children),
  ]);
  assert.deepEqual(rowsForUi(actual), rowsForUi(expected));
  assert.ok(JSON.stringify(actual).length < 4096);
  assert.equal(readFileSync(file, "utf8"), bytes, "repair must not change session data");
});

test("history reads report a session removed after lookup as not found", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-missing-session-"));
  const history = new SessionHistory();
  t.after(async () => { await history.close(); rmSync(dir, { recursive: true, force: true }); });
  const file = join(dir, "removed.jsonl");
  await assert.rejects(history.chat(file, undefined, undefined, 20, 100), error =>
    error instanceof Error && "statusCode" in error && error.statusCode === 404);
  await assert.rejects(history.tree(file), error =>
    error instanceof Error && "statusCode" in error && error.statusCode === 404);
  await assert.rejects(history.full(file), error =>
    error instanceof Error && "statusCode" in error && error.statusCode === 404);
});

test("large pages stay contiguous across cold reads, scrolling and project changes", { timeout: 60_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-history-memory-"));
  const history = new SessionHistory(), measureIdle = process.env.PINORY_TEST_LARGE_HISTORY === "1";
  t.after(async () => { await history.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const one = 1024 * 1024, rows = measureIdle ? 234 : 12, timestamp = new Date(0).toISOString();
  function makeFile(project: string, length: number) {
    const sessions = join(project, ".pi", "agents", "a", "sessions");
    mkdirSync(sessions, { recursive: true });
    const file = join(sessions, "history.jsonl"), fd = openSync(file, "w");
    const write = (row: object) => writeSync(fd, JSON.stringify(row) + "\n");
    const text = "tool output ".repeat(Math.floor(one / 12));
    try {
      write({ type: "session", version: 3, id: "history", cwd: project, timestamp });
      write({ type: "message", id: "first", parentId: null, timestamp, message: { role: "user", timestamp: 1, content: "first" } });
      for (let i = 0; i < length; i++) write({
        type: "message", id: `tool-${i}`, parentId: i ? `tool-${i - 1}` : "first", timestamp,
        message: { role: "toolResult", toolCallId: `call-${i}`, toolName: "read", timestamp: i + 2, content: [{ type: "text", text }] },
      });
      write({ type: "message", id: "last", parentId: `tool-${length - 1}`, timestamp, message: { role: "user", timestamp: length + 2, content: "last" } });
    } finally { closeSync(fd); }
    return file;
  }
  const file = makeFile(join(dir, "one"), rows), other = makeFile(join(dir, "two"), 1);
  const baseline = process.memoryUsage();
  let peak = baseline.rss;
  const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 20);
  t.after(() => clearInterval(sample));
  const page = async (path: string, cursor?: string) => {
    const { pathProjection } = await history.chat(path, undefined, cursor, 200, 1000);
    return projectSessionPathMessagePage(pathProjection, cursor, 200, 1000).messagePage;
  };
  let cursor: string | undefined, last = rows + 3;
  for (let pass = 0; pass < 3; pass++) {
    const result = await page(file, cursor);
    assert.equal(result.total, rows + 2);
    assert.equal(result.messages.at(-1)?.seq, last - 1);
    assert.ok(result.messages.length < 10, "large records reduce the page count, not the available history");
    assert.ok(result.messages.reduce((sum, row) => sum + row.text.length, 0) <= 8 * one);
    cursor = result.nextCursor;
    if (!cursor) break;
    last = Number(cursor);
    assert.equal((await page(other)).messages.at(-1)?.entryId, "last");
  }
  assert.equal((await history.tree(file)).leafId, "last");
  const stats = history.stats();
  assert.equal(stats.reader.builds, 2);
  assert.ok(stats.reader.scannedBytes > rows * one && stats.reader.scannedBytes < (rows + 2) * one);
  assert.equal(stats.reader.compatibilityReads, 0);
  assert.ok(stats.cache.estimatedBytes < 4096);
  if (measureIdle) {
    await delay(21_000);
    assert.equal(history.stats().reader.workerActive, 0);
    const idle = process.memoryUsage(), mib = (value: number) => Math.round(value / one);
    t.diagnostic(`RSS: ${mib(baseline.rss)} MiB before, ${mib(peak)} MiB peak, ${mib(idle.rss)} MiB idle. Main heap: ${mib(baseline.heapUsed)} -> ${mib(idle.heapUsed)} MiB.`);
  }
});
