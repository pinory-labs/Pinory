import type { ModelCapabilityKind } from "./types";
import type { InterfaceMessage } from "./interface-messages.ts";
import { capabilityProtocolOptions } from "../../shared/model-capability-protocols.ts";

export const capabilityWords = {
  imageGeneration: ["modelKindImage", "modelKindImageHint"],
  videoGeneration: ["modelKindVideo", "modelKindVideoHint"],
  textToSpeech: ["modelKindSpeech", "modelKindSpeechHint"],
  speechToText: ["modelKindTranscription", "modelKindTranscriptionHint"],
  embedding: ["modelKindEmbedding", "modelKindEmbeddingHint"],
} as const satisfies Record<ModelCapabilityKind, readonly [InterfaceMessage, InterfaceMessage]>;

export const capabilityManagerTabs = (Object.keys(capabilityWords) as ModelCapabilityKind[]).map(id => ({ id }));

export const capabilityApiOptions: Record<ModelCapabilityKind, Array<{ id: string; label: string }>> = {
  embedding: [...capabilityProtocolOptions.embedding],
  imageGeneration: [...capabilityProtocolOptions.imageGeneration],
  videoGeneration: [...capabilityProtocolOptions.videoGeneration],
  textToSpeech: [...capabilityProtocolOptions.textToSpeech],
  speechToText: [...capabilityProtocolOptions.speechToText]
};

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
