import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, copyFileSync, createReadStream, mkdtempSync, openSync, readSync, rmSync, statSync, truncateSync, utimesSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { projectPiSessionState } from "../../resources/extension-runtime/pi-session-state.ts";
import { PiRuntimeHistory, runtimeHistoryStats, runtimeSessionCacheCoverage } from "./pi-runtime-history.ts";
import { sessionCacheCoverage } from "../shared/cache-usage.ts";
import { RuntimeHistoryBlocks, RuntimeHistoryIndex } from "./pi-runtime-history-index.ts";
import { exportSessionJsonl } from "./session-transfer.ts";
import { closeAgentStateAt, projectAgentState } from "./agent-state.ts";
import { forgetTranscript, reconcileTranscripts } from "./transcript-index.ts";

const model: Model<"openai-responses"> = {
  id: "fixture", name: "Fixture", provider: "fixture", api: "openai-responses", baseUrl: "https://fixture.invalid/v1",
  contextWindow: 512_000, maxTokens: 4096, input: ["text"], reasoning: false,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
};
const assistant: AssistantMessage = {
  role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: 1,
  stopReason: "stop", content: [{ type: "text", text: "A recorded reply" }],
  usage: { input: 30, output: 2, cacheRead: 8, cacheWrite: 0, totalTokens: 40, cost: { ...model.cost, total: 0 } }
};

function transcript(root: string) {
  const manager = SessionManager.create(root, join(root, ".pi", "agents", "default", "sessions"));
  manager.appendModelChange(model.provider, model.id);
  manager.appendMessage({ role: "user", content: "Old user request", timestamp: 1 });
  const coldMedium = manager.appendMessage({ ...assistant, content: [{ type: "text", text: "m".repeat(2048) }],
    diagnostics: [{ type: "fixture", timestamp: 1, details: { trace: "d".repeat(16 * 1024) } }] });
  let coldAssistant = "";
  for (let i = 0; i < 18; i++) {
    const id = `tool-${i}`;
    const assistantId = manager.appendMessage({ ...assistant, stopReason: "toolUse", content: [
      { type: "thinking", thinking: `Prior reasoning ${i}: ` + "r".repeat(24 * 1024) },
      { type: "toolCall", id, name: "read", arguments: { i } }
    ] });
    if (!coldAssistant) coldAssistant = assistantId;
    manager.appendMessage({ role: "toolResult", toolName: "read", toolCallId: id, isError: false, timestamp: 1,
      content: [{ type: "text", text: `old output ${i} å\n` + "a".repeat(1024 * 1024) }], details: { tag: `old-${i}` } });
  }
  const oldLeaf = manager.appendMessage(assistant);
  manager.appendLabelChange(oldLeaf, "Before summary");
  manager.appendThinkingLevelChange("off");
  const oldSummary = "Superseded checkpoint: " + "s".repeat(32 * 1024);
  const coldCheckpoint = manager.appendCompaction(oldSummary, oldLeaf, 85000, { prior: true });
  const kept = manager.appendMessage({ role: "user", content: "Recent request", timestamp: 2 });
  manager.appendCompaction("Pi's existing checkpoint", kept, 95000);
  manager.appendMessage({ ...assistant, stopReason: "toolUse", content: [{ type: "toolCall", id: "tool-kept", name: "read", arguments: {} }] });
  const activeResult = manager.appendMessage({ role: "toolResult", toolName: "read", toolCallId: "tool-kept", isError: false,
    details: { tag: "visible" }, content: [{ type: "text", text: "visible output: " + "b".repeat(18 * 1024) }], timestamp: 2 });
  manager.appendMessage(assistant);
  manager.appendContextEdit(activeResult, { content: "Edited active result" });
  return { file: manager.getSessionFile()!, oldLeaf, activeResult, coldAssistant, coldMedium, coldCheckpoint, oldSummary };
}

