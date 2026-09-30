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
    { id: "agnes-images", label: "Agnes Images（JSON 参考图）" },
    { id: "google-generative-ai", label: "Google Generative AI" }
  ],
  videoGeneration: [
    { id: "openai-video-async", label: "兼容视频 JSON（image 字段）" },
    { id: "openai-videos", label: "OpenAI Videos（文件上传）" },
    { id: "agnes-video-async", label: "Agnes Video" }
  ],
  textToSpeech: [
    { id: "openai-audio-speech", label: "OpenAI-compatible Speech" }
  ],
  speechToText: [
    { id: "openai-audio-transcriptions", label: "OpenAI-compatible Transcriptions" }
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
  return { operations: ["text", "reference"], firstFrame: false, lastFrame: false, referenceFormat: "auto" };
}

export function normalizeReferenceImageFormat(value: unknown): ReferenceImageFormat {
  return value === "url" || value === "data-url" ? value : "auto";
}

export function normalizeMediaOperations(value: unknown): MediaOperation[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is MediaOperation =>
    item === "text" || item === "reference" || item === "keyframe"))] : [];
}
