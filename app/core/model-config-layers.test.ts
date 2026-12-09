import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "pinory-model-layers-"));
const project = mkdtempSync(join(tmpdir(), "pinory-model-project-"));
process.env.PINORY_HOME = home;
const { readModelsConfig, saveProviderConfig } = await import("./model-config.ts");
const { resourcesDir } = await import("./paths.ts");
const globalModels = join(home, ".pi", "models.json");
const projectModels = join(project, ".pi", "models.json");
mkdirSync(dirname(globalModels), { recursive: true });
mkdirSync(dirname(projectModels), { recursive: true });

after(() => {
  assert.equal(dirname(home), resolve(tmpdir()));
  assert.equal(dirname(project), resolve(tmpdir()));
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("project model configuration overlays global providers while global view excludes project values", () => {
  writeFileSync(globalModels, JSON.stringify({ providers: {
    shared: { name: "Global name", api: "openai-completions", baseUrl: "https://models.example/v1", apiKey: "global-key", models: [{ id: "global-model" }] },
    globalOnly: { api: "openai-completions", baseUrl: "https://models.example/v1", models: [{ id: "global-model" }] }
  } }));
  writeFileSync(projectModels, JSON.stringify({ providers: {
    shared: { name: "Project name" },
    projectOnly: { api: "openai-completions", baseUrl: "https://project.example/v1", models: [{ id: "project-model" }] }
  } }));
  const effective = readModelsConfig(project);
  assert.deepEqual(effective.providers.map(item => item.name), ["globalOnly", "projectOnly", "shared"]);
  assert.equal(effective.providers.find(item => item.name === "shared")?.displayName, "Project name");
  assert.equal(effective.providers.find(item => item.name === "shared")?.source, "project");
  assert.equal(effective.providers.find(item => item.name === "globalOnly")?.source, "global");
  const globalView = readModelsConfig(project, "global");
  assert.deepEqual(globalView.providers.map(item => item.name), ["globalOnly", "shared"]);
  assert.equal(globalView.path, globalModels);
  assert.equal(effective.path, projectModels);
  assert.equal(effective.systemPath, join(resolve(import.meta.dirname, "../../resources"), "models.json"));
});

test("model config writes cannot target Pinory system resources", () => {
  const target = join(resourcesDir, `.pinory-readonly-model-test-${randomUUID()}.json`);
  try {
    assert.throws(() => saveProviderConfig({ name: "fixture", baseUrl: "https://models.example/v1",
      api: "openai-completions", apiKey: "", models: [] }, target), /System model configuration is read-only/);
    assert.equal(existsSync(target), false);
  } finally { rmSync(target, { force: true }); }
});

test('saving strict tool settings changes only the selected model and preserves inheritance across layers', () => {
  for (const api of ['google-generative-ai', 'openai-completions', 'openai-responses', 'anthropic-messages']) {
    const key = api === 'anthropic-messages' ? 'supportsStrictTools' : 'supportsStrictMode';
    const provider = { api, baseUrl: 'https://models.example/v1', compat: { [key]: true }, models: [{ id: 'first' }, { id: 'second' }] };
    writeFileSync(globalModels, JSON.stringify({ providers: { fixture: provider } }));
    writeFileSync(projectModels, JSON.stringify({ providers: {} }));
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
      assert.equal(stored.compat?.[key], directory ? undefined : true);
      assert.equal(stored.models[0].compat[key], false);
      assert.equal(stored.models[1].compat?.[key], undefined);
    }
    const global = JSON.parse(readFileSync(globalModels, 'utf8'));
    global.providers.fixture.compat[key] = false;
    writeFileSync(globalModels, JSON.stringify(global));
    assert.deepEqual(readModelsConfig(project).providers.find(item => item.name === 'fixture')!.models.map(model => model.strictTools), [false, false]);
  }
});

test('the editor and chat runtime honor the same strict override without copying unrelated inherited fields', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const { installConfiguredChatAdapters } = await import('./chat-provider-adapters.ts');
  const { Type } = await import('@earendil-works/pi-ai/compat');
  const key = 'supportsStrictMode';
  writeFileSync(globalModels, JSON.stringify({ providers: { fixture: { api: 'google-generative-ai',
    baseUrl: 'https://models.example/v1', apiKey: 'fixture', models: [{ id: 'gemini-4-fixture' }],
    modelOverrides: { 'gemini-4-fixture': { compat: { [key]: true }, maxTokens: 3000 } } } } }));
  writeFileSync(projectModels, JSON.stringify({ providers: {} }));
  const provider = readModelsConfig(project).providers.find(item => item.name === 'fixture')!;
  assert.equal(provider.models[0]!.strictTools, true);
  provider.models[0]!.strictTools = false;
  saveProviderConfig(provider, projectModels, project);
  const saved = JSON.parse(readFileSync(projectModels, 'utf8')).providers.fixture;
  assert.deepEqual(saved.modelOverrides, { 'gemini-4-fixture': { compat: { [key]: false } } });
  assert.equal(readModelsConfig().providers.find(item => item.name === 'fixture')!.models[0]!.strictTools, true);
  const runtime = await ModelRuntime.create({ modelsPath: globalModels, authPath: join(home, '.pi', 'auth.json'), allowModelNetwork: false });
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
  writeFileSync(projectModels, JSON.stringify({ providers: { shared: { name: 'Project label' } } }));
  const config = readModelsConfig(project);
  const visible = withRequestIdentity({ instanceId: 'fixture', userId: 'employee', username: 'employee', provider: 'oidc' }, () => modelConfigForCaller(config));
  assert.equal(visible.providers[0]?.apiKey, ''); assert.ok(!JSON.stringify(visible).includes('host-private-key')); assert.ok(!JSON.stringify(visible).includes('private-header'));
  saveProviderConfig({ ...config.providers[0]!, apiKey: '' }, projectModels, project);
  assert.equal(JSON.parse(readFileSync(projectModels, 'utf8')).providers.shared.apiKey, undefined);
  assert.equal(readModelsConfig(project).providers[0]?.apiKey, 'host-private-key');
  assert.throws(() => saveProviderConfig({ ...config.providers[0]!, apiKey: '', baseUrl: 'https://other.example/v1' }, projectModels, project), /继承的密钥/);
  writeFileSync(projectModels, JSON.stringify({ providers: { shared: { models: [{ id: 'model', baseUrl: 'https://other.example/v1' }] } } }));
  assert.throws(() => readModelsConfig(project), /继承的凭据/);
});

test('capability model destinations cannot borrow host credentials for a different endpoint', () => {
  writeFileSync(globalModels, JSON.stringify({ providers: { shared: { apiKey: 'private', baseUrl: 'https://supplier.example/v1', models: [] } } }));
  const capability = { id: 'image', provider: 'shared', api: 'agnes-images', baseUrl: 'https://other.example/v1' };
  const write = (model: object) => writeFileSync(projectModels, JSON.stringify({ providers: {}, pinory: { capabilityModels: { imageGeneration: { models: [model] } } } }));
  write(capability);
  assert.throws(() => readModelsConfig(project), /媒体模型地址已改变/);
  write({ ...capability, apiKey: 'project-owned' });
  assert.equal(readModelsConfig(project).capabilityModels.imageGeneration.models[0]?.apiKey, 'project-owned');
  write({ ...capability, baseUrl: 'https://supplier.example/v1/' });
  assert.equal(readModelsConfig(project).providers[0]?.apiKey, 'private');
});
