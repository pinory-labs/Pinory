import { providerProfile } from './provider-profiles.ts';
import { chatProviderPolicies, resolveChatProviderPolicy } from './chat-provider-policies.ts';
import { metadataThinkingMap, type ChatModelMetadata, type CapabilityMode } from './chat-model-capabilities.ts';

export type ChatConnection = { profile?: string; baseUrl: string; api: string };
export type ChatThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ChatThinkingMap = Partial<Record<ChatThinkingLevel, string | null>>;
export type ChatModelDeclaration = { id: string; reasoning: boolean; reasoningMode?: CapabilityMode; thinkingCompat?: string; thinkingLevelMap?: ChatThinkingMap; catalog?: ChatModelMetadata };

// Explicit settings win over model metadata, supplier policy and protocol defaults.
export function chatProtocolDefaults(connection: ChatConnection, model: ChatModelDeclaration) {
  const policy = resolveChatProviderPolicy(providerProfile(connection).id, connection.api, model.id);
  const compat: Record<string, string | boolean> = {
    [connection.api === 'anthropic-messages' ? 'supportsStrictTools' : 'supportsStrictMode']: false,
    ...policy.compat
  };
  let efforts = policy.efforts;
  let off = policy.off !== false;
  let manualFormat = false;
  if (connection.api === 'openai-completions' && model.thinkingCompat && model.thinkingCompat !== compat.thinkingFormat) {
    compat.thinkingFormat = model.thinkingCompat;
    compat.supportsReasoningEffort = !['qwen-chat-template', 'chat-template', 'ant-ling'].includes(model.thinkingCompat);
    efforts = undefined;
    off = true;
    manualFormat = true;
  }
  const thinkingLevelMap: ChatThinkingMap = { off: off ? 'none' : null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null };
  if (efforts) for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
    thinkingLevelMap[level] = efforts.includes(level) ? level : null;
  }
  if (!model.reasoning) return { compat, thinkingLevelMap: { off: 'off', minimal: null, low: null, medium: null, high: null, xhigh: null, max: null } as ChatThinkingMap };
  const metadata = model.reasoningMode === 'supported' && model.catalog?.reasoning === false ? undefined : model.catalog;
  return { compat, thinkingLevelMap: { ...thinkingLevelMap, ...(!manualFormat ? metadataThinkingMap(metadata) : {}), ...model.thinkingLevelMap } };
}

export function automaticChatHeaders(connection: ChatConnection, apiKey?: string): Record<string, string | null> {
  return connection.api === 'anthropic-messages'
    ? chatProviderPolicies[providerProfile(connection).id]?.anthropicHeaders?.(apiKey) ?? {} : {};
}

export function hasAutomaticChatHeaders(connection: ChatConnection): boolean {
  return connection.api === 'anthropic-messages' && !!chatProviderPolicies[providerProfile(connection).id]?.anthropicHeaders;
}

export function resolveChatRequestHeaders(connection: ChatConnection, apiKey?: string, overrides?: Record<string, string | null>): Record<string, string | null> {
  const headers: Record<string, string | null> = {};
  for (const source of [automaticChatHeaders(connection, apiKey), overrides ?? {}]) {
    for (const [name, value] of Object.entries(source)) headers[name.toLowerCase()] = value;
  }
  return headers;
}

export function clampChatThinkingLevel(map: ChatThinkingMap | undefined, requested: ChatThinkingLevel): ChatThinkingLevel {
  const levels: ChatThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const available = levels.filter(level => map?.[level] !== null && (!['xhigh', 'max'].includes(level) || typeof map?.[level] === 'string'));
  if (available.includes(requested)) return requested;
  const floor = requested === 'off' ? 0 : 1;
  for (let i = levels.indexOf(requested) - 1; i >= floor; i--) if (available.includes(levels[i]!)) return levels[i]!;
  return available.find(level => requested === 'off' || level !== 'off') ?? 'off';
}
