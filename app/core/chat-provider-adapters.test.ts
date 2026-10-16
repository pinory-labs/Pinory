import assert from 'node:assert/strict';
import type { OpenAICompletionsCompat } from '@earendil-works/pi-ai';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { after, test } from 'node:test';
import { chatProtocolDefaults, automaticChatHeaders, clampChatThinkingLevel } from '../shared/chat-protocol-defaults.ts';

const home = mkdtempSync(join(tmpdir(), 'pi-chat-adapters-'));
process.env.PINORY_HOME = home;
const { installConfiguredChatAdapters, refreshConfiguredChatAdapters } = await import('./chat-provider-adapters.ts');
const { readModelsConfig, saveProviderConfig } = await import('./model-config.ts');
const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
const { createProvider, fauxProvider } = await import('@earendil-works/pi-ai');
const modelsFile = join(home, '.pi', 'models.json');
mkdirSync(dirname(modelsFile), { recursive: true });
after(() => { assert.equal(dirname(home), resolve(tmpdir())); rmSync(home, { recursive: true, force: true }); });

test('automatic reasoning distinguishes toggles, effort vocabularies and manual overrides', () => {
  const defaults = (profile: string, id: string) => chatProtocolDefaults({ profile, api: 'openai-completions', baseUrl: 'http://localhost/proxy' }, { id, reasoning: true });
  assert.equal(defaults('dashscope', 'qwen3-plus').compat.thinkingFormat, 'qwen');
  assert.equal(defaults('dashscope', 'qwen3-plus').thinkingLevelMap.high, null);
  assert.equal(defaults('dashscope', 'qwen3-plus').thinkingLevelMap.medium, 'medium');
  assert.equal(defaults('dashscope', 'other-model').compat.thinkingFormat, undefined);
  assert.equal(defaults('deepseek', 'deepseek-v4-pro').thinkingLevelMap.max, 'max');
  assert.equal(defaults('deepseek', 'deepseek-reasoner').thinkingLevelMap.off, null);
  assert.equal(defaults('zhipu', 'glm-5.2').thinkingLevelMap.low, null);
  assert.equal(defaults('zhipu', 'glm-5.3').thinkingLevelMap.low, 'low');
  const openai = chatProtocolDefaults({ profile: 'openai', api: 'openai-responses', baseUrl: 'http://localhost/proxy' }, { id: 'gpt-6-sol', reasoning: true, thinkingLevelMap: { max: null, low: 'custom-low' } });
  assert.equal(openai.thinkingLevelMap.max, null);
  assert.equal(openai.thinkingLevelMap.low, 'custom-low');
  assert.equal(openai.thinkingLevelMap.off, 'none');
  const manualFormat = chatProtocolDefaults({ profile: 'dashscope', api: 'openai-completions', baseUrl: 'http://localhost/proxy' }, { id: 'qwen3-plus', reasoning: true, thinkingCompat: 'openai' });
  assert.equal(manualFormat.compat.supportsReasoningEffort, true);
  assert.equal(manualFormat.thinkingLevelMap.high, 'high');
  assert.equal(clampChatThinkingLevel({ off: 'off', minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: 'max' }, 'xhigh'), 'high');
});

