import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { after, test } from 'node:test';
import { parseChatModelMetadata, resolveCapability, metadataThinkingMap } from '../shared/chat-model-capabilities.ts';
import { migrateRuntimeLayout } from './runtime-layout.ts';

const home = mkdtempSync(join(tmpdir(), 'pi-catalog-'));
process.env.PIAGENTUI_HOME = home;
process.env.PINORY_HOME = home;
process.env.PINORY_CACHE_DIR = join(home, '.pi', 'cache');
const { fetchChatModelCatalog } = await import('./provider-model-catalog.ts');
const { readCachedModelCatalog, cacheModelCatalog } = await import('./model-catalog-cache.ts');
const { readModelsConfig, saveProviderConfig, saveDefaultChatModel, deleteProviderConfig } = await import('./model-config.ts');
after(() => { assert.equal(dirname(home), resolve(tmpdir())); rmSync(home, { recursive: true, force: true }); });

test('catalog capabilities distinguish unknown, explicit negatives and mandatory reasoning', () => {
  assert.equal(parseChatModelMetadata({ id: 'unknown' }).reasoning, null);
  assert.equal(parseChatModelMetadata({ supported_parameters: [] }).reasoning, false);
  const metadata = parseChatModelMetadata({ supported_parameters: ['reasoning'], reasoning: { mandatory: true, supported_efforts: ['low', 'high'] },
    architecture: { input_modalities: ['text', 'image'] }, context_length: 64000, top_provider: { max_completion_tokens: 4000 } });
  assert.equal(metadata.vision, true);
  assert.equal(metadataThinkingMap(metadata)?.off, null);
  assert.equal(metadataThinkingMap(metadata)?.medium, null);
  assert.equal(resolveCapability('auto', null), null);
  assert.equal(resolveCapability('supported', false), true);
  assert.equal(resolveCapability('unsupported', true), false);
});

test('catalog metadata survives cache migration without network reads and remains isolated by account and URL', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ data: [{ id: 'catalog-model', supported_parameters: ['reasoning'], reasoning: { supported_efforts: ['none', 'low', 'high'] },
      architecture: { input_modalities: ['text', 'image'] }, context_length: 96000, top_provider: { max_completion_tokens: 8000 } }] });
  };
  try {
    const catalog = await fetchChatModelCatalog('https://catalog.example/v1', 'key-a', 'openai-completions');
    assert.equal(catalog.catalogSource, 'live');
    assert.equal(catalog.chatModelMetadata!['catalog-model']!.vision, true);
    const legacyFile = join(home, '.pi', 'model-catalog-cache.json');
    const currentFile = join(home, '.pi', 'cache', 'model-catalog-cache.json');
    renameSync(currentFile, legacyFile);
    migrateRuntimeLayout({ appHomeDir: home, runtimeHomeDir: join(home, 'runtime-home'),
      hostStateDir: join(home, '.pi', 'pinory'), cacheDir: join(home, '.pi', 'cache') });
    assert.equal(existsSync(legacyFile), false);
    assert.equal(readCachedModelCatalog('https://catalog.example/v1', 'key-a', 'openai-completions')?.chatModelMetadata!['catalog-model']!.vision, true);
    assert.equal(readCachedModelCatalog('https://catalog.example/v1', 'key-b', 'openai-completions'), undefined);
    assert.equal(readCachedModelCatalog('https://different.example/v1', 'key-a', 'openai-completions'), undefined);
    const provider = saveProviderConfig({ name: 'catalog', baseUrl: 'https://catalog.example/v1', apiKey: 'key-a', api: 'openai-completions',
      models: [{ id: 'catalog-model', name: '', api: '', baseUrl: '', reasoning: false, reasoningMode: 'auto', visionMode: 'auto', thinkingCompat: '', thinkingLevelMap: {},
        developerRoleMode: 'inherit', maxTokensField: '', sessionAffinityFormat: '', strictTools: false, input: ['text'], contextWindow: null, maxTokens: null,
        cost: { input: null, output: null, cacheRead: null, cacheWrite: null } }] }).providers[0]!;
    assert.equal(provider.models[0]!.reasoning, true);
    assert.deepEqual(provider.models[0]!.input, ['text', 'image']);
    assert.equal(provider.models[0]!.catalog?.contextWindow, 96000);
    assert.equal(readModelsConfig().providers[0]!.models[0]!.reasoningMode, 'auto');
    assert.equal(calls, 1);
    const explicit = saveProviderConfig({ ...provider, models: provider.models.map(model => ({ ...model, reasoningMode: 'unsupported', visionMode: 'supported' })) });
    assert.equal(explicit.providers[0]!.models[0]!.reasoning, false);
    assert.deepEqual(explicit.providers[0]!.models[0]!.input, ['text', 'image']);
    globalThis.fetch = async () => { throw new Error('offline fixture'); };
    const fallback = await fetchChatModelCatalog('https://catalog.example/v1', 'key-a', 'openai-completions');
    assert.equal(fallback.catalogSource, 'cache');
    assert.match(fallback.warning!, /offline fixture/);
  } finally { globalThis.fetch = originalFetch; }
});

