import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'pi-catalog-'));
process.env.PINORY_HOME = home;
const { fetchChatModelCatalog } = await import('./provider-model-catalog.ts');
after(() => rmSync(home, { recursive: true, force: true }));

test('official OpenRouter catalogs use Pi key-specific availability, regional limits and prices', async () => {
  const original = globalThis.fetch, requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init); requests.push(request);
    return Response.json({ data: request.url.endsWith('/models/user') ? [{ id: 'fixture/allowed',
      context_length: 200000, top_provider: { context_length: 128000, max_completion_tokens: 16384 },
      pricing: { prompt: '0.000002', completion: '0.000008' }
    }] : [{ id: 'fixture/allowed', context_length: 300000 }, { id: 'fixture/forbidden' }] });
  };
  try {
    const catalog = await fetchChatModelCatalog('https://us.openrouter.ai/api/v1', 'fixture-key', 'openai-completions');
    assert.deepEqual(catalog.models, ['fixture/allowed']);
    assert.equal(catalog.chatModelMetadata?.['fixture/allowed']?.contextWindow, 128000);
    assert.equal(catalog.chatModelMetadata?.['fixture/allowed']?.maxTokens, 16384);
    assert.equal(catalog.chatModelMetadata?.['fixture/allowed']?.cost?.input, 2);
    assert.deepEqual(requests.map(request => new URL(request.url).pathname), ['/api/v1/models', '/api/v1/models/user']);
    assert.equal(requests[1]!.headers.get('authorization'), 'Bearer fixture-key');
  } finally { globalThis.fetch = original; }
});

test('generic proxies retain their directory without a speculative personalized request', async () => {
  const original = globalThis.fetch, requests: string[] = [];
  globalThis.fetch = async input => { requests.push(String(input)); return Response.json({ data: [{ id: 'fixture/proxy' }] }); };
  try {
    const catalog = await fetchChatModelCatalog('https://proxy.example/v1', 'fixture-key', 'openai-responses');
    assert.deepEqual(catalog.models, ['fixture/proxy']); assert.equal(requests.length, 1);
  } finally { globalThis.fetch = original; }
});

test('an unavailable personalized endpoint keeps the fetched directory using native fallback', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async input => String(input).endsWith('/models/user')
    ? new Response('', { status: 404 }) : Response.json({ data: [{ id: 'fixture/available', context_length: 50000 }] });
  try {
    const catalog = await fetchChatModelCatalog('https://openrouter.ai/api/v1', 'fixture-key', 'openai-completions');
    assert.deepEqual(catalog.models, ['fixture/available']);
    assert.equal(catalog.chatModelMetadata?.['fixture/available']?.contextWindow, 50000);
  } finally { globalThis.fetch = original; }
});
