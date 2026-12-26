import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSessionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { closeAgentStateAt, projectAgentState } from "../core/agent-state.ts";
import { recordedSystemPrompt } from "../core/recorded-system-prompt.ts";
import { forgetTranscript, reconcileTranscripts, withTranscript } from "../core/transcript-index.ts";
import { indexedChatProjection, prepareSessionPathMessageProjection, projectSessionPathMessagePage } from "./session-message-projection.ts";
import { TranscriptReader } from "./transcript-reader.ts";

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
  const duringRewrite = indexedChatProjection(file, undefined, undefined, 1, 1000, (...args) => {
    entries.splice(-2);
    writeFileSync(file, encode());
    return buildSessionContext(...args);
  });
  assert.equal(duringRewrite, undefined, "a rewritten file cannot return the old page");
  check(file, "b"); assert.equal(count(), initial * 2);
  forgetTranscript(file); assert.equal(count(), initial);
  check(file, "b"); assert.equal(count(), initial * 2);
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
  assert.equal(indexedChatProjection(file, undefined, undefined, 5, 100, buildSessionContext), undefined,
    "malformed records are left to Pi's recovery path");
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