test('authentication follows transport and provider without extra toggles', () => {
  assert.deepEqual(automaticChatHeaders({ profile: 'minimax', api: 'anthropic-messages', baseUrl: 'http://localhost/proxy' }, 'fixture-key'), { Authorization: 'Bearer fixture-key', 'x-api-key': null });
  assert.deepEqual(automaticChatHeaders({ profile: 'minimax', api: 'openai-completions', baseUrl: 'http://localhost/proxy' }, 'fixture-key'), {});
  assert.deepEqual(automaticChatHeaders({ api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com' }, 'fixture-key'), {});
});

test('runtime adapters produce native reasoning and auth requests without writing the file', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: {
    qwenAccount: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'fixture-key', api: 'openai-completions', compat: { supportsStrictMode: false }, models: [{ id: 'qwen3-plus', reasoning: true, input: ['text'] }, { id: 'gpt-6-sol', api: 'openai-responses', baseUrl: 'https://response-proxy.example/v1', reasoning: true, input: ['text'] }] },
    minimaxAccount: { baseUrl: 'https://api.minimaxi.com/anthropic', apiKey: 'fixture-key', api: 'anthropic-messages', models: [{ id: 'MiniMax-M2', input: ['text'] }] },
    custom: { baseUrl: 'https://proxy.example/v1', apiKey: 'fixture-key', api: 'openai-completions', compat: { supportsDeveloperRole: false }, models: [{ id: 'manual', reasoning: true, thinkingLevelMap: { high: 'highest', max: null }, compat: { maxTokensField: 'max_completion_tokens', supportsDeveloperRole: true, thinkingFormat: 'string-thinking' } }] }
  }, pinory: { providerProfiles: { qwenAccount: 'dashscope', minimaxAccount: 'minimax', custom: 'custom' } } }));
  readModelsConfig();
  const before = readFileSync(modelsFile, 'utf8');
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  assert.equal(runtime.getError(), undefined);
  const qwen = runtime.getModel('qwenAccount', 'qwen3-plus')!;
  assert.equal((qwen.compat as OpenAICompletionsCompat)?.thinkingFormat, 'qwen');
  const manual = runtime.getModel('custom', 'manual')!;
  assert.equal((manual.compat as OpenAICompletionsCompat)?.supportsDeveloperRole, true);
  assert.equal((manual.compat as OpenAICompletionsCompat)?.thinkingFormat, 'string-thinking');
  assert.equal(manual.thinkingLevelMap?.high, 'highest');
  const requests: { request: Request; body: Record<string, unknown> }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push({ request, body: await request.json() });
    return Response.json({ error: { message: 'fixture rejection' } }, { status: 400 });
  };
  try {
    const context = { systemPrompt: 'system fixture', messages: [{ role: 'user' as const, content: 'hello', timestamp: Date.now() }] };
    await runtime.completeSimple(qwen, context, { reasoning: 'medium', maxTokens: 32 });
    await runtime.completeSimple(runtime.getModel('minimaxAccount', 'MiniMax-M2')!, context, { maxTokens: 32 });
    await runtime.completeSimple(runtime.getModel('qwenAccount', 'gpt-6-sol')!, context, { maxTokens: 32 });
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(requests.length, 3);
  assert.equal(requests[0]!.body.enable_thinking, true);
  assert.equal(requests[0]!.body.reasoning_effort, undefined);
  assert.equal(requests[0]!.body.max_tokens, 32);
  assert.equal((requests[0]!.body.messages as { role: string }[])[0]!.role, 'system');
  assert.equal(requests[1]!.request.headers.get('authorization'), 'Bearer fixture-key');
  assert.equal(requests[1]!.request.headers.get('x-api-key'), null);
  assert.equal(requests[2]!.request.url, 'https://response-proxy.example/v1/responses');
  assert.equal((requests[2]!.body.reasoning as Record<string, unknown>).effort, 'none');
  assert.equal(readFileSync(modelsFile, 'utf8'), before);
});

test('supplier role overrides survive older clients and can explicitly return to automatic', () => {
  const existing = readModelsConfig().providers.find(item => item.name === 'custom')!;
  assert.equal(existing.developerRoleMode, 'unsupported');
  const input = { ...existing, models: existing.models };
  delete input.developerRoleMode;
  delete (input as Partial<typeof input>).supportsDeveloperRole;
  assert.equal(saveProviderConfig(input).providers.find(item => item.name === 'custom')!.developerRoleMode, 'unsupported');
  assert.equal(saveProviderConfig({ ...input, developerRoleMode: 'inherit' }).providers.find(item => item.name === 'custom')!.developerRoleMode, 'inherit');
});

test('per-model API overrides apply authentication to both simple and direct streams', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: { connection: {
    api: 'openai-completions', baseUrl: 'https://proxy.example/v1', apiKey: 'fixture-key',
    models: [{ id: 'MiniMax-M2', api: 'anthropic-messages', baseUrl: 'https://api.minimaxi.com/anthropic', input: ['text'] }]
  } }, pinory: { providerProfiles: { connection: 'minimax' } } }));
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  await installConfiguredChatAdapters(runtime);
  const model = runtime.getModel('connection', 'MiniMax-M2')!;
  const requests: Request[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return Response.json({ error: { message: 'fixture rejection' } }, { status: 400 });
  };
  try {
    const context = { messages: [{ role: 'user' as const, content: 'hello', timestamp: Date.now() }] };
    await runtime.completeSimple(model, context, { maxTokens: 8 });
    await runtime.complete(model, context, { maxTokens: 8 });
    await runtime.completeSimple(model, context, { maxTokens: 8, headers: { authorization: 'Bearer manual', 'x-api-key': 'manual-key' } });
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(requests.length, 3);
  for (const request of requests.slice(0, 2)) {
    assert.equal(request.url, 'https://api.minimaxi.com/anthropic/v1/messages?beta=true');
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-key');
    assert.equal(request.headers.get('x-api-key'), null);
  }
  assert.equal(requests[2]!.headers.get('authorization'), 'Bearer manual');
  assert.equal(requests[2]!.headers.get('x-api-key'), 'manual-key');
});

