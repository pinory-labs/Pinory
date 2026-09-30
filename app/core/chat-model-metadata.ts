import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all';
import { readCachedModelCatalog } from './model-catalog-cache.ts';
import { providerProfile } from '../shared/provider-profiles.ts';
import type { ChatModelMetadata } from '../shared/chat-model-capabilities.ts';
import type { ChatConnection } from '../shared/chat-protocol-defaults.ts';

const nativeProfiles: Record<string, string> = { zhipu: 'zai', 'zhipu-code': 'zai-coding-cn', minimax: 'minimax-cn', 'minimax-intl': 'minimax', moonshot: 'moonshotai-cn', 'kimi-code': 'kimi-coding' };
export function readChatModelMetadata(connection: ChatConnection, modelId: string, apiKey: string): ChatModelMetadata | undefined {
  const cached = readCachedModelCatalog(connection.baseUrl, apiKey, connection.api)?.chatModelMetadata?.[modelId];
  const profile = providerProfile(connection).id;
  const nativeId = getBuiltinProviders().find(id => id === (nativeProfiles[profile] ?? profile));
  const native = nativeId ? getBuiltinModels(nativeId).find(model => model.id === modelId) : undefined;
  const builtin: ChatModelMetadata | undefined = native ? {
    reasoning: native.reasoning, vision: native.input.includes('image'), contextWindow: native.contextWindow,
    maxTokens: native.maxTokens, cost: native.cost, source: 'builtin'
  } : undefined;
  if (!cached) return builtin;
  return { ...builtin, ...cached, reasoning: cached.reasoning ?? builtin?.reasoning ?? null, vision: cached.vision ?? builtin?.vision ?? null, source: 'cache' };
}
