import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { SessionManager, SettingsManager, type AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { MediaTaskRegistry } from "./media-task-registry.ts";
import { AgentSessionWrapper, destroyAllRpcSessions, estimateToolSchemaTokens, invalidateRpcSessions, invalidateRpcSessionsForCwd, startRpcSession } from "./rpc-manager.ts";
import type { AgentSessionLike, ModelLike } from "./pi-types.ts";
import { extensionDataSegments } from "../../resources/extension-runtime/extension-data.ts";
import { currentSecurityContext } from "./security/context.ts";
import { pathKey } from "./path-utils.ts";
import { disabledBuiltinExtensions } from "../../tests/fixtures/extension-settings.ts";
import { beginUserWait } from "./user-wait.ts";

test("source abort reaches asynchronous settlement work through the host operation signal", { timeout: 5000 }, async () => {
  let entered!: () => void, observed: AbortSignal | undefined;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const inner = { sessionId: "async-settlement", sessionFile: "", isStreaming: false, isCompacting: false,
    model: undefined, agent: {}, messages: [], sessionManager: { getCwd: () => process.cwd() },
    extensionRunner: { hasHandlers: () => false },
    async prompt() {
      observed = currentSecurityContext()?.signal; assert.ok(observed);
      entered(); await new Promise<void>(resolve => observed!.addEventListener("abort", () => resolve(), { once: true }));
    }, async abort() {}, dispose() {}
  } as unknown as AgentSessionLike;
  const wrapper = new AgentSessionWrapper(inner);
  try {
    const work = wrapper.send({ type: "prompt", message: "continue independent work" });
    await ready; assert.equal(observed!.aborted, false);
    await wrapper.send({ type: "abort" }); await work;
    assert.equal(observed!.aborted, true);
  } finally { await wrapper.destroy(); }
});

test("retained cancellation signals do not keep closed sessions alive", {
  skip: typeof globalThis.gc !== "function", timeout: 15_000
}, async () => {
  async function retire(action: "finish" | "abort" | "close") {
    let entered!: (signal: AbortSignal) => void, finish!: () => void;
    const ready = new Promise<AbortSignal>(resolve => { entered = resolve; });
    const done = new Promise<void>(resolve => { finish = resolve; });
    const inner = {
      sessionId: `retire-${action}`, isStreaming: false, isCompacting: false,
      sessionManager: { getCwd: () => process.cwd() },
      extensionRunner: { hasHandlers: () => false },
      async prompt() {
        const signal = currentSecurityContext()?.signal;
        assert.ok(signal);
        signal.addEventListener("abort", finish, { once: true });
        entered(signal);
        try { await done; } finally { signal.removeEventListener("abort", finish); }
      },
      async abort() {},
      dispose() {}
    } as unknown as AgentSessionLike;
    const session = new AgentSessionWrapper(inner);
    const ref = new WeakRef(session);
    const work = session.send({ type: "prompt", message: "Run the fixture" });
    const signal = await ready;
    try {
      if (action === "finish") finish();
      else if (action === "abort") await session.send({ type: "abort" });
      else await session.destroy();
      await work;
    } finally {
      finish();
      await session.destroy();
    }
    // Simulate a transport that outlives the request and still owns its signal.
    return { ref, signal };
  }

  for (const action of ["finish", "abort", "close"] as const) {
    const { ref, signal } = await retire(action);
    for (let i = 0; i < 5; i++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      globalThis.gc!();
    }
    assert.equal(ref.deref(), undefined, `${action}: transport must not keep the closed session alive`);
    assert.equal(signal.aborted, action !== "finish");
    if (signal.aborted) {
      assert.ok(signal.reason instanceof Error);
      assert.equal(signal.reason.message, action === "abort" ? "Agent 工作已取消" : "Agent 会话已关闭");
      assert.match(signal.reason.stack ?? "", /AgentSessionWrapper\.abortPrompts/);
    }
  }
});

test("a hung Pi shutdown is bounded and still disposes the session exactly once", { timeout: 8000 }, async () => {
  let disposed = 0, notified = 0, emitted = 0;
  const inner = { sessionId: "hung-shutdown", extensionRunner: {
    hasHandlers: () => true,
    emit: () => { emitted++; return new Promise(() => {}); }
  }, dispose: () => { disposed++; } } as unknown as AgentSessionLike;
  const wrapped = new AgentSessionWrapper(inner);
  wrapped.onDestroy(() => { notified++; });
  const first = wrapped.destroy(), second = wrapped.destroy();
  assert.equal(first, second);
  await assert.rejects(first, /Pi session shutdown exceeded/);
  assert.equal(disposed, 1); assert.equal(notified, 1); assert.equal(emitted, 1);
  assert.equal(wrapped.isAlive(), false);
});

test("clearing a conversation permanently removes all branches while preserving its identity and settings", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-clear-context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manager = SessionManager.create(dir, dir);
  manager.appendSessionInfo("App conversation");
  manager.appendModelChange("test", "test-model");
  manager.appendThinkingLevelChange("high");
  const user = { role: "user" as const, content: "old context", timestamp: Date.now() };
  manager.appendMessage(user);
  manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "old answer" }], api: "openai-completions", provider: "test", model: "test", usage: { input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0} }, stopReason: "stop", timestamp: Date.now() });
  manager.resetLeaf();
  manager.appendMessage({ ...user, content: "another old branch" });
  const agent = new Agent({ streamFn: () => { throw new Error("Clearing must never call a model"); } }); agent.state.messages = [user];
  const inner = { sessionId: manager.getSessionId(), sessionFile: manager.getSessionFile(), sessionManager: manager, agent, isIdle: true,
    model: { provider: "test", id: "test-model" }, thinkingLevel: "high",
    extensionRunner: { hasHandlers: () => false },
    clearQueue: () => { agent.clearSteeringQueue(); agent.clearFollowUpQueue(); }, dispose() {} } as unknown as AgentSessionLike;
  const wrapped = new AgentSessionWrapper(inner), id = wrapped.sessionId;
  const events: unknown[] = []; wrapped.onEvent(event => events.push(event));
  try {
    await wrapped.send({ type: "clear_session_context" });
    assert.equal(wrapped.sessionId, id);
    assert.deepEqual(agent.state.messages, []);
    const reopened = SessionManager.open(manager.getSessionFile()!, dir);
    assert.equal(reopened.getSessionId(), id);
    assert.deepEqual(reopened.buildSessionContext().messages, []);
    assert.equal(reopened.getEntries().some(entry => entry.type === "message"), false);
    assert.equal(reopened.getSessionName(), "App conversation");
    assert.equal(reopened.buildSessionContext().thinkingLevel, "high");
    assert.deepEqual(reopened.buildSessionContext().model, { provider: "test", modelId: "test-model" });
    assert.equal(readFileSync(manager.getSessionFile()!, "utf8").includes("old"), false);
    manager.appendMessage({ ...user, content: "new conversation" });
    assert.equal(SessionManager.open(manager.getSessionFile()!, dir).buildSessionContext().messages.length, 1);
    assert.ok(events.some(event => (event as {type:string}).type === "session_file_changed"));
    Object.defineProperty(inner, "isIdle", { value: false });
    await assert.rejects(wrapped.send({ type: "clear_session_context" }), /等待/);
  } finally { await wrapped.destroy(); }
});

