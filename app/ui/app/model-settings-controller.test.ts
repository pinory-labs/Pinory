import assert from "node:assert/strict";
import test from "node:test";
import { configure } from "mobx";
import { createModelSettingsController } from "./model-settings-controller.ts";
import { WorkspaceLifecycle } from "./workspace-lifecycle.ts";

// Match the workspace's observable form bindings.
configure({ enforceActions: "never" });

function fixture(t: import("node:test").TestContext) {
  const lifetime = new WorkspaceLifecycle();
  const listeners: string[] = [], removed: string[] = [];
  const restore: Array<() => void> = [];
  for (const [key, value] of Object.entries({ window: { clearTimeout() {}, setTimeout() { return 1; } },
    document: { addEventListener(name: string) { listeners.push(name); }, removeEventListener(name: string) { removed.push(name); } } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restore.push(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  const workspace = { activeProjectId: "one", activeSettingsPage: null, notice: "" };
  const controller = createModelSettingsController({ lifecycle: lifetime, workspace, canEditGlobalModels: () => true,
    canLeaveSettingsPage: async () => true, loadModels: async () => {}, loadRuntimeState: async () => {},
    loadConfigSummary: async () => {}, wait: async () => {} });
  t.after(() => { lifetime.dispose(); for (const reset of restore) reset(); });
  return { controller, lifetime, workspace, listeners, removed };
}

async function catalogFixture(t: import("node:test").TestContext) {
  const { controller, lifetime } = fixture(t);
  const provider = { name: "fixture", displayName: "Fixture", profile: "custom", api: "openai-completions",
    baseUrl: "https://fixture.invalid", authHeader: false, apiKey: "", models: [{ id: "saved", name: "Original" }] };
  const config = { providers: [provider], capabilityModels: { embedding: {
    defaultModel: "other/batch-a", models: [{ provider: "other", id: "batch-a" }, { provider: "fixture", id: "private", apiKey: "own-key" }]
  } } };
  const catalog = { models: ["saved", "batch-a", "batch-b", "outside", "private"], catalogSource: "live",
    fetchedAt: "2026-12-17T00:00:00Z", chatModelMetadata: { saved: { reasoning: true, vision: true } } };
  let saveFails = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("/api/models-config?")) return Response.json(config);
    if (url.endsWith("/fetch")) return Response.json(catalog);
    assert.equal(url, "/api/models-config/provider");
    if (saveFails) return Response.json({ error: "save failed" }, { status: 503 });
    return Response.json({ config: { ...config, providers: [JSON.parse(String(init.body))] } });
  });
  lifetime.connect();
  await controller.loadModelsConfig();
  await controller.fetchProviderModels();
  return { controller, state: controller.modelSettings, catalog, failSave(value: boolean) { saveFails = value; } };
}

test("fetching metadata and clearing catalog selections leave existing models and defaults unchanged", async t => {
  const { controller, state } = await catalogFixture(t);
  assert.equal(state.modelDrafts[0].reasoning, true);
  assert.deepEqual([...state.modelDrafts[0].input], ["text", "image"]);
  assert.equal(controller.isChatModelConfigDirty.get(), false);
  controller.setFetchedModelSelected("outside", true);
  state.providerModelSearch = "batch-";
  controller.selectFilteredFetchedModels(true);
  controller.changeCatalogModelType("embedding");
  assert.equal(state.selectedModelIndex, null);
  assert.equal(state.activeModelManagerTab, "chat");
  assert.equal(controller.selectedFetchedModelCount.get(), 3);
  assert.deepEqual(state.capabilityModelDrafts.embedding.models.map(controller.capabilityModelKey),
    ["other/batch-a", "fixture/private", "fixture/batch-a", "fixture/batch-b"]);
  controller.selectFilteredFetchedModels(false);
  assert.deepEqual(state.modelDrafts.map(model => model.id), ["saved", "outside"]);
  assert.equal(state.capabilityModelDrafts.embedding.defaultModel, "other/batch-a");
  assert.equal(controller.isCapabilityModelConfigDirty.get(), false);
  state.providerModelSearch = "";
  controller.selectFilteredFetchedModels(false);
  assert.equal(controller.editingModelTypes.get(), false);
  assert.equal(controller.isChatModelConfigDirty.get(), false);
  assert.equal(controller.modelSaveFeedback.get(), undefined);
});

test("manual drafts and independently authenticated models are protected during catalog edits", async t => {
  const { controller, state } = await catalogFixture(t);
  controller.addManualModel();
  const manual = controller.selectedModelDraft.get()!;
  manual.id = "batch-a";
  manual.name = "Manual";
  controller.selectFilteredFetchedModels(true);
  controller.changeCatalogModelType("imageGeneration");
  controller.selectFilteredFetchedModels(false);
  assert.deepEqual(state.modelDrafts.map(model => model.name), ["Original", "Manual"]);
  assert.equal(state.modelDrafts[1], manual);
  assert.equal(controller.filteredFetchedProviderModels.get().find(row => row.id === "private")?.canChat, false);
  controller.changeCatalogModelType("chat", "private");
  assert.equal(state.capabilityModelDrafts.embedding.models[1].apiKey, "own-key");
  assert.equal(state.modelDrafts.length, 2);
});

test("catalog refresh and failed writes preserve selections until canceled or saved", async t => {
  const { controller, state, catalog, failSave } = await catalogFixture(t);
  controller.setFetchedModelSelected("outside", true);
  catalog.models = ["batch-a"];
  await controller.fetchProviderModels();
  assert.deepEqual(controller.fetchedProviderModelIds.get(), ["batch-a", "outside"]);
  controller.setFetchedModelSelected("outside", false);
  assert.deepEqual(controller.fetchedProviderModelIds.get(), ["batch-a"]);
  state.providerModelSearch = "batch";
  controller.setFetchedModelSelected("batch-a", true);
  failSave(true);
  assert.equal(await controller.saveTypedModels(), false);
  assert.equal(controller.selectedFetchedModelCount.get(), 1);
  assert.equal(controller.modelSaveFeedback.get()?.tone, "error");
  failSave(false);
  assert.equal(await controller.saveTypedModels(), true);
  assert.equal(state.providerModelSearch, "batch");
  assert.equal(controller.selectedFetchedModelCount.get(), 0);
  assert.equal(controller.filteredFetchedProviderModels.get()[0].kind, "chat");
  controller.selectFilteredFetchedModels(false);
  assert.deepEqual(state.modelDrafts.map(model => model.id), ["saved", "batch-a"]);
});

test("saving from the defaults panel submits the global provider key together with the defaults", async t => {
  const { controller, lifetime } = fixture(t);
  const provider = { name: "fixture", displayName: "Fixture", profile: "custom", api: "openai-completions",
    baseUrl: "https://fixture.invalid", authHeader: false, apiKey: "", models: [{ id: "chat", name: "Chat" }] };
  const config = { scope: "global", activeScope: "global", canEditGlobalModels: true, providers: [provider] };
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("/api/models-config?")) return Response.json(config);
    assert.equal(url, "/api/models-config/typed-models");
    const input = JSON.parse(String(init.body));
    assert.equal(input.scope, "global");
    assert.equal(input.providerDraft.apiKey, "fixture-rotated");
    assert.deepEqual(input.defaultChatModel, { provider: "fixture", modelId: "chat" });
    writes++;
    return Response.json({ config: { ...config, defaultChatModel: input.defaultChatModel,
      providers: [{ ...provider, credentialConfigured: true }] } });
  });
  lifetime.connect();
  await controller.loadModelsConfig();
  controller.modelSettings.providerApiKey = "fixture-rotated";
  controller.openModelDefaults();
  controller.modelSettings.defaultChatModelDraft = "fixture:chat";
  assert.equal(await controller.saveTypedModels(), true);
  assert.equal(writes, 1);
  assert.equal(controller.modelSettings.providerApiKey, "");
});

