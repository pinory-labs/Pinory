import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { generateSummary, ModelRuntime, SessionManager, SettingsManager, createAgentSessionServices, createAgentSessionFromServices, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const model: Model<string> = { id: "summary-fixture", provider: "fixture", name: "Summary fixture", api: "openai-responses", baseUrl: "https://fixture.invalid/v1",
  reasoning: true, input: ["text"], contextWindow: 16384, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
function reply(text = "Complete checkpoint", stopReason: AssistantMessage["stopReason"] = "stop", errorMessage?: string): AssistantMessage {
  return { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: text ? [{ type: "text", text }] : [], stopReason, errorMessage,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...model.cost, total: 0 } }, timestamp: Date.now() };
}
function events(response: AssistantMessage) {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => stream.push(response.stopReason === "error" || response.stopReason === "aborted"
    ? { type: "error", reason: response.stopReason, error: response } : { type: "done", reason: response.stopReason as "stop" | "length" | "toolUse", message: response }));
  return stream;
}

test("empty, whitespace, thinking-only and aborted summaries never become checkpoints", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-summary-integrity-"));
  const cwd = join(root, "project"), agentDir = join(root, "agent");
  mkdirSync(cwd); mkdirSync(agentDir);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  runtime.registerProvider("fixture", { api: model.api, apiKey: "fixture", models: [model] });
  const settings = SettingsManager.inMemory({ compaction: { keepRecentTokens: 128 }, retry: { enabled: false } });
  settings.getCacheWarmingMode = () => "off";
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager: settings,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  const manager = SessionManager.inMemory(cwd);
  for (let i = 0; i < 8; i++) { manager.appendMessage({ role: "user", content: "Important source ".repeat(100), timestamp: Date.now() }); manager.appendMessage(reply()); }
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model, tools: [] });
  try {
    await session.bindExtensions({});
    const before = JSON.stringify(manager.buildSessionProjection());
    const invalid = [reply(""), reply("  \n"), { ...reply(""), content: [{ type: "thinking" as const, thinking: "No answer" }] }, reply("Partial", "aborted")];
    for (const response of invalid) {
      session.agent.streamFunction = () => events(response);
      await assert.rejects(session.compact(), /empty summary|cancelled|incomplete/);
      assert.equal(JSON.stringify(manager.buildSessionProjection()), before);
      assert.equal(manager.getEntries().filter(e => e.type === "compaction").length, 0);
    }
  } finally { await session.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test("extension-provided empty summaries are rejected too", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-summary-extension-"));
  const cwd = join(root, "project"), agentDir = join(root, "agent"); mkdirSync(cwd); mkdirSync(agentDir);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  runtime.registerProvider("fixture", { api: model.api, apiKey: "fixture", models: [model] });
  const settings = SettingsManager.inMemory({ compaction: { keepRecentTokens: 128 } }); settings.getCacheWarmingMode = () => "off";
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager: settings,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [(pi: ExtensionAPI) => { pi.on("session_before_compact", e => ({ compaction: { summary: " ", firstKeptEntryId: e.preparation.firstKeptEntryId, tokensBefore: 200 } })); }] } });
  const manager = SessionManager.inMemory(cwd);
  for (let i = 0; i < 4; i++) manager.appendMessage({ role: "user", content: "Keep source ".repeat(100), timestamp: Date.now() });
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model, tools: [] });
  try {
    await session.bindExtensions({});
    await assert.rejects(session.compact(), /Empty compaction summary/);
    assert.equal(manager.getEntries().filter(e => e.type === "compaction").length, 0);
  } finally { await session.dispose(); rmSync(root, { recursive: true, force: true }); }
});

