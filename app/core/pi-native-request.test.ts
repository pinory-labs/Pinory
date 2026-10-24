import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from 'typebox';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Message, Model, Tool } from '@earendil-works/pi-ai';

for (const supportsAdditionalTools of [false, true]) test(`native Responses preserves tool and effort history (${supportsAdditionalTools ? 'full changes' : 'additions only'})`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-native-wire-'));
  const model: Model<'openai-responses'> = { id: 'fixture', name: 'Fixture', provider: 'fixture',
    api: 'openai-responses', baseUrl: 'https://fixture.invalid/v1', reasoning: true, input: ['text'],
    contextWindow: 128000, maxTokens: 16384,
    compat: { supportsMidConvoEffort: true, supportsMidConvoSystemMessages: true, supportsToolSearch: true, supportsAdditionalTools },
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(root, 'auth.json'), allowModelNetwork: false });
  runtime.registerProvider('fixture', { api: model.api, apiKey: 'fixture', models: [model] });
  const requests: any[] = [], original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push(await new Request(input, init).json());
    return Response.json({ error: { message: 'fixture capture only' } }, { status: 400 });
  };
  const a: Tool = { name: 'fixture_a', description: 'A', parameters: Type.Object({}) };
  const b: Tool = { name: 'fixture_b', description: 'B', parameters: Type.Object({}) };
  const c: Tool = { name: 'fixture_c', description: 'C', parameters: Type.Object({}) };
  const messages: Message[] = [{ role: 'system', content: 'Stable fixture system', toolsAdded: [a, b], timestamp: 0 },
    { role: 'user', content: 'First request', timestamp: 1 }];
  const assistant = (level: string): Message => ({ role: 'assistant', api: model.api, provider: model.provider, model: model.id,
    providerThinkingLevel: level, content: [{ type: 'text', text: 'OK' }], timestamp: 1, stopReason: 'stop',
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...model.cost, total: 0 } } });
  try {
    await runtime.completeSimple(model, { messages }, { sessionId: 'stable-session', reasoning: 'low' });
    messages.push(assistant('low'), { role: 'system', content: '', toolsRemoved: [{ name: b.name }], timestamp: 2 }, { role: 'user', content: 'Second request', timestamp: 2 });
    await runtime.completeSimple(model, { messages }, { sessionId: 'stable-session', reasoning: 'high' });
    messages.push(assistant('high'), { role: 'system', content: '', toolsAdded: [supportsAdditionalTools ? b : c], timestamp: 3 }, { role: 'user', content: 'Third request', timestamp: 3 });
    await runtime.completeSimple(model, { messages }, { sessionId: 'stable-session', reasoning: 'high' });
    assert.equal(requests.length, 3);
    for (const request of requests) {
      assert.equal(request.prompt_cache_key, 'stable-session');
      assert.deepEqual(request.reasoning, requests[0].reasoning);
    }
    if (supportsAdditionalTools) {
      assert.ok(requests.every(request => request.tools === undefined));
      assert.deepEqual(requests[1].input.slice(0, requests[0].input.length), requests[0].input);
    } else {
      assert.deepEqual(requests[0].tools.map((tool: any) => tool.name), [a.name, b.name]);
      assert.deepEqual(requests[1].tools.map((tool: any) => tool.name), [a.name]);
      assert.deepEqual(requests[2].tools, requests[1].tools, 'later tool additions must not change the folded top-level table again');
    }
    assert.deepEqual(requests[2].input.slice(0, requests[1].input.length), requests[1].input);
    assert.match(JSON.stringify(requests[1].input), /configuration_update/);
  } finally { globalThis.fetch = original; rmSync(root, { recursive: true, force: true }); }
});
