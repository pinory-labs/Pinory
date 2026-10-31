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

test("Skill catalog keeps enabled plugin Skills without initializing MCP or executing extensions", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-resource-catalog-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent");
  const plugin = join(cwd, ".pi", "extensions", "catalog-fixture");
  const skillDir = join(plugin, "skills", "catalog-fixture");
  const previousPlanDir = process.env.PINORY_MCP_PLAN_DIR;
  const previousKinds = process.env.PINORY_MODEL_CAPABILITY_KINDS;
  try {
    mkdirSync(skillDir, { recursive: true }); mkdirSync(agentDir);
    writeFileSync(join(plugin, "index.ts"), 'throw new Error("catalog must not execute extension code");');
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ id: "catalog-fixture", skills: ["./skills"],
      mcp: { servers: { main: { transport: "stdio", command: "catalog-must-not-spawn", toolLoading: "eager" } } } }));
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: catalog-fixture\ndescription: Catalog fixture\n---\n");
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "catalog-fixture": { enabled: true } } } }));
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const resourceOptions = await createPinoryResourceOptions({ cwd, agentDir, settingsManager, catalogOnly: true });
    assert.equal(resourceOptions.additionalExtensionPaths, undefined);
    assert.equal(resourceOptions.extensionFactories, undefined);
    assert.equal(process.env.PINORY_MCP_PLAN_DIR, previousPlanDir);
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

test("strict projects do not load project or global Pi extension factories in the Core process", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-strict-runtime-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent");
  const globalPlugin = join(agentDir, "extensions", "strict-global-fixture");
  const projectPlugin = join(cwd, ".pi", "extensions", "strict-project-fixture");
  const globalApp = join(agentDir, "apps", "strict-global-app-fixture");
  const projectApp = join(cwd, ".pi", "apps", "strict-project-app-fixture");
  mkdirSync(projectPlugin, { recursive: true }); mkdirSync(globalPlugin, { recursive: true });
  mkdirSync(projectApp, { recursive: true }); mkdirSync(globalApp, { recursive: true });
  mkdirSync(join(agentDir, "apps"), { recursive: true }); mkdirSync(agentDir, { recursive: true });
  writeProjectRuntimeSettings(cwd, { executionMode: "project-isolated" });
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({
    plugins: { entries: { "strict-project-fixture": { enabled: true } } },
    apps: { entries: { "strict-project-app-fixture": { enabled: true } } }
  }));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    plugins: { entries: { "strict-global-fixture": { enabled: true } } },
    apps: { entries: { "strict-global-app-fixture": { enabled: true } } }
  }));
  const globalEntry = join(globalPlugin, "index.mjs"), projectEntry = join(projectPlugin, "index.mjs");
  writeFileSync(globalEntry, "throw new Error('strict global fixture must never be imported by Core');");
  writeFileSync(projectEntry, "throw new Error('strict project fixture must never be imported by Core');");
  writeFileSync(join(globalPlugin, "plugin.json"), JSON.stringify({ id: "strict-global-fixture", name: "Strict global fixture", runtimeEntries: ["./index.mjs"] }));
  writeFileSync(join(projectPlugin, "plugin.json"), JSON.stringify({ id: "strict-project-fixture", name: "Strict project fixture", runtimeEntries: ["./index.mjs"] }));
  const globalAppEntry = join(globalApp, "index.mjs"), projectAppEntry = join(projectApp, "index.mjs");
  writeFileSync(globalAppEntry, "throw new Error('strict global App fixture must never be imported by Core');");
  writeFileSync(projectAppEntry, "throw new Error('strict project App fixture must never be imported by Core');");
  for (const [directory, id] of [[globalApp, "strict-global-app-fixture"], [projectApp, "strict-project-app-fixture"]] as const) {
    writeFileSync(join(directory, "ui.html"), "<!doctype html><title>Strict App fixture</title>");
    writeFileSync(join(directory, "app.json"), JSON.stringify({ id, name: id,
      ...(directory === globalApp ? { dataScopes: ["project", "global"] } : {}), runtimeEntries: ["./index.mjs"],
      mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } } },
      apps: [{ id: "main", label: id, entry: "ui.html", server: "main", resourceUri: `ui://${id}/main.html`, instanceScope: "project" }] }));
  }
  try {
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const options = await createPinoryResourceOptions({ cwd, agentDir, settingsManager });
    const loadedPaths = options.additionalExtensionPaths ?? [];
    assert.ok(!loadedPaths.includes(globalEntry));
    assert.ok(!loadedPaths.includes(projectEntry));
    assert.ok(!loadedPaths.includes(globalAppEntry));
    assert.ok(!loadedPaths.includes(projectAppEntry));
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
