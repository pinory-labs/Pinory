import { flushSecurityAuditLogs } from "./security/audit.ts";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProvider, fauxProvider, fauxAssistantMessage, getSystemMessageText, type ClassifierModel } from "@earendil-works/pi-ai";
import { createAgentSessionServices, createAgentSessionFromServices, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createPinoryResourceOptions } from "./resource-policy.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { disabledBuiltinExtensions } from "../../tests/fixtures/extension-settings.ts";

for (const executionMode of ["host-unrestricted", "project-isolated"] as const) {
  test(`${executionMode}: Pi prompt paths match execution while session and Skill storage stay on the host`, async () => {
    const home = mkdtempSync(join(tmpdir(), "pinory-prompt-paths-"));
    const cwd = join(home, "project"), agentDir = join(home, "agent"), skillDir = join(cwd, ".pi/skills/prompt-fixture");
    mkdirSync(skillDir, { recursive: true }); mkdirSync(agentDir);
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: prompt-fixture\ndescription: Prompt path fixture\n---\nUse relative paths.\n");
    writeFileSync(join(cwd, ".pi/settings.json"), JSON.stringify(disabledBuiltinExtensions()));
    writeProjectRuntimeSettings(cwd, { executionMode });
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    settingsManager.getCacheWarmingMode = () => "off";
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
    const provider = fauxProvider({ provider: "prompt-path-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
    runtime.registerNativeProvider(provider.provider);
    const resourceLoaderOptions = await createPinoryResourceOptions({ cwd, agentDir, settingsManager });
    const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager, resourceLoaderOptions });
    const { session } = await createAgentSessionFromServices({ services, model: provider.getModel(), sessionManager: SessionManager.inMemory(cwd) });
    try {
      await session.bindExtensions({});
      const systems: string[] = [];
      provider.setResponses([1, 2].map(() => context => {
        systems.push(context.messages.filter(message => message.role === "system").map(getSystemMessageText).join("\n"));
        return fauxAssistantMessage("done");
      }));
      await session.prompt("first turn"); await session.prompt("second turn");
      const isolated = executionMode === "project-isolated";
      const expectedRoot = ".";
      assert.ok(systems[0]!.includes(`<cwd>\n${expectedRoot}\n</cwd>`));
      const expectedSkill = isolated ? "/workspace/.pi/skills/prompt-fixture/SKILL.md" : join(skillDir, "SKILL.md");
      assert.ok(systems[0]!.includes(`<location>${expectedSkill}</location>`));
      if (isolated) {
        assert.ok(!systems[0]!.includes(cwd.replace(/\\/g, "/")));
        assert.ok(!systems[0]!.includes("node_modules"));
        assert.equal(systems[0]!.split("/pinory/docs/README.md").length - 1, 1);
      }
      assert.deepEqual(systems[1], systems[0], "unchanged prompt sections remain cache-stable across turns");
      assert.equal(session.sessionManager.getCwd(), cwd);
      assert.ok(services.resourceLoader.getSkills().skills.some(skill => skill.filePath === join(skillDir, "SKILL.md")));
    } finally { await session.dispose(); await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
  });
}

test("chat resource preparation reloads settings once before composing extension resources", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-resource-startup-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent");
  mkdirSync(join(cwd, ".pi"), { recursive: true }); mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(cwd, ".pi/settings.json"), JSON.stringify(disabledBuiltinExtensions()));
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
  const reload = settingsManager.reload.bind(settingsManager);
  let reloadCount = 0;
  settingsManager.reload = async () => { reloadCount++; await reload(); };
  try {
    const options = await createPinoryResourceOptions({ cwd, agentDir, settingsManager });
    assert.equal(reloadCount, 1);
    assert.deepEqual(options.additionalThemePaths, [], "workspace palettes are not Pi terminal themes");
  } finally { await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
});

