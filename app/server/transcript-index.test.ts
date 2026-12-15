import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSessionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { closeAgentStateAt, projectAgentState } from "../core/agent-state.ts";
import { recordedSystemPrompt } from "../core/recorded-system-prompt.ts";
import { forgetTranscript, reconcileTranscripts } from "../core/transcript-index.ts";
import { indexedChatProjection, prepareSessionPathMessageProjection, projectSessionPathMessagePage } from "./session-message-projection.ts";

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
    const indexed = indexedChatProjection(path, leaf, cursor, 1, 1000, buildSessionContext);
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
  appendFileSync(file, JSON.stringify(entries.at(-1)) + "\n");
  check(file, "next"); assert.equal(count(), 3);
  entries.pop(); writeFileSync(file, encode());
  check(file, "b"); assert.equal(count(), 2);
  forgetTranscript(file); assert.equal(count(), 1);
  check(file, "b"); assert.equal(count(), 2);
  rmSync(file); reconcileTranscripts(dir, "a", []); assert.equal(count(), 1);
  rmSync(other); reconcileTranscripts(dir, "b", []); assert.equal(count(), 0);
  assert.equal(db.prepare("SELECT 1 FROM transcript_files").get(), undefined);
});
