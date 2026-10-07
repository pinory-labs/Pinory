import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveModelConnection } from './model-connections.ts';

test('an explicit model authHeader overrides the provider in both directions', () => {
  const provider = { baseUrl: 'https://fixture.test/v1', authHeader: true };
  assert.equal(resolveModelConnection(provider).authHeader, true);
  assert.equal(resolveModelConnection(provider, { authHeader: false }).authHeader, false);
  assert.equal(resolveModelConnection({ ...provider, authHeader: false }, { authHeader: true }).authHeader, true);
});
test('chat and functional models inherit one connection while explicit overrides win', () => {
  const provider = { profile: 'minimax', baseUrl: 'https://api.minimaxi.com/anthropic', api: 'anthropic-messages', apiKey: '$FIXTURE' };
  assert.equal(resolveModelConnection(provider).api, 'anthropic-messages');
  const speech = resolveModelConnection(provider, { protocolMode: 'auto' }, 'textToSpeech');
  assert.equal(speech.baseUrl, 'https://api.minimaxi.com/v1');
  assert.equal(speech.apiKey, '$FIXTURE');
  assert.equal(speech.api, 'minimax-speech');
  const custom = resolveModelConnection({ ...provider, baseUrl: 'https://proxy.test/v1/' }, { protocolMode: 'auto' }, 'textToSpeech');
  assert.equal(custom.baseUrl, 'https://proxy.test/v1');
  const manual = resolveModelConnection(provider, { api: 'openai-responses', baseUrl: 'https://override.test/v1/', apiKey: '$OTHER' });
  assert.equal(manual.baseUrl, 'https://override.test/v1');
  assert.equal(manual.api, 'openai-responses');
  assert.equal(manual.apiKey, '$OTHER');
  assert.equal(manual.addressInherited, false);
});