test("Skill catalog keeps enabled plugin Skills without initializing MCP or executing extensions", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-resource-catalog-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent");
  const plugin = join(cwd, ".pi", "extensions", "catalog-fixture");
  const skillDir = join(plugin, "skills", "catalog-fixture");
  const previousKinds = process.env.PINORY_MODEL_CAPABILITY_KINDS;
  try {
    mkdirSync(skillDir, { recursive: true }); mkdirSync(agentDir);
    writeFileSync(join(plugin, "index.ts"), 'throw new Error("catalog must not execute extension code");');
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ id: "catalog-fixture", skills: ["./skills"],
      mcp: { servers: { main: { transport: "stdio", command: "catalog-must-not-spawn" } } } }));
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: catalog-fixture\ndescription: Catalog fixture\n---\n");
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "catalog-fixture": { enabled: true } } } }));
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const resourceOptions = await createPinoryResourceOptions({ cwd, agentDir, settingsManager, catalogOnly: true });
    assert.equal(resourceOptions.additionalExtensionPaths, undefined);
    assert.equal(resourceOptions.extensionFactories, undefined);
    assert.equal(process.env.PINORY_MODEL_CAPABILITY_KINDS, previousKinds);
    const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, ...resourceOptions });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().extensions, []);
    assert.deepEqual(loader.getExtensions().errors, []);
    assert.ok(loader.getSkills().skills.some(skill => skill.name === "catalog-fixture"));
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "catalog-fixture": { enabled: false } } } }));
    const disabledOptions = await createPinoryResourceOptions({ cwd, agentDir, settingsManager, catalogOnly: true });
    const disabledLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, ...disabledOptions });
    await disabledLoader.reload();
    assert.ok(!disabledLoader.getSkills().skills.some(skill => skill.name === "catalog-fixture"));
  } finally { await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
});

test("no-tools policy suppresses resources and virtual routing uses one physical request", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-kernel-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent");
  mkdirSync(cwd); mkdirSync(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { "must-not-load": { enabled: true } } } }));
  const settingsManager = SettingsManager.create(cwd, agentDir);
  settingsManager.getCacheWarmingMode = () => "off";
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(agentDir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "fixture", models: [{ id: "physical" }] });
  runtime.registerNativeProvider(faux.provider);
  runtime.registerVirtualModel({ provider: "fixture", id: "auto", name: "Auto", route: () => ({ model: faux.getModel(), thinkingLevel: "off" }) });
  const resourceLoaderOptions = await createPinoryResourceOptions({ cwd, agentDir, settingsManager, noTools: true });
  assert.equal(resourceLoaderOptions.additionalExtensionPaths, undefined);
  assert.equal(resourceLoaderOptions.additionalSkillPaths, undefined);
  const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime, settingsManager, resourceLoaderOptions });
  const { session } = await createAgentSessionFromServices({ services, tools: [], model: runtime.getModel("fixture", "auto")!, sessionManager: SessionManager.inMemory(cwd) });
  try {
    await session.bindExtensions({});
    faux.setResponses([(context, _options, _state, model) => {
      assert.equal(model.id, "physical");
      for (const message of context.messages) if (message.role === "system") {
        assert.equal(getSystemMessageText(message), "");
        assert.equal(message.toolsAdded?.length ?? 0, 0);
      }
      return fauxAssistantMessage("done");
    }]);
    await session.prompt("fixture");
    assert.equal(faux.state.callCount, 1);
    assert.equal(session.messages.find(message => message.role === "assistant")?.model, "physical");
    assert.equal(session.model?.id, "auto");
  } finally { await session.dispose(); await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
});

test("native classifier remains explicit and returns structured answers", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-classifier-"));
  try {
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(home, "auth.json"), allowModelNetwork: false });
    const faux = fauxProvider({ provider: "classifier-fixture" });
    const model: ClassifierModel<string> = { ...faux.getModel(), type: "classifier", api: "fixture-classify", id: "judge" };
    let calls = 0;
    runtime.registerNativeProvider(createProvider({ id: model.provider, auth: faux.provider.auth, models: [model], classifiers: {
      "fixture-classify": { async classify(requestModel, context) {
        calls++;
        assert.ok(context.questions.route);
        return { api: requestModel.api, provider: requestModel.provider, model: requestModel.id, answers: { route: { type: "bool", probability: 0.9 } }, stopReason: "stop", timestamp: Date.now() };
      } }
    } }));
    assert.equal(calls, 0);
    assert.equal(runtime.getModels(model.provider).length, 0);
    const result = await runtime.classify(runtime.getModelsOfType("classifier", model.provider)[0]!, { state: {}, questions: { route: { type: "bool", instructions: "fixture", criteria: { true: "yes", false: "no" } } } });
    assert.equal(calls, 1);
    assert.equal(result.stopReason, "stop");
    assert.deepEqual(result.answers.route, { type: "bool", probability: 0.9 });
  } finally { await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
});