function fixture(t: { after(callback: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-history-"));
  const close = () => closeAgentStateAt(join(root, ".pi", "pinory"));
  t.after(() => { close(); rmSync(root, { recursive: true, force: true }); });
  return { root, close };
}

async function hashFile(file: string) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

test("deferred history sends the same Responses body and cache key as Pi, retaining branches and export", async t => {
  const { root, close } = fixture(t);
  const { file, oldLeaf, activeResult, coldAssistant, coldMedium, coldCheckpoint, oldSummary } = transcript(root);
  const ordinary = join(root, "ordinary.jsonl");
  copyFileSync(file, ordinary);
  const native = SessionManager.open(ordinary, root);
  const built = runtimeHistoryStats();
  const initial = await PiRuntimeHistory.open(file);
  assert.ok(initial.manager.hasArchivedHistory(), "the first build does not construct the obsolete Pi tree");
  assert.equal(runtimeHistoryStats().indexBuilds, built.indexBuilds + 1);
  close();
  const statsBefore = runtimeHistoryStats();
  const history = await PiRuntimeHistory.open(file);
  const lazy = history.manager;
  assert.equal(lazy.getSessionId(), native.getSessionId());
  assert.equal(lazy.getLeafId(), native.getLeafId());
  assert.equal(lazy.getLabel(oldLeaf), "Before summary");
  assert.deepEqual(lazy.buildSessionContext(), native.buildSessionContext());
  assert.ok(lazy.hasArchivedHistory());
  assert.deepEqual(runtimeSessionCacheCoverage(lazy), sessionCacheCoverage(native.getEntries()));
  assert.equal(runtimeHistoryStats().indexHits, statsBefore.indexHits + 1);
  assert.equal(runtimeHistoryStats().scannedBytes, statsBefore.scannedBytes);
  assert.ok(runtimeHistoryStats().archiveMaterialized - statsBefore.archiveMaterialized < lazy.getEntryCount() / 3);
  assert.ok(runtimeHistoryStats().loadedBytes - statsBefore.loadedBytes < 128 * 1024, "Pi's checkpoint did not read summarized tool outputs");
  const current = lazy.getEntry(activeResult);
  assert.ok(current?.type === "message" && current.message.role === "toolResult");
  assert.equal(current.message.content, current.message.content);
  assert.equal(await hashFile(file), await hashFile(ordinary), "opening does not rewrite current-format history");

  const requests: string[] = [];
  let failSummary = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).hostname, "fixture.invalid");
    if (failSummary) return Response.json({ error: { message: "Summary fixture rejected" } }, { status: 400 });
    requests.push(await request.text());
    const item = { id: "message-fixture", type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "Done", annotations: [] }] };
    return new Response([
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "Done" },
      { type: "response.completed", response: { id: "response-fixture", status: "completed", model: model.id, output: [item],
        usage: { input_tokens: 40, output_tokens: 1, total_tokens: 41, input_tokens_details: { cached_tokens: 8 } } } }
    ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const stats = [];
  for (const manager of [native, lazy]) {
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(root, "auth.json"), allowModelNetwork: false });
    runtime.registerProvider("fixture", { api: model.api, apiKey: "fixture-token", baseUrl: model.baseUrl, models: [model] });
    const settings = SettingsManager.inMemory({ compaction: { enabled: false, keepRecentTokens: 64 }, retry: { enabled: false } });
    settings.getCacheWarmingMode = () => "off";
    const services = await createAgentSessionServices({ cwd: root, agentDir: root, settingsManager: settings, modelRuntime: runtime,
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
    const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model, tools: [] });
    try {
      await session.bindExtensions({});
      await session.prompt("Continue the recent request");
      const retiredBefore = runtimeHistoryStats().retired;
      const leafBefore = manager.getLeafId();
      failSummary = true;
      try { await assert.rejects(session.compact()); }
      finally { failSummary = false; }
      assert.equal(manager.getLeafId(), leafBefore, "a failed summary did not advance the branch");
      assert.equal(runtimeHistoryStats().retired, retiredBefore);
      const checkpoint = await session.compact();
      assert.ok(checkpoint.summary);
      if (manager === lazy) assert.ok(runtimeHistoryStats().retired > retiredBefore);
      await session.prompt("One more follow-up");
      assert.equal(session.getLastAssistantText(), "Done");
      const beforeStats = runtimeHistoryStats().loaded;
      const { tokens, toolCalls } = session.getSessionStats();
      stats.push({ tokens, toolCalls });
      assert.equal(toolCalls, 19);
      assert.equal(runtimeHistoryStats().loaded, beforeStats, "status does not hydrate compacted assistant messages");
    } finally { session.dispose(); }
  }
  assert.equal(requests.length, 6);
  assert.deepEqual(requests.slice(3), requests.slice(0, 3), "the summary and the subsequent model request stay byte identical");
  assert.equal(JSON.parse(requests[0]!).prompt_cache_key, lazy.getSessionId());
  assert.deepEqual(stats[1], stats[0]);
  assert.equal(history.isStale(file), false, "the runtime recognizes its own writes");
  const beforeAppend = runtimeHistoryStats();
  await history.flushIndex();
  assert.equal(runtimeHistoryStats().indexAppends, beforeAppend.indexAppends + 1);
  assert.ok(runtimeHistoryStats().appendScannedBytes - beforeAppend.appendScannedBytes < 16 * 1024);

  assert.deepEqual(lazy.getBranch(oldLeaf), native.getBranch(oldLeaf));
  const output = join(root, "export.jsonl");
  const nativeOutput = join(root, "native-export.jsonl");
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const beforeExport = runtimeHistoryStats();
  exportSessionJsonl((await PiRuntimeHistory.open(file)).manager, output);
  assert.equal(runtimeHistoryStats().indexHits, beforeExport.indexHits + 1, "appended snapshot can be used by the next process");
  exportSessionJsonl(SessionManager.open(file), nativeOutput);
  assert.equal(await hashFile(output), await hashFile(nativeOutput));

  const snapshot = (await PiRuntimeHistory.open(file)).manager;
  const medium = snapshot.getEntry(coldMedium);
  assert.ok(medium?.type === "message" && medium.message.role === "assistant");
  assert.equal(snapshot.countDeferredAssistantToolCalls?.(medium.message), 0, "older medium-size payloads are also deferred");
  const beforeDiagnostics = runtimeHistoryStats().loaded;
  assert.deepEqual(medium.message.diagnostics, [{ type: "fixture", timestamp: 1, details: { trace: "d".repeat(16 * 1024) } }]);
  assert.equal(runtimeHistoryStats().loaded, beforeDiagnostics + 1, "diagnostics are absent from the index and loaded on demand");
  const historicalAssistant = snapshot.getEntry(coldAssistant);
  assert.ok(historicalAssistant?.type === "message" && historicalAssistant.message.role === "assistant");
  assert.equal(snapshot.countDeferredAssistantToolCalls?.(historicalAssistant.message), 1);
  const wrapped = new Proxy(historicalAssistant.message, {});
  assert.equal(wrapped.content[1]?.type, "toolCall");
  wrapped.content = [];
  assert.deepEqual(historicalAssistant.message.content, []);
  assert.equal(snapshot.countDeferredAssistantToolCalls?.(historicalAssistant.message), undefined, "use live content after mutation");
  const checkpoint = snapshot.getEntry(coldCheckpoint);
  assert.ok(checkpoint?.type === "compaction");
  assert.equal(checkpoint.summary, oldSummary);
  assert.deepEqual(checkpoint.details, { prior: true });
  const stale = snapshot.getBranch(oldLeaf).find(entry => entry.type === "message" && entry.message.role === "toolResult");
  const staleMessage = stale?.type === "message" ? stale.message : undefined;
  assert.ok(staleMessage?.role === "toolResult");
  const fd = openSync(file, "r+");
  try {
    const head = Buffer.alloc(64 * 1024);
    readSync(fd, head, 0, head.length, 0);
    const offset = head.indexOf("old output 0");
    assert.ok(offset > 0);
    writeSync(fd, Buffer.from("new"), 0, 3, offset);
  } finally { closeSync(fd); }
  assert.throws(() => staleMessage.content, /changed on disk/);
});

