import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ModelRuntime, SessionManager, SettingsManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import { configureInputBudget, installInputBudgetPolicy } from "./input-budget.ts";
import { installModelStreamGuard } from "./model-stream-guard.ts";
import type { AgentSessionLike } from "./pi-types.ts";

test("full Pi prompt counts new input, compacts, recounts and streams within 272000", async () => {
  const originalFetch = globalThis.fetch;
  const root = mkdtempSync(join(tmpdir(), "pinory-budget-session-"));
  const cwd = join(root, "project"), agentDir = join(root, "agent"); mkdirSync(cwd); mkdirSync(agentDir);
  const model: Model<string> = { id: "budget-fixture", name: "Budget fixture", api: "openai-responses", provider: "fixture", baseUrl: "https://fixture.invalid/v1",
    reasoning: false, input: ["text"], contextWindow: 1_000_000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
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
    assert.ok(tokens <= 272000, `Oversized generation: ${tokens}`);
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
  for (let i = 0; i < 6; i++) { manager.appendMessage({ role: "user", content: `Source ${i} ` + "x".repeat(200000), timestamp: Date.now() }); manager.appendMessage({ ...assistant, timestamp: Date.now() }); }
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: runtime.getModel("fixture", model.id), tools: [] });
  const inner = session as AgentSessionLike;
  try {
    await session.bindExtensions({});
    configureInputBudget(runtime, model, 272000, 1_000_000);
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
  } finally { globalThis.fetch = originalFetch; await session.dispose(); rmSync(root, { recursive: true, force: true }); }
});
