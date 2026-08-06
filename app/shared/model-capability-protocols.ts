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
    { id: "google-generative-ai", label: "Google Generative AI" }
  ],
  videoGeneration: [
    { id: "openai-video-async", label: "OpenAI-compatible Video" }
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
