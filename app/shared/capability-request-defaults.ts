import type { CapabilityProtocolKind } from "./model-capability-protocols.ts";
import type { GenerationParameters } from "./media-capabilities.ts";

export type CapabilityRequestDefaults = GenerationParameters & {
  voice?: string;
  language?: string;
  prompt?: string;
};

const defaultFields: Record<CapabilityProtocolKind, readonly string[]> = {
  embedding: [],
  imageGeneration: ["size", "quality", "format", "aspectRatio"],
  videoGeneration: ["size", "aspectRatio", "durationSeconds"],
  textToSpeech: ["voice", "format"],
  speechToText: ["language", "prompt"]
};
export const speechAudioFormats = ["mp3", "opus", "aac", "flac", "wav", "pcm"] as const;

export function readCapabilityRequestDefaults(value: unknown, kind?: CapabilityProtocolKind): CapabilityRequestDefaults | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("defaults 必须是对象");
  const allowed = kind ? defaultFields[kind] : Object.values(defaultFields).flat();
  const result: CapabilityRequestDefaults = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!allowed.includes(key)) throw new Error(`当前功能不支持默认参数 ${key}`);
    if (key === "durationSeconds") {
      if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) throw new Error("默认 durationSeconds 必须是正数");
      result.durationSeconds = raw;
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
  for (const [key, value] of Object.entries(defaults ?? {})) {
    const explicit = requested[key];
    if (explicit === undefined || (typeof explicit === "string" && !explicit.trim())) result[key] = value;
  }
  return result;
}
