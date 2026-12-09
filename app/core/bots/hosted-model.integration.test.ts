import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, type Context } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { BotAgentExecution } from "./agent-execution.ts";

const home = mkdtempSync(join(tmpdir(), "pinory-bot-model-home-"));
process.env.PINORY_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { executeBotAgent } = await import("./agent-execution.ts");
const { BotRunFailure } = await import("./failure.ts");
const { sourceAllowsBotCapabilities } = await import("./capabilities.ts");
const { resolveBotAgentProfile, resolveBotProjectModelRuntime, runBotModel } = await import("./model-runtime.ts");

test("a Bot inherits the first configured chat model when no available default was saved", async t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-bot-model-default-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const pi = join(project, ".pi");
  mkdirSync(pi);
  writeFileSync(join(pi, "models.json"), JSON.stringify({ providers: {
    "z-first": { api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture-only",
      models: [{ id: "z-first-model" }, { id: "a-second-model" }] },
    "a-second": { api: "openai-completions", baseUrl: "http://127.0.0.1:2/v1", apiKey: "fixture-only",
      models: [{ id: "alphabetically-first-provider" }] },
  } }));
  const settings = (modelId: string) => writeFileSync(join(pi, "settings.json"), JSON.stringify({ defaultProvider: "z-first", defaultModel: modelId }));
  const agent = { id: "source", projectId: "project", isDefault: true, name: "Source", description: "Test", instructions: "",
    model: { mode: "inherit" as const }, extensions: { mode: "inherit" as const } };
  const bot = { name_override: null, duty: null, context_budget: null };
  const fallback = (await resolveBotAgentProfile(project, agent, bot)).model;
  assert.equal(fallback.provider, "z-first");
  assert.equal(fallback.id, "z-first-model");
  settings("a-second-model");
  assert.equal((await resolveBotAgentProfile(project, agent, bot)).model.id, "a-second-model");
  settings("removed");
  const runtime = resolveBotProjectModelRuntime(project);
  assert.equal((await resolveBotAgentProfile(project, agent, bot, runtime)).model.id, "z-first-model");
  await assert.rejects(resolveBotAgentProfile(project, { ...agent, model: { mode: "select", provider: "z-first", modelId: "removed" } }, bot, runtime),
    /单独指定的模型当前不可用/);
});

const model = fauxProvider({ provider: "fixture", models: [{ id: "model" }] }).provider.getModels()[0]!;
const version = { name: "Test", description: "Duty", instructions: "Rules",
  model: { provider: "fixture", id: "model", connectionHash: "fixture" } };
const workspace = async () => ({ bind: async () => {}, outputs: async () => [], close: async () => {},
  stageGenerated: async () => assert.fail("unrecognized file must not be staged") });
const execution = (complete: BotAgentExecution["complete"], useWorkspace = false): BotAgentExecution => ({
  model, complete, inputBudget: Infinity, assertSource: () => {}, workspace: useWorkspace ? workspace : async () => undefined,
});
const modelIdentity = { api: model.api, provider: model.provider, model: model.id };
const answer = (text: string) => ({ ...fauxAssistantMessage(text), ...modelIdentity });

test("Bot input budget drops the oldest whole turn without truncating the current question or generating a summary", async () => {
  const bounded = { ...version, contextBudget: 1024 };
  const signal = AbortSignal.timeout(8000);
  const text = await executeBotAgent(bounded, { text: "Current question", conversationId: "budget-test", history: { through: 0, turns: [
    { sequence: 1, user: "Old question ".repeat(600), assistant: "Old answer", attachments: [] },
    { sequence: 2, user: "Recent question", assistant: "Recent answer", attachments: [] },
  ] } }, signal, execution(async context => {
    assert.deepEqual(context.messages.map(item => item.role), ["user", "assistant", "user"]);
    assert.match(JSON.stringify(context.messages[0]?.content), /Recent question/);
    assert.match(JSON.stringify(context.messages.at(-1)?.content), /Current question/);
    return answer("Result");
  }));
  assert.equal(text.text, "Result");
  assert.equal(text.checkpoint?.through, 1);
  await assert.rejects(executeBotAgent(bounded, { text: "Oversized current question ".repeat(600) }, signal,
    execution(async () => assert.fail("a request over budget must not reach the model"))),
    (error: unknown) => error instanceof BotRunFailure && error.code === "context");
});

