import assert from 'node:assert/strict';
import type { OpenAICompletionsCompat } from '@earendil-works/pi-ai';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { after, test } from 'node:test';
import { chatProtocolDefaults, automaticChatHeaders } from '../shared/chat-protocol-defaults.ts';

const home = mkdtempSync(join(tmpdir(), 'pi-chat-adapters-'));
process.env.PINORY_HOME = home;
const { installConfiguredChatAdapters, refreshConfiguredChatAdapters } = await import('./chat-provider-adapters.ts');
const { readModelsConfig, saveProviderConfig } = await import('./model-config.ts');
const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
const { createProvider, fauxProvider } = await import('@earendil-works/pi-ai');
const { getInputBudget } = await import('./input-budget.ts');
const modelsFile = join(home, '.pi', 'models.json');
mkdirSync(dirname(modelsFile), { recursive: true });
after(async () => {
  (await import('./platform/index.ts')).closeServiceAccounts();
  (await import('./control-plane/index.ts')).closeControlPlane();
  assert.equal(dirname(home), resolve(tmpdir())); rmSync(home, { recursive: true, force: true });
});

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
});

test('authentication follows transport and provider without extra toggles', () => {
  assert.deepEqual(automaticChatHeaders({ profile: 'minimax', api: 'anthropic-messages', baseUrl: 'http://localhost/proxy' }, 'fixture-key'), { Authorization: 'Bearer fixture-key', 'x-api-key': null });
  assert.deepEqual(automaticChatHeaders({ profile: 'minimax', api: 'openai-completions', baseUrl: 'http://localhost/proxy' }, 'fixture-key'), {});
  assert.deepEqual(automaticChatHeaders({ api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com' }, 'fixture-key'), {});
});

test('runtime adapters produce native reasoning and auth requests without writing the file', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: {
    qwenAccount: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'fixture-key', api: 'openai-completions', compat: { supportsStrictMode: false }, models: [{ id: 'qwen3-plus', reasoning: true, input: ['text'] }, { id: 'gpt-6-sol', api: 'openai-responses', reasoning: true, input: ['text'] }] },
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
  assert.equal(requests[2]!.request.url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/responses');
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
    api: 'openai-completions', baseUrl: 'https://api.minimaxi.com/anthropic', apiKey: 'fixture-key',
    models: [{ id: 'MiniMax-M2', api: 'anthropic-messages', input: ['text'] }]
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
  for (const request of requests) {
    assert.equal(request.url, 'https://api.minimaxi.com/anthropic/v1/messages?beta=true');
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-key');
    assert.equal(request.headers.get('x-api-key'), null);
  }
  assert.ok(!JSON.stringify([...requests[2]!.headers]).includes('manual-key'));
});

test('credential echo is filtered across live deltas and from the custom-header error body', async () => {
  const apiKey = 'fixture-chat-credential';
  const header = 'fixture-custom-header-credential';
  const baseUrl = 'https://echo.example/v1';
  writeFileSync(modelsFile, JSON.stringify({ providers: { echo: {
    api: 'openai-completions', baseUrl, apiKey, headers: { 'X-Foo-Credential': header },
    models: [{ id: 'chat', reasoning: true }]
  } } }));
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: null, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  const model = runtime.getModel('echo', 'chat')!;
  const requests: Request[] = [];
  const context = { messages: [{ role: 'user' as const, content: 'hello', timestamp: Date.now() }] };
  const envelope = { id: 'fixture', object: 'chat.completion.chunk', created: 1, model: model.id };
  const chunk = (delta: object, finish_reason?: string) =>
    'data: ' + JSON.stringify({ ...envelope, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
  let body: ReadableStreamDefaultController<Uint8Array>;
  const transport: typeof fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return new Response(new ReadableStream({ start(controller) {
      body = controller;
      body.enqueue(Buffer.from(chunk({ reasoning_content: 'think ' + apiKey.slice(0, 8) })));
    } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  const stream = runtime.streamSimple(model, context, { maxTokens: 80, fetch: transport });
  const events = stream[Symbol.asyncIterator]();
  const nextDelta = async () => {
    for (;;) {
      const event = (await events.next()).value;
      assert.ok(event, 'stream must emit a delta');
      assert.doesNotMatch(JSON.stringify(event), /fixture-(?:chat|custom-header)-credential/);
      if (event.type === 'text_delta' || event.type === 'thinking_delta') return event;
    }
  };
  assert.equal((await nextDelta()).delta, 'think ');
  body!.enqueue(Buffer.from(chunk({ reasoning_content: apiKey.slice(8) }) + chunk({ content: 'text ' + header.slice(0, 11) })));
  assert.equal((await nextDelta()).delta, '[redacted]');
  assert.equal((await nextDelta()).delta, 'text ');
  body!.enqueue(Buffer.from(chunk({ content: header.slice(11) + ' finished' }) + chunk({}, 'stop') + 'data: [DONE]\n\n'));
  body!.close();
  assert.equal((await nextDelta()).delta, '[redacted] finished');
  const result = await stream.result();
  assert.deepEqual(result.content.map(item => item.type === 'text' ? item.text : item.type === 'thinking' ? item.thinking : ''), ['think [redacted]', 'text [redacted] finished']);
  assert.equal(requests[0]?.headers.get('authorization'), `Bearer ${apiKey}`);
  assert.equal(requests[0]?.headers.get('x-foo-credential'), header);

  const error = await runtime.completeSimple(model, context, { maxTokens: 8, maxRetries: 0,
    fetch: async () => Response.json({ error: { message: 'header rejection: ' + header } }, { status: 400 }) });
  assert.match(error.errorMessage ?? '', /header rejection: \[redacted\]/);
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

test('native physical windows never implicitly enable an input budget', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: { fixture: { api: 'openai-responses', baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture',
    models: [{ id: 'gpt-5.4', contextWindow: 272000 }] } } }));
  const provider = readModelsConfig().providers.find(p => p.name === 'fixture')!;
  assert.equal(provider.models[0]!.inputTokenLimit, null);
  assert.equal(provider.models[0]!.contextWindow, 272000);
  provider.models[0]!.inputTokenLimit = 272000;
  provider.models[0]!.contextWindow = 900000;
  saveProviderConfig(provider);
  const saved = JSON.parse(readFileSync(modelsFile, 'utf8'));
  assert.equal(saved.providers.fixture.models[0].contextWindow, 900000);
  assert.equal(saved.pinory.chatModelPreferences.fixture['gpt-5.4'].inputTokenLimit, 272000);
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi/auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  await installConfiguredChatAdapters(runtime);
  const adapted = runtime.getModel('fixture', 'gpt-5.4')!;
  assert.equal(adapted.contextWindow, 900000);
  assert.equal(getInputBudget(runtime, adapted), 272000);
  const { getBuiltinModels } = await import('@earendil-works/pi-ai/providers/all');
  const { calculateCost } = await import('@earendil-works/pi-ai/compat');
  const native = getBuiltinModels('openai').find(m => m.id === 'gpt-5.4')!;
  assert.deepEqual(adapted.cost.tiers, native.cost.tiers);
  const usage = { input: 272001, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 272001, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  assert.deepEqual(calculateCost(adapted, structuredClone(usage)), calculateCost(native, structuredClone(usage)));
  provider.models[0]!.inputTokenLimit = null;
  saveProviderConfig(provider);
  await refreshConfiguredChatAdapters(runtime);
  assert.equal(getInputBudget(runtime, adapted), undefined);
});

test('automatic custom proxy models retain Pi reasoning levels in actual requests', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: { proxy: {
    api: 'openai-completions', baseUrl: 'https://automatic-proxy.example/v1', apiKey: 'fixture-key',
    models: [{ id: 'gpt-6.1-sol' }, { id: 'openai/gpt-6.1-sol', api: 'openai-responses' }, { id: 'grok-4.7' }]
  } }, pinory: { providerProfiles: { proxy: 'custom' } } }));
  readModelsConfig();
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

test('cache request serialization matches native Pi defaults and explicit overrides', async () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: {
    proxy: { api: 'openai-completions', baseUrl: 'https://cache-proxy.example/v1', apiKey: 'fixture-key',
      models: [{ id: 'cache', compat: { supportsLongCacheRetention: true } }] },
    responseProxy: { api: 'openai-responses', baseUrl: 'https://responses-cache-proxy.example/v1', apiKey: 'fixture-key',
      models: [{ id: 'cache' }, { id: 'no-long', compat: { supportsLongCacheRetention: false } }] }
  }, pinory: { providerProfiles: { proxy: 'custom', responseProxy: 'custom' } } }));
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  const requests: Record<string, unknown>[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push(await new Request(input, init).json());
    return Response.json({ error: { message: 'fixture rejection' } }, { status: 400 });
  };
  const cases = [
    ['proxy', 'cache', {}],
    ['proxy', 'cache', { cacheRetention: 'long' }],
    ['responseProxy', 'cache', {}],
    ['responseProxy', 'cache', { cacheRetention: 'none' }],
    ['responseProxy', 'cache', { samplingParams: { prompt_cache_key: 'explicit-key' } }],
    ['responseProxy', 'cache', { cacheRetention: 'long' }],
    ['responseProxy', 'no-long', { cacheRetention: 'long' }]
  ] as const;
  try {
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await installConfiguredChatAdapters(runtime);
      for (const [provider, id, options] of cases) {
        await runtime.completeSimple(runtime.getModel(provider, id)!, {
          messages: [{ role: 'user', content: 'hello', timestamp: 1 }]
        }, { sessionId: 'stable-session', maxTokens: 8, ...options }).catch(() => undefined);
      }
    }
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(requests.length, cases.length * 2);
  const cacheFields = (body: Record<string, unknown>) => ({ key: body.prompt_cache_key, retention: body.prompt_cache_retention, options: body.prompt_cache_options });
  for (let i = 0; i < cases.length; i++) assert.deepEqual(cacheFields(requests[i + cases.length]!), cacheFields(requests[i]!), JSON.stringify(cases[i]));
  assert.equal(requests[0]!.prompt_cache_key, undefined, 'third-party Completions default is Pi-owned');
  assert.equal(requests[2]!.prompt_cache_key, 'stable-session', 'Responses uses Pi session key without a UI switch');
  assert.equal(requests[3]!.prompt_cache_key, undefined);
  assert.equal(requests[4]!.prompt_cache_key, 'explicit-key');
  assert.equal(requests[5]!.prompt_cache_retention, '24h');
  assert.equal(requests[6]!.prompt_cache_retention, undefined, 'native unsupported-long declaration is preserved');
});

test('model save preserves native cache and strict tool declarations', () => {
  writeFileSync(modelsFile, JSON.stringify({ providers: {
    fixture: { api: 'openai-completions', baseUrl: 'https://fixture.example/v1', apiKey: 'fixture-key', models: [
      { id: 'cache', compat: { supportsLongCacheRetention: false, strictTools: false } }
    ] }
  } }));
  const provider = readModelsConfig().providers.find(item => item.name === 'fixture')!;
  saveProviderConfig({ ...provider, models: provider.models });
  const saved = JSON.parse(readFileSync(modelsFile, 'utf8')).providers.fixture.models[0];
  assert.equal(saved.compat?.supportsLongCacheRetention, false);
  assert.equal(saved.compat?.strictTools, false);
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

test('account chat and saved-model probes use the gateway contract without changing chat payloads', async () => {
  const { serviceAccounts, closeServiceAccounts } = await import('./platform/index.ts');
  const { testSavedModel } = await import('./model-connection-probe.ts');
  const { saveAccountModelPreferences } = await import('./model-config.ts');
  const accounts = serviceAccounts();
  const discover = accounts.discover, destinationToken = accounts.destinationToken, modelCatalogs = accounts.modelCatalogs;
  const baseUrl = 'https://account-models.example/v1', resource = 'https://account-models.example/resource';
  const protocols = { completions: 'openai-completions', responses: 'openai-responses', anthropic: 'anthropic-messages' };
  accounts.discover = async () => ({ models: { modelApiBase: baseUrl, modelResource: resource } }) as Awaited<ReturnType<typeof discover>>;
  let exchanges = 0;
  accounts.destinationToken = async (_id, resource, scope) => { assert.equal(resource, 'https://account-models.example/resource'); assert.equal(scope, 'models:use'); exchanges++; return 'short-account-token'; };
  const requests: { request: Request; body: unknown }[] = [], originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init); requests.push({ request, body: await request.json() });
    if (requests.length > 6 && !request.headers.get('idempotency-key')) return Response.json({ error: { message: 'missing idempotency key' } }, { status: 400 });
    return Response.json({ error: { message: 'fixture upstream reached' } }, { status: 418 });
  };
  const configuration = (apiKey: string) => JSON.stringify({ providers: { fixture: { api: 'openai-completions', baseUrl, apiKey,
    models: [{ id: 'completions' }, { id: 'responses', api: 'openai-responses' }, { id: 'anthropic', api: 'anthropic-messages' }] } } });
  try {
    writeFileSync(modelsFile, configuration('short-account-token'));
    const runtime = await ModelRuntime.create({ authPath: join(home, '.pi/auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
    await installConfiguredChatAdapters(runtime);
    const context = { systemPrompt: 'stable system', messages: [{ role: 'user' as const, content: 'stable input', timestamp: 1 }], tools: [] };
    for (const id of Object.keys(protocols)) {
      await runtime.completeSimple(runtime.getModel('fixture', id)!, context, { maxTokens: 8, sessionId: 'stable-session' });
      await runtime.complete(runtime.getModel('fixture', id)!, context, { maxTokens: 8, sessionId: 'stable-session' });
    }
    accounts.modelCatalogs = () => [{ id: 'fixture-account', name: 'Example account', catalog: {
      apiBase: baseUrl, resource, items: [
        { id: 'completions', name: 'completions', protocol: 'openai-chat' },
        { id: 'responses', name: 'responses', protocol: 'openai-responses' },
        { id: 'anthropic', name: 'anthropic', protocol: 'anthropic' },
      ],
      preferences: { selection: null, model_order: [], default_model: null }
    } }];
    await refreshConfiguredChatAdapters(runtime);
    for (const [id, protocol] of Object.entries(protocols)) {
      const model = runtime.getModel('account_fixture-account_' + protocol.replaceAll('-', '_'), id)!;
      const simple = await runtime.completeSimple(model, context, { maxTokens: 8, sessionId: 'stable-session' });
      assert.match(simple.errorMessage ?? '', /fixture upstream reached/, id + ': ' + simple.errorMessage);
      const full = await runtime.complete(model, context, { maxTokens: 8, sessionId: 'stable-session' });
      assert.match(full.errorMessage ?? '', /fixture upstream reached/, id + ': ' + full.errorMessage);
    }
    assert.equal(requests.length, 12); assert.equal(exchanges, 6);
    for (let i = 0; i < 6; i++) {
      const before = requests[i]!, after = requests[i + 6]!;
      assert.deepEqual(after.body, before.body, 'request input and cache serialization must remain identical');
      assert.ok(!JSON.stringify([...after.request.headers]).includes('pinory-service:'), after.request.url + ' ' + JSON.stringify([...after.request.headers]));
      assert.ok([...after.request.headers].some(([key, value]) => ['authorization', 'x-api-key'].includes(key) && value.includes('short-account-token')), after.request.url + ' ' + JSON.stringify([...after.request.headers]));
    }
    assert.equal(new URL(requests[10]!.request.url).pathname, '/v1/messages');
    assert.equal(new Set(requests.slice(6).map(item => item.request.headers.get('idempotency-key'))).size, 6);
    const key = 'account_fixture-account_openai_responses';
    const projectDir = join(home, 'project'), projectFile = join(projectDir, '.pi', 'models.json');
    mkdirSync(dirname(projectFile), { recursive: true });
    writeFileSync(projectFile, JSON.stringify({ providers: { [key]: { baseUrl: 'https://not-the-gateway.example', apiKey: 'fake', api: 'anthropic-messages', models: [{ id: 'fake-model' }] } } }));
    const config = saveAccountModelPreferences(key, [{ id: 'responses', name: 'My model', inputTokenLimit: 2000, maxTokens: 350 }], projectFile, projectDir);
    const provider = config.providers.find(item => item.name === key)!;
    assert.equal(provider.baseUrl, baseUrl);
    assert.equal(provider.models.length, 1);
    assert.equal(provider.models[0]?.name, 'My model');
    assert.equal(provider.models[0]?.inputTokenLimit, 2000);
    await refreshConfiguredChatAdapters(runtime, projectDir);
    const model = runtime.getModel(key, 'responses')!;
    assert.equal(model.maxTokens, 350);
    const probe = await testSavedModel(runtime, model, { testKind: 'generation', strictTools: false });
    assert.equal(probe.status, 418, probe.message);
    assert.equal((requests.at(-1)?.body as { max_output_tokens?: number }).max_output_tokens, 64);
    const toolProbe = await testSavedModel(runtime, model, { testKind: 'tools', strictTools: false });
    assert.equal(toolProbe.status, 418, toolProbe.message);
    assert.equal((requests.at(-1)?.body as { max_output_tokens?: number }).max_output_tokens, 350);
    const before = requests.length;
    await assert.rejects(accounts.modelToken('fixture-account', 'https://untrusted.example/v1'), /请求地址已改变/);
    assert.equal(requests.length, before, 'credential destination mismatch fails before outgoing HTTP');
  } finally { globalThis.fetch = originalFetch; accounts.discover = discover; accounts.destinationToken = destinationToken; accounts.modelCatalogs = modelCatalogs; closeServiceAccounts(); }
});
