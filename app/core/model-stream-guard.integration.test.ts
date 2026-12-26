import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime, SessionManager, SettingsManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import { emptyModelResponseError, installModelStreamGuard } from "./model-stream-guard.ts";
import type { AgentSessionLike } from "./pi-types.ts";

for (const failure of ["empty", "idle", "silent"]) for (const recover of [true, false]) test(`${failure} reply after a tool ${recover ? "recovers" : "reports exhausted retries"} without repeating the tool`, async () => {
  const originalFetch = globalThis.fetch;
  const root = mkdtempSync(join(tmpdir(), "pinory-tool-continuation-"));
  const cwd = join(root, "project"), agentDir = join(root, "agent"); mkdirSync(cwd); mkdirSync(agentDir);
  const model: Model<"openai-responses"> = { id: "fixture", name: "Fixture", api: "openai-responses", provider: "fixture",
    baseUrl: "https://fixture.invalid/v1", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 1024,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const requests: { input: unknown[] }[] = [];
  const tool = { type: "function_call", id: "fc_fixture", call_id: "call_fixture", name: "probe_tool", arguments: "{}", status: "completed" };
  let executed = 0;
  let cancelled = 0;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).hostname, "fixture.invalid");
    const body = await request.json(); requests.push(body);
    const output = requests.length === 1 ? [tool] : requests.length === 3 && recover ? [{ type: "message", id: "msg_fixture", role: "assistant",
      status: "completed", content: [{ type: "output_text", text: "Recovered", annotations: [] }] }] : [];
    if ((failure === "idle" || failure === "silent") && !output.length) {
      // A syntactically complete argument object is still provisional while
      // the upstream leaves the response open without a terminal event.
      return new Response(new ReadableStream({ start(controller) {
        if (failure === "idle") controller.enqueue(new TextEncoder().encode([
          { type: "response.output_item.added", output_index: 0, item: { ...tool, id: "fc_pending", call_id: "call_pending", arguments: "" } },
          { type: "response.function_call_arguments.delta", output_index: 0, delta: "{}" }
        ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("")));
        request.signal.addEventListener("abort", () => { cancelled++; controller.error(request.signal.reason); }, { once: true });
      } }), { headers: { "content-type": "text/event-stream" } });
    }
    const events = [];
    if (requests.length === 1) events.push({ type: "response.output_item.added", output_index: 0, item: { ...tool, arguments: "" } },
      { type: "response.output_item.done", output_index: 0, item: tool });
    else if (output.length) events.push({ type: "response.output_item.added", output_index: 0, item: { ...output[0], content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "Recovered" });
    const inputTokens = requests.length === 1 && failure === "silent" ? 104000 : output.length ? 100 : 0;
    const outputTokens = output.length ? 10 : 0;
    events.push({ type: "response.completed", response: { id: "response_fixture", status: "completed", output,
      usage: { input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: inputTokens + outputTokens } } });
    return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  };
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  runtime.registerProvider("fixture", { api: model.api, apiKey: "fixture", baseUrl: model.baseUrl, models: [model] });
  const settings = SettingsManager.inMemory({ compaction: { enabled: failure === "silent" },
    retry: { enabled: true, maxRetries: failure === "silent" ? 4 : 1, baseDelayMs: 1 } });
  settings.getCacheWarmingMode = () => "off";
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager: settings,
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  const manager = SessionManager.inMemory(cwd);
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: runtime.getModel("fixture", model.id), tools: ["probe_tool"],
    customTools: [{ name: "probe_tool", label: "Probe", description: "Read a fixture", parameters: { type: "object", properties: {} },
      execute: async () => { executed++; return { content: [{ type: "text" as const, text: "tool completed" }], details: {} }; } }] });
  const events: string[] = []; session.subscribe(event => events.push(event.type));
  const watchdog = setTimeout(() => { void session.abort(); }, 5000);
  try {
    await session.bindExtensions({}); installModelStreamGuard(session as AgentSessionLike);
    const guarded = session.agent.streamFunction;
    session.agent.streamFunction = (model, context, options) => guarded(model, context, { ...options, timeoutMs: 75 });
    await session.prompt("Read the fixture and report the result");
    const expectedRetries = failure === "silent" && !recover ? 2 : 1;
    assert.equal(requests.length, expectedRetries + 2);
    assert.equal(executed, 1);
    for (const retry of requests.slice(2)) {
      assert.deepEqual(retry.input, requests[1]!.input, "retry preserves exactly the same tool continuation and cached prefix");
    }
    assert.equal(events.filter(type => type === "tool_execution_start").length, 1);
    assert.equal(events.filter(type => type === "auto_retry_start").length, expectedRetries);
    assert.equal(events.includes("compaction_start"), false, "a timeout alone does not trigger compaction");
    assert.equal(events.at(-1), "agent_settled");
    assert.equal(session.isStreaming, false);
    const final = session.messages.at(-1) as AssistantMessage;
    assert.equal(final.stopReason, recover ? "stop" : "error");
    if (!recover && failure === "empty") assert.equal(final.errorMessage, emptyModelResponseError);
    else if (!recover && failure === "silent") assert.match(final.errorMessage!, /已接收请求.*已停止自动重试/);
    else if (!recover) assert.match(final.errorMessage!, /Model stream idle timeout/);
    else assert.ok(final.content.some(block => block.type === "text" && block.text === "Recovered"));
    if (failure === "idle" || failure === "silent") {
      assert.equal(cancelled, recover ? 1 : expectedRetries + 1);
      assert.equal(session.messages.some(message => message.role === "assistant"
        && message.content.some(block => block.type === "toolCall" && block.id === "call_pending|fc_pending")), false);
    }
    assert.equal(manager.getEntries().filter(entry => entry.type === "message" && entry.message.role === "toolResult").length, 1);
  } finally { clearTimeout(watchdog); globalThis.fetch = originalFetch; await session.dispose(); rmSync(root, { recursive: true, force: true }); }
});
