import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "pinory-model-layers-"));
const project = mkdtempSync(join(tmpdir(), "pinory-model-project-"));
process.env.PINORY_HOME = home;
const { closeControlPlane, controlPlane } = await import('./control-plane/index.ts');
const { catalogConnectionKey, readModelsConfig, readEffectiveModelConfiguration, saveProviderConfig, saveCapabilityModelsConfig, selectModelScope, modelRuntimeOptions, useProjectModelLogin } = await import("./model-config.ts");
const { resourcesDir } = await import("./paths.ts");
const globalModels = join(home, ".pi", "models.json");
const projectModels = join(project, ".pi", "models.json");
const projectSettings = join(project, ".pi", "settings.json");
mkdirSync(dirname(globalModels), { recursive: true });
mkdirSync(dirname(projectModels), { recursive: true });

after(() => {
  closeControlPlane();
  assert.equal(dirname(home), resolve(tmpdir()));
  assert.equal(dirname(project), resolve(tmpdir()));
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("project model configuration is independent even with a matching provider name", () => {
  writeFileSync(globalModels, JSON.stringify({ providers: {
    shared: { name: "Global name", api: "openai-completions", baseUrl: "https://models.example/v1", apiKey: "global-key", models: [{ id: "global-model" }] },
    globalOnly: { api: "openai-completions", baseUrl: "https://models.example/v1", models: [{ id: "global-model" }] }
  } }));
  writeFileSync(projectModels, JSON.stringify({ providers: {
    shared: { name: "Project name" },
    projectOnly: { api: "openai-completions", baseUrl: "https://project.example/v1", models: [{ id: "project-model" }] }
  } }));
  const effective = readModelsConfig(project);
  assert.deepEqual(effective.providers.map(item => item.name), ["projectOnly", "shared"]);
  assert.equal(effective.providers.find(item => item.name === "shared")?.displayName, "Project name");
  assert.equal(effective.providers.find(item => item.name === "shared")?.source, "project");
  assert.equal(effective.providers.find(item => item.name === 'shared')?.apiKey, '');
  assert.equal(effective.providers.find(item => item.name === 'shared')?.models.length, 0);
  const globalView = readModelsConfig(project, "global");
  assert.deepEqual(globalView.providers.map(item => item.name), ["globalOnly", "shared"]);
  assert.equal(globalView.path, globalModels);
  assert.equal(effective.path, projectModels);
  assert.equal(effective.systemPath, join(resolve(import.meta.dirname, "../../resources"), "models.json"));
});

test("first independent project save snapshots model definitions without copying global credentials", () => {
  rmSync(projectModels, { force: true });
  rmSync(projectSettings, { force: true });
  writeFileSync(globalModels, JSON.stringify({
    providers: {
      shared: {
        name: "Global provider", api: "openai-completions", baseUrl: "https://models.example/v1", apiKey: "global-secret",
        headers: { "x-global-auth": "private-header" }, models: [
          { id: "chat-one", headers: { "x-model-auth": "private-model-header" } },
          { id: "chat-two" }
        ]
      }
    },
    pinory: { capabilityModels: { imageGeneration: { defaultModel: "shared/image-one", models: [
      { id: "image-one", provider: "shared", api: "agnes-images", baseUrl: "https://models.example/v1", apiKey: "image-secret" }
    ] } } }
  }));
  writeFileSync(join(home, ".pi", "settings.json"), JSON.stringify({
    defaultProvider: "shared", defaultModel: "chat-one", pinory: { modelRouting: { imageGeneration: "shared/image-one" } }
  }));

  const preview = readModelsConfig(project, "project");
  const provider = preview.providers.find(item => item.name === "shared")!;
  assert.equal(preview.scope, "project");
  assert.equal(preview.activeScope, "global");
  assert.equal(preview.hasProjectModels, false);
  assert.equal(provider.apiKey, "");
  assert.equal(provider.credentialSource, "global");
  assert.deepEqual(provider.models.map(model => model.id), ["chat-one", "chat-two"]);
  assert.equal(preview.capabilityModels.imageGeneration.models[0]?.apiKey, "");
  assert.equal(preview.capabilityModels.imageGeneration.models[0]?.credentialSource, "global");
  assert.equal(preview.defaultChatModel?.modelId, "chat-one");
  assert.equal(existsSync(projectModels), false, "preview does not create a project copy");

  selectModelScope(project, "project");
  const stored = JSON.parse(readFileSync(projectModels, "utf8"));
  assert.equal(stored.providers.shared.apiKey, undefined);
  assert.equal(stored.providers.shared.headers, undefined);
  assert.equal(stored.providers.shared.models[0].headers, undefined);
  assert.equal(stored.providers.shared.credentialSource, "global");
  assert.equal(stored.pinory.capabilityModels.imageGeneration.models[0].apiKey, undefined);
  assert.equal(stored.pinory.capabilityModels.imageGeneration.models[0].credentialSource, "global");
  assert.deepEqual(JSON.parse(readFileSync(projectSettings, "utf8")).defaultModel, "chat-one");
  assert.equal(JSON.stringify(stored).includes("global-secret"), false);
  assert.equal(JSON.stringify(stored).includes("private-header"), false);
  assert.equal(JSON.stringify(stored).includes("image-secret"), false);

  assert.equal(readEffectiveModelConfiguration(project).config.providers.shared?.apiKey, "global-secret");
  assert.equal(readEffectiveModelConfiguration(project).config.providers.shared?.headers?.["x-global-auth"], "private-header");

  const current = readModelsConfig(project).providers.find(item => item.name === "shared")!;
  const key = (address: string, api: string, kind?: string, id?: string) =>
    catalogConnectionKey(project, "project", "shared", address, api, kind, id);
  assert.equal(key(current.baseUrl, current.api), "global-secret");
  assert.equal(key(current.baseUrl, "agnes-images", "imageGeneration", "image-one"), "image-secret");
  assert.equal(key(current.baseUrl, "agnes-images", "imageGeneration", "another"), "");
  assert.equal(key("https://other.example/v1", current.api), "");
  assert.equal(key(current.baseUrl, "anthropic-messages"), "");
  const pending = saveProviderConfig({ ...current, baseUrl: "https://other.example/v1", apiKey: "" }, projectModels, project);
  assert.equal(pending.providers[0]?.connectionUnavailable, true);
  assert.equal(pending.providers[0]?.credentialSource, undefined);
  assert.equal(key("https://other.example/v1", current.api), "");
  assert.equal(readEffectiveModelConfiguration(project).config.providers.shared?.apiKey, undefined);
  assert.equal(JSON.parse(readFileSync(projectModels, "utf8")).providers.shared.baseUrl, "https://other.example/v1");
});

test("Pi resolves OAuth from its owner, without copying credentials or switching accounts on logout", async () => {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const { modelAuthPath } = await import("./model-credentials.ts");
  const { installConfiguredChatAdapters } = await import("./chat-provider-adapters.ts");
  const globalPath = modelAuthPath(), projectPath = modelAuthPath(project);
  const token = (access: string) => ({ type: "oauth", refresh: "test-refresh", access, expires: Date.now() + 3_600_000 });
  const global = { anthropic: token("test-global"), openrouter: token("not-borrowed") };
  const own = { anthropic: token("test-project"), unrelated: { type: "api_key", key: "keep" } };
  const config = { providers: { anthropic: { api: "anthropic-messages", baseUrl: "https://api.anthropic.com", models: [{ id: "test-chat" }] } } };
  rmSync(projectModels, { force: true });
  rmSync(projectSettings, { force: true });
  writeFileSync(join(home, ".pi", "settings.json"), "{}");
  writeFileSync(globalModels, JSON.stringify(config));
  writeFileSync(globalPath, JSON.stringify(global));
  try {
    await selectModelScope(project, "project");
    const runtime = await ModelRuntime.create(modelRuntimeOptions(project));
    await installConfiguredChatAdapters(runtime, project);
    assert.equal((await runtime.getAuth("anthropic"))?.auth.apiKey, "test-global");
    assert.deepEqual(await runtime.listCredentials(), [{ providerId: "anthropic", type: "oauth" }]);
    assert.equal((await runtime.getAuth("openrouter"))?.auth.apiKey, undefined);
    assert.doesNotMatch(readFileSync(projectModels, "utf8"), /test-global|test-refresh/);
    assert.equal(existsSync(projectPath), false);
    writeFileSync(globalPath, JSON.stringify({ ...global, anthropic: token("rotated") }));
    assert.equal((await runtime.getAuth("anthropic"))?.auth.apiKey, "rotated");
    writeFileSync(globalPath, "{}");
    assert.equal(readModelsConfig(project).providers[0]?.connectionUnavailable, true);
    writeFileSync(globalPath, JSON.stringify(global));
    const legacy = join(project, ".pi", "auth.json");
    writeFileSync(legacy, JSON.stringify(own));
    useProjectModelLogin(project, "anthropic");
    assert.equal(existsSync(legacy), false);
    await installConfiguredChatAdapters(runtime, project);
    const ownedProvider = JSON.parse(readFileSync(projectModels, "utf8")).providers.anthropic;
    assert.equal(ownedProvider.authConnectionId, ownedProvider.connectionId);
    assert.equal((await runtime.getAuth("anthropic"))?.auth.apiKey, "test-project");
    const edited = saveProviderConfig({ ...readModelsConfig(project).providers[0]!, baseUrl: "https://new-project.example/v1", apiKey: "" }, projectModels, project);
    assert.equal(edited.providers[0]?.connectionUnavailable, true, "a project OAuth credential cannot follow a changed destination");
    writeFileSync(projectPath, JSON.stringify({ unrelated: own.unrelated }));
    assert.equal(readModelsConfig(project).providers[0]?.connectionUnavailable, true);
    assert.notEqual((await runtime.getAuth("anthropic"))?.auth.apiKey, "test-global");
    writeFileSync(projectPath, JSON.stringify(own));
    await selectModelScope(project, "global");
    assert.deepEqual(JSON.parse(readFileSync(projectPath, "utf8")), {});
    assert.deepEqual(JSON.parse(readFileSync(globalPath, "utf8")), global);
  } finally {
    rmSync(globalPath, { force: true });
    rmSync(projectPath, { force: true });
  }
});

test("rotation follows the original connection only, and following again clears a project without defaults", async () => {
  const { deleteProviderConfig, saveDefaultChatModel } = await import("./model-config.ts");
  rmSync(projectModels, { force: true });
  writeFileSync(projectSettings, JSON.stringify({ pinory: { disabledCapabilityTools: ["imageGeneration"] } }));
  writeFileSync(join(home, ".pi", "settings.json"), "{}");
  const supplier = { baseUrl: "https://fixture.example/v1", api: "openai-completions", models: [{ id: "one" }],
    modelOverrides: { one: { headers: { "x-auth": "secret-header" } } }, apiKey: "first" };
  writeFileSync(globalModels, JSON.stringify({ providers: { shared: supplier, second: { ...supplier, apiKey: "other" } } }));
  saveDefaultChatModel("shared", "one", project);
  assert.doesNotMatch(JSON.stringify(readModelsConfig(project)), /secret-header/);
  assert.doesNotMatch(readFileSync(projectModels, "utf8"), /secret-header|first|other/);
  const global = readModelsConfig().providers.find(item => item.name === "shared")!;
  saveProviderConfig({ ...global, apiKey: "rotated" });
  const current = () => readEffectiveModelConfiguration(project).config.providers;
  assert.equal(current().shared?.apiKey, "rotated");
  deleteProviderConfig("shared");
  saveProviderConfig({ ...global, apiKey: "replacement" });
  assert.equal(current().shared?.connectionUnavailable, true);
  assert.equal(current().shared?.apiKey, undefined);
  assert.equal(current().second?.apiKey, "other");
  saveProviderConfig({ ...global, apiKey: "mine" }, projectModels, project);
  assert.equal(current().shared?.credentialSource, undefined);
  assert.equal(current().shared?.apiKey, "mine");
  saveDefaultChatModel("", "", project);
  selectModelScope(project, "global");
  assert.deepEqual(JSON.parse(readFileSync(projectModels, "utf8")).providers, {});
  assert.equal(readModelsConfig(project).hasProjectModels, false);
  assert.deepEqual(JSON.parse(readFileSync(projectSettings, "utf8")).pinory.disabledCapabilityTools, ["imageGeneration"]);
});

test("model config writes cannot target Pinory system resources", () => {
  const target = join(resourcesDir, `.pinory-readonly-model-test-${randomUUID()}.json`);
  try {
    assert.throws(() => saveProviderConfig({ name: "fixture", baseUrl: "https://models.example/v1",
      api: "openai-completions", apiKey: "", models: [] }, target), /System model configuration is read-only/);
    assert.equal(existsSync(target), false);
  } finally { rmSync(target, { force: true }); }
});

test('saving strict tool settings changes only the selected model and preserves provider defaults inside each scope', () => {
  for (const api of ['google-generative-ai', 'openai-completions', 'openai-responses', 'anthropic-messages']) {
    const key = api === 'anthropic-messages' ? 'supportsStrictTools' : 'supportsStrictMode';
    const provider = { api, baseUrl: 'https://models.example/v1', compat: { [key]: true }, models: [{ id: 'first' }, { id: 'second' }] };
    writeFileSync(globalModels, JSON.stringify({ providers: { fixture: provider } }));
    writeFileSync(projectModels, JSON.stringify({ providers: { fixture: provider } }));
    for (const target of [projectModels, globalModels]) {
      const directory = target === projectModels ? project : undefined;
      const read = () => readModelsConfig(directory).providers.find(item => item.name === 'fixture')!;
      const config = read();
      assert.deepEqual(config.models.map(model => model.strictTools), [true, true]);
      config.models[0]!.strictTools = false;
      saveProviderConfig(config, target, directory);
      saveProviderConfig(read(), target, directory);
      assert.deepEqual(read().models.map(model => model.strictTools), [false, true]);
      const stored = JSON.parse(readFileSync(target, 'utf8')).providers.fixture;
      assert.equal(stored.compat?.[key], true);
      assert.equal(stored.models[0].compat[key], false);
      assert.equal(stored.models[1].compat?.[key], undefined);
    }
    const global = JSON.parse(readFileSync(globalModels, 'utf8'));
    global.providers.fixture.compat[key] = false;
    writeFileSync(globalModels, JSON.stringify(global));
    assert.deepEqual(readModelsConfig(project).providers.find(item => item.name === 'fixture')!.models.map(model => model.strictTools), [false, true]);
  }
});

test('the editor and chat runtime honor the same strict override and retain independent provider overrides', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { installConfiguredChatAdapters } = await import('./chat-provider-adapters.ts');
  const { Type } = await import('typebox');
  const key = 'supportsStrictMode';
  writeFileSync(globalModels, JSON.stringify({ providers: { fixture: { api: 'google-generative-ai',
    baseUrl: 'https://models.example/v1', apiKey: 'fixture', models: [{ id: 'gemini-4-fixture' }],
    modelOverrides: { 'gemini-4-fixture': { compat: { [key]: true }, maxTokens: 3000 } } } } }));
  writeFileSync(projectModels, readFileSync(globalModels));
  const provider = readModelsConfig(project).providers.find(item => item.name === 'fixture')!;
  assert.equal(provider.models[0]!.strictTools, true);
  provider.models[0]!.strictTools = false;
  saveProviderConfig({ ...provider, apiKey: 'fixture' }, projectModels, project);
  const saved = JSON.parse(readFileSync(projectModels, 'utf8')).providers.fixture;
  assert.deepEqual(saved.modelOverrides, { 'gemini-4-fixture': { compat: { [key]: false }, maxTokens: 3000 } });
  assert.equal(readModelsConfig().providers.find(item => item.name === 'fixture')!.models[0]!.strictTools, true);
  const runtime = await ModelRuntime.create(modelRuntimeOptions(project));
  await installConfiguredChatAdapters(runtime, project);
  const effective = runtime.getModel('fixture', 'gemini-4-fixture')!;
  assert.equal(effective.maxTokens, 3000);
  const requests: Record<string, any>[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push(await new Request(input, init).json());
    return Response.json({ error: { message: 'fixture captured' } }, { status: 400 });
  };
  try {
    await runtime.completeSimple(effective, { messages: [{ role: 'user', content: 'Look up a word.', timestamp: 1 }], tools: [{
      name: 'lookup', description: 'Look up a word', parameters: Type.Object({ word: Type.String(), language: Type.Optional(Type.String()) }),
      constrainedSampling: { type: 'json_schema', strict: 'prefer' }
    }] });
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(requests.length, 1);
  assert.notEqual(requests[0]!.toolConfig?.functionCallingConfig?.mode, 'VALIDATED');
  const tool = requests[0]!.tools[0].functionDeclarations[0];
  assert.deepEqual((tool.parametersJsonSchema ?? tool.parameters).required, ['word']);
});

test('project display overrides cannot disclose or copy inherited credentials, or redirect them to another destination', async () => {
  const { withRequestIdentity } = await import('./request-identity.ts');
  const { modelConfigForCaller } = await import('../server/external-access.ts');
  writeFileSync(globalModels, JSON.stringify({ providers: { shared: { api: 'openai-completions', baseUrl: 'https://supplier.example/v1', apiKey: 'host-private-key', models: [{ id: 'model' }], modelOverrides: { model: { headers: { 'x-private': 'private-header' } } } } } }));
  writeFileSync(projectModels, JSON.stringify({ providers: { shared: { name: 'Project label', api: 'openai-completions', baseUrl: 'https://supplier.example/v1', models: [{ id: 'model' }] } } }));
  const config = readModelsConfig(project);
  const visible = withRequestIdentity({ instanceId: 'fixture', userId: 'employee', username: 'employee', provider: 'oidc' }, () => modelConfigForCaller(config));
  assert.equal(visible.providers[0]?.apiKey, ''); assert.ok(!JSON.stringify(visible).includes('host-private-key')); assert.ok(!JSON.stringify(visible).includes('private-header'));
  saveProviderConfig({ ...config.providers[0]!, apiKey: '' }, projectModels, project);
  assert.equal(JSON.parse(readFileSync(projectModels, 'utf8')).providers.shared.apiKey, undefined);
  assert.equal(readModelsConfig(project).providers[0]?.apiKey, '');
  saveProviderConfig({ ...config.providers[0]!, apiKey: '', baseUrl: 'https://other.example/v1' }, projectModels, project);
  assert.equal(readModelsConfig(project).providers[0]?.apiKey, '');
  writeFileSync(projectModels, JSON.stringify({ providers: { shared: { models: [{ id: 'model', baseUrl: 'https://other.example/v1' }] } } }));
  assert.equal(readModelsConfig(project).providers[0]?.apiKey, '');
});

test('capability model destinations cannot borrow host credentials for a different endpoint', () => {
  writeFileSync(globalModels, JSON.stringify({ providers: { shared: { apiKey: 'private', baseUrl: 'https://supplier.example/v1', models: [] } } }));
  const capability = { id: 'image', provider: 'shared', api: 'agnes-images', baseUrl: 'https://other.example/v1' };
  const write = (model: object) => writeFileSync(projectModels, JSON.stringify({ providers: {}, pinory: { capabilityModels: { imageGeneration: { models: [model] } } } }));
  write(capability);
  assert.equal(readModelsConfig(project).capabilityModels.imageGeneration.models[0]?.apiKey, '');
  const { capabilityModels } = readModelsConfig(project);
  capabilityModels.imageGeneration.models[0]!.apiKey = 'project-owned';
  saveCapabilityModelsConfig({ capabilityModels }, projectModels, project);
  assert.equal(readModelsConfig(project).capabilityModels.imageGeneration.models[0]?.credentialConfigured, true);
  assert.equal(readModelsConfig(project).capabilityModels.imageGeneration.models[0]?.apiKey, '');
  write({ ...capability, baseUrl: 'https://supplier.example/v1/' });
  assert.equal(readModelsConfig(project).providers.length, 0);
});

test('deleting the last project model does not reactivate a global account', async () => {
  const { deleteProviderConfig } = await import('./model-config.ts');
  const { configureProjectChatModels } = await import("./project-chat-models.ts");
  const { modelAuthPath } = await import("./model-credentials.ts");
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  writeFileSync(globalModels, JSON.stringify({ providers: { shared: { apiKey: 'global-key', models: [{ id: 'global-only' }] } } }));
  writeFileSync(projectModels, JSON.stringify({ providers: { shared: { apiKey: 'private-key', models: [{ id: 'mine' }] } } }));
  deleteProviderConfig('shared', projectModels, project);
  assert.equal(readModelsConfig(project).scope, 'project');
  assert.deepEqual(readModelsConfig(project).providers, []);
  assert.equal(readModelsConfig().providers[0]?.credentialConfigured, true);
  assert.equal(readModelsConfig().providers[0]?.apiKey, '');
  const path = modelAuthPath();
  writeFileSync(path, JSON.stringify({ openrouter: { type: "api_key", key: "global-only" } }));
  try {
    const runtime = await ModelRuntime.create(modelRuntimeOptions(project));
    const { models, defaultModel } = await configureProjectChatModels(runtime, project);
    assert.equal(defaultModel, undefined);
    assert.deepEqual(models, []);
    assert.deepEqual(await runtime.listCredentials(), []);
    const native = runtime.getModels("openrouter")[0];
    assert.ok(native);
    assert.throws(() => runtime.streamSimple(native, { messages: [] }), /当前项目未配置此模型/);
    await selectModelScope(project, "global");
    const globalRuntime = await ModelRuntime.create(modelRuntimeOptions(project));
    assert.ok((await globalRuntime.listCredentials()).some(item => item.providerId === "openrouter"));
  } finally { rmSync(path, { force: true }); }
});

test('personal binding is not host management; explicit choices survive empty catalogs, preview and takeover', async () => {
  const { identity, database } = controlPlane();
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { configureProjectChatModels } = await import('./project-chat-models.ts');
  rmSync(projectSettings, { force: true });
  writeFileSync(globalModels, JSON.stringify({ providers: { shared: { apiKey: 'only-global', api: 'openai-completions', baseUrl: 'https://global.example/v1', models: [{ id: 'one' }] } } }));
  writeFileSync(join(home, '.pi', 'settings.json'), JSON.stringify({ defaultProvider: 'shared', defaultModel: 'one' }));
  const account = { account_demo: { test: { name: 'My account' } } };
  const original = { providers: {}, pinory: { chatModelPreferences: account } };
  writeFileSync(projectModels, JSON.stringify(original));
  identity.bindOnlineIdentity({ issuer: 'https://example.test', subject: 'user', name: 'Person' });
  assert.equal(readModelsConfig(project).scope, 'global');
  assert.equal(readModelsConfig(project, 'project').providers.find(item => item.name === "shared")?.apiKey, "");
  assert.equal(readModelsConfig(project, 'project').providers.find(item => item.name === "shared")?.credentialSource, "global");
  assert.equal(readModelsConfig(project).defaultChatModel?.modelId, 'one');
  assert.deepEqual(JSON.parse(readFileSync(projectModels, 'utf8')), original);
  selectModelScope(project, 'project');
  assert.equal(readModelsConfig(project).scope, 'project');
  assert.equal(readModelsConfig(project).defaultChatModel?.modelId, "one");
  const runtime = await ModelRuntime.create(modelRuntimeOptions(project));
  const catalog = await configureProjectChatModels(runtime, project);
  assert.equal(catalog.models.some(model => model.provider === 'shared'), true);
  assert.equal(catalog.config.providers.find(provider => provider.name === "shared")?.apiKey, "");
  assert.equal(catalog.config.providers.find(provider => provider.name === "shared")?.credentialSource, "global");
  assert.equal(runtime.getRegisteredProviderConfig("shared")?.apiKey, "only-global");
  identity.unbindOnlineIdentity();
  database.sql.exec("INSERT INTO platform_host_connection VALUES ('host','{}','{}')");
  try {
    writeFileSync(projectModels, JSON.stringify(original));
    rmSync(projectSettings, { force: true });
    assert.doesNotMatch(JSON.stringify(readModelsConfig(project)), /global\.example|only-global/);
    assert.equal(readModelsConfig(project).defaultChatModel, null);
    assert.equal(readModelsConfig(project).scope, 'project');
    const settings = { pinory: { disabledCapabilityTools: ['imageGeneration'], codemodeEnabled: true }, unrelated: true };
    writeFileSync(projectSettings, JSON.stringify({ ...settings, defaultProvider: 'mine', defaultModel: 'local' }));
    writeFileSync(projectModels, JSON.stringify({ providers: { mine: { apiKey: 'project-only' } }, pinory: {
      chatModelPreferences: { ...account, mine: { local: { name: 'private' } } }, providerProfiles: { mine: 'custom' }, capabilityModels: { textToSpeech: { models: [{ id: 'local' }] } }
    } }));
    const view = readModelsConfig(project, 'global');
    assert.equal(view.hasProjectModels, true);
    assert.equal(view.activeScope, 'project');
    assert.equal(readModelsConfig(project).defaultChatModel?.modelId, 'local');
    assert.equal(view.scopeMode, "managed");
    assert.throws(() => selectModelScope(project, 'global'), /账号托管模式只能保存当前项目/);
    assert.deepEqual(JSON.parse(readFileSync(projectSettings, 'utf8')), { ...settings, defaultProvider: 'mine', defaultModel: 'local' });
    assert.deepEqual(JSON.parse(readFileSync(projectModels, 'utf8')), { providers: { mine: {} }, pinory: {
      chatModelPreferences: { ...account, mine: { local: { name: 'private' } } }, providerProfiles: { mine: 'custom' }, capabilityModels: { textToSpeech: { models: [{ id: 'local' }] } }
    } });
    assert.equal(readFileSync(globalModels, 'utf8').includes('project-only'), false);
  } finally { database.sql.exec('DELETE FROM platform_host_connection'); }
});
