import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ModelRuntime, SessionManager, SettingsManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";
import { normalizeContext, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { configureInputBudget, installInputBudgetPolicy } from "./input-budget.ts";
import { installModelStreamGuard } from "./model-stream-guard.ts";
import type { AgentSessionLike } from "./pi-types.ts";

for (const physicalWindow of [1_000_000, 128000]) test("Pi recovers oversized input and manual summaries with physical window " + physicalWindow, async () => {
  const originalFetch = globalThis.fetch;
  const root = mkdtempSync(join(tmpdir(), "pinory-budget-session-"));
  const cwd = join(root, "project"), agentDir = join(root, "agent"); mkdirSync(cwd); mkdirSync(agentDir);
  const model: Model<string> = { id: "budget-fixture", name: "Budget fixture", api: "openai-responses", provider: "fixture", baseUrl: "https://fixture.invalid/v1",
    reasoning: false, input: ["text"], contextWindow: physicalWindow, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const timeline: { type: string; tokens?: number; summary?: boolean }[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).hostname, "fixture.invalid");
    const body = JSON.parse(await request.text());
    const tokens = Math.ceil(JSON.stringify(body.input).length / 4);
    const summary = JSON.stringify(body.input).includes("context summarization assistant");
    if (request.url.endsWith("/input_tokens")) {
      timeline.push({ type: "count", tokens, summary });
      return Response.json({ input_tokens: tokens });
    }
    assert.ok(tokens <= Math.min(summary ? model.contextWindow : 272000, model.contextWindow - body.max_output_tokens), `Oversized generation: ${tokens}`);
    if (!summary) {
      assert.match(JSON.stringify(body), /BUDGET-TRANSFORM-SYSTEM/);
      assert.ok(body.tools.some((tool: { name: string }) => tool.name === "budget_lookup"));
    }
    timeline.push({ type: "generate", tokens, summary });
    const text = summary ? "Checkpoint: preserve the source facts and continue NEXT-REQUEST." : "Done";
    const event = { type: "response.completed", response: { id: "fixture-response", status: "completed", model: model.id,
      output: [{ id: "message-fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }],
      usage: { input_tokens: tokens, output_tokens: 20, total_tokens: tokens + 20, input_tokens_details: { cached_tokens: 0 } } } };
    const events = [
      { type: "response.output_item.added", output_index: 0, item: { id: "message-fixture", type: "message", role: "assistant", content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
      event,
    ];
    return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  };
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  runtime.registerProvider("fixture", { api: model.api, apiKey: "fixture", baseUrl: model.baseUrl, models: [model] });
  const settings = SettingsManager.inMemory({ compaction: { keepRecentTokens: 20000 }, retry: { enabled: false } });
  settings.getCacheWarmingMode = () => "off";
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager: settings,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  const manager = SessionManager.inMemory(cwd);
  const assistant: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [{ type: "text", text: "Prior answer" }], stopReason: "stop",
    usage: { input: 100, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 101, cost: { ...model.cost, total: 0 } }, timestamp: Date.now() };
  for (let i = 0; i < 6; i++) { manager.appendMessage({ role: "user", content: `Source ${i} ` + "x".repeat(500000), timestamp: Date.now() }); manager.appendMessage({ ...assistant, timestamp: Date.now() }); }
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: runtime.getModel("fixture", model.id), tools: [] });
  const inner = session as AgentSessionLike;
  const compactionErrors: string[] = [];
  session.subscribe(event => { if (event.type === "compaction_end" && event.errorMessage) compactionErrors.push(event.errorMessage); });
  try {
    await session.bindExtensions({});
    configureInputBudget(runtime, model, 272000, physicalWindow);
    installModelStreamGuard(inner); installInputBudgetPolicy(inner, runtime);
    const transform = session.agent.transformContext;
    session.agent.transformContext = async (messages, signal) => [
      { role: "system", content: "BUDGET-TRANSFORM-SYSTEM", toolsAdded: [{ name: "budget_lookup", description: "Lookup", parameters: { type: "object", properties: {} } }], timestamp: 1 },
      ...await (transform ? transform(messages, signal) : messages)
    ];
    await session.prompt("NEXT-REQUEST " + "n".repeat(250000));
    assert.ok(timeline[0]!.tokens! > 272000);
    const generations = timeline.filter(e => e.type === "generate");
    assert.ok(generations.length >= 2, JSON.stringify({ timeline, last: manager.getEntries().at(-1) }));
    assert.equal(generations[0]!.summary, true);
    assert.equal(generations.at(-1)!.summary, false);
    assert.ok(manager.getEntries().some(e => e.type === "compaction" && e.summary.trim()));
    assert.equal(manager.getEntries().filter(e => e.type === "message" && e.message.role === "user").length, 7);
    assert.ok(manager.buildSessionProjection().messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("NEXT-REQUEST")));
    assert.equal(session.messages.at(-1)?.role, "assistant");
    assert.equal((session.messages.at(-1) as AssistantMessage).stopReason, "stop", "the workflow must finish after recovery");
    if (physicalWindow > 272000) assert.ok(generations.some(e => e.summary && e.tokens! > 272000), "recovery summaries may exceed the normal chat budget");

    timeline.length = 0;
    for (let i = 0; i < 6; i++) { manager.appendMessage({ role: "user", content: "Manual source " + "x".repeat(500000), timestamp: Date.now() }); manager.appendMessage({ ...assistant, timestamp: Date.now() }); }
    await session.compact();
    const manualGenerations = timeline.filter(e => e.type === "generate");
    assert.ok(manualGenerations.length > 0);
    assert.ok(manualGenerations.every(e => e.summary));
    if (physicalWindow > 272000) assert.ok(manualGenerations.some(e => e.tokens! > 272000), "manual summaries bypass the chat price ceiling");
    timeline.length = 0;
    manager.appendMessage({ role: "user", content: "NEXT-REQUEST: inspect the tool output and continue", timestamp: Date.now() });
    manager.appendMessage({ ...assistant, stopReason: "toolUse", content: [{ type: "toolCall", id: "large-read", name: "read", arguments: { path: "fixture" } }] });
    manager.appendMessage({ role: "toolResult", toolCallId: "large-read", toolName: "read", content: [{ type: "text", text: "x".repeat(3000000) }], isError: false, timestamp: Date.now() });
    session.agent.state.messages = manager.buildSessionProjection().messages;
    const recovered = await Promise.resolve(session.agent.streamFunction(model, normalizeContext({ messages: await session.agent.convertToLlm(session.messages) }), { apiKey: "fixture", maxTokens: 8192 })).catch(error => { throw new Error(JSON.stringify({ error: String(error), compactionErrors, timeline })); });
    assert.equal((await recovered.result()).stopReason, "stop", "a retained oversized tool result must not block recovery");
    assert.ok(timeline.some(e => e.type === "generate" && !e.summary));
    assert.ok(manager.getEntries().some(e => e.type === "message" && e.message.role === "toolResult" && JSON.stringify(e.message.content).includes("x".repeat(3000000))), "the original tool result remains in history");
    await session.prompt("NEXT-REQUEST: finish after a single oversized user message " + "y".repeat(3000000));
    assert.equal((session.messages.at(-1) as AssistantMessage).stopReason, "stop", "the active Agent workflow resumes after whole-context recovery");
    const singleManager = SessionManager.inMemory(cwd);
    singleManager.appendMessage({ role: "user", content: "Single manual source " + "z".repeat(3000000), timestamp: Date.now() });
    const { session: single } = await createAgentSessionFromServices({ services, sessionManager: singleManager, model: runtime.getModel("fixture", model.id), tools: [] });
    try {
      await single.bindExtensions({});
      installModelStreamGuard(single as AgentSessionLike); installInputBudgetPolicy(single as AgentSessionLike, runtime);
      await single.compact();
      assert.ok(singleManager.getEntries().some(e => e.type === "compaction" && e.summary.trim()), "manual compaction can summarize a single large message");
      assert.equal(singleManager.getEntries().filter(e => e.type === "message" && e.message.role === "user").length, 1);
    } finally { await single.dispose(); }
  } finally { globalThis.fetch = originalFetch; await session.dispose(); rmSync(root, { recursive: true, force: true }); }
});
