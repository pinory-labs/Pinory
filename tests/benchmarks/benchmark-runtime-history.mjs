import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldToGc } from "node:timers/promises";

const [mode, file, rootPath] = process.argv.slice(2);
const mib = 1024 * 1024;
const memory = () => ({
  rssMiB: +(process.memoryUsage().rss / mib).toFixed(1),
  heapMiB: +(process.memoryUsage().heapUsed / mib).toFixed(1),
  peakRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(1)
});
if (mode) {
  const { AgentSession, SessionManager } = await import("@earendil-works/pi-coding-agent");
  const { PiRuntimeHistory, runtimeHistoryStats } = await import("../../app/core/pi-runtime-history.ts");
  const { closeAgentStates } = await import("../../app/core/agent-state.ts");
  const p95 = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
  if (mode === "live-native" || mode === "live-runtime") {
    assert.ok(global.gc, "Run with --expose-gc");
    const root = mkdtempSync(join(tmpdir(), "pinory-live-history-"));
    try {
      const manager = SessionManager.create(root, root);
      if (mode === "live-runtime") PiRuntimeHistory.track(manager);
      const usage = { input: 0, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 1,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      const collect = async () => { await yieldToGc(); global.gc(); return memory(); };
      const baseline = await collect();
      const rounds = [];
      for (let i = 0; i < 4; i++) {
        manager.appendMessage({ role: "user", content: `Request ${i}`, timestamp: i });
        for (let part = 0; part < 4; part++) {
          const text = `${i}:${part}:` + String.fromCharCode(97 + 4 * i + part).repeat(8 * mib);
          text.charCodeAt(text.length - 1);
          manager.appendMessage({ role: "toolResult", toolName: "fixture", toolCallId: `${i}:${part}`, isError: false,
            content: [{ type: "text", text }], timestamp: i });
        }
        manager.appendMessage({ role: "assistant", api: "openai-responses", provider: "fixture", model: "fixture",
          content: [{ type: "text", text: "Complete" }], timestamp: i, stopReason: "stop", usage });
        const before = await collect();
        const start = performance.now();
        manager.appendCompaction(`Checkpoint ${i}`, null, 100_000);
        assert.equal(manager.buildSessionContext().messages.length, 1);
        const checkpointMs = +(performance.now() - start).toFixed(1);
        const after = await collect();
        rounds.push({ before, after, checkpointMs });
      }
      const activity = runtimeHistoryStats();
      assert.equal(activity.scannedBytes, 0);
      assert.equal(activity.loadedBytes, 0);
      if (mode === "live-runtime") assert.ok(activity.retiredBytes >= 128 * mib);
      console.log(JSON.stringify({ mode, baseline, rounds, ...activity }));
    } finally {
      assert.equal(dirname(root), tmpdir());
      rmSync(root, { recursive: true, force: true });
    }
    process.exit(0);
  }
  if (mode === "rpc") {
    const { createAgentProvider } = await import("../fixtures/agent-provider.ts");
    const { appHomeDir } = await import("../../app/core/paths.ts");
    const { startRpcSession, destroyAllRpcSessions } = await import("../../app/core/rpc-manager.ts");
    const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
    let timestamp;
    const provider = await createAgentProvider(appHomeDir, async () => { timestamp ??= performance.now(); });
    const requests = [];
    try {
      writeProjectRuntimeSettings(rootPath, { executionMode: "host-unrestricted", approvalMode: "trusted" });
      for (let i = 0; i < 12; i++) {
        timestamp = undefined;
        const start = performance.now();
        const { session } = await startRpcSession("benchmark", file, rootPath);
        await session.send({ type: "prompt", message: "Continue the checkpoint", clientMessageId: `probe-${i}` });
        await session.inner.waitForIdle();
        assert.equal(provider.requests.length, i + 1);
        requests.push(Math.round(timestamp - start));
        await session.destroy();
        closeAgentStates();
      }
      const activity = runtimeHistoryStats();
      assert.equal(activity.indexHits, requests.length);
      assert.equal(activity.scannedBytes, 0);
      console.log(JSON.stringify({ mode, firstRequestMs: requests[0], subsequentP95Ms: p95(requests.slice(1)),
        requests, ...activity }));
    } finally { await destroyAllRpcSessions(); await provider.close(); closeAgentStates(); }
    process.exit(0);
  }
  if (mode === "turn-count" || mode === "turn-count-legacy") {
    const { projectPiSessionState } = await import("../../resources/extension-runtime/pi-session-state.ts");
    const manager = (await PiRuntimeHistory.open(file)).manager;
    assert.ok(manager.hasArchivedHistory());
    assert.equal(runtimeHistoryStats().indexHits, 1);
    assert.equal(runtimeHistoryStats().scannedBytes, 0);
    manager.buildSessionProjection();
    global.gc();
    const before = runtimeHistoryStats();
    const baseline = memory(), start = performance.now();
    const userTurns = mode === "turn-count-legacy"
      ? manager.getBranch().filter(entry => entry.type === "message" && entry.message.role === "user").length
      : projectPiSessionState({ sessionManager: manager }, { userTurns: true }).userTurns;
    const elapsedMs = +(performance.now() - start).toFixed(2);
    const materialized = runtimeHistoryStats().archiveMaterialized - before.archiveMaterialized;
    const after = memory();
    if (mode === "turn-count") assert.equal(materialized, 0);
    assert.equal(runtimeHistoryStats().loadedBytes, before.loadedBytes);
    console.log(JSON.stringify({ mode, userTurns, elapsedMs, materialized, baseline, after }));
    process.exit(0);
  }
  global.gc();
  const baseline = memory();
  const resume = async () => {
    const start = performance.now();
    const manager = mode === "native" ? SessionManager.open(file) : (await PiRuntimeHistory.open(file)).manager;
    const context = manager.buildSessionContext();
    assert.equal(context.messages.at(-1)?.content, "Continue from the current checkpoint");
    const elapsedMs = Math.round(performance.now() - start);
    const statusStart = performance.now();
    const stats = AgentSession.prototype.getSessionStats.call({
      sessionManager: manager, getContextUsage: () => undefined
    });
    const statsMs = Math.round(performance.now() - statusStart);
    assert.equal(stats.toolCalls, stats.toolResults);
    global.gc();
    return { elapsedMs, statsMs, ...memory(), entries: manager.getEntryCount() };
  };
  const resumes = [];
  for (let i = 0; i < (mode === "indexed" ? 24 : mode === "build" ? 1 : 2); i++) {
    const result = await resume();
    closeAgentStates();
    await yieldToGc();
    global.gc();
    resumes.push({ ...result, released: memory() });
  }
  const activity = runtimeHistoryStats();
  if (mode === "indexed") {
    assert.equal(activity.indexHits, resumes.length);
    assert.equal(activity.scannedBytes, 0);
    const perRestore = activity.archiveMaterialized / resumes.length;
    assert.ok(perRestore < resumes[0].entries * (process.env.PINORY_BENCH_OPEN_TURN === "1" ? 0.5 : 0.1),
      "indexed recovery must not instantiate the summarized entry graph");
  }
  if (mode === "build") assert.equal(activity.indexBuilds, 1);
  console.log(JSON.stringify({ mode, baseline, recoveryP95Ms: p95(resumes.map(result => result.elapsedMs)),
    resumes: resumes.length > 2 ? [resumes[0], resumes.at(-1)] : resumes, ...activity }));
} else {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-benchmark-"));
  const transcript = join(root, "synthetic.jsonl");
  try {
    const { CURRENT_SESSION_VERSION } = await import("@earendil-works/pi-coding-agent");
    const timestamp = new Date(0).toISOString();
    const sizeMiB = Number(process.env.PINORY_BENCH_HISTORY_MIB ?? 250);
    assert.ok(Number.isInteger(sizeMiB) && sizeMiB >= 16);
    writeFileSync(transcript, JSON.stringify({ type: "session", version: CURRENT_SESSION_VERSION, id: "benchmark", cwd: root, timestamp }) + "\n");
    let parentId = null, pending = "", fd = openSync(transcript, "a");
    const flush = () => {
      if (pending) { writeSync(fd, pending); pending = ""; }
    };
    const append = fields => {
      const id = String(Number(parentId) + 1);
      pending += JSON.stringify({ ...fields, id, parentId, timestamp }) + "\n";
      if (pending.length > mib) flush();
      parentId = id;
    };
    // Mix thinking, tool arguments/results, and frequent large checkpoints.
    const density = process.env.PINORY_BENCH_DENSE_HISTORY === "1" ? 4 : 1;
    const thought = "x".repeat(26 * 1024 / density), args = "y".repeat(6 * 1024 / density), result = "z".repeat(12 * 1024 / density);
    const summary = "s".repeat(110 * 1024 / density);
    const usage = { input: 20, output: 2, cacheRead: 10, cacheWrite: 0, totalTokens: 32,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const batches = Math.floor(sizeMiB * mib / (thought.length + args.length + result.length + summary.length / 25));
    try { for (let i = 0; i < batches; i++) {
      append({ type: "message", message: { role: "user", content: `Request ${i}`, timestamp: i } });
      append({ type: "message", message: { role: "assistant", provider: "fixture", model: "fixture", timestamp: i,
        stopReason: "toolUse", usage, content: [{ type: "thinking", thinking: `${i}: ${thought}` },
          { type: "toolCall", id: `call-${i}`, name: "read", arguments: { query: `${i}: ${args}` } }] } });
      append({ type: "message", message: { role: "toolResult", toolName: "read", toolCallId: `call-${i}`, isError: false,
        content: [{ type: "text", text: `${i}: ${result}` }], timestamp: i } });
      if (i % 25 === 24) append({ type: "compaction", summary: `${i}: ${summary}`,
        firstKeptEntryId: String(Number(parentId) + 1), tokensBefore: 1_000_000 });
    }
    if (process.env.PINORY_BENCH_OPEN_TURN !== "1") {
      append({ type: "message", message: { role: "assistant", stopReason: "stop", provider: "fixture", model: "fixture",
        content: [{ type: "text", text: "Last completed turn" }], timestamp: 1, usage } });
    }
    const checkpoint = String(Number(parentId) + 1);
    append({ type: "compaction", summary: "Prior work summarized by Pi", firstKeptEntryId: checkpoint, tokensBefore: 1_000_000 });
    append({ type: "message", message: { role: "user", content: "Continue from the current checkpoint", timestamp: 1 } });
    flush();
    } finally { closeSync(fd); }
    console.log(`Transcript: ${(statSync(transcript).size / mib).toFixed(1)} MiB`);
    const indexedFile = join(root, ".pi", "agents", "default", "sessions", "synthetic.jsonl");
    const modes = process.env.PINORY_BENCH_MODES?.split(",")
      ?? (process.env.PINORY_BENCH_OPEN_TURN === "1" ? ["build", "indexed"] : ["native", "deferred", "build", "indexed", "rpc"]);
    for (const run of modes) {
      if (run === "build") { mkdirSync(dirname(indexedFile), { recursive: true }); renameSync(transcript, indexedFile); }
      const fileForRun = run === "native" || run === "deferred" ? transcript : indexedFile;
      const result = spawnSync(process.execPath, ["--expose-gc", process.argv[1], run, fileForRun, root],
        { encoding: "utf8", windowsHide: true, env: { ...process.env, PINORY_HOME: join(root, "home"),
          PINORY_CACHE_DIR: join(root, "cache"), PINORY_RUNTIME_HOME: join(root, "runtime") } });
      assert.equal(result.status, 0, result.stderr || String(result.error));
      console.log(result.stdout.trim());
      if (run === "turn-count" || run === "turn-count-legacy")
        assert.equal(JSON.parse(result.stdout.trim()).userTurns, batches + 1);
      if (run === "build") console.log(`Index database: ${(statSync(join(root, ".pi", "pinory", "agent-state.sqlite")).size / mib).toFixed(2)} MiB`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}