test("a late catalog response cannot replace results from a newer fetch", async t => {
  const { controller, state } = await catalogFixture(t);
  let finish!: (value: Response) => void;
  const late = new Promise<Response>(resolve => { finish = resolve; });
  const fetchMock = t.mock.method(globalThis, "fetch", () => late);
  const previous = controller.fetchProviderModels();
  fetchMock.mock.mockImplementation(() => Promise.resolve(Response.json({ models: ["current"], catalogSource: "live" })));
  await controller.fetchProviderModels();
  finish(Response.json({ error: "stale error" }, { status: 500 }));
  await previous;
  assert.equal(state.providerCatalogError, "");
  assert.deepEqual(controller.fetchedProviderModelIds.get(), ["current"]);
  assert.equal(state.isFetchingProviderModels, false);
});

test("capability requests cannot reset a newer picker or write an error after a project change", async t => {
  const { controller, workspace } = fixture(t);
  const state = controller.modelSettings;
  controller.addCapabilityModel("embedding");
  const model = state.capabilityModelDrafts.embedding.models[0]!;
  model.baseUrl = "https://fixture.invalid";
  const pending: Array<(value: Response) => void> = [];
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => pending.push(resolve)));
  const old = controller.fetchCapabilityModels("embedding", model, 0);
  const latest = controller.fetchCapabilityModels("embedding", model, 0);
  pending[0]!(Response.json({ error: "stale error" }, { status: 500 }));
  await old;
  assert.equal(state.capabilityFetchingKey, "embedding:0");
  assert.doesNotMatch(workspace.notice, /stale error/);
  workspace.activeProjectId = "two";
  workspace.notice = "second project";
  pending[1]!(Response.json({ error: "old project" }, { status: 500 }));
  await latest;
  assert.equal(workspace.notice, "second project");
  assert.equal(state.capabilityFetchingKey, "");
});

