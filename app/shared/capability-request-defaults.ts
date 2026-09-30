import type { CapabilityProtocolKind } from "./model-capability-protocols.ts";
import type { GenerationParameters } from "./media-capabilities.ts";

export type CapabilityRequestDefaults = GenerationParameters & {
  voice?: string;
  language?: string;
  prompt?: string;
  speed?: number; instructions?: string; consentAttestation?: string;
  sampleRate?: number; bitRate?: number; optimizeStreamingLatency?: number; textNormalization?: boolean;
  volume?: number; pitch?: number; emotion?: string; groupId?: string; diarize?: boolean; tagAudioEvents?: boolean;
};

const defaultFields: Record<CapabilityProtocolKind, readonly string[]> = {
  embedding: [],
  imageGeneration: ["size", "quality", "format", "aspectRatio", "background", "outputCompression", "seed", "negativePrompt", "count", "creativity", "upscale", "nativeParameters"],
  videoGeneration: ["size", "quality", "aspectRatio", "durationSeconds", "audio", "seed", "negativePrompt", "nativeParameters"],
  textToSpeech: ["voice", "format", "speed", "instructions", "language", "consentAttestation", "sampleRate", "bitRate", "optimizeStreamingLatency", "textNormalization", "volume", "pitch", "emotion", "groupId"],
  speechToText: ["language", "prompt", "diarize", "tagAudioEvents", "textNormalization"]
};
export const speechAudioFormats = ["mp3", "opus", "aac", "flac", "wav", "pcm"] as const;

export function readCapabilityRequestDefaults(value: unknown, kind?: CapabilityProtocolKind): CapabilityRequestDefaults | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("defaults 必须是对象");
  const allowed = kind ? defaultFields[kind] : Object.values(defaultFields).flat();
  const result: CapabilityRequestDefaults = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!allowed.includes(key)) throw new Error(`当前功能不支持默认参数 ${key}`);
    if (key === "nativeParameters") {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("nativeParameters 必须是对象");
      result.nativeParameters = structuredClone(raw) as CapabilityRequestDefaults["nativeParameters"];
    } else if (["audio", "upscale", "textNormalization", "diarize", "tagAudioEvents"].includes(key)) {
      if (typeof raw !== "boolean") throw new Error(`默认 ${key} 必须是布尔值`);
      Object.assign(result, { [key]: raw });
    } else if (["durationSeconds", "outputCompression", "seed", "count", "speed", "sampleRate", "bitRate", "optimizeStreamingLatency", "volume", "pitch"].includes(key)) {
      if (key === "durationSeconds" && (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0)) throw new Error("默认 durationSeconds 必须是正数");
      if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(`默认 ${key} 必须是有限数值`);
      if (["durationSeconds", "count", "speed", "sampleRate", "bitRate"].includes(key) && raw <= 0) throw new Error(`默认 ${key} 必须是正数`);
      Object.assign(result, { [key]: raw });
    } else {
      if (typeof raw !== "string") throw new Error(`默认 ${key} 必须是字符串`);
      let normalized = raw.trim();
      if (!normalized) continue;
      if (kind === "textToSpeech" && key === "format") {
        normalized = normalized.toLowerCase();
        if (!speechAudioFormats.includes(normalized as typeof speechAudioFormats[number])) throw new Error("默认语音格式无效");
      }
      Object.assign(result, { [key]: normalized });
    }
  }
  return Object.keys(result).length ? result : undefined;
}

/** Merge once at the tool boundary, before protocol adaptation and task deduplication. */
export function mergeCapabilityRequestDefaults(defaults: CapabilityRequestDefaults | undefined, requested: Record<string, unknown>): Record<string, unknown> {
  const result = { ...requested };
  if (defaults?.nativeParameters || requested.nativeParameters) {
    const native = { ...defaults?.nativeParameters };
    for (const [key, value] of Object.entries(requested.nativeParameters as object ?? {})) {
      if (value !== undefined && (typeof value !== "string" || value.trim())) Object.assign(native, { [key]: value });
    }
    result.nativeParameters = native;
  }
  for (const [key, value] of Object.entries(defaults ?? {})) {
    const explicit = requested[key];
    if (explicit === undefined || (typeof explicit === "string" && !explicit.trim())) result[key] = value;
  }
  return result;
}
