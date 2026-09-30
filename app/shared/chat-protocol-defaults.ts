import { providerProfile } from './provider-profiles.ts';

export type ChatConnection = { profile?: string; baseUrl: string; api: string };
export type ChatThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ChatThinkingMap = Partial<Record<ChatThinkingLevel, string | null>>;
export type ChatModelDeclaration = { id: string; reasoning: boolean; thinkingCompat?: string; thinkingLevelMap?: ChatThinkingMap };

// Explicit overrides are applied after these defaults. No connection or credential is changed.
export function chatProtocolDefaults(connection: ChatConnection, model: ChatModelDeclaration) {
  const profile = providerProfile(connection).id;
  const id = model.id.toLowerCase();
  const compat: Record<string, string | boolean> = { [connection.api === "anthropic-messages" ? "supportsStrictTools" : "supportsStrictMode"]: false };
  let efforts: ChatThinkingLevel[] | undefined;
  let off = true;
  if (connection.api === 'openai-completions') {
    if (['dashscope', 'dashscope-intl', 'moonshot', 'zhipu', 'zhipu-code', 'deepseek', 'volcengine', 'siliconflow', 'tencent', 'baidu', 'mistral', 'deepinfra'].includes(profile)) {
      compat.supportsDeveloperRole = false;
      compat.maxTokensField = 'max_tokens';
      compat.supportsStore = false;
    }
    if ((profile === 'dashscope' || profile === 'dashscope-intl') && /^(qwen|qwq)/.test(id)) {
      compat.thinkingFormat = 'qwen';
      compat.supportsReasoningEffort = false;
      efforts = ['medium']; // The endpoint exposes a thinking switch, not effort levels.
      off = !id.includes('thinking') && !id.startsWith('qwq');
    } else if (profile === 'deepseek') {
      compat.thinkingFormat = 'deepseek';
      compat.requiresReasoningContentOnAssistantMessages = true;
      const graded = /^deepseek-v[4-9]/.test(id) || id === 'deepseek-flash';
      compat.supportsReasoningEffort = graded;
      efforts = graded ? ['low', 'medium', 'high', 'max'] : ['medium'];
      off = id !== 'deepseek-reasoner' && !id.includes('thinking');
    } else if (profile === 'zhipu' || profile === 'zhipu-code') {
      compat.thinkingFormat = 'zai';
      const glm53 = /^glm-5[.\-p]3/.test(id);
      const glm52 = /^glm-5[.\-p]2/.test(id);
      compat.supportsReasoningEffort = glm52 || glm53;
      efforts = glm53 ? ['low', 'medium', 'high', 'max'] : glm52 ? ['high', 'max'] : ['medium'];
    } else if (profile === 'moonshot') {
      compat.thinkingFormat = 'deepseek';
      compat.requiresReasoningContentOnAssistantMessages = true;
      const k3 = /^kimi-k3(?:-|$)/.test(id);
      compat.supportsReasoningEffort = k3;
      efforts = k3 ? ['low', 'high', 'max'] : ['medium'];
      off = !id.includes('thinking') && id !== 'kimi-k2.5';
    } else if (profile === 'openrouter') {
      compat.thinkingFormat = 'openrouter';
      compat.sessionAffinityFormat = 'openrouter';
    }
  }
  if (profile === 'openai' && ['openai-completions', 'openai-responses'].includes(connection.api)) {
    if (/^gpt-(?:5\.[6-9]|6)/.test(id)) efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    else if (/^gpt-5[.\-]/.test(id)) efforts = ['low', 'medium', 'high', 'xhigh'];
    if (id.startsWith('gpt-6-astra')) off = false;
  }
  if (connection.api === 'openai-completions' && model.thinkingCompat && model.thinkingCompat !== compat.thinkingFormat) {
    // A manual wire-format override also replaces its inferred effort vocabulary.
    compat.thinkingFormat = model.thinkingCompat;
    compat.supportsReasoningEffort = !['qwen-chat-template', 'chat-template', 'ant-ling'].includes(model.thinkingCompat);
    efforts = undefined;
    off = true;
  }
  // Unknown routes retain the transport's ordinary levels; extended levels need a declaration.
  const thinkingLevelMap: ChatThinkingMap = { off: off ? 'none' : null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null };
  if (efforts) for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
    thinkingLevelMap[level] = efforts.includes(level) ? level : null;
  }
  if (!model.reasoning) return { compat, thinkingLevelMap: { off: 'off' } as ChatThinkingMap };
  return { compat, thinkingLevelMap: { ...thinkingLevelMap, ...model.thinkingLevelMap } };
}

export function automaticChatHeaders(connection: ChatConnection, apiKey?: string): Record<string, string | null> {
  if (connection.api !== 'anthropic-messages') return {};
  const profile = providerProfile(connection).id;
  if ((profile === 'minimax' || profile === 'minimax-intl') && apiKey) {
    return { Authorization: `Bearer ${apiKey}`, 'x-api-key': null };
  }
  if (profile === 'kimi-code') return { 'User-Agent': 'PiAgentUI/0.1' };
  return {};
}

export function clampChatThinkingLevel(map: ChatThinkingMap | undefined, requested: ChatThinkingLevel): ChatThinkingLevel {
  const levels: ChatThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const available = levels.filter(level => map?.[level] !== null && (!['xhigh', 'max'].includes(level) || typeof map?.[level] === 'string'));
  if (available.includes(requested)) return requested;
  const floor = requested === 'off' ? 0 : 1;
  for (let i = levels.indexOf(requested) - 1; i >= floor; i--) if (available.includes(levels[i]!)) return levels[i]!;
  return available.find(level => requested === 'off' || level !== 'off') ?? 'off';
}
