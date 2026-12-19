import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { normalizeContext, type Api, type Model } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { createModelStreamGuard } from './model-stream-guard.ts';
import { streamSimple as gemini } from '@earendil-works/pi-ai/api/google-generative-ai';
import { streamSimple as vertex } from '@earendil-works/pi-ai/api/google-vertex';
import { streamSimple as completions } from '@earendil-works/pi-ai/api/openai-completions';
import { streamSimple as responses } from '@earendil-works/pi-ai/api/openai-responses';
import { streamSimple as anthropic } from '@earendil-works/pi-ai/api/anthropic-messages';
import { streamSimple as mistral } from '@earendil-works/pi-ai/api/mistral-conversations';

const adapters = { 'google-generative-ai': gemini, 'google-vertex': vertex, 'openai-completions': completions,
  'openai-responses': responses, 'anthropic-messages': anthropic, 'mistral-conversations': mistral };

for (const [api, stream] of Object.entries(adapters)) test(`${api}: strict parameter preference reaches the HTTP request`, async () => {
  const bodies: Record<string, any>[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    bodies.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":{"message":"fixture captured"}}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const isGoogle = api.startsWith('google-');
    async function request(id: string, enabled: boolean | undefined, strict: 'prefer' | 'require') {
      const key = api === 'anthropic-messages' ? 'supportsStrictTools' : 'supportsStrictMode';
      const model: Model<Api> = { id, name: id, provider: 'fixture', api, baseUrl,
        reasoning: true, thinkingLevelMap: { medium: 'medium' }, input: ['text'], contextWindow: 128000, maxTokens: 16384,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: enabled === undefined ? undefined : { [key]: enabled } };
      const context = normalizeContext({ messages: [{ role: 'user', content: 'Look up a word.', timestamp: 1 }], tools: [{ name: 'lookup', description: 'Look up a word.',
        parameters: Type.Object({ word: Type.String(), language: Type.Optional(Type.String()) }), constrainedSampling: { type: 'json_schema', strict } }] });
      return stream(model as never, context, { apiKey: 'fixture', reasoning: 'medium', maxRetries: 0 }).result();
    }
    const id = isGoogle ? 'gemini-4-fixture' : 'fixture';
    for (const enabled of [false, true, ...(isGoogle ? [undefined] : [])]) {
      const before = bodies.length;
      await request(id, enabled, 'prefer');
      assert.equal(bodies.length, before + 1);
      const body = bodies[before]!;
      const fn = body.tools[0].functionDeclarations?.[0] ?? body.tools[0].function ?? body.tools[0];
      const strict = enabled ?? true;
      assert.equal(isGoogle ? body.toolConfig?.functionCallingConfig?.mode === 'VALIDATED' : fn.strict === true, strict);
      const schema = fn.parametersJsonSchema ?? fn.parameters ?? fn.input_schema;
      assert.equal(schema.required.includes('language'), strict, 'optional parameters stay optional when strict mode is off');
      if (isGoogle) assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'MEDIUM');
      if (api === 'openai-completions' || api === 'mistral-conversations') assert.equal(body.reasoning_effort, 'medium');
      if (api === 'openai-responses') assert.equal(body.reasoning.effort, 'medium');
      if (api === 'anthropic-messages') {
        assert.equal(body.thinking.type, 'enabled');
        assert.ok(body.thinking.budget_tokens > 0 && body.thinking.budget_tokens < body.max_tokens);
      }
    }
    if (isGoogle) {
      await request('gateway-model-alias', true, 'prefer');
      assert.equal(bodies.at(-1)!.toolConfig.functionCallingConfig.mode, 'VALIDATED');
    }
    if (api === 'openai-responses') {
      const guarded = createModelStreamGuard((m, ctx, opts) => responses(m as never, normalizeContext(ctx), opts));
      const model: Model<Api> = { id, name: id, provider: 'fixture', api, baseUrl, reasoning: false, input: ['text'], contextWindow: 128000,
        maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: { supportsStrictMode: false } };
      const response = await guarded(model, normalizeContext({ messages: [{ role: 'user', content: 'Preview an update.', timestamp: 1 }],
        tools: [{ name: 'preview', description: 'Preview an update', parameters: Type.Object({ extensionId: Type.String(),
          listing: Type.Optional(Type.Object({ licenseMode: Type.String() })) }) }] }), { apiKey: 'fixture', maxRetries: 0 });
      await response.result();
      const preview = bodies.at(-1)!.tools[0];
      assert.equal(preview.strict, false);
      assert.deepEqual(preview.parameters.required, ['extensionId']);
    }
    const before = bodies.length;
    const required = await request(id, false, 'require');
    assert.equal(required.stopReason, 'error');
    assert.match(required.errorMessage!, /requires JSON-schema constrained sampling/);
    assert.equal(bodies.length, before, 'required strict sampling cannot silently fall back');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});