test("leaving provider settings releases pending authentication and ignores the late response", async t => {
  const { controller, workspace } = fixture(t);
  const state = controller.modelSettings;
  state.providerProfileDraft = "xai";
  Object.assign(window, { open: () => null });
  let finish!: (value: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => { finish = resolve; }));
  const previous = controller.startModelOAuthLogin();
  assert.equal(state.modelAuthBusy, true);
  workspace.activeProjectId = "two";
  controller.resetModelSettingsDrafts();
  assert.equal(state.modelAuthBusy, false);
  finish(Response.json({ error: "previous project" }, { status: 500 }));
  await previous;
  assert.equal(state.modelAuthError, "");
});

test("model domain starts no effects until connect and releases its listeners", t => {
  const f = fixture(t);
  assert.deepEqual(f.listeners, []);
  f.lifetime.connect();
  assert.deepEqual(f.listeners, ["pointerdown"]);
  f.lifetime.dispose();
  assert.deepEqual(f.removed, ["pointerdown"]);
});

test("model config responses cannot overwrite another project or a newer scope", async t => {
  const f = fixture(t);
  let finish!: (value: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => { finish = resolve; }));
  const pending = f.controller.loadModelsConfig();
  f.workspace.activeProjectId = "two";
  finish(Response.json({ providers: [], scope: "project" })); await pending;
  assert.equal(f.controller.modelSettings.modelsConfig, null);
  const scopePending = f.controller.loadModelsConfig();
  f.controller.modelSettings.modelConfigScope = "global";
  finish(Response.json({ providers: [], scope: "project" })); await scopePending;
  assert.equal(f.controller.modelSettings.modelsConfig, null);
});

test("duplicate capability saves issue one write and stale project results are discarded", async t => {
  const f = fixture(t);
  let writes = 0, finish!: (value: Response) => void;
  t.mock.method(globalThis, "fetch", () => { writes++; return new Promise<Response>(resolve => { finish = resolve; }); });
  f.controller.modelSettings.capabilityDraftBaseline = "different";
  const pending = f.controller.saveCapabilityModels();
  await f.controller.saveCapabilityModels();
  assert.equal(writes, 1);
  f.workspace.activeProjectId = "two";
  finish(Response.json({ config: { providers: [], scope: "project" } })); await pending;
  assert.equal(f.controller.modelSettings.modelsConfig, null);
  assert.equal(f.controller.modelSettings.isSavingCapabilityModels, false);
});