test("estimates tool schema tokens without exposing the schema", () => {
  const small = estimateToolSchemaTokens({ name: "read", description: "Read a file", parameters: { type: "object" } });
  const large = estimateToolSchemaTokens({
    name: "browser_launch",
    description: "Launch a browser",
    parameters: { type: "object", properties: { url: { type: "string", description: "Target URL" } } }
  });

  assert.ok(small > 0);
  assert.ok(large > small);
  assert.equal(estimateToolSchemaTokens(null), 0);
});

test("navigates to an edit target before applying the prompt model", async () => {
  const calls: string[] = [];
  const luna = createModel("gpt-5.6-luna");
  const sol = createModel("gpt-5.6-sol");
  let leafId = "current-leaf";
  let currentModel = luna;
  const inner = {
    sessionId: "session-1",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    get model() {
      return currentModel;
    },
    modelRuntime: {
      getModel(provider: string, modelId: string) {
        return provider === "newapi" && modelId === sol.id ? sol : undefined;
      }
    },
    sessionManager: {
      getCwd() { return process.cwd(); },
      getLeafId() {
        return leafId;
      }
    },
    settingsManager: {},
    agent: {},
    messages: [],
    extensionRunner: {
      hasHandlers() {
        return false;
      }
    },
    async navigateTree(targetId: string) {
      calls.push(`navigate:${targetId}`);
      leafId = targetId;
      currentModel = luna;
      return { cancelled: false };
    },
    async setModel(model: ModelLike) {
      calls.push(`model:${model.id}`);
      currentModel = model;
    },
    setThinkingLevel() {},
    async prompt() {
      calls.push(`prompt:${currentModel.id}`);
    },
    subscribe() {
      return () => undefined;
    },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);

  try {
    await session.send({
      type: "prompt",
      message: "edited prompt",
      targetId: "history-leaf",
      promptProvider: "newapi",
      promptModelId: "gpt-5.6-sol"
    });
  } finally {
    await session.destroy();
  }

  assert.deepEqual(calls, [
    "navigate:history-leaf",
    "model:gpt-5.6-sol",
    "prompt:gpt-5.6-sol"
  ]);
});

test("prompting ignores a legacy Pinory compaction limit and leaves automatic compaction to Pi", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pinory-rpc-compaction-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".pi"));
  writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ pinory: { compaction: { absoluteTokenLimit: 1 } } }));
  const calls: string[] = [];
  const inner = {
    sessionId: "native-compaction-session",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    thinkingLevel: "off",
    model: createModel("chat"),
    sessionManager: { getCwd: () => root },
    settingsManager: SettingsManager.inMemory(),
    getContextUsage: () => ({ tokens: 50_000, contextWindow: 128_000, percent: 39 }),
    messages: [],
    extensionRunner: { hasHandlers() { return false; } },
    async compact() { calls.push("compact"); },
    async prompt() { calls.push("prompt"); },
    setThinkingLevel() {},
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  try {
    await session.send({ type: "prompt", message: "Continue the conversation" });
    assert.deepEqual(calls, ["prompt"]);
    await session.send({ type: "compact" });
    assert.deepEqual(calls, ["prompt", "compact"]);
  } finally {
    await session.destroy();
  }
});