test('an empty server catalog is a successful response and never replaced by old cached entries', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: [] });
  try {
    const result = await fetchChatModelCatalog('https://catalog.example/v1', 'key-a', 'openai-completions');
    assert.deepEqual(result.models, []);
    assert.equal(result.catalogSource, 'live');
  } finally { globalThis.fetch = originalFetch; }
});

test('missing legacy capability fields retain automatic modes', () => {
  const modelsPath = join(home, '.pi', 'models.json');
  const original = readFileSync(modelsPath, 'utf8');
  try {
    writeFileSync(modelsPath, JSON.stringify({ providers: { legacy: { baseUrl: 'https://legacy.example/v1', apiKey: 'legacy-key',
      api: 'openai-completions', models: [{ id: 'unknown' }, { id: 'explicit', reasoning: false, input: ['text'] }] } } }));
    const models = readModelsConfig().providers[0]!.models;
    assert.equal(models[0]!.reasoningMode, 'auto');
    assert.equal(models[0]!.visionMode, 'auto');
    assert.equal(models[1]!.reasoningMode, 'unsupported');
    assert.equal(models[1]!.visionMode, 'unsupported');
  } finally { writeFileSync(modelsPath, original); }
});

test('invalid cache documents and entries fall back safely and can be replaced', () => {
  const path = join(home, '.pi', 'cache', 'model-catalog-cache.json');
  const original = readFileSync(path, 'utf8');
  try {
    for (const value of [null, [], 'corrupt', { broken: null }, { broken: { models: [123], fetchedAt: new Date().toISOString() } }]) {
      writeFileSync(path, JSON.stringify(value));
      assert.equal(readCachedModelCatalog('https://catalog.example/v1', 'key-a', 'openai-completions'), undefined);
      cacheModelCatalog('https://recovered.example/v1', 'key', 'openai-completions', { models: ['valid'], catalogSource: 'live', fetchedAt: new Date().toISOString() });
      assert.deepEqual(readCachedModelCatalog('https://recovered.example/v1', 'key', 'openai-completions')?.models, ['valid']);
    }
  } finally { writeFileSync(path, original); }
});

test('default chat selection preserves other settings and follows a supplier rename', () => {
  const settingsPath = join(home, '.pi', 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ custom: { preserved: true }, theme: 'dark' }));
  saveDefaultChatModel('catalog', 'catalog-model');
  assert.deepEqual(readModelsConfig().defaultChatModel, { provider: 'catalog', modelId: 'catalog-model' });
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).custom.preserved, true);
  const before = readFileSync(settingsPath, 'utf8');
  assert.throws(() => saveDefaultChatModel('catalog', 'missing'), /已保存的模型/);
  assert.equal(readFileSync(settingsPath, 'utf8'), before);
  const provider = readModelsConfig().providers[0]!;
  saveProviderConfig({ ...provider, name: 'renamed', originalName: provider.name });
  assert.deepEqual(readModelsConfig().defaultChatModel, { provider: 'renamed', modelId: 'catalog-model' });
  saveDefaultChatModel('', '');
  assert.equal(readModelsConfig().defaultChatModel, null);
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).theme, 'dark');
});

test('removing the selected model or supplier clears the global chat default', () => {
  const provider = readModelsConfig().providers[0]!;
  saveDefaultChatModel(provider.name, provider.models[0]!.id);
  saveProviderConfig({ ...provider, models: [] });
  assert.equal(readModelsConfig().defaultChatModel, null);
  saveProviderConfig(provider);
  saveDefaultChatModel(provider.name, provider.models[0]!.id);
  deleteProviderConfig(provider.name);
  assert.equal(readModelsConfig().defaultChatModel, null);
});
