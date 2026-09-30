import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { providerProfiles, providerProfile, recommendedCapabilityApi, capabilityConnectionBaseUrl } from '../shared/provider-profiles.ts';
import { isSupportedCapabilityProtocol } from '../shared/model-capability-protocols.ts';

const home = mkdtempSync(join(tmpdir(), 'pi-provider-profiles-'));
process.env.PIAGENTUI_HOME = home;
const { saveProviderConfig, readModelsConfig, saveCapabilityModelsConfig } = await import('./model-config.ts');
const modelsFile = join(home, '.pi', 'models.json');
after(() => { assert.equal(dirname(home), resolve(tmpdir())); rmSync(home, { recursive: true, force: true }); });

test('every provider recommendation has an executor; coding and domestic routes stay distinct', () => {
  for (const profile of providerProfiles) for (const [kind, connection] of Object.entries(profile.capabilities)) {
    assert.equal(isSupportedCapabilityProtocol(kind as Parameters<typeof isSupportedCapabilityProtocol>[0], connection.api), true, profile.id);
  }
  assert.equal(providerProfiles.find(profile => profile.id === 'kimi-code')?.chatApi, 'anthropic-messages');
  assert.equal(providerProfiles.find(profile => profile.id === 'moonshot')?.chatApi, 'openai-completions');
  const minimax = providerProfiles.find(profile => profile.id === 'minimax')!;
  assert.equal(capabilityConnectionBaseUrl('textToSpeech', { profile: minimax.id, baseUrl: minimax.baseUrl }), 'https://api.minimaxi.com/v1');
  const dashscope = providerProfiles.find(profile => profile.id === 'dashscope')!;
  assert.equal(recommendedCapabilityApi('imageGeneration', { baseUrl: dashscope.baseUrl }), 'dashscope-images');
  assert.equal(providerProfile({ baseUrl: 'https://unlisted.example/v1' }).id, 'custom');
});

test('custom proxy addresses win over native hosts, including trailing slash normalization', () => {
  assert.equal(capabilityConnectionBaseUrl('textToSpeech', { profile: 'minimax', baseUrl: 'http://127.0.0.1:9999/proxy' }), 'http://127.0.0.1:9999/proxy');
  assert.equal(capabilityConnectionBaseUrl('imageGeneration', { profile: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/' }), 'https://dashscope.aliyuncs.com/api/v1');
});

test('functional-only suppliers save; automatic protocols follow provider changes while manual models stay explicit', async () => {
  mkdirSync(dirname(modelsFile), { recursive: true });
  writeFileSync(modelsFile, JSON.stringify({ unrelated: { keep: true }, providers: {}, piagentui: { otherSetting: 7 } }));
  const input = { name: 'shared', displayName: 'Shared', baseUrl: 'https://queue.fal.run', api: 'openai-completions', apiKey: 'fixture-key', models: [], profile: 'fal' };
  let config = saveProviderConfig(input);
  assert.equal(config.providers[0]?.models.length, 0);
  assert.equal(config.providers[0]?.profile, 'fal');
  const common = { name: '', provider: 'shared', api: 'fal-images', baseUrl: '', apiKey: '', authHeader: false, input: ['text', 'image'], output: ['image'], dimensions: null, timeoutMs: null };
  config.capabilityModels.imageGeneration = { defaultModel: 'shared/automatic', models: [
    { ...common, id: 'automatic', protocolMode: 'auto', catalog: { parameters: { size: { values: ['OLD'] } } } },
    { ...common, id: 'manual', protocolMode: 'manual' }
  ] };
  saveCapabilityModelsConfig({ capabilityModels: config.capabilityModels });
  config = saveProviderConfig({ ...input, profile: 'xai', baseUrl: 'https://api.x.ai/v1' });
  assert.equal(config.capabilityModels.imageGeneration.models[0]?.api, 'xai-images');
  assert.equal(config.capabilityModels.imageGeneration.models[0]?.protocolMode, 'auto');
  assert.equal(config.capabilityModels.imageGeneration.models[0]?.catalog, undefined);
  assert.equal(config.capabilityModels.imageGeneration.models[1]?.api, 'fal-images');
  config = saveProviderConfig({ ...input, originalName: 'shared', name: 'renamed', profile: 'xai', baseUrl: 'https://api.x.ai/v1' });
  assert.equal(config.capabilityModels.imageGeneration.defaultModel, 'renamed/automatic');
  assert.equal(config.capabilityModels.imageGeneration.models[0]?.provider, 'renamed');
  const raw = JSON.parse(readFileSync(modelsFile, 'utf8'));
  assert.equal(raw.unrelated.keep, true);
  assert.equal(raw.piagentui.otherSetting, 7);
  assert.equal(raw.piagentui.capabilityModels.imageGeneration.models[0].apiKey, undefined);
  assert.equal(readModelsConfig().providers.length, 1);
  // Validate functional-only providers against the same runtime used by the server.
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
  const runtime = await ModelRuntime.create({ authPath: join(home, '.pi', 'auth.json'), modelsPath: modelsFile, allowModelNetwork: false });
  assert.equal(runtime.getError(), undefined);
});

test('provider rename collisions leave both suppliers and their shared model references intact', () => {
  const input = { name: 'another', baseUrl: 'http://127.0.0.1:9999/v1', api: 'openai-completions', apiKey: 'fixture-key', models: [] };
  saveProviderConfig(input);
  const before = readFileSync(modelsFile, 'utf8');
  assert.throws(() => saveProviderConfig({ ...input, originalName: 'renamed' }), /ID 已存在/);
  assert.equal(readFileSync(modelsFile, 'utf8'), before);
});

test('supplier renames preserve the chosen profile when an older client omits profile metadata', () => {
  const input = { originalName: 'renamed', name: 'retained', baseUrl: 'https://api.x.ai/v1', api: 'openai-completions', apiKey: 'fixture-key', models: [] };
  const config = saveProviderConfig(input);
  assert.equal(config.providers.find(provider => provider.name === 'retained')?.profile, 'xai');
  assert.equal(config.capabilityModels.imageGeneration.defaultModel, 'retained/automatic');
});