test("reopening one session waits for its retiring runtime and shares a single replacement", { timeout: 15_000 }, async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-rpc-reopen-"));
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify(disabledBuiltinExtensions()));
  const id = randomUUID();
  const open = () => startRpcSession(id, "", project, [], { newSessionId: id });
  const { session: original } = await open();
  for (let i = 0; i < 5; i++) assert.equal((await open()).session, original);

  let entered!: () => void, release!: () => void;
  const shutdownEntered = new Promise<void>(resolve => { entered = resolve; });
  const shutdownGate = new Promise<void>(resolve => { release = resolve; });
  const runner = original.inner.extensionRunner;
  t.mock.method(runner, "hasHandlers", (name: string) => name === "session_shutdown");
  t.mock.method(runner, "emit", async () => { entered(); await shutdownGate; });
  const createSettings = t.mock.method(SettingsManager, "create");
  const retired = original.invalidateForReload();
  const reopen = [open(), open(), open()];
  try {
    await shutdownEntered;
    assert.equal(original.isAlive(), false);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(createSettings.mock.callCount(), 0, "replacement must not initialize before shutdown completes");
    release();
    await retired;

    const [{ session: replacement }, ...others] = await Promise.all(reopen);
    assert.notEqual(replacement, original);
    assert.ok(replacement.isAlive());
    for (const { session } of others) assert.equal(session, replacement);
    assert.equal((await open()).session, replacement, "retiring the old runtime must not unregister the replacement");
    assert.equal(createSettings.mock.callCount(), 1);
  } finally {
    release();
    const results = await Promise.allSettled(reopen);
    await Promise.allSettled([retired, ...results.flatMap(result =>
      result.status === "fulfilled" ? [result.value.session.destroy()] : [])]);
    rmSync(project, { recursive: true, force: true });
  }
});

test("replacement runtime does not retain its retired predecessor", {
  skip: typeof globalThis.gc !== "function", timeout: 15_000
}, async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-rpc-collect-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify(disabledBuiltinExtensions()));
  const id = randomUUID();
  const open = () => startRpcSession(id, "", project, [], { newSessionId: id });
  const replace = async () => {
    const { session } = await open();
    const predecessor = new WeakRef(session);
    const retired = session.invalidateForReload();
    const { session: replacement } = await open();
    await retired;
    assert.notEqual(replacement, session);
    return { predecessor, replacement };
  };

  const { predecessor, replacement } = await replace();
  try {
    for (let i = 0; i < 5; i++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      globalThis.gc!();
    }
    assert.equal(predecessor.deref() === undefined, true, "retired runtime must be collectible while its replacement remains live");
    assert.ok(replacement.isAlive());
  } finally {
    await replacement.destroy();
  }
});

test("acknowledges a slow prompt only after its user message ends, before generation finishes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
  };
  const preparing = deferred(), prepared = deferred(), commit = deferred(), generating = deferred();
  let emit: ((event: AgentSessionEvent) => void) | undefined;
  let acknowledged = false;
  const user = { role: "user", content: [{ type: "text", text: "stop immediately" }] };
  const inner = {
    sessionId: "slow-prompt-session", sessionFile: "", isStreaming: false, isCompacting: false,
    thinkingLevel: "off", model: undefined, agent: {}, messages: [],
    sessionManager: { getCwd() { return process.cwd(); }, getLeafId() { return "leaf"; } },
    extensionRunner: { hasHandlers() { return false; } },
    async prompt() {
      preparing.resolve();
      await prepared.promise;
      emit?.({ type: "message_start", message: user } as unknown as AgentSessionEvent);
      await commit.promise;
      emit?.({ type: "message_end", message: user } as unknown as AgentSessionEvent);
      await generating.promise;
    },
    subscribe(listener: (event: AgentSessionEvent) => void) { emit = listener; return () => { emit = undefined; }; },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  session.start();
  const sending = session.send({ type: "prompt", message: "stop immediately", clientTurnId: "turn", clientMessageId: "user" })
    .then(() => { acknowledged = true; });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    await preparing.promise;
    t.mock.timers.tick(2000);
    await flush();
    assert.equal(acknowledged, false, "A preparation timeout cannot acknowledge an unsaved message");
    prepared.resolve();
    await flush();
    assert.equal(acknowledged, false, "message_start cannot acknowledge an unsaved message");
    commit.resolve();
    await sending;
    assert.equal(acknowledged, true, "The saved user message can now be stopped and edited");
    assert.equal((user as Record<string, unknown>).clientMessageId, "user");
  } finally {
    prepared.resolve(); commit.resolve(); generating.resolve();
    await sending;
    await session.destroy();
  }
});

