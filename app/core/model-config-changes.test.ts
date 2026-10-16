import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyModelConfigChange } from './model-config-changes.ts';
import type { UiModelsConfig, UiModelConfigProvider } from './model-config.ts';
const provider = (): UiModelConfigProvider => ({ name: 'account', displayName: 'Work', profile: 'custom', baseUrl: 'https://example.test/v1', api: 'openai-completions', apiKey: 'fixture-key',
  authHeader: false, supportsDeveloperRole: true, developerRoleMode: 'inherit', models: [{ id: 'chat', name: 'Chat', api: '', baseUrl: '', reasoning: false,
    thinkingCompat: '', thinkingLevelMap: {}, developerRoleMode: 'inherit', maxTokensField: '', sessionAffinityFormat: '', promptCacheKey: false, promptCacheKeyScope: 'session', promptCacheRetention: '', strictTools: false,
    input: ['text'], contextWindow: null, maxTokens: null, cost: { input: null, output: null, cacheRead: null, cacheWrite: null } }] });
const config = (providers: UiModelConfigProvider[]): UiModelsConfig => ({ path: '', exists: true, providers, capabilityModels: {} as UiModelsConfig['capabilityModels'], projectDisabledCapabilityTools: [] });
test('labels and prices only update metadata; transport, capabilities and removals affect runtime', () => {
  const original = provider(), before = config([original]);
  const metadata = structuredClone(original); metadata.displayName = 'Personal'; metadata.models[0]!.cost.input = 2;
  assert.deepEqual(classifyModelConfigChange(before, config([metadata])), { runtimeProviders: [], metadataProviders: ['account'] });
  for (const mutate of [
    (value: UiModelConfigProvider) => { value.models[0]!.api = 'anthropic-messages'; },
    (value: UiModelConfigProvider) => { value.apiKey = 'other-key'; },
    (value: UiModelConfigProvider) => { value.models[0]!.input = ['text', 'image']; },
    (value: UiModelConfigProvider) => { value.models[0]!.promptCacheKey = true; },
    (value: UiModelConfigProvider) => { value.models = []; }
  ]) {
    const next = structuredClone(original); mutate(next);
    assert.deepEqual(classifyModelConfigChange(before, config([next])), { runtimeProviders: ['account'], metadataProviders: [] });
  }
  assert.deepEqual(classifyModelConfigChange(before, config([])), { runtimeProviders: ['account'], metadataProviders: [] });
  assert.deepEqual(classifyModelConfigChange(before, before), { runtimeProviders: [], metadataProviders: [] });
});