test("archived checkpoints retain edited open-turn inputs and old branches", async t => {
  const { root, close } = fixture(t);
  const { file, oldLeaf } = transcript(root);
  const native = SessionManager.open(file);
  const completed = native.getLeafId()!;
  const user = native.appendMessage({ role: "user", content: "Original instruction", timestamp: 1 });
  const omitted = native.appendMessage(assistant);
  native.appendContextEdit(omitted, null);
  native.appendContextEdit(user, { content: "Edited instruction" });
  const checkpoint = native.appendCompaction("In progress", null, 10_000);
  await PiRuntimeHistory.open(file);
  close();
  const archived = (await PiRuntimeHistory.open(file)).manager;
  assert.ok(archived.hasArchivedHistory());
  const openContext = archived.buildSessionContext();
  assert.deepEqual(openContext, native.buildSessionContext());
  assert.ok(openContext.messages.some(message => message.role === "custom" && String(message.content).includes("Edited instruction")));
  assert.equal(JSON.stringify(archived.buildContextEntries()), JSON.stringify(native.buildContextEntries()));
  for (const id of [completed, oldLeaf, checkpoint]) {
    archived.branch(id);
    native.branch(id);
    assert.deepEqual(archived.buildSessionContext(), native.buildSessionContext());
  }
  assert.deepEqual(archived.entryStatistics(), native.entryStatistics());
});