test("session context-pruning choice updates the model-request projection without changing stored history", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pinory-rpc-context-pruning-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifactPath = ".pi/tmp/mcp-results/mcp-result-00000000-0000-4000-8000-000000000001.json";
  const artifactFile = join(root, artifactPath);
  mkdirSync(join(root, ".pi", "tmp", "mcp-results"), { recursive: true });
  writeFileSync(artifactFile, "{}");
  const history = [
    { role: "toolResult", toolCallId: "old", toolName: "search", content: [{ type: "text", text: "x".repeat(60_000) }], details: { mcpResultArtifactPath: artifactPath }, isError: false, timestamp: 1 },
    { role: "toolResult", toolCallId: "recent-1", toolName: "read", content: [{ type: "text", text: "recent one" }], details: {}, isError: false, timestamp: 2 },
    { role: "toolResult", toolCallId: "recent-2", toolName: "read", content: [{ type: "text", text: "recent two" }], details: {}, isError: false, timestamp: 3 },
    { role: "user", content: "continue", timestamp: 4 }
  ] as unknown as AgentMessage[];
  const originalHistory = JSON.stringify(history);
  const reported: unknown[] = [];
  const agent = { transformContext: async (messages: AgentMessage[]) => messages } as unknown as AgentSessionLike["agent"];
  const inner = {
    sessionId: "context-pruning-session",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    model: createModel("chat"),
    modelRuntime: { getModel() { return undefined; } },
    sessionManager: { getCwd: () => root, getLeafId: () => null },
    settingsManager: SettingsManager.inMemory(),
    agent,
    messages: history,
    extensionRunner: { hasHandlers() { return false; } },
    async prompt() {},
    setThinkingLevel() {},
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  session.onEvent(event => { if (event.type === "context_pruning") reported.push(event.stats); });
  const transform = agent as unknown as { transformContext(messages: AgentMessage[]): Promise<AgentMessage[]> };

  try {
    await session.send({ type: "set_context_pruning", enabled: true });
    const shortened = await transform.transformContext(history);
    assert.notEqual(shortened, history);
    assert.ok(JSON.stringify(shortened).length < originalHistory.length / 10);
    assert.equal(JSON.stringify(history), originalHistory);
    assert.equal((reported.at(-1) as { changedResults: number }).changedResults, 1);

    // A missing saved MCP result can still use the full text retained in history.
    rmSync(artifactFile);
    const fallback = await transform.transformContext(history);
    const text = fallback[0]?.role === "toolResult" && fallback[0].content[0]?.type === "text" ? fallback[0].content[0].text : "";
    const savedPath = text.match(/\.pi\/tmp\/tool-results\/tool-result-[0-9a-f]{64}\.txt/)?.[0];
    assert.ok(savedPath);
    assert.equal(readFileSync(join(root, savedPath), "utf8"), "x".repeat(60_000));

    await session.send({ type: "set_context_pruning", enabled: false });
    assert.equal(reported.at(-1), null);
    assert.equal(await transform.transformContext(history), history);
    await session.send({ type: "set_context_pruning", enabled: true });
    assert.notEqual(await transform.transformContext(history), history);
  } finally {
    await session.destroy();
  }
});

test("keeps the selected leaf until the transcript is changed by another writer", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pinory-history-selection-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "history.jsonl");
  writeFileSync(file, "fixture\n");
  let leafId: string | null = "assistant-leaf";
  let navigationOptions: unknown;
  const inner = {
    sessionId: "edit-session",
    isIdle: true,
    sessionFile: file,
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    model: undefined,
    modelRuntime: { getModel() { return undefined; } },
    sessionManager: { getCwd() { return process.cwd(); }, getLeafId() { return leafId; } },
    settingsManager: {},
    agent: {},
    messages: [],
    extensionRunner: { hasHandlers() { return false; } },
    async navigateTree(targetId: string, options: unknown) {
      assert.equal(targetId, "user-entry");
      navigationOptions = options;
      leafId = null;
      return { cancelled: false, editorText: "first prompt" };
    },
    setThinkingLevel() {},
    subscribe() { return () => undefined; },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);

  try {
    const result = await session.send({ type: "navigate_tree", targetId: "user-entry", summarize: true, customInstructions: "Keep the failed approach" }) as {
      cancelled?: boolean;
      editorText?: string;
      leafId?: string | null;
    };
    assert.deepEqual(result, { cancelled: false, editorText: "first prompt", leafId: null });
    assert.deepEqual(navigationOptions, { summarize: true, customInstructions: "Keep the failed approach" });
    assert.equal(session.getSelectedHistoryLeaf(file), null);
    appendFileSync(file, "append\n");
    assert.equal(session.getSelectedHistoryLeaf(file), undefined);
    Object.assign(inner, { isIdle: false });
    await assert.rejects(session.send({ type: "navigate_tree", targetId: "user-entry" }), /等待/);
  } finally {
    await session.destroy();
  }
});

test("uses the session model runtime for explicit model changes", async () => {
  const target = createModel("gpt-5.6-terra");
  let currentModel: ModelLike | undefined;
  const inner = {
    sessionId: "model-session",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    get model() { return currentModel; },
    modelRuntime: {
      getModel(provider: string, modelId: string) {
        return provider === "newapi" && modelId === target.id ? target : undefined;
      }
    },
    sessionManager: { getCwd() { return process.cwd(); }, getLeafId() { return "leaf-1"; } },
    settingsManager: {},
    agent: {},
    messages: [],
    extensionRunner: { hasHandlers() { return false; } },
    async setModel(model: ModelLike) { currentModel = model; },
    setThinkingLevel() {},
    subscribe() { return () => undefined; },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);

  try {
    const selected = await session.send({ type: "set_model", provider: "newapi", modelId: target.id });
    assert.equal(currentModel, target);
    assert.equal((selected as { id?: string }).id, target.id);
  } finally {
    await session.destroy();
  }
});

test("marks a failed prompt runtime for one-time recreation", async () => {
  const inner = {
    sessionId: "failed-prompt-session",
    sessionFile: "failed-prompt-session.jsonl",
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    model: undefined,
    modelRuntime: { getModel() { return undefined; } },
    sessionManager: { getCwd() { return process.cwd(); }, getLeafId() { return "leaf-1"; } },
    extensionRunner: { hasHandlers() { return false; } },
    messages: [],
    async prompt() {
      throw new Error("provider request failed");
    },
    subscribe() { return () => undefined; },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);

  try {
    await assert.rejects(() => session.send({ type: "prompt", message: "will fail" }), /provider request failed/);
    assert.equal(session.shouldReloadBeforeCommand(), true);
  } finally {
    await session.destroy();
  }
});

