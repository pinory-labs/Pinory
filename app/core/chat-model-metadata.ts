import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { readCachedModelCatalog } from './model-catalog-cache.ts';
import { providerProfile, providerProfiles } from '../shared/provider-profiles.ts';
import type { ChatModelMetadata } from '../shared/chat-model-capabilities.ts';
import type { ChatConnection, ChatThinkingLevel } from '../shared/chat-protocol-defaults.ts';

const nativeProfiles: Record<string, string> = { zhipu: 'zai', 'zhipu-code': 'zai-coding-cn', minimax: 'minimax-cn', 'minimax-intl': 'minimax', moonshot: 'moonshotai-cn', 'kimi-code': 'kimi-coding' };
// Prefer vendor catalogs to aggregators when a proxy omits the vendor namespace.
const preferredProviders = providerProfiles.filter(profile => !['custom', 'openrouter', 'deepinfra', 'siliconflow'].includes(profile.id))
  .map(profile => nativeProfiles[profile.id] ?? profile.id);
const priority = (provider: string) => preferredProviders.includes(provider) ? preferredProviders.indexOf(provider) : preferredProviders.length;
const builtinProviders = getBuiltinProviders().sort((a, b) => priority(a) - priority(b));
const builtinModels = builtinProviders.flatMap(provider => getBuiltinModels(provider));
const thinkingLevels: ChatThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function resolveChatModelMetadata(connection: ChatConnection, modelId: string, metadata?: ChatModelMetadata): ChatModelMetadata | undefined {
  const profile = providerProfile(connection).id;
  const provider = nativeProfiles[profile] ?? profile;
  // Proxies often return only IDs. Match Pi's exact IDs, including an optional
  // supplier namespace, without guessing capabilities from model-name fragments.
  const ids = [...new Set([modelId, modelId.slice(modelId.lastIndexOf('/') + 1)])];
  const namespace = modelId.includes('/') ? modelId.slice(0, modelId.lastIndexOf('/')) : undefined;
  let native: typeof builtinModels[number] | undefined;
  for (const id of ids) {
    const preferred = id !== modelId && namespace ? nativeProfiles[namespace] ?? namespace : provider;
    native = builtinModels.find(model => model.provider === preferred && model.id === id)
      ?? builtinModels.find(model => model.provider === provider && model.id === id)
      ?? builtinModels.find(model => model.id === id);
    if (native) break;
  }
  const levels = native ? getSupportedThinkingLevels(native) : [];
  const builtin: ChatModelMetadata | undefined = native ? {
    reasoning: native.reasoning, vision: native.input.includes('image'), contextWindow: native.contextWindow,
    maxTokens: native.maxTokens, cost: native.cost, source: 'builtin',
    thinkingLevelMap: native.thinkingLevelMap ? Object.fromEntries(thinkingLevels.map(level => [level,
      levels.includes(level) ? native.thinkingLevelMap?.[level] ?? (level === 'off' ? 'none' : level) : null])) : undefined,
    mandatoryReasoning: native.reasoning && !levels.includes('off')
  } : undefined;
  if (!metadata) return builtin;
  // Older caches wrote false even when the server declared no reasoning data.
  if (metadata.source === 'cache' && metadata.reasoning == null && metadata.mandatoryReasoning === false && !metadata.efforts?.length && !metadata.thinkingLevelMap) {
    metadata = { ...metadata, mandatoryReasoning: undefined };
  }
  const merged = { ...builtin, ...Object.fromEntries(Object.entries(metadata).filter(([, value]) => value !== null && value !== undefined)) } as ChatModelMetadata;
  if (metadata.reasoning === true && builtin?.reasoning === false && !metadata.thinkingLevelMap) delete merged.thinkingLevelMap;
  // A server's explicit effort list replaces the built-in list. Missing fields
  // in a sparse /models response keep Pi's known capabilities and mappings.
  if (metadata.efforts?.length && !metadata.thinkingLevelMap) {
    delete merged.thinkingLevelMap;
    merged.mandatoryReasoning = metadata.mandatoryReasoning ?? !metadata.efforts.some(effort => effort === 'off' || effort === 'none');
  }
  if (metadata.mandatoryReasoning !== undefined && merged.thinkingLevelMap) {
    merged.thinkingLevelMap = { ...merged.thinkingLevelMap, off: metadata.mandatoryReasoning ? null : merged.thinkingLevelMap.off ?? 'none' };
  }
  if (metadata.reasoning === false) {
    delete merged.thinkingLevelMap;
    delete merged.efforts;
    merged.mandatoryReasoning = false;
  }
  return merged;
}

export function readChatModelMetadata(connection: ChatConnection, modelId: string, apiKey: string, readCatalog = readCachedModelCatalog): ChatModelMetadata | undefined {
  const cached = readCatalog(connection.baseUrl, apiKey, connection.api)?.chatModelMetadata?.[modelId];
  return resolveChatModelMetadata(connection, modelId, cached ? { ...cached, source: 'cache' } : undefined);
}