test("counting turns follows the selected branch without opening archived entries", async t => {
  const { root, close } = fixture(t);
  const { file, oldLeaf } = transcript(root);
  await PiRuntimeHistory.open(file);
  close();
  const archived = (await PiRuntimeHistory.open(file)).manager;
  assert.ok(archived.hasArchivedHistory());
  const main = archived.getLeafId()!;
  const count = (expected: number) => {
    const before = runtimeHistoryStats();
    assert.deepEqual(projectPiSessionState({ sessionManager: archived }, { userTurns: true }), { userTurns: expected });
    assert.equal(runtimeHistoryStats().archiveMaterialized, before.archiveMaterialized);
    assert.equal(runtimeHistoryStats().loadedBytes, before.loadedBytes);
  };
  count(2); // Counts the original user turn even though Pi summarized it.
  archived.branch(oldLeaf);
  count(1);
  archived.appendMessage({ role: "user", content: "Another branch", timestamp: 3 });
  archived.appendMessage(assistant);
  const branch = archived.appendCompaction("Checkpoint on the side branch", null, 10_000);
  count(2);
  archived.branch(main);
  count(2); // The side branch is not counted.
  const user = archived.appendMessage({ role: "user", content: "Continue main", timestamp: 4 });
  archived.appendContextEdit(user, null);
  count(3); // This is a count of recorded turns, not projected messages.
  archived.branch(branch);
  count(2);
  assert.equal(archived.entryStatistics().userMessages, 4);
});

test("successive checkpoints retire live large payloads and old reads do not warm the live history", t => {
  const { root } = fixture(t);
  const manager = SessionManager.create(root, root);
  const history = PiRuntimeHistory.track(manager)!;
  const firstInput = "\u00e5".repeat(1024 * 1024);
  const first = manager.appendMessage({ role: "user", content: firstInput, timestamp: 1 });
  const result = () => ({
    role: "toolResult" as const, toolName: "read", toolCallId: "tool-live", isError: false,
    content: [{ type: "text" as const, text: "live output ".repeat(128 * 1024) }], timestamp: 2
  });
  const firstResult = manager.appendMessage(result());
  manager.appendMessage(assistant);
  const before = runtimeHistoryStats();
  manager.appendCompaction("First checkpoint", null, 10_000);
  assert.equal(manager.buildSessionContext().messages[0]?.role, "compactionSummary");
  assert.ok(runtimeHistoryStats().retiredBytes - before.retiredBytes > 2 * 1024 * 1024);
  assert.equal(runtimeHistoryStats().scannedBytes, before.scannedBytes);
  assert.equal(runtimeHistoryStats().loaded, before.loaded);

  const historical = manager.getEntry(first);
  assert.ok(historical?.type === "message" && historical.message.role === "user");
  const historicalResult = manager.getEntry(firstResult);
  assert.ok(historicalResult?.type === "message" && historicalResult.message.role === "toolResult");
  const userMessage = historical.message, toolMessage = historicalResult.message;
  assert.equal(typeof Object.getOwnPropertyDescriptor(toolMessage, "content")?.get, "function");
  for (let i = 1; i <= 2; i++) {
    const loadedBefore = runtimeHistoryStats().loaded;
    history.borrowHistory(() => {
      assert.equal(userMessage.content, firstInput);
      assert.deepEqual(toolMessage.content, result().content);
    });
    assert.equal(runtimeHistoryStats().loaded - loadedBefore, 2, "a one-off read did not warm old records");
  }

  const pending = manager.appendMessage({ role: "user", content: "Still needed: " + "c".repeat(2048), timestamp: 3 });
  const live = manager.appendMessage(result());
  const liveEntry = manager.getEntry(live);
  assert.ok(liveEntry?.type === "message" && liveEntry.message.role === "toolResult");
  const liveMessage = liveEntry.message;
  manager.appendCompaction("Second checkpoint, during the turn", null, 20_000);
  const current = manager.buildSessionContext();
  assert.ok(current.messages.some(message => message.role === "custom" && String(message.content).includes("Still needed")));
  assert.notEqual(liveEntry.message, liveMessage, "Pi's original finalized message was not changed in place");
  assert.deepEqual(liveMessage.content, result().content);
  const warm = runtimeHistoryStats().loaded;
  for (let i = 0; i < 3; i++) assert.deepEqual(manager.buildSessionContext(), current);
  assert.equal(runtimeHistoryStats().loaded, warm, "the open-turn inputs do not keep rereading from disk");

  const newest = manager.getLeafId()!;
  manager.branch(pending);
  const restoredBranch = manager.buildSessionContext();
  assert.equal(restoredBranch.messages.at(-1)?.role, "user");
  manager.branch(newest);
  const native = SessionManager.open(manager.getSessionFile()!, root);
  assert.deepEqual(manager.buildSessionContext(), native.buildSessionContext());

  manager.appendMessage(assistant);
  manager.appendCompaction("Third checkpoint, after the turn", null, 30_000);
  manager.buildSessionContext();
  manager.branch(newest);
  assert.deepEqual(manager.buildSessionContext(), current);
  const once = runtimeHistoryStats().loaded;
  assert.deepEqual(manager.buildSessionContext(), current);
  assert.equal(runtimeHistoryStats().loaded, once, "visiting a cold checkpoint retains its recovered user inputs");
});