test('explicit stored model overrides retain runtime capabilities, limits, price and thinking mappings', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: { fixture: { api: 'openai-completions',
    baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', models: [{ id: 'configured' }],
    modelOverrides: { configured: { reasoning: true, input: ['text', 'image'], contextWindow: 22000, maxTokens: 1000,
      cost: { input: 8, output: 9, cacheRead: 1, cacheWrite: 2 }, thinkingLevelMap: { high: 'custom-high', max: null },
      compat: { supportsDeveloperRole: false } } } } } }));
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  const before = runtime.getModel('fixture', 'configured')!;
  await installConfiguredChatAdapters(runtime);
  const model = runtime.getModel('fixture', 'configured')!;
  assert.equal(model.reasoning, before.reasoning);
  assert.deepEqual(model.input, before.input);
  assert.equal(model.contextWindow, before.contextWindow);
  assert.equal(model.maxTokens, before.maxTokens);
  assert.deepEqual(model.cost, before.cost);
  assert.equal(model.thinkingLevelMap?.high, 'custom-high');
  assert.equal((model.compat as OpenAICompletionsCompat)?.supportsDeveloperRole, false);
});

test('a later plugin registration remains authoritative when settings adapters refresh', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: { fixture: { api: 'openai-completions',
    baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', models: [{ id: 'configured', input: ['text'] }] } } }));
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  runtime.registerProvider('fixture', { api: 'openai-completions', models: [{ ...runtime.getModel('fixture', 'configured')!, id: 'plugin-model' }] });
  const registration = runtime.getRegisteredProviderConfig('fixture');
  await refreshConfiguredChatAdapters(runtime);
  assert.equal(runtime.getRegisteredProviderConfig('fixture'), registration);
  assert.equal(runtime.getModel('fixture', 'plugin-model')?.id, 'plugin-model');
  await installConfiguredChatAdapters(runtime);
  assert.equal(runtime.getRegisteredProviderConfig('fixture'), registration);
});

test('refreshing metadata does not resurrect removed models from previous adapter registrations', async () => {
  const source = (id: string) => JSON.stringify({ providers: { fixture: { api: 'openai-completions', baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', models: [{ id, input: ['text'] }] } } });
  writeFileSync(modelsFile, source('old'));
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  writeFileSync(modelsFile, source('new'));
  await refreshConfiguredChatAdapters(runtime);
  assert.equal(runtime.getModel('fixture', 'old'), undefined);
  assert.equal(runtime.getModel('fixture', 'new')?.id, 'new');
});

test('automatic custom proxy models retain Pi reasoning levels in actual requests', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: { proxy: {
    api: 'openai-completions', baseUrl: 'https://automatic-proxy.example/v1', apiKey: 'fixture-key',
    models: [{ id: 'gpt-6.1-sol' }, { id: 'openai/gpt-6.1-sol', api: 'openai-responses' }, { id: 'grok-4.7' }]
  } }, pinory: { providerProfiles: { proxy: 'custom' } } }));
  const before = readFileSync(modelsFile, 'utf8');
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  assert.equal(runtime.getError(), undefined);
  const gpt = runtime.getModel('proxy', 'gpt-6.1-sol')!;
  const prefixed = runtime.getModel('proxy', 'openai/gpt-6.1-sol')!;
  const grok = runtime.getModel('proxy', 'grok-4.7')!;
  assert.equal(gpt.reasoning, true);
  assert.deepEqual(gpt.thinkingLevelMap, { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
  assert.equal(prefixed.reasoning, true);
  assert.equal(prefixed.thinkingLevelMap?.max, 'max');
  assert.equal(grok.reasoning, true);
  assert.equal(grok.thinkingLevelMap?.max, null);
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, body: await request.json() });
    return Response.json({ error: { message: 'fixture rejection' } }, { status: 400 });
  };
  try {
    const context = { messages: [{ role: 'user' as const, content: 'hello', timestamp: Date.now() }] };
    await runtime.completeSimple(gpt, context, { reasoning: 'high', maxTokens: 32 });
    await runtime.completeSimple(prefixed, context, { reasoning: 'max', maxTokens: 32 });
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(requests.length, 2);
  assert.equal(requests[0]!.body.reasoning_effort, 'high');
  assert.equal(requests[1]!.url, 'https://automatic-proxy.example/v1/responses');
  assert.equal((requests[1]!.body.reasoning as Record<string, unknown>).effort, 'max');
  assert.equal(readFileSync(modelsFile, 'utf8'), before);
});

test('prompt cache settings persist and obey overrides across custom OpenAI routes', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: {
    proxy: {
      api: 'openai-completions', baseUrl: 'https://cache-proxy.example/v1', apiKey: 'fixture-key',
      models: [
        { id: 'cache-short', compat: { supportsPromptCacheKey: true } },
        { id: 'cache-long', compat: { supportsPromptCacheKey: true, promptCacheRetention: 'long' } },
        { id: 'cache-prefix', compat: { supportsPromptCacheKey: true, promptCacheKeyScope: 'prefix' } },
        { id: 'cache-disabled' }
      ]
    },
    responseProxy: {
      api: 'openai-responses', baseUrl: 'https://responses-cache-proxy.example/v1', apiKey: 'fixture-key',
      models: [{ id: 'cache-response-long', compat: { supportsPromptCacheKey: true, promptCacheRetention: 'long' } }]
    }
  }, pinory: { providerProfiles: { proxy: 'custom', responseProxy: 'custom' } } }));
  const provider = readModelsConfig().providers.find(item => item.name === 'proxy')!;
  saveProviderConfig({ ...provider, models: provider.models });
  const persisted = readModelsConfig().providers.find(item => item.name === 'proxy')!;
  assert.equal(persisted.models.find(model => model.id === 'cache-short')?.promptCacheKey, true);
  assert.equal(persisted.models.find(model => model.id === 'cache-short')?.promptCacheKeyScope, 'session', 'supported models default to session-scoped keys');
  assert.equal(persisted.models.find(model => model.id === 'cache-long')?.promptCacheRetention, 'long');
  assert.equal(persisted.models.find(model => model.id === 'cache-prefix')?.promptCacheKeyScope, 'prefix');
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  const short = runtime.getModel('proxy', 'cache-short')!;
  const long = runtime.getModel('proxy', 'cache-long')!;
  const prefix = runtime.getModel('proxy', 'cache-prefix')!;
  const disabled = runtime.getModel('proxy', 'cache-disabled')!;
  const responseLong = runtime.getModel('responseProxy', 'cache-response-long')!;
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, body: await request.json() as Record<string, unknown> });
    return Response.json({ error: { message: 'fixture rejection' } }, { status: 400 });
  };
  try {
    const context = { messages: [{ role: 'user' as const, content: 'hello', timestamp: Date.now() }] };
    await runtime.completeSimple(short, context, { sessionId: 'stable-cache-session', maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(long, context, { sessionId: 'stable-cache-session', maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(long, context, { sessionId: 'disabled-cache-session', cacheRetention: 'none', maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(long, context, { sessionId: 'request-override-session', cacheRetention: 'short', maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(long, context, { sessionId: 'provider-session', samplingParams: { prompt_cache_key: 'request-key' }, maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(short, context, { sessionId: 'x'.repeat(80), maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(disabled, context, { sessionId: 'disabled-by-default-session', maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(responseLong, context, { sessionId: 'response-cache-session', maxTokens: 8 }).catch(() => undefined);
    const prefixContext = {
      systemPrompt: 'Stable system prompt',
      tools: [
        { name: 'lookup', description: 'Look up a value', parameters: { type: 'object', properties: { value: { type: 'string' } } } },
        { name: 'search', description: 'Search values', parameters: { properties: {}, type: 'object' } }
      ],
      messages: [{ role: 'user' as const, content: 'first request', timestamp: Date.now() }]
    };
    await runtime.completeSimple(prefix, prefixContext, { sessionId: 'prefix-session-a', maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(prefix, {
      ...prefixContext,
      tools: [...prefixContext.tools].reverse().map(tool => ({ ...tool, parameters: { properties: tool.parameters.properties, type: tool.parameters.type } })),
      messages: [{ role: 'user' as const, content: 'second request', timestamp: Date.now() }]
    }, { sessionId: 'prefix-session-b', maxTokens: 8 }).catch(() => undefined);
    await runtime.completeSimple(prefix, { ...prefixContext, systemPrompt: 'Changed system prompt' }, { sessionId: 'prefix-session-c', maxTokens: 8 }).catch(() => undefined);
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(requests.length, 11);
  assert.equal(requests[0]!.body.prompt_cache_key, 'stable-cache-session');
  assert.equal(requests[0]!.body.prompt_cache_retention, undefined);
  assert.equal(requests[1]!.body.prompt_cache_key, 'stable-cache-session');
  assert.equal(requests[1]!.body.prompt_cache_retention, '24h');
  assert.equal(requests[2]!.body.prompt_cache_key, undefined, 'none disables the configured cache key');
  assert.equal(requests[2]!.body.prompt_cache_retention, undefined);
  assert.equal(requests[3]!.body.prompt_cache_key, 'request-override-session');
  assert.equal(requests[3]!.body.prompt_cache_retention, undefined, 'request retention overrides the model default');
  assert.equal(requests[4]!.body.prompt_cache_key, 'request-key', 'explicit request parameters take priority');
  assert.equal(requests[5]!.body.prompt_cache_key, 'x'.repeat(64), 'provider cache keys obey the 64-character limit');
  assert.equal(requests[6]!.body.prompt_cache_key, undefined, 'cache keys remain disabled by default');
  assert.equal(requests[7]!.url, 'https://responses-cache-proxy.example/v1/responses');
  assert.equal(requests[7]!.body.prompt_cache_key, 'response-cache-session');
  assert.equal(requests[7]!.body.prompt_cache_retention, '24h');
  assert.match(String(requests[8]!.body.prompt_cache_key), /^pc_[0-9a-f]{61}$/);
  assert.equal(requests[8]!.body.prompt_cache_key, requests[9]!.body.prompt_cache_key, 'stable prefix keys ignore session and user messages');
  assert.notEqual(requests[9]!.body.prompt_cache_key, requests[10]!.body.prompt_cache_key, 'system prompt changes invalidate prefix keys');
});

test('disabled prompt caching removes a stale cross-session scope', () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: {
    fixture: { api: 'openai-completions', baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', models: [
      { id: 'cache', compat: { supportsPromptCacheKey: false, promptCacheKeyScope: 'prefix' } }
    ] }
  } }));
  const provider = readModelsConfig().providers.find(item => item.name === 'fixture')!;
  assert.equal(provider.models[0]!.promptCacheKey, false);
  assert.equal(provider.models[0]!.promptCacheKeyScope, 'session', 'disabled cache keys are normalized to the safe scope');
  saveProviderConfig({ ...provider, models: [{ ...provider.models[0]!, promptCacheKey: false, promptCacheKeyScope: 'prefix' }] });
  const saved = JSON.parse(readFileSync(modelsFile, 'utf8')) as { providers: Record<string, { models: { compat?: Record<string, unknown> }[] }> };
  assert.equal(saved.providers.fixture!.models[0]!.compat?.supportsPromptCacheKey, undefined);
  assert.equal(saved.providers.fixture!.models[0]!.compat?.promptCacheKeyScope, undefined);
});

test('chat settings save and adapter refresh preserve native image and classifier registrations', async () => {
  const others = [
    { id: 'paint', type: 'image', api: 'openrouter-images', input: ['text'], output: ['image'] },
    { id: 'judge', type: 'classifier', api: 'llama-cpp-classify', input: ['text'], contextWindow: 1024 }
  ];
  writeFileSync(modelsFile, JSON.stringify({ providers: { mixed: { api: 'openai-completions', baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', models: [{ id: 'chat' }, ...others] } } }));
  const provider = readModelsConfig().providers.find(item => item.name === 'mixed')!;
  assert.deepEqual(provider.models.map(model => model.id), ['chat']);
  saveProviderConfig({ ...provider, models: provider.models });
  const saved = JSON.parse(readFileSync(modelsFile, 'utf8')).providers.mixed.models;
  assert.deepEqual(saved.filter((model: { type?: string }) => model.type && model.type !== 'chat'), others);
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  assert.equal(runtime.getError(), undefined);
  // Pi models.json is chat-only; non-chat operations enter through native providers.
  const faux = fauxProvider({ provider: 'mixed', models: [{ id: 'chat' }] });
  runtime.registerNativeProvider(createProvider({ id: 'mixed', auth: faux.provider.auth,
    api: { stream: faux.provider.stream.bind(faux.provider), streamSimple: faux.provider.streamSimple.bind(faux.provider) },
    models: [faux.getModel(), ...others.map(model => ({ ...faux.getModel(), ...model, provider: 'mixed', baseUrl: 'https://fixture.example/v1' }))] as Parameters<typeof createProvider>[0]['models'] }));
  assert.equal(runtime.getModelsOfType('image', 'mixed')[0]?.id, 'paint', 'catalog before adapters');
  await installConfiguredChatAdapters(runtime);
  assert.equal(runtime.getModelsOfType('image', 'mixed')[0]?.id, 'paint', 'catalog after install');
  await refreshConfiguredChatAdapters(runtime);
  assert.equal(runtime.getModelsOfType('image', 'mixed')[0]?.id, 'paint');
  assert.equal(runtime.getModelsOfType('classifier', 'mixed')[0]?.id, 'judge');
});
