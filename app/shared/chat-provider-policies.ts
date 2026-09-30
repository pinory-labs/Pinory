import type { ChatThinkingLevel } from './chat-protocol-defaults.ts';

type ModelPolicy = { compat?: Record<string, string | boolean>; efforts?: ChatThinkingLevel[]; off?: boolean };
type ProviderPolicy = {
  completions?: Record<string, string | boolean>;
  model?: (id: string, api: string) => ModelPolicy;
  anthropicHeaders?: (key?: string) => Record<string, string | null>;
};
const standardCompletions = { supportsDeveloperRole: false, maxTokensField: 'max_tokens', supportsStore: false };
const qwen: ProviderPolicy = { completions: standardCompletions, model: (id, api) => api === 'openai-completions' && /^(qwen|qwq)/.test(id)
  ? { compat: { thinkingFormat: 'qwen', supportsReasoningEffort: false }, efforts: ['medium'], off: !id.includes('thinking') && !id.startsWith('qwq') } : {} };
const glm: ProviderPolicy = { completions: standardCompletions, model: (id, api) => {
  if (api !== 'openai-completions') return {};
  const v53 = /^glm-5[.\-p]3/.test(id), v52 = /^glm-5[.\-p]2/.test(id);
  return { compat: { thinkingFormat: 'zai', supportsReasoningEffort: v52 || v53 }, efforts: v53 ? ['low', 'medium', 'high', 'max'] : v52 ? ['high', 'max'] : ['medium'] };
} };
const minimax: ProviderPolicy = { anthropicHeaders: (key): Record<string, string | null> => key ? { Authorization: `Bearer ${key}`, 'x-api-key': null } : {} };

// Supplier policy is separate from protocol serialization and model capability metadata.
export const chatProviderPolicies: Record<string, ProviderPolicy> = {
  dashscope: qwen, 'dashscope-intl': qwen, zhipu: glm, 'zhipu-code': glm,
  minimax, 'minimax-intl': minimax,
  'kimi-code': { anthropicHeaders: () => ({ 'User-Agent': 'PiAgentUI/0.1' }) },
  deepseek: { completions: standardCompletions, model: (id, api) => {
    if (api !== 'openai-completions') return {};
    const graded = /^deepseek-v[4-9]/.test(id) || id === 'deepseek-flash';
    return { compat: { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true, supportsReasoningEffort: graded },
      efforts: graded ? ['low', 'medium', 'high', 'max'] : ['medium'], off: id !== 'deepseek-reasoner' && !id.includes('thinking') };
  } },
  moonshot: { completions: standardCompletions, model: (id, api) => {
    if (api !== 'openai-completions') return {};
    const k3 = /^kimi-k3(?:-|$)/.test(id);
    return { compat: { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true, supportsReasoningEffort: k3 },
      efforts: k3 ? ['low', 'high', 'max'] : ['medium'], off: !id.includes('thinking') && id !== 'kimi-k2.5' };
  } },
  openrouter: { completions: { thinkingFormat: 'openrouter', sessionAffinityFormat: 'openrouter' } },
  openai: { model: (id, api) => ['openai-completions', 'openai-responses'].includes(api) ? {
    efforts: /^gpt-(?:5\.[6-9]|6)/.test(id) ? ['low', 'medium', 'high', 'xhigh', 'max'] : /^gpt-5[.\-]/.test(id) ? ['low', 'medium', 'high', 'xhigh'] : undefined,
    off: !id.startsWith('gpt-6-astra')
  } : {} },
  ...Object.fromEntries(['volcengine', 'siliconflow', 'tencent', 'baidu', 'mistral', 'deepinfra'].map(id => [id, { completions: standardCompletions }]))
};

export function resolveChatProviderPolicy(profile: string, api: string, modelId: string) {
  const policy = chatProviderPolicies[profile];
  const model = policy?.model?.(modelId.toLowerCase(), api) ?? {};
  return { ...model, compat: { ...(api === 'openai-completions' ? policy?.completions : {}), ...model.compat } };
}
