import { defaultCapabilityProtocols, type CapabilityProtocolKind } from './model-capability-protocols.ts';
import type { MediaModelCapabilities } from './media-capabilities.ts';

export type ProviderProfile = {
  id: string; label: string; baseUrl: string; chatApi: string;
  supportsChat?: boolean;
  capabilities: Partial<Record<CapabilityProtocolKind, { api: string; baseUrl?: string; modelCapabilities?: MediaModelCapabilities }>>;
};
const compatible = { embedding: { api: 'openai-embeddings' }, imageGeneration: { api: 'openai-images' },
  videoGeneration: { api: 'openai-video-async' }, textToSpeech: { api: 'openai-audio-speech' }, speechToText: { api: 'openai-audio-transcriptions' } };
const textImages: NonNullable<ProviderProfile['capabilities']['imageGeneration']> = { api: 'openai-images', modelCapabilities: { operations: ['text'], parameters: { size: {}, quality: false, format: false, background: false, outputCompression: false, count: false } } };

// Profiles select wire protocols and connections. Model declarations select supported inputs and parameters.
export const providerProfiles: ProviderProfile[] = [
  { id: 'custom', label: '自定义 / OpenAI 兼容服务', baseUrl: '', chatApi: 'openai-completions', capabilities: compatible },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', chatApi: 'openai-responses', capabilities: { ...compatible, videoGeneration: { api: 'openai-videos' } } },
  { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com', chatApi: 'anthropic-messages', capabilities: {} },
  { id: 'google', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com', chatApi: 'google-generative-ai', capabilities: { imageGeneration: { api: 'google-generative-ai' }, textToSpeech: { api: 'google-speech' } } },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', chatApi: 'openai-completions', capabilities: { imageGeneration: { api: 'openrouter-images' }, videoGeneration: { api: 'openrouter-videos' } } },
  { id: 'fal', supportsChat: false, label: 'FAL', baseUrl: 'https://queue.fal.run', chatApi: 'openai-completions', capabilities: { imageGeneration: { api: 'fal-images' }, videoGeneration: { api: 'fal-videos' } } },
  { id: 'krea', supportsChat: false, label: 'Krea', baseUrl: 'https://api.krea.ai', chatApi: 'openai-completions', capabilities: { imageGeneration: { api: 'krea-images' } } },
  { id: 'xai', label: 'xAI', baseUrl: 'https://api.x.ai/v1', chatApi: 'openai-completions', capabilities: { imageGeneration: { api: 'xai-images' }, videoGeneration: { api: 'xai-videos' }, textToSpeech: { api: 'xai-speech' }, speechToText: { api: 'xai-transcriptions' } } },
  { id: 'deepinfra', label: 'DeepInfra', baseUrl: 'https://api.deepinfra.com/v1/openai', chatApi: 'openai-completions', capabilities: { ...compatible, imageGeneration: textImages, videoGeneration: { api: 'openai-videos-json' } } },
  { id: 'elevenlabs', supportsChat: false, label: 'ElevenLabs', baseUrl: 'https://api.elevenlabs.io/v1', chatApi: 'openai-completions', capabilities: { textToSpeech: { api: 'elevenlabs-speech' }, speechToText: { api: 'elevenlabs-transcriptions' } } },
  { id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', chatApi: 'openai-completions', capabilities: { textToSpeech: { api: 'mistral-speech' }, speechToText: { api: 'mistral-transcriptions' }, embedding: { api: 'openai-embeddings' } } },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', chatApi: 'openai-completions', capabilities: {} },
  { id: 'dashscope', label: '阿里云百炼 / 通义千问（国内）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', chatApi: 'openai-completions', capabilities: { embedding: { api: 'openai-embeddings' }, imageGeneration: { api: 'dashscope-images', baseUrl: 'https://dashscope.aliyuncs.com/api/v1' }, videoGeneration: { api: 'dashscope-videos', baseUrl: 'https://dashscope.aliyuncs.com/api/v1' } } },
  { id: 'dashscope-intl', label: '阿里云百炼（国际）', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', chatApi: 'openai-completions', capabilities: { imageGeneration: { api: 'dashscope-images', baseUrl: 'https://dashscope-intl.aliyuncs.com/api/v1' }, videoGeneration: { api: 'dashscope-videos', baseUrl: 'https://dashscope-intl.aliyuncs.com/api/v1' } } },
  { id: 'moonshot', label: '月之暗面 / Kimi', baseUrl: 'https://api.moonshot.cn/v1', chatApi: 'openai-completions', capabilities: {} },
  { id: 'kimi-code', label: 'Kimi Code（编程专用）', baseUrl: 'https://api.kimi.com/coding', chatApi: 'anthropic-messages', capabilities: {} },
  { id: 'minimax', label: 'MiniMax（国内）', baseUrl: 'https://api.minimaxi.com/anthropic', chatApi: 'anthropic-messages', capabilities: { textToSpeech: { api: 'minimax-speech', baseUrl: 'https://api.minimaxi.com/v1' } } },
  { id: 'minimax-intl', label: 'MiniMax（国际）', baseUrl: 'https://api.minimax.io/anthropic', chatApi: 'anthropic-messages', capabilities: { textToSpeech: { api: 'minimax-speech', baseUrl: 'https://api.minimax.io/v1' } } },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', chatApi: 'openai-completions', capabilities: { imageGeneration: { api: 'zhipu-images' }, videoGeneration: { api: 'zhipu-videos' }, embedding: { api: 'openai-embeddings' } } },
  { id: 'zhipu-code', label: '智谱 Coding Plan', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', chatApi: 'openai-completions', capabilities: {} },
  { id: 'volcengine', label: '火山方舟 / 豆包', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', chatApi: 'openai-completions', capabilities: { imageGeneration: { api: 'volcengine-images' }, videoGeneration: { api: 'volcengine-videos' }, embedding: { api: 'openai-embeddings' } } },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', chatApi: 'openai-completions', capabilities: { embedding: { api: 'openai-embeddings' }, imageGeneration: textImages, textToSpeech: { api: 'openai-audio-speech' }, speechToText: { api: 'openai-audio-transcriptions' } } },
  { id: 'tencent', label: '腾讯混元', baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', chatApi: 'openai-completions', capabilities: {} },
  { id: 'baidu', label: '百度千帆', baseUrl: 'https://qianfan.baidubce.com/v2', chatApi: 'openai-completions', capabilities: {} },
  { id: 'agnes', label: 'Agnes / 兼容网关', baseUrl: '', chatApi: 'openai-completions', capabilities: { ...compatible, imageGeneration: { api: 'agnes-images' }, videoGeneration: { api: 'agnes-video-async' } } }
];
type ProviderConnection = { profile?: string; baseUrl: string; api?: string };
const clean = (url: string) => url.replace(/\/+$/, '');
export function providerProfile(provider?: ProviderConnection): ProviderProfile {
  return providerProfiles.find(item => item.id === provider?.profile)
    ?? providerProfiles.find(item => item.baseUrl && clean(item.baseUrl) === clean(provider?.baseUrl ?? ''))
    ?? providerProfiles[0]!;
}
export function recommendedCapabilityApi(kind: CapabilityProtocolKind, provider?: ProviderConnection): string {
  const profile = providerProfile(provider);
  return profile.capabilities[kind]?.api ?? defaultCapabilityProtocols[kind];
}
export function capabilityConnectionBaseUrl(kind: CapabilityProtocolKind, provider?: ProviderConnection): string {
  if (!provider) return '';
  const profile = providerProfile(provider);
  // A user-supplied proxy address always wins; never send its credential to a vendor's default host.
  return clean(provider.baseUrl) === clean(profile.baseUrl)
    ? profile.capabilities[kind]?.baseUrl ?? provider.baseUrl : provider.baseUrl;
}
