export type CapabilityMode = 'auto' | 'supported' | 'unsupported';
export type ChatModelMetadata = {
  reasoning?: boolean | null;
  vision?: boolean | null;
  efforts?: string[];
  thinkingLevelMap?: Record<string, string | null>;
  mandatoryReasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number;
    tiers?: { inputTokensAbove: number; input: number; output: number; cacheRead: number; cacheWrite: number }[] };
  source?: 'live' | 'builtin' | 'cache';
};
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] | undefined => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
const positive = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

export function parseChatModelMetadata(value: unknown): ChatModelMetadata {
  const item = object(value), architecture = object(item.architecture), reasoning = object(item.reasoning), limits = object(item.top_provider);
  const parameters = strings(item.supported_parameters);
  const modalities = strings(architecture.input_modalities) ?? strings(item.input_modalities);
  const capabilities = object(item.capabilities);
  const efforts = strings(reasoning.supported_efforts)?.filter(v => ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(v));
  const metadata: ChatModelMetadata = {
    reasoning: typeof item.reasoning === 'boolean' ? item.reasoning
      : typeof capabilities.reasoning === 'boolean' ? capabilities.reasoning
      : efforts?.length || reasoning.mandatory === true ? true
      : parameters ? parameters.includes('reasoning') || parameters.includes('reasoning_effort') : null,
    vision: modalities ? modalities.includes('image') : typeof capabilities.vision === 'boolean' ? capabilities.vision : null,
    efforts,
    mandatoryReasoning: typeof reasoning.mandatory === 'boolean' ? reasoning.mandatory : undefined,
    contextWindow: positive(item.context_length) ?? positive(item.inputTokenLimit),
    maxTokens: positive(limits.max_completion_tokens) ?? positive(item.outputTokenLimit)
  };
  const pricing = object(item.pricing);
  const price = (value: unknown) => (typeof value === 'string' && value.trim() !== '') || typeof value === 'number' ? Number(value) : NaN;
  if (Number.isFinite(price(pricing.prompt)) && price(pricing.prompt) >= 0 && Number.isFinite(price(pricing.completion)) && price(pricing.completion) >= 0) {
    metadata.cost = { input: price(pricing.prompt) * 1e6, output: price(pricing.completion) * 1e6,
      cacheRead: Math.max(0, price(pricing.input_cache_read) || 0) * 1e6, cacheWrite: Math.max(0, price(pricing.input_cache_write) || 0) * 1e6 };
  }
  return metadata;
}

export function resolveCapability(mode: CapabilityMode | undefined, catalogValue: boolean | null | undefined): boolean | null {
  return mode === 'supported' ? true : mode === 'unsupported' ? false : catalogValue ?? null;
}

export function capabilityMode(value: unknown): CapabilityMode {
  return value === 'supported' || value === 'unsupported' ? value : 'auto';
}

export function metadataThinkingMap(metadata?: ChatModelMetadata): Record<string, string | null> | undefined {
  if (!metadata || metadata.reasoning == null) return undefined;
  const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  if (metadata.reasoning === false) return Object.fromEntries(levels.map(level => [level, level === 'off' ? 'off' : null]));
  if (metadata.thinkingLevelMap) return { ...metadata.thinkingLevelMap };
  if (!metadata.efforts?.length) return metadata.mandatoryReasoning ? { off: null } : undefined;
  return Object.fromEntries(levels.map(level => [level, level === 'off'
    ? metadata.mandatoryReasoning ? null : metadata.efforts!.includes('none') ? 'none' : metadata.efforts!.includes('off') ? 'off' : null
    : metadata.efforts!.includes(level) ? level : null]));
}