test("writes client ids onto the user message that PiAgent persists", async () => {
  let emitUpstreamEvent: ((event: AgentSessionEvent) => void) | undefined;
  const forwardedEvents: Array<{ type: string; message?: unknown }> = [];
  const inner = {
    sessionId: "session-1",
    sessionFile: "",
    isStreaming: true,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    model: undefined,
    modelRuntime: { getModel() { return undefined; } },
    sessionManager: { getCwd() { return process.cwd(); }, getLeafId() { return "leaf-1"; } },
    settingsManager: {},
    agent: {},
    messages: [],
    extensionRunner: {
      hasHandlers() { return false; }
    },
    async steer() {},
    setThinkingLevel() {},
    subscribe(listener: (event: AgentSessionEvent) => void) {
      emitUpstreamEvent = listener;
      return () => { emitUpstreamEvent = undefined; };
    },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  session.start();
  session.onEvent((event) => forwardedEvents.push(event));

  try {
    await session.send({
      type: "steer",
      message: "adjust this part",
      clientTurnId: "turn-1",
      clientMessageId: "message-1"
    });
    const persistedMessage: Record<string, unknown> = {
      role: "user",
      content: [{ type: "text", text: "adjust this part" }],
      timestamp: Date.now()
    };
    emitUpstreamEvent?.({ type: "message_end", message: persistedMessage } as unknown as AgentSessionEvent);

    assert.equal(persistedMessage.clientTurnId, "turn-1");
    assert.equal(persistedMessage.clientMessageId, "message-1");
    assert.equal((forwardedEvents.at(-1)?.message as Record<string, unknown>).clientMessageId, "message-1");
  } finally {
    await session.destroy();
  }
});

test("resolves explicit capabilities and expands multiple Skills without rewriting the active tools", async () => {
  const calls: string[] = [];
  let activeTools = ["read"];
  const root = mkdtempSync(join(tmpdir(), "pinory-rpc-skills-"));
  const sampleSkill = createTestSkill(root, "sample-skill", "Sample instructions");
  const auditSkill = createTestSkill(root, "淘宝零食店利润统计", "Audit instructions");
  const inner = {
    sessionId: "capability-session",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    model: undefined,
    modelRuntime: { getModel() { return undefined; } },
    sessionManager: { getLeafId() { return "leaf-1"; }, getCwd() { return root; } },
    settingsManager: {},
    resourceLoader: { getSkills() { return { skills: [sampleSkill, auditSkill] }; } },
    agent: {},
    messages: [],
    extensionRunner: { hasHandlers() { return false; } },
    getAllTools() { return [{ name: "read" }, { name: "mcp__sample__main__lookup" }]; },
    getActiveToolNames() { return [...activeTools]; },
    setActiveToolsByName(names: string[]) {
      activeTools = [...names];
      calls.push(`tools:${names.join(",")}`);
    },
    setThinkingLevel() {},
    async prompt(message: string) {
      calls.push(`prompt:${message}`);
    },
    subscribe() { return () => undefined; },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);

  try {
    await session.send({
      type: "prompt",
      message: "do the task",
      capabilities: [
        {
          id: "skill:sample",
          kind: "skill",
          label: "Sample",
          skillName: "sample-skill",
          toolNames: ["mcp__sample__main__lookup"]
        },
        {
          id: "skill:taobao-profit",
          kind: "skill",
          label: "淘宝零食店利润统计",
          skillName: "淘宝零食店利润统计",
          toolNames: ["mcp__sample__main__lookup"]
        }
      ]
    });
    assert.deepEqual(calls, [
      `prompt:Selected tools: mcp__sample__main__lookup\n\n` +
      `<skill name="sample-skill" location="sample-skill/SKILL.md" data-directory=".pi/data/${extensionDataSegments(sampleSkill.name, "skill").join("/")}">\nReferences are relative to sample-skill. Skill-owned persistent data, when needed, belongs in .pi/data/${extensionDataSegments(sampleSkill.name, "skill").join("/")}.\n\nSample instructions\n</skill>\n\n<skill name="淘宝零食店利润统计" location="淘宝零食店利润统计/SKILL.md" data-directory=".pi/data/${extensionDataSegments(auditSkill.name, "skill").join("/")}">\nReferences are relative to 淘宝零食店利润统计. Skill-owned persistent data, when needed, belongs in .pi/data/${extensionDataSegments(auditSkill.name, "skill").join("/")}.\n\nAudit instructions\n</skill>\n\ndo the task`
    ]);
  } finally {
    await session.destroy();
    rmSync(root, { recursive: true, force: true });
  }
});

test("matches a Skill-only expanded message to its client ids", async () => {
  let emitUpstreamEvent: ((event: AgentSessionEvent) => void) | undefined;
  let persistedMessage: Record<string, unknown> | undefined;
  const root = mkdtempSync(join(tmpdir(), "pinory-rpc-skill-only-"));
  const sampleSkill = createTestSkill(root, "sample-skill", "Instructions");
  const inner = {
    sessionId: "skill-only-session",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    model: undefined,
    modelRuntime: { getModel() { return undefined; } },
    sessionManager: { getLeafId() { return "leaf-1"; }, getCwd() { return root; } },
    settingsManager: {},
    resourceLoader: { getSkills() { return { skills: [sampleSkill] }; } },
    agent: {},
    messages: [],
    extensionRunner: { hasHandlers() { return false; } },
    getAllTools() { return []; },
    getActiveToolNames() { return []; },
    setActiveToolsByName() {},
    setThinkingLevel() {},
    async prompt(message: string) {
      const dataPath = `.pi/data/${extensionDataSegments(sampleSkill.name, "skill").join("/")}`;
      assert.equal(message, `<skill name="sample-skill" location="sample-skill/SKILL.md" data-directory="${dataPath}">\nReferences are relative to sample-skill. Skill-owned persistent data, when needed, belongs in ${dataPath}.\n\nInstructions\n</skill>`);
      persistedMessage = {
        role: "user",
        content: [{ type: "text", text: message }]
      };
      emitUpstreamEvent?.({ type: "message_end", message: persistedMessage } as unknown as AgentSessionEvent);
    },
    subscribe(listener: (event: AgentSessionEvent) => void) {
      emitUpstreamEvent = listener;
      return () => { emitUpstreamEvent = undefined; };
    },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  session.start();

  try {
    await session.send({
      type: "prompt",
      message: "",
      clientTurnId: "turn-skill",
      clientMessageId: "message-skill",
      capabilities: [{
        id: "skill:sample",
        kind: "skill",
        label: "Sample",
        skillName: "sample-skill",
        toolNames: []
      }]
    });
    assert.equal(persistedMessage?.clientTurnId, "turn-skill");
    assert.equal(persistedMessage?.clientMessageId, "message-skill");
  } finally {
    await session.destroy();
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps client ids until a delayed follow-up is committed", async () => {
  const originalDateNow = Date.now;
  let now = originalDateNow();
  let emitUpstreamEvent: ((event: AgentSessionEvent) => void) | undefined;
  const inner = {
    sessionId: "session-1",
    sessionFile: "",
    isStreaming: true,
    isCompacting: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    thinkingLevel: "off",
    model: undefined,
    modelRuntime: { getModel() { return undefined; } },
    sessionManager: { getCwd() { return process.cwd(); }, getLeafId() { return "leaf-1"; } },
    settingsManager: {},
    agent: {},
    messages: [],
    extensionRunner: {
      hasHandlers() { return false; }
    },
    async followUp() {},
    setThinkingLevel() {},
    subscribe(listener: (event: AgentSessionEvent) => void) {
      emitUpstreamEvent = listener;
      return () => { emitUpstreamEvent = undefined; };
    },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  session.start();

  try {
    Date.now = () => now;
    await session.send({
      type: "follow_up",
      message: "continue after the long tool run",
      clientTurnId: "turn-delayed",
      clientMessageId: "message-delayed"
    });
    now += 20 * 60 * 1000;

    const persistedMessage: Record<string, unknown> = {
      role: "user",
      content: [{ type: "text", text: "continue after the long tool run" }],
      timestamp: now
    };
    emitUpstreamEvent?.({ type: "message_end", message: persistedMessage } as unknown as AgentSessionEvent);

    assert.equal(persistedMessage.clientTurnId, "turn-delayed");
    assert.equal(persistedMessage.clientMessageId, "message-delayed");
  } finally {
    Date.now = originalDateNow;
    await session.destroy();
  }
});

test("idle cleanup waits for an active tool turn to finish", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let streaming = true;
  let disposeCount = 0;
  const inner = {
    sessionId: "long-tool-session",
    sessionFile: "",
    get isStreaming() {
      return streaming;
    },
    isCompacting: false,
    messages: [],
    extensionRunner: {
      hasHandlers() {
        return false;
      }
    },
    subscribe() {
      return () => undefined;
    },
    dispose() {
      disposeCount += 1;
    }
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  session.start();

  try {
    t.mock.timers.tick(10 * 60 * 1000);
    await Promise.resolve();
    assert.equal(session.isAlive(), true);
    assert.equal(disposeCount, 0);

    streaming = false;
    t.mock.timers.tick(10 * 60 * 1000);
    await Promise.resolve();
    assert.equal(session.isAlive(), false);
    assert.equal(disposeCount, 1);
  } finally {
    await session.destroy();
    t.mock.timers.reset();
  }
});

test("large runtimes expire sooner without treating status reads as work", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let disposeCount = 0;
  const inner = {
    sessionId: "large-idle-session",
    sessionFile: "",
    isIdle: true,
    sessionManager: { getCwd: () => process.cwd(), getEntries: () => [] },
    getSessionStats: () => ({}),
    extensionRunner: { hasHandlers: () => false },
    subscribe: () => () => undefined,
    dispose: () => { disposeCount++; }
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner, undefined, undefined, { isLarge: true, isStale: () => false });
  session.start();
  try {
    for (let i = 0; i < 3; i++) {
      t.mock.timers.tick(30_000);
      await session.send({ type: "get_session_stats" });
    }
    assert.equal(disposeCount, 0);
    const release = session.holdRuntime(false);
    t.mock.timers.tick(30_000);
    assert.equal(disposeCount, 0, "an occupied runtime cannot retire");
    release();
    t.mock.timers.tick(15_000);
    await Promise.resolve();
    assert.equal(disposeCount, 1, "retire promptly once the expired runtime is no longer occupied");
  } finally {
    await session.destroy();
    t.mock.timers.reset();
  }
});

test("idle cleanup keeps a detached media task session alive", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previousRegistry = globalThis.__pinoryMediaTaskRegistries;
  let mediaTaskActive = true;
  let disposeCount = 0;
  globalThis.__pinoryMediaTaskRegistries = new Map([[process.platform === "win32" ? process.cwd().toLowerCase() : process.cwd(), {
    hasActiveForSession(sessionId: string) {
      assert.equal(sessionId, "media-session");
      return mediaTaskActive;
    }
  } as unknown as MediaTaskRegistry]]);
  const inner = {
    sessionId: "media-session",
    sessionFile: "",
    sessionManager: { getCwd: () => process.cwd() },
    isStreaming: false,
    isCompacting: false,
    messages: [],
    extensionRunner: { hasHandlers() { return false; } },
    subscribe() { return () => undefined; },
    dispose() { disposeCount += 1; }
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  session.start();

  try {
    t.mock.timers.tick(10 * 60 * 1000);
    await Promise.resolve();
    assert.equal(session.isAlive(), true);
    assert.equal(disposeCount, 0);

    mediaTaskActive = false;
    t.mock.timers.tick(10 * 60 * 1000);
    await Promise.resolve();
    assert.equal(session.isAlive(), false);
    assert.equal(disposeCount, 1);
  } finally {
    globalThis.__pinoryMediaTaskRegistries = previousRegistry;
    await session.destroy();
    t.mock.timers.reset();
  }
});

test("idle cleanup respects extension leases and user waits without extending other sessions", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const inner = { sessionId: "waiting-session", isIdle: true, extensionRunner: { hasHandlers: () => false },
    subscribe: () => () => {}, dispose() {} } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  session.start();
  const release = session.holdRuntime();
  const answer = beginUserWait({ sessionId: session.sessionId, projectDir: session.owner.projectDir });
  const unrelated = beginUserWait({ sessionId: session.sessionId, projectDir: join(session.owner.projectDir, "another") });
  try {
    t.mock.timers.tick(600_000);
    assert.equal(session.isAlive(), true);
    release();
    t.mock.timers.tick(600_000);
    assert.equal(session.isAlive(), true);
    answer();
    t.mock.timers.tick(600_000);
    assert.equal(session.isAlive(), false);
  } finally { release(); answer(); unrelated(); await session.destroy(); }
});

test("destroys sessions that finish starting during a global reset", async () => {
  const previousRegistry = globalThis.__piSessions;
  const previousLocks = globalThis.__piStartLocks;
  let destroyCount = 0;
  const pendingSession = {
    async destroy() {
      destroyCount += 1;
    }
  } as AgentSessionWrapper;

  globalThis.__piSessions = new Map();
  globalThis.__piStartLocks = new Map([
    ["starting-session", Promise.resolve({ session: pendingSession, realSessionId: "starting-session" })]
  ]);

  try {
    await destroyAllRpcSessions();
    assert.equal(destroyCount, 1);
    assert.equal(globalThis.__piSessions.size, 0);
    assert.equal(globalThis.__piStartLocks.size, 0);
  } finally {
    globalThis.__piSessions = previousRegistry;
    globalThis.__piStartLocks = previousLocks;
  }
});

test("defers invalidating a streaming session until the next command boundary", async () => {
  const previousRegistry = globalThis.__piSessions;
  const previousLocks = globalThis.__piStartLocks;
  let streaming = true;
  let disposeCount = 0;
  const inner = {
    sessionId: "streaming-session",
    sessionFile: "",
    get isStreaming() {
      return streaming;
    },
    isCompacting: false,
    messages: [],
    extensionRunner: {
      hasHandlers() {
        return false;
      }
    },
    dispose() {
      disposeCount += 1;
    }
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);
  globalThis.__piSessions = new Map([[session.sessionId, session]]);
  globalThis.__piStartLocks = new Map();

  try {
    await invalidateRpcSessions();
    assert.equal(session.isAlive(), true);
    assert.equal(session.shouldReloadBeforeCommand(), false);
    assert.equal(disposeCount, 0);

    streaming = false;
    assert.equal(session.shouldReloadBeforeCommand(), true);
    await session.destroy();
    assert.equal(disposeCount, 1);
  } finally {
    globalThis.__piSessions = previousRegistry;
    globalThis.__piStartLocks = previousLocks;
  }
});

test("invalidating an idle session destroys it immediately", async () => {
  let disposeCount = 0;
  const inner = {
    sessionId: "idle-session",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    messages: [],
    extensionRunner: {
      hasHandlers() {
        return false;
      }
    },
    dispose() {
      disposeCount += 1;
    }
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);

  await session.invalidateForReload();

  assert.equal(session.isAlive(), false);
  assert.equal(disposeCount, 1);
});

test("project resource refresh invalidates only sessions from the affected project", async () => {
  const previousRegistry = globalThis.__piSessions;
  const previousLocks = globalThis.__piStartLocks;
  let firstDisposed = 0;
  let secondDisposed = 0;
  const create = (id: string, cwd: string, onDispose: () => void) => new AgentSessionWrapper({
    sessionId: id,
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    sessionManager: { getCwd() { return cwd; } },
    messages: [],
    extensionRunner: { hasHandlers() { return false; } },
    dispose: onDispose
  } as unknown as AgentSessionLike);
  const projects = join(tmpdir(), "pinory-resource-refresh");
  const first = create("first", join(projects, "first"), () => { firstDisposed += 1; });
  const second = create("second", join(projects, "second"), () => { secondDisposed += 1; });
  const starting = create("starting", first.owner.projectDir, () => { firstDisposed += 1; });
  const key = (session: AgentSessionWrapper) => `${pathKey(session.owner.projectDir)}\0${session.owner.agentId}\0${session.sessionId}`;
  globalThis.__piSessions = new Map([[key(first), first], [key(second), second]]);
  globalThis.__piStartLocks = new Map([
    [key(starting), Promise.resolve({ session: starting, realSessionId: starting.sessionId })],
    [`${pathKey(second.owner.projectDir)}\0default\0other-start`, new Promise(() => {})]
  ]);
  try {
    await invalidateRpcSessionsForCwd(first.owner.projectDir);
    assert.equal(firstDisposed, 2);
    assert.equal(secondDisposed, 0);
  } finally {
    await second.destroy();
    globalThis.__piSessions = previousRegistry;
    globalThis.__piStartLocks = previousLocks;
  }
});

test('model config changes preserve unrelated and metadata-only sessions and defer active supplier reloads', async () => {
  let streaming = true;
  let disposed = 0;
  const create = (provider: string) => new AgentSessionWrapper({
    sessionId: provider, sessionFile: '', model: { provider, id: 'chat' }, isCompacting: false,
    get isStreaming() { return streaming; }, messages: [], extensionRunner: { hasHandlers() { return false; } }, dispose() { disposed++; }
  } as unknown as AgentSessionLike);
  const affected = create('changed'), unaffected = create('other');
  await affected.applyModelConfigChange({ runtimeProviders: [], metadataProviders: ['changed'] });
  await unaffected.applyModelConfigChange({ runtimeProviders: ['changed'], metadataProviders: [] });
  assert.equal(affected.isAlive(), true);
  assert.equal(unaffected.isAlive(), true);
  assert.equal(disposed, 0);
  await affected.applyModelConfigChange({ runtimeProviders: ['changed'], metadataProviders: [] });
  assert.equal(affected.shouldReloadBeforeCommand(), false);
  streaming = false;
  assert.equal(affected.shouldReloadBeforeCommand(), true);
  assert.equal(unaffected.shouldReloadBeforeCommand(), false);
  await affected.destroy();
  await unaffected.destroy();
});

test("accepts the max thinking level exposed by current Pi models", async () => {
  let thinkingLevel = "off";
  const inner = {
    sessionId: "thinking-session",
    sessionFile: "",
    isStreaming: false,
    isCompacting: false,
    model: undefined,
    messages: [],
    extensionRunner: { hasHandlers() { return false; } },
    setThinkingLevel(level: string) {
      thinkingLevel = level;
    },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);

  try {
    await session.send({ type: "set_thinking_level", level: "max" });
    assert.equal(thinkingLevel, "max");
  } finally {
    await session.destroy();
  }
});

test("returns canonical Pi session stats with context aliases", async () => {
  const inner = {
    sessionId: "stats-session",
    sessionFile: "session.jsonl",
    sessionName: "Stats",
    systemPrompt: "",
    thinkingLevel: "off",
    isStreaming: false,
    isCompacting: false,
    steeringMode: "all",
    followUpMode: "all",
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    pendingMessageCount: 0,
    model: undefined,
    sessionManager: {
      getLeafId() { return "selected-leaf"; },
      getEntries() {
        return [{ type: "usage", usage: { input: 100, output: 20, cacheRead: 80, cacheWrite: 0, cacheStatus: "reported" } }];
      }
    },
    messages: [
      { role: "system", content: "", sections: { preamble: "internal prompt" }, toolsAdded: [{ name: "read" }] },
      { role: "user", content: "question" },
      { role: "system", content: "", toolsRemoved: [{ name: "read" }] },
      { role: "assistant", content: [{ type: "text", text: "answer" }] }
    ],
    extensionRunner: { hasHandlers() { return false; } },
    getSessionStats() {
      return {
        sessionFile: "session.jsonl",
        sessionId: "stats-session",
        totalMessages: 12,
        userMessages: 4,
        assistantMessages: 4,
        toolCalls: 2,
        toolResults: 2,
        tokens: { input: 100, output: 20, cacheRead: 80, cacheWrite: 0, total: 200 },
        cost: 0,
        contextUsage: { tokens: 150, contextWindow: 1000, percent: 15 }
      };
    },
    dispose() {}
  } as unknown as AgentSessionLike;
  const session = new AgentSessionWrapper(inner);

  try {
    const state = await session.send({ type: "get_state" }) as Record<string, unknown>;
    assert.equal(state.leafId, "selected-leaf");
    assert.equal(state.messageCount, 4);
    assert.equal(state.internalMessageCount, 2);
    assert.equal(inner.messages.length, 4);
    const stats = state.sessionStats as Record<string, unknown>;
    assert.equal(stats.totalMessages, 12);
    assert.equal(stats.cacheStatus, "reported");
    assert.equal((await session.send({ type: "get_session_stats" }) as Record<string, unknown>).cacheStatus, "reported");
    assert.deepEqual(stats.contextUsage, {
      tokens: 150,
      contextWindow: 1000,
      percent: 15,
      percentage: 15,
      usedTokens: 150,
      maxTokens: 1000
    });
  } finally {
    await session.destroy();
  }
});

function createModel(id: string): ModelLike {
  return {
    id,
    name: id,
    provider: "newapi",
    api: "openai-responses",
    baseUrl: "http://127.0.0.1:3000/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 8192
  } as ModelLike;
}

function createTestSkill(root: string, name: string, body: string) {
  const baseDir = join(root, name);
  const filePath = join(baseDir, "SKILL.md");
  mkdirSync(baseDir, { recursive: true });
  writeFileSync(filePath, `---\nname: ${name}\n---\n\n${body}\n`, "utf8");
  return {
    name,
    description: `${name} test Skill`,
    filePath,
    baseDir,
    disableModelInvocation: false,
    sourceInfo: { source: "test", scope: "temporary" as const }
  };
}
