import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { after, test } from 'node:test';
import { parseChatModelMetadata, resolveCapability, metadataThinkingMap } from '../shared/chat-model-capabilities.ts';

const home = mkdtempSync(join(tmpdir(), 'pi-catalog-'));
process.env.PINORY_HOME = home;
process.env.PINORY_CACHE_DIR = join(home, '.pi', 'cache');
const { fetchChatModelCatalog } = await import('./provider-model-catalog.ts');
const { readCachedModelCatalog, cacheModelCatalog } = await import('./model-catalog-cache.ts');
const { readChatModelMetadata, resolveChatModelMetadata } = await import('./chat-model-metadata.ts');
const { readModelsConfig, saveProviderConfig, saveDefaultChatModel, deleteProviderConfig } = await import('./model-config.ts');
const { chatProtocolDefaults } = await import('../shared/chat-protocol-defaults.ts');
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
  assert.equal(parseChatModelMetadata({ reasoning: true }).reasoning, true);
  assert.equal(parseChatModelMetadata({ reasoning: false }).reasoning, false);
  assert.equal(parseChatModelMetadata({ reasoning: { supported_efforts: ['low', 'high'] } }).reasoning, true);
  assert.equal(parseChatModelMetadata({ reasoning: { mandatory: true } }).reasoning, true);
  assert.equal(parseChatModelMetadata({ id: 'unknown' }).mandatoryReasoning, undefined);
});