test("large single messages and previous summaries are processed in bounded chunks with modest reasoning", async () => {
  const seen: string[] = [];
  let final = "";
  await generateSummary([{ role: "user", content: "BEGIN-SOURCE " + "x".repeat(80000) + " END-SOURCE", timestamp: 1 }], model, 16384, "fixture", undefined, undefined,
    undefined, "PREVIOUS-FACT " + "p".repeat(20000), "high", async (_model, ctx, options) => {
      assert.equal(options?.reasoning, "low");
      assert.ok((options?.maxTokens ?? 0) <= model.contextWindow / 4);
      const prompt = JSON.stringify(ctx.messages);
      if (prompt.length > 8000) return events(reply("", "error", "INPUT_BUDGET_EXCEEDED: fixture bound"));
      seen.push(prompt);
      final = `Checkpoint ${seen.length}`;
      return events(reply(final));
    }, undefined, { enabled: false, maxRetries: 0, baseDelayMs: 0 });
  assert.ok(seen.length > 2);
  assert.match(seen[0]!, /PREVIOUS-FACT/);
  assert.ok(seen.some(text => text.includes("BEGIN-SOURCE")));
  assert.match(seen.at(-1)!, /END-SOURCE/);
  for (let i = 1; i < seen.length; i++) assert.match(seen[i]!, new RegExp(`Checkpoint ${i}`));
});

test("malformed historical tool arguments are serialized without altering the original", async () => {
  const historical = { ...reply(), content: [{ type: "toolCall" as const, id: "bad", name: "lookup", arguments: null as any }] };
  const before = JSON.stringify(historical);
  const result = await generateSummary([historical], model, 1024, "fixture", undefined, undefined, undefined, undefined, "high", async (_model, ctx) => {
    assert.match(JSON.stringify(ctx.messages), /invalidHistoricalArguments/);
    return events(reply());
  }, undefined, { enabled: false, maxRetries: 0, baseDelayMs: 0 });
  assert.equal(result, "Complete checkpoint");
  assert.equal(JSON.stringify(historical), before);
});

test("a normal summary uses one native prompt and an explicit request scope", async () => {
  let calls = 0;
  const summary = await generateSummary([{ role: "user", content: "Keep original fact", timestamp: 1 }], model, 1024, "fixture", undefined, undefined,
    undefined, "Prior fact", "off", async (_model, ctx, options) => {
      calls++;
      assert.equal((options as { requestPurpose?: string })?.requestPurpose, "summary");
      assert.match(JSON.stringify(ctx.messages), /<previous-summary>/);
      assert.doesNotMatch(JSON.stringify(ctx.messages), /Update the previous checkpoint with this chunk/);
      return events(reply());
    });
  assert.equal(calls, 1);
  assert.equal(summary, "Complete checkpoint");
});

test("native summaries omit old thinking and do not impose a fixed output cap", async () => {
  const capable = { ...model, contextWindow: 128000, maxTokens: 32768 };
  await generateSummary([{ ...reply('Keep the actual answer'), content: [
    { type: 'thinking', thinking: 'PRIVATE_OLD_THINKING_MUST_NOT_BE_SUMMARIZED' },
    { type: 'text', text: 'Keep the actual answer' }
  ] }], capable, 1024, 'fixture', undefined, undefined, undefined, undefined, 'high', async (_model, ctx, options) => {
    assert.equal(options?.maxTokens, undefined);
    assert.equal(options?.reasoning, 'low');
    assert.doesNotMatch(JSON.stringify(ctx.messages), /PRIVATE_OLD_THINKING/);
    assert.match(JSON.stringify(ctx.messages), /Keep the actual answer/);
    return events(reply());
  });
});

test("an output cap shrinks the chunk instead of repeating an identical request", async () => {
  const sizes: number[] = [];
  let first = true;
  await generateSummary([{ role: "user", content: "x".repeat(4000), timestamp: 1 }], model, 16384, "fixture", undefined, undefined, undefined, undefined, "high", async (_model, ctx) => {
    sizes.push(JSON.stringify(ctx.messages).length);
    if (first) { first = false; return events(reply("incomplete", "length")); }
    return events(reply());
  }, undefined, { enabled: false, maxRetries: 0, baseDelayMs: 0 });
  assert.equal(sizes.length, 3);
  assert.ok(sizes[1]! < sizes[0]!);
});
