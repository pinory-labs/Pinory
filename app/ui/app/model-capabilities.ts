import type { ModelCapabilityKind } from "./types";

export type CapabilityTab = {
  id: ModelCapabilityKind;
  label: string;
};

export const capabilityManagerTabs: CapabilityTab[] = [
  { id: "imageGeneration", label: "图片生成" },
  { id: "videoGeneration", label: "视频生成" },
  { id: "textToSpeech", label: "文字转语音" },
  { id: "speechToText", label: "语音转文字" },
  { id: "embedding", label: "Embedding" }
];

export const capabilityKindLabels: Record<ModelCapabilityKind, string> = {
  embedding: "Embedding",
  imageGeneration: "图片生成",
  videoGeneration: "视频生成",
  textToSpeech: "文字转语音",
  speechToText: "语音转文字"
};

export const capabilityKindDescriptions: Record<ModelCapabilityKind, string> = {
  embedding: "知识库、记忆等检索能力使用",
  imageGeneration: "对话、Skill 或插件可通过图片生成工具使用",
  videoGeneration: "对话、Skill 或插件可通过视频生成工具使用",
  textToSpeech: "对话、Skill 或插件可通过朗读、配音工具使用",
  speechToText: "对话、Skill 或插件可通过音频转写工具使用"
};

export const capabilityApiOptions: Record<ModelCapabilityKind, Array<{ id: string; label: string }>> = {
  embedding: [
    { id: "openai-embeddings", label: "OpenAI-compatible Embeddings" },
    { id: "custom-http", label: "自定义 HTTP" },
    { id: "plugin-provider", label: "插件 Provider" }
  ],
  imageGeneration: [
    { id: "openai-images", label: "OpenAI-compatible Images" },
    { id: "google-generative-ai", label: "Google Generative AI" },
    { id: "pi-ai-images", label: "pi-ai Images" },
    { id: "plugin-provider", label: "插件 Provider" },
    { id: "custom-http", label: "自定义 HTTP" }
  ],
  videoGeneration: [
    { id: "openai-video-async", label: "OpenAI-compatible Video" },
    { id: "plugin-provider", label: "插件 Provider" },
    { id: "custom-http", label: "自定义 HTTP" }
  ],
  textToSpeech: [
    { id: "openai-audio-speech", label: "OpenAI-compatible Speech" },
    { id: "plugin-provider", label: "插件 Provider" },
    { id: "custom-http", label: "自定义 HTTP" }
  ],
  speechToText: [
    { id: "openai-audio-transcriptions", label: "OpenAI-compatible Transcriptions" },
    { id: "plugin-provider", label: "插件 Provider" },
    { id: "custom-http", label: "自定义 HTTP" }
  ]
};

export const imageResponseModeOptions: Array<{ id: string; label: string }> = [
  { id: "auto", label: "自动（推荐，不发送额外返回格式参数）" },
  { id: "response-format-b64", label: "顶层 response_format=b64_json" },
  { id: "response-format-url", label: "顶层 response_format=url" },
  { id: "extra-body-url", label: "extra_body.response_format=url" },
  { id: "extra-body-b64", label: "extra_body.response_format=b64_json" },
  { id: "return-base64", label: "return_base64=true" }
];

export const videoCreateEndpointModeOptions: Array<{ id: string; label: string }> = [
  { id: "auto", label: "自动（推荐，优先 /videos，必要时回退 /videos/generations）" },
  { id: "videos", label: "/videos" },
  { id: "videos-generations", label: "/videos/generations" }
];

export const speechFormatModeOptions: Array<{ id: string; label: string }> = [
  { id: "auto", label: "自动（推荐，仅用户指定格式时发送）" },
  { id: "always", label: "始终发送 response_format" },
  { id: "never", label: "不发送 response_format" }
];

export const transcriptionFormatModeOptions: Array<{ id: string; label: string }> = [
  { id: "auto", label: "自动（推荐，不发送 response_format）" },
  { id: "always", label: "发送 response_format=json" },
  { id: "never", label: "不发送 response_format" }
];

export function defaultCapabilityInput(kind: ModelCapabilityKind): string[] {
  if (kind === "speechToText") return ["audio"];
  if (kind === "imageGeneration" || kind === "videoGeneration") return ["text", "image"];
  return ["text"];
}

export function defaultCapabilityOutput(kind: ModelCapabilityKind): string[] {
  if (kind === "embedding") return ["embedding"];
  if (kind === "imageGeneration") return ["image"];
  if (kind === "videoGeneration") return ["video"];
  if (kind === "textToSpeech") return ["audio"];
  return ["text"];
}
