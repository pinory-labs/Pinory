import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { attachPromptModelSelection } from "../ui/app/model-selection.ts";

const home = mkdtempSync(join(tmpdir(), "pinory-rpc-thinking-"));
process.env.PINORY_HOME = home;
const { ModelRuntime, SettingsManager, SessionManager, createAgentSessionServices, createAgentSessionFromServices } = await import("@earendil-works/pi-coding-agent");
const { installConfiguredChatAdapters } = await import("./chat-provider-adapters.ts");
const { createPinoryResourceOptions } = await import("./resource-policy.ts");
const { AgentSessionWrapper } = await import("./rpc-manager.ts");

after(() => rmSync(home, { recursive: true, force: true }));

test("sending with the current model preserves selected reasoning in actual requests", async () => {
  const cwd = join(home, "project"), agentDir = join(home, ".pi");
  mkdirSync(cwd); mkdirSync(agentDir, { recursive: true });
  const modelsPath = join(agentDir, "models.json");
  const proxy = {
    api: "openai-completions", baseUrl: "https://reasoning-fixture.example/v1", apiKey: "fixture-key",
    models: [{ id: "gpt-6.1-sol", reasoning: true }]
  };
  writeFileSync(modelsPath, JSON.stringify({ providers: { proxy, otherProxy: proxy },
    pinory: { providerProfiles: { proxy: "custom", otherProxy: "custom" } } }));
  const settingsManager = SettingsManager.inMemory({ defaultThinkingLevel: "high" });
  settingsManager.getCacheWarmingMode = () => "off";
  const runtime = await ModelRuntime.create({ modelsPath, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  const model = runtime.getModel("proxy", "gpt-6.1-sol")!;
  const resourceLoaderOptions = await createPinoryResourceOptions({ cwd, agentDir, settingsManager, noTools: true });
  const services = await createAgentSessionServices({ cwd, agentDir, settingsManager, modelRuntime: runtime, resourceLoaderOptions });
  const { session: inner } = await createAgentSessionFromServices({ services, tools: [], model, sessionManager: SessionManager.inMemory(cwd) });
  const session = new AgentSessionWrapper(inner);
  const selection = { id: "proxy:gpt-6.1-sol", provider: model.provider, modelId: model.id, label: model.name, input: model.input };
  const efforts: unknown[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    assert.equal(request.url, "https://reasoning-fixture.example/v1/chat/completions");
    const body = await request.json();
    efforts.push(body.reasoning_effort);
    const chunk = { id: "fixture", object: "chat.completion.chunk", created: 0, model: model.id,
      choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    await inner.bindExtensions({});
    const send = async (provider = "proxy", level?: "max" | "auto") => {
      await session.send(attachPromptModelSelection({ type: "prompt", message: "hello" }, { ...selection, provider }, level));
      await inner.agent.waitForIdle();
    };
    // Auto inherits the session level; an explicit selection must survive every send.
    await send();
    for (const level of ["xhigh", "max"] as const) {
      await session.send({ type: "set_thinking_level", level });
      assert.equal(inner.thinkingLevel, level);
      await send();
      await send();
    }
    assert.deepEqual(efforts, ["high", "xhigh", "xhigh", "max", "max"]);
    assert.equal(inner.thinkingLevel, "max");

    // Apply an explicit choice after a real model switch resets Pi's defaults.
    await send("otherProxy", "max");
    assert.equal(inner.model?.provider, "otherProxy");
    assert.equal(inner.thinkingLevel, "max");
    await send("otherProxy", "auto");
    // With auto, a real switch should still honor the destination's defaults.
    await send("proxy", "auto");
    assert.equal(inner.model?.provider, "proxy");
    assert.deepEqual(efforts.slice(5), ["max", "max", "high"]);
  } finally {
    globalThis.fetch = originalFetch;
    await session.destroy();
  }
});