test("Bot execution uses the same captured system, global and project prompt layers as its Agent", async () => {
  const layered = { ...version, promptLayers: {
    systemPrompt: "SYSTEM_LAYER_RULE",
    appendSystemPrompt: ["GLOBAL_LAYER_RULE", "PROJECT_LAYER_RULE"],
    agentRules: ["GLOBAL_AGENT_RULE", "PROJECT_AGENT_RULE"],
  } };
  let observed: Context | undefined;
  await executeBotAgent(layered, { text: "Prompt parity check" }, AbortSignal.timeout(8000), execution(async context => {
    observed = structuredClone(context);
    return answer("Captured");
  }));
  assert.match(observed?.systemPrompt ?? "", /SYSTEM_LAYER_RULE/);
  assert.match(observed?.systemPrompt ?? "", /GLOBAL_LAYER_RULE/);
  assert.match(observed?.systemPrompt ?? "", /PROJECT_LAYER_RULE/);
  assert.match(observed?.systemPrompt ?? "", /GLOBAL_AGENT_RULE/);
  assert.match(observed?.systemPrompt ?? "", /PROJECT_AGENT_RULE/);
});

test("Bot exposes only the granted Skill catalog through Pi and binds its workspace tools", async () => {
  const skillPath = "/workspace/package/skill-1/SKILL.md";
  const withSkill = { ...version, skills: [{ name: "report", description: "Prepare a report",
    selectionId: "skill:report", path: skillPath, digest: "fixture" }] };
  let reads = 0, requests = 0;
  const run = execution(async context => {
    assert.match(context.systemPrompt ?? "", /<available_skills>/);
    assert.ok(context.systemPrompt?.includes(skillPath));
    assert.match(context.systemPrompt ?? "", /<cwd>\n\/workspace\/work\n<\/cwd>/);
    assert.ok(context.tools?.some(tool => tool.name === "turn_plan"));
    if (requests++ === 0) {
      assert.equal(reads, 0);
      return { ...fauxAssistantMessage(fauxToolCall("read", { path: skillPath }), { stopReason: "toolUse" }), ...modelIdentity };
    }
    assert.equal(reads, 1);
    assert.match(JSON.stringify(context.messages.at(-1)), /Report instructions/);
    return answer("Done");
  });
  run.workspace = async () => ({ ...await workspace(), bind: async pi => {
    pi.registerTool({ name: "read", label: "Read", description: "Read workspace files",
      parameters: Type.Object({ path: Type.String() }), async execute(_id, { path }) {
        assert.equal(path, skillPath);
        reads++;
        return { content: [{ type: "text", text: "Report instructions" }], details: undefined };
      } });
  } });
  assert.equal((await executeBotAgent(withSkill, { text: "Make a report" }, AbortSignal.timeout(8000), run)).text, "Done");
});

test("tool-only attachment names change only the current turn, leaving the cacheable prefix intact", async () => {
  const sample = async (name: string) => {
    let snapshot: Context | undefined;
    await executeBotAgent(version, { text: "Read this file", attachments: [{ name, content: Buffer.of(0) }],
      history: { through: 0, turns: [{ sequence: 1, user: "Previous question", assistant: "Previous answer", attachments: [] }] } },
    AbortSignal.timeout(8000), execution(async context => { snapshot = structuredClone(context); return answer("Result"); }, true));
    return snapshot!;
  };
  const first = await sample("alpha.bin"), second = await sample("beta.bin");
  assert.equal(first.systemPrompt, second.systemPrompt);
  assert.deepEqual(first.tools, second.tools);
  assert.deepEqual(first.messages.slice(0, -1), second.messages.slice(0, -1));
  assert.ok(first.systemPrompt);
  assert.doesNotMatch(first.systemPrompt, /alpha\.bin/);
  assert.match(JSON.stringify(first.messages.at(-1)), /alpha\.bin/);
  assert.match(JSON.stringify(second.messages.at(-1)), /beta\.bin/);
});

test("a previously approved Bot version cannot keep an extension removed from the source Agent", () => {
  const capabilities = [{ id: "plugin_report", digest: "fixture", description: "report" }];
  const skills = [{ selectionId: "skill:table" }];
  assert.equal(sourceAllowsBotCapabilities({ mode: "select", extensionIds: ["plugin:report", "skill:table"] }, capabilities, skills), true);
  assert.equal(sourceAllowsBotCapabilities({ mode: "select", extensionIds: ["app:report", "skill:table"] }, capabilities, skills), false);
  assert.equal(sourceAllowsBotCapabilities({ mode: "select", extensionIds: ["plugin:report"] }, capabilities, skills), false);
});