test("corrupt index, external edits plus append and truncation never provide trusted history", async t => {
  const { root, close } = fixture(t);
  const { file } = transcript(root);
  await PiRuntimeHistory.open(file);
  const db = projectAgentState(root);
  db.prepare("UPDATE transcript_runtime_blocks SET content=zeroblob(length(content)) WHERE seq=0").run();
  const prior = runtimeHistoryStats();
  const history = await PiRuntimeHistory.open(file);
  assert.equal(runtimeHistoryStats().indexHits, prior.indexHits);
  assert.equal(runtimeHistoryStats().indexBuilds, prior.indexBuilds + 1);
  const leaf = history.manager.getLeafId()!;
  const fd = openSync(file, "r+");
  const { atime, mtime } = statSync(file);
  try {
    const head = Buffer.alloc(64 * 1024);
    readSync(fd, head, 0, head.length, 0);
    const offset = head.indexOf("Old user request");
    assert.ok(offset > 0);
    writeSync(fd, Buffer.from("New"), 0, 3, offset);
  } finally { closeSync(fd); }
  utimesSync(file, atime, mtime);
  assert.equal(history.isStale(file), true, "same-size changes invalidate the exact revision");
  history.manager.appendMessage(assistant);
  await history.flushIndex();
  assert.equal(runtimeHistoryStats().indexAppends, prior.indexAppends, "a local append cannot bless an external edit");
  close();
  const rebuilt = await PiRuntimeHistory.open(file);
  const oldUser = rebuilt.manager.getBranch(leaf).find(e => e.type === "message" && e.message.role === "user");
  assert.ok(oldUser?.type === "message" && oldUser.message.role === "user");
  assert.equal(oldUser.message.content, "New user request");
  assert.equal(runtimeHistoryStats().indexHits, prior.indexHits);
  const lastEnd = statSync(file).size;
  appendFileSync(file, "\n");
  await PiRuntimeHistory.open(file);
  assert.equal(runtimeHistoryStats().indexHits, prior.indexHits, "even external pure appends go through a full verification");
  truncateSync(file, lastEnd);
  await PiRuntimeHistory.open(file);
  assert.equal(runtimeHistoryStats().indexHits, prior.indexHits);
  forgetTranscript(file);
  assert.equal(projectAgentState(root).prepare("SELECT count(*) n FROM transcript_runtime_blocks").get()?.n, 0);
  await PiRuntimeHistory.open(file);
  truncateSync(file, 1024 * 1024);
  reconcileTranscripts(root, "default", [{ filePath: file, stats: statSync(file) }]);
  assert.equal(projectAgentState(root).prepare("SELECT count(*) n FROM transcript_runtime_blocks").get()?.n, 0);
});

test("large local appends do not invalidate a runtime, but replacement, external append and removal do", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-revision-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manager = SessionManager.create(root, root);
  const history = PiRuntimeHistory.track(manager)!;
  const file = manager.getSessionFile()!;
  assert.equal(history.isStale(file), false);
  manager.appendMessage({ role: "user", content: "x".repeat(256 * 1024), timestamp: 1 });
  assert.equal(history.isStale(file), false);
  const branchId = manager.getLeafId()!;
  manager.appendMessage(assistant);
  manager.branch(branchId);
  assert.equal(history.isStale(file), false, "a manually selected branch remains the current branch");
  utimesSync(file, 1, 1);
  manager.appendMessage(assistant);
  assert.equal(history.isStale(file), true, "a local append must not bless an unobserved revision");
  const reopened = await PiRuntimeHistory.open(file);
  appendFileSync(file, "\n");
  assert.equal(reopened.isStale(file), true);
  const appended = await PiRuntimeHistory.open(file);
  truncateSync(file, 0);
  assert.equal(appended.isStale(file), true);
  rmSync(file);
  assert.equal(appended.isStale(file), true);
});