test('automatic proxy capabilities reuse Pi models and exact thinking levels without fetching', () => {
  const connection = { profile: 'custom', baseUrl: 'https://proxy.example/v1', api: 'openai-completions' };
  for (const id of ['gpt-6.1-sol', 'openai/gpt-6.1-sol']) {
    const catalog = readChatModelMetadata(connection, id, 'key');
    assert.equal(catalog?.reasoning, true);
    assert.equal(catalog?.source, 'builtin');
    const { thinkingLevelMap } = chatProtocolDefaults(connection, { id, reasoning: true, reasoningMode: 'auto', catalog });
    assert.deepEqual(thinkingLevelMap, { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
  }
  assert.equal(readChatModelMetadata(connection, 'unknown', 'key'), undefined);
  assert.equal(readChatModelMetadata(connection, 'gpt-6.1-sol-custom', 'key'), undefined);
  const grok = readChatModelMetadata(connection, 'grok-4.7', 'key');
  assert.equal(grok?.reasoning, true);
  assert.equal(grok?.thinkingLevelMap?.xhigh, 'xhigh');
  assert.equal(grok?.thinkingLevelMap?.max, null);
  const codex = readChatModelMetadata({ ...connection, profile: 'openai' }, 'openai-codex/gpt-6.1-sol', 'key');
  assert.equal(codex?.thinkingLevelMap?.minimal, 'low');
  const qwenConnection = { ...connection, profile: 'dashscope' };
  const qwen = readChatModelMetadata(qwenConnection, 'qwen/qwen3-32b', 'key');
  assert.equal(qwen?.reasoning, true);
  const qwenMap = chatProtocolDefaults(qwenConnection, { id: 'qwen/qwen3-32b', reasoning: true, catalog: qwen }).thinkingLevelMap;
  assert.equal(qwenMap.medium, 'medium');
  assert.equal(qwenMap.high, null);
});

test('server capabilities and effort lists override built-in metadata', () => {
  const connection = { baseUrl: 'https://proxy.example/v1', api: 'openai-completions' };
  const resolve = (metadata: Parameters<typeof resolveChatModelMetadata>[2]) => resolveChatModelMetadata(connection, 'gpt-6.1-sol', metadata);
  assert.equal(resolve({ reasoning: null, vision: null })?.reasoning, true);
  const optional = resolve(parseChatModelMetadata({ reasoning: { supported_efforts: ['none', 'high'] } }));
  assert.deepEqual(metadataThinkingMap(optional), { off: 'none', minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null });
  const mandatory = resolveChatModelMetadata(connection, 'gpt-6-sol', parseChatModelMetadata({ reasoning: { mandatory: true } }));
  assert.equal(metadataThinkingMap(mandatory)?.off, null);
  assert.equal(metadataThinkingMap(resolve({ mandatoryReasoning: false }))?.off, 'none');
  const disabled = resolve({ reasoning: false });
  assert.equal(disabled?.reasoning, false);
  assert.equal(disabled?.efforts, undefined);
  assert.equal(metadataThinkingMap(disabled)?.high, null);
  const manual = chatProtocolDefaults(connection, { id: 'gpt-6.1-sol', reasoning: true, reasoningMode: 'supported', catalog: disabled, thinkingLevelMap: { max: 'custom-max' } });
  assert.equal(manual.thinkingLevelMap.high, 'high');
  assert.equal(manual.thinkingLevelMap.max, 'custom-max');
  const enabled = resolveChatModelMetadata(connection, 'gpt-4.1', { reasoning: true });
  assert.equal(enabled?.reasoning, true);
  assert.equal(chatProtocolDefaults(connection, { id: 'gpt-4.1', reasoning: true, catalog: enabled }).thinkingLevelMap.high, 'high');
});

test('catalog metadata persists without additional network reads and remains isolated by account and URL', async () => {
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
    cacheModelCatalog('https://catalog.example/v1', 'key-a', 'openai-completions', {
      ...catalog, chatModelMetadata: { 'catalog-model': { ...catalog.chatModelMetadata!['catalog-model']!, contextWindow: 128000 } },
    });
    assert.equal(readModelsConfig().providers[0]!.models[0]!.catalog?.contextWindow, 128000,
      'a catalog refreshed after the first read is visible to the next request');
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

test('omitted capability choices retain automatic modes', () => {
  const modelsPath = join(home, '.pi', 'models.json');
  const original = readFileSync(modelsPath, 'utf8');
  try {
    const existing = JSON.parse(original).providers;
    writeFileSync(modelsPath, JSON.stringify({ providers: { ...existing, fixture: { baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key',
      api: 'openai-completions', models: [{ id: 'unknown' }, { id: 'explicit', reasoning: false, input: ['text'] }] } } }));
    const models = readModelsConfig().providers.find(item => item.name === "fixture")!.models;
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
  assert.equal(readModelsConfig().providers.find(item => item.name === 'renamed')?.credentialConfigured, true,
    'renaming a provider without changing its endpoint must keep its connection credentials');
  const renamed = readModelsConfig().providers.find(item => item.name === 'renamed')!;
  saveProviderConfig({ ...renamed, name: 'renamed-again', originalName: renamed.name, apiKey: '' });
  assert.deepEqual(readModelsConfig().defaultChatModel, { provider: 'renamed-again', modelId: 'catalog-model' });
  assert.equal(readModelsConfig().providers.find(item => item.name === 'renamed-again')?.credentialConfigured, true,
    'an omitted credential on the same endpoint does not revoke the existing connection');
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

test('ID-only server catalogs preserve automatic capabilities after saving and reloading', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: [{ id: 'gpt-6.1-sol' }, { id: 'openai/gpt-6.1-sol' }] });
  try {
    const baseUrl = 'https://sparse.example/v1';
    const result = await fetchChatModelCatalog(baseUrl, 'fixture-key', 'openai-completions');
    assert.equal(result.chatModelMetadata!['gpt-6.1-sol']!.reasoning, true);
    writeFileSync(join(home, '.pi', 'models.json'), JSON.stringify({ providers: { sparse: { baseUrl, apiKey: 'fixture-key', api: 'openai-completions', models: result.models.map(id => ({ id })) } }, pinory: { providerProfiles: { sparse: 'custom' } } }));
    const provider = readModelsConfig().providers[0]!;
    assert.ok(provider.models.every(model => model.reasoningMode === 'auto' && model.reasoning));
    saveProviderConfig(provider);
    const reloaded = readModelsConfig().providers[0]!;
    assert.ok(reloaded.models.every(model => model.reasoningMode === 'auto' && model.reasoning));
    assert.equal(chatProtocolDefaults(reloaded, reloaded.models[0]!).thinkingLevelMap.max, 'max');
    const disabled = saveProviderConfig({ ...reloaded, models: reloaded.models.map(model => ({ ...model, reasoningMode: 'unsupported' })) }).providers[0]!;
    assert.ok(disabled.models.every(model => !model.reasoning));
    const restored = saveProviderConfig({ ...disabled, models: disabled.models.map(model => ({ ...model, reasoningMode: 'auto' })) }).providers[0]!;
    assert.ok(restored.models.every(model => model.reasoning));
  } finally { globalThis.fetch = originalFetch; }
});

test('legacy sparse caches also recover automatic capabilities while offline', async () => {
  const baseUrl = 'https://legacy-cache.example/v1';
  cacheModelCatalog(baseUrl, 'fixture-key', 'openai-completions', {
    models: ['gpt-6.1-sol'], catalogSource: 'live', fetchedAt: new Date().toISOString(),
    chatModelMetadata: { 'gpt-6.1-sol': { reasoning: null, vision: null, mandatoryReasoning: false } }
  });
  const connection = { baseUrl, api: 'openai-completions' };
  const stored = readChatModelMetadata(connection, 'gpt-6.1-sol', 'fixture-key');
  assert.equal(stored?.reasoning, true);
  assert.equal(metadataThinkingMap(stored)?.off, null);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('offline fixture'); };
  try {
    const result = await fetchChatModelCatalog(baseUrl, 'fixture-key', connection.api);
    assert.equal(result.catalogSource, 'cache');
    assert.equal(result.chatModelMetadata!['gpt-6.1-sol']!.reasoning, true);
    assert.equal(metadataThinkingMap(result.chatModelMetadata!['gpt-6.1-sol'])?.off, null);
  } finally { globalThis.fetch = originalFetch; }
});