test("a Bot fetches metadata on demand and cannot stage another caller's file", async () => {
  const invoke = (name: string, args: Record<string, string>) => ({
    ...fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" }), ...modelIdentity,
  });
  let requests = 0, lists = 0, reads = 0;
  const handled = await executeBotAgent(version, { text: "Update the earlier file", generatedFiles: {
    list: () => { lists++; return [{ id: "generated", name: "output.csv", size: 10 }]; },
    read: () => { reads++; return undefined; },
  } }, AbortSignal.timeout(8000), execution(async context => {
    const payload = JSON.stringify(context.messages);
    switch (requests++) {
      case 0:
        assert.equal(lists, 0);
        assert.doesNotMatch(payload, /output\.csv/);
        return invoke("list_bot_files", {});
      case 1:
        assert.equal(lists, 1);
        assert.match(payload, /output\.csv/);
        return invoke("open_bot_file", { id: "foreign" });
      default:
        assert.equal(reads, 1);
        assert.equal(context.messages.at(-1)?.role, "toolResult");
        assert.match(payload, /不在当前会话、已过期/);
        return answer("Please send the file again.");
    }
  }, true));
  assert.equal(handled.text, "Please send the file again.");
});

test("Bot runs the author's configured provider and meters its reported tokens only for purchased access", { timeout: 15_000 }, async t => {
  const captured: Array<{ auth?: string; body: unknown }> = [];
  let usageReported = true;
  const transport = createServer(async (req, result) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    captured.push({ auth: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString()) });
    result.writeHead(200, { "content-type": "text/event-stream" });
    const envelope = { id: "hosted-fixture", object: "chat.completion.chunk", created: 1, model: "offer-fixture" };
    const chunksOut = [
      { ...envelope, choices: [{ index: 0, delta: { role: "assistant", content: "完成" }, finish_reason: null }] },
      { ...envelope, choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        ...(usageReported ? { usage: { prompt_tokens: 22, completion_tokens: 5, total_tokens: 27,
          prompt_tokens_details: { cached_tokens: 8, cache_write_tokens: 2 } } } : {}) },
    ];
    result.end(chunksOut.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
  }).listen(0, "127.0.0.1");
  t.after(() => { transport.closeAllConnections(); transport.close(); });
  await once(transport, "listening");
  const modelApiBase = `http://127.0.0.1:${(transport.address() as { port: number }).port}/api/models/v1`;
  const project = mkdtempSync(join(tmpdir(), "pinory-bot-author-model-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "models.json"), JSON.stringify({ providers: {
    "test-author": { baseUrl: modelApiBase, api: "openai-completions", apiKey: "author-test-only",
      models: [{ id: "offer-fixture" }] },
  } }));
  const runtime = resolveBotProjectModelRuntime(project);
  const profile = await resolveBotAgentProfile(project, {
    id: "source", projectId: "project", isDefault: true, name: "Test", description: "Test description",
    instructions: "Only approved instructions", model: { mode: "inherit" }, extensions: { mode: "inherit" },
  }, { name_override: null, duty: null, context_budget: null }, runtime);
  const run = async (meterUsage: boolean) => runBotModel(project, profile, { text: "Current caller input" }, {
    signal: AbortSignal.timeout(10_000), maxOutputTokens: 200, assertSource: () => {}, prepared: await runtime,
    usageBudget: meterUsage ? { meter: { kind: "total", rate: 1_000_000 }, maximum: 100 } : undefined,
  });
  const paid = await run(true);
  assert.equal(paid.text, "完成");
  assert.deepEqual(paid.usage, { input: 12, output: 5, cacheRead: 8, cacheWrite: 2 });
  await assert.rejects(runBotModel(project, profile, { text: "Current caller input" }, {
    signal: AbortSignal.timeout(10_000), maxOutputTokens: 200, assertSource: () => {}, prepared: await runtime,
    usageBudget: { meter: { kind: "total", rate: 1_000_000 }, maximum: 26 },
  }), (error: unknown) => error instanceof BotRunFailure && error.code === "allowance");
  assert.equal((await run(false)).usage, undefined);
  usageReported = false;
  assert.equal((await run(true)).usage, undefined);
  assert.equal(captured.length, 4);
  for (const { auth, body } of captured) {
    assert.equal(auth, "Bearer author-test-only");
    assert.match(JSON.stringify(body), /Only approved instructions/);
    assert.match(JSON.stringify(body), /Current caller input/);
    assert.doesNotMatch(JSON.stringify(body), /author-test-only|test-author/);
  }
});
