export const capabilityProtocolKinds = [
  "embedding",
  "imageGeneration",
  "videoGeneration",
  "textToSpeech",
  "speechToText"
] as const;

export type CapabilityProtocolKind = typeof capabilityProtocolKinds[number];

export type CapabilityProtocolOption = {
  id: string;
  label: string;
};

export const capabilityProtocolOptions = {
  embedding: [
    { id: "openai-embeddings", label: "OpenAI-compatible Embeddings" }
  ],
  imageGeneration: [
    { id: "openai-images", label: "OpenAI-compatible Images" },
    { id: "openai-images-text", label: "Images API · 文字生成" },
    { id: "openai-responses-images", label: "OpenAI Responses · 图片工具" },
    { id: "dashscope-images", label: "百炼图片 · 多模态接口" },
    { id: "dashscope-images-async", label: "百炼图片 · 异步文生图" },
    { id: "volcengine-images", label: "火山方舟 · Images API" },
    { id: "zhipu-images", label: "智谱 · Images API" },
    { id: "openrouter-images", label: "OpenRouter Images API" },
    { id: "openrouter-image-chat", label: "OpenRouter / Nous 图片 Chat API" },
    { id: "fal-images", label: "FAL Images（模型专用接口）" },
    { id: "xai-images", label: "xAI Images（JSON 编辑）" },
    { id: "krea-images", label: "Krea Images（异步任务）" },
    { id: "agnes-images", label: "Agnes Images（JSON 参考图）" },
    { id: "google-generative-ai", label: "Google Generative AI" }
  ],
  videoGeneration: [
    { id: "openai-video-async", label: "兼容视频 JSON（image 字段）" },
    { id: "dashscope-videos", label: "百炼 · 视频任务" },
    { id: "volcengine-videos", label: "火山方舟 · 视频任务" },
    { id: "zhipu-videos", label: "智谱 · 视频任务" },
    { id: "openai-videos", label: "OpenAI Videos（文件上传）" },
    { id: "agnes-video-async", label: "Agnes Video" },
    { id: "openai-videos-json", label: "OpenAI-compatible Videos JSON（DeepInfra）" },
    { id: "openrouter-videos", label: "OpenRouter Videos API" },
    { id: "fal-videos", label: "FAL Videos（模型专用接口）" },
    { id: "xai-videos", label: "xAI Videos" }
  ],
  textToSpeech: [
    { id: "openai-audio-speech", label: "OpenAI-compatible Speech（含 DeepInfra）" },
    { id: "elevenlabs-speech", label: "ElevenLabs Speech" },
    { id: "xai-speech", label: "xAI Speech" },
    { id: "minimax-speech", label: "MiniMax Speech（t2a_v2）" },
    { id: "minimax-speech-legacy", label: "MiniMax Speech（旧版原始音频）" },
    { id: "mistral-speech", label: "Mistral Speech" },
    { id: "google-speech", label: "Google Gemini Speech" }
  ],
  speechToText: [
    { id: "openai-audio-transcriptions", label: "OpenAI-compatible Transcriptions（含 Groq / DeepInfra）" },
    { id: "mistral-transcriptions", label: "Mistral Transcriptions" },
    { id: "xai-transcriptions", label: "xAI Transcriptions" },
    { id: "elevenlabs-transcriptions", label: "ElevenLabs Scribe" }
  ]
} as const satisfies Record<CapabilityProtocolKind, readonly CapabilityProtocolOption[]>;

export type CapabilityProtocolId<Kind extends CapabilityProtocolKind> =
  typeof capabilityProtocolOptions[Kind][number]["id"];

export const defaultCapabilityProtocols: Record<CapabilityProtocolKind, string> = {
  embedding: "openai-embeddings",
  imageGeneration: "openai-images",
  videoGeneration: "openai-video-async",
  textToSpeech: "openai-audio-speech",
  speechToText: "openai-audio-transcriptions"
};

export function isSupportedCapabilityProtocol(kind: CapabilityProtocolKind, api: string): boolean {
  return capabilityProtocolOptions[kind].some((option) => option.id === api.trim());
}

export function supportedCapabilityProtocolIds(kind: CapabilityProtocolKind): string[] {
  return capabilityProtocolOptions[kind].map((option) => option.id);
}

export type MediaOperation = "text" | "reference" | "keyframe";
export type ReferenceImageFormat = "auto" | "data-url" | "url";
export const mediaOperationOptions = {
  imageGeneration: [{ id: "text", label: "文字生成" }, { id: "reference", label: "参考图 / 图片编辑" }],
  videoGeneration: [{ id: "text", label: "文字生成" }, { id: "reference", label: "内容 / 风格参考图" }, { id: "keyframe", label: "首帧 / 尾帧" }]
} as const;

// Protocol contracts, never model-name heuristics. Model declarations may narrow them.
export function mediaProtocolCapabilities(api: string): {
  operations: MediaOperation[]; firstFrame: boolean; lastFrame: boolean; referenceFormat: ReferenceImageFormat; aspectRatioInSize?: boolean;
} {
  if (api === "openai-videos") return { operations: ["text", "keyframe"], firstFrame: true, lastFrame: false, referenceFormat: "auto", aspectRatioInSize: true };
  if (api === "agnes-video-async") return { operations: ["text", "reference", "keyframe"], firstFrame: true, lastFrame: true, referenceFormat: "url" };
  if (api === "openai-images-text") return { operations: ["text"], firstFrame: false, lastFrame: false, referenceFormat: "auto" };
  if (["zhipu-images", "dashscope-images-async"].includes(api)) return { operations: ["text"], firstFrame: false, lastFrame: false, referenceFormat: "auto" };
  if (["dashscope-videos", "zhipu-videos"].includes(api)) return { operations: ["text", "keyframe"], firstFrame: true, lastFrame: false, referenceFormat: "auto" };
  if (api === "volcengine-videos") return { operations: ["text", "reference", "keyframe"], firstFrame: true, lastFrame: true, referenceFormat: "auto" };
  if (api === "openrouter-videos") return { operations: ["text", "reference", "keyframe"], firstFrame: true, lastFrame: true, referenceFormat: "auto" };
  if (["xai-videos", "fal-videos", "openai-videos-json"].includes(api)) return { operations: ["text", "reference", "keyframe"], firstFrame: true, lastFrame: false, referenceFormat: "auto" };
  return { operations: ["text", "reference"], firstFrame: false, lastFrame: false, referenceFormat: "auto" };
}

export function normalizeReferenceImageFormat(value: unknown): ReferenceImageFormat {
  return value === "url" || value === "data-url" ? value : "auto";
}

export function normalizeMediaOperations(value: unknown): MediaOperation[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is MediaOperation =>
    item === "text" || item === "reference" || item === "keyframe"))] : [];
}
