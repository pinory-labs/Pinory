import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSessionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { closeAgentStateAt, projectAgentState } from "../core/agent-state.ts";
import { recordedSystemPrompt } from "../core/recorded-system-prompt.ts";
import { forgetTranscript, reconcileTranscripts, TranscriptPointerCache } from "../core/transcript-index.ts";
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
  const cache = new TranscriptPointerCache();
  const header = { type: "session", version: 3, id: "same", cwd: dir, timestamp: new Date(0).toISOString() };
  const message = (id: string, parentId: string | null, data: object) => ({
    id, parentId, type: "message", timestamp: header.timestamp, message: { timestamp: 1, ...data }
  } as SessionEntry);
  const entries: SessionEntry[] = [
    message("s1", null, { role: "system", content: "first" }),
    message("u", "s1", { role: "user", content: "hello" }),
    message("x", "u", { role: "assistant", content: [{ type: "text", text: "long body".repeat(36000) }] }),
    message("fork", "u", { role: "user", content: "fork" }),
    message("s2", "x", { role: "system", content: "second" }),
    message("a", "s2", { role: "assistant", provider: "test", model: "model", content: [{ type: "toolCall", id: "r", name: "read", arguments: { path: "photo.png" } }] }),
    message("b", "a", { role: "toolResult", toolName: "read", toolCallId: "r", content: [{ type: "image", data: "YWJj", mimeType: "image/png" }] })
  ];
  const encode = () => [header, ...entries].map(row => JSON.stringify(row)).join("\r\n") + "\r\n";
  writeFileSync(file, encode()); writeFileSync(other, encode());
  function check(path: string, leaf: string, cursor?: string) {
    const ctx = buildSessionContext(entries, leaf);
    const full = prepareSessionPathMessageProjection(entries, leaf, ctx.messages);
    const indexed = indexedChatProjection(path, leaf, cursor, 1, 1000, buildSessionContext, cache);
    assert.ok(indexed);
    assert.equal(indexed.contextSettings.systemPrompt, recordedSystemPrompt(ctx.messages));
    assert.deepEqual(indexed.contextSettings.model, ctx.model);
    assert.deepEqual(projectSessionPathMessagePage(indexed.pathProjection, cursor, 1, 1000),
      projectSessionPathMessagePage(full, cursor, 1, 1000));
  }
  check(file, "b"); check(file, "b", "4"); check(file, "fork"); check(other, "b");
  const count = () => Number(db.prepare("SELECT count(*) AS n FROM transcript_blocks").get()!.n);
  assert.equal(count(), 2);
  assert.equal(db.prepare("SELECT 1 FROM transcript_blocks WHERE records LIKE '%long body%'").get(), undefined);
  entries.push(message("next", "b", { role: "user", content: "after append" }));
  const duringAppend = indexedChatProjection(file, undefined, undefined, 1, 1000, (...args) => {
    appendFileSync(file, JSON.stringify(entries.at(-1)) + "\n");
    return buildSessionContext(...args);
  }, cache);
  assert.equal(duringAppend?.leafId, "b", "concurrent append keeps the already read page without blocking on full history");
  assert.equal(count(), 2);
  check(file, "next"); assert.equal(count(), 3);
  entries.pop(); writeFileSync(file, encode());
  check(file, "b"); assert.equal(count(), 2);
  forgetTranscript(file); assert.equal(count(), 1);
  check(file, "b"); assert.equal(count(), 2);
  rmSync(file); reconcileTranscripts(dir, "a", []); assert.equal(count(), 1);
  rmSync(other); reconcileTranscripts(dir, "b", []); assert.equal(count(), 0);
  assert.equal(db.prepare("SELECT 1 FROM transcript_files").get(), undefined);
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