test("runtime index splits dense batches without losing record order", t => {
  const { root, close } = fixture(t);
  const file = join(root, ".pi", "agents", "default", "sessions", "dense.jsonl");
  const rows = Array.from({ length: 256 }, (_, i) => ({
    entry: { type: "session" as const, id: String(i), timestamp: "", cwd: "m".repeat(2600), version: 3 }
  }));
  const blocks = new RuntimeHistoryBlocks();
  for (const row of rows) blocks.add(row);
  const data = blocks.finish();
  assert.ok(data && data.length > 1);
  const index = RuntimeHistoryIndex.forFile(file)!;
  assert.equal(index.write("rev", 20_000_000, data, false, () => true), true);
  close();
  const restored: typeof rows[number][] = [];
  assert.equal(RuntimeHistoryIndex.forFile(file)!.read("rev", 20_000_000, snapshot => {
    snapshot.visit(block => restored.push(...block as typeof rows));
  }), true);
  assert.deepEqual(restored, rows);

  const oversize = new RuntimeHistoryBlocks();
  oversize.add({ entry: { ...rows[0]!.entry, cwd: "m".repeat(600 * 1024) } });
  assert.equal(oversize.finish(), undefined, "a single oversize record still cannot exceed the cache limit");
});

test("history too large to encode still opens with the same context and old branch", async t => {
  const { root } = fixture(t);
  const { file, oldLeaf } = transcript(root);
  const manager = SessionManager.open(file, root);
  appendFileSync(file, JSON.stringify({ type: "session_info", name: "n".repeat(600 * 1024), id: "oversize",
    parentId: manager.getLeafId(), timestamp: new Date(0).toISOString() }) + "\n");
  const native = SessionManager.open(file, root);
  const before = runtimeHistoryStats();
  const { manager: fallback } = await PiRuntimeHistory.open(file);
  assert.equal(fallback.hasArchivedHistory(), false);
  assert.equal(runtimeHistoryStats().indexBuilds, before.indexBuilds);
  assert.deepEqual(fallback.buildSessionContext(), native.buildSessionContext());
  assert.deepEqual(fallback.getBranch(oldLeaf), native.getBranch(oldLeaf));
});

test("runtime index retains a bounded number of project snapshots and reading does not touch the cache", t => {
  const { root, close } = fixture(t);
  const location = (n: number) => join(root, ".pi", "agents", "default", "sessions", `${n}.jsonl`);
  const first = RuntimeHistoryIndex.forFile(location(0))!;
  const entries = new RuntimeHistoryBlocks();
  entries.add({ entry: { type: "session", id: "fixture", timestamp: "", cwd: root, version: 3 } });
  const data = entries.finish()!;
  assert.equal(first.write("rev", 20_000_000, data, false, () => true), true);
  for (let i = 1; i <= 64; i++) {
    assert.ok(first.read("rev", 20_000_000, () => {}));
    assert.equal(RuntimeHistoryIndex.forFile(location(i))!.write("rev", 20_000_000, data, false, () => true), true);
  }
  close();
  const db = projectAgentState(root);
  assert.equal(db.prepare("SELECT count(*) n FROM transcript_runtime").get()?.n, 64);
  assert.equal(db.prepare("SELECT count(*) n FROM transcript_runtime_blocks").get()?.n, 64);
  assert.equal(first.read("rev", 20_000_000, () => assert.fail("Evicted index must not return records")), false);
});

test("revision observer failure cannot undo a persisted Pi append", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-observer-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manager = SessionManager.create(root, root);
  manager.observePersistence = () => { throw new Error("stat failed"); };
  manager.appendMessage({ role: "user", content: "Persist this", timestamp: 1 });
  manager.observePersistence = () => () => { throw new Error("observation failed"); };
  const leaf = manager.appendMessage(assistant);
  assert.equal(manager.getLeafId(), leaf);
  assert.equal(SessionManager.open(manager.getSessionFile()!).getLeafId(), leaf);
});
