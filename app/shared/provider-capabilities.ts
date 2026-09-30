import { falImageCatalog, falVideoCatalog, openRouterImageCatalog, openRouterVideoCatalog, kreaImageCatalog } from "./provider-media-catalog.ts";
import type { GenerationParameterRule, MediaModelCapabilities, GenerationParameters } from "./media-capabilities.ts";

// These tables translate Hermes's provider declarations, not model-name substrings.
export type FalImageEntry = {
  size_style: string; sizes: Record<string, string | { width: number; height: number }>; defaults: Record<string, unknown>; supports: string[];
  edit_endpoint?: string; edit_supports?: string[]; max_reference_images?: number; edit_image_param?: string;
};
export type FalVideoEntry = {
  text_endpoint: string | null; image_endpoint: string; aspect_ratios: string[] | null; resolutions: string[] | null;
  durations: number[] | null; duration_enum?: number[]; duration_cap_by_resolution?: Record<string, number>;
  duration_int?: boolean; duration_suffix?: string; resolution_aliases?: Record<string, string>;
  image_param_key?: string; image_drop_keys?: string[]; audio_param_key?: string; static_payload?: Record<string, unknown>;
  audio: boolean; negative: boolean; seed: boolean;
};
export const falImages = falImageCatalog as Record<string, FalImageEntry>;
export const falVideos = falVideoCatalog as Record<string, FalVideoEntry>;
export function falVideoFamily(id: string): FalVideoEntry | undefined {
  return falVideos[id] ?? Object.values(falVideos).find(entry => entry.text_endpoint === id || entry.image_endpoint === id);
}
export function falImageModel(id: string): FalImageEntry | undefined {
  return falImages[id] ?? Object.values(falImages).find(entry => entry.edit_endpoint === id);
}
export const kreaImages = kreaImageCatalog as Record<string, { path: string }>;
const strings = (values?: string[] | null): GenerationParameterRule | false => values?.length ? { values } : false;
const ratioRules = { values: ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3"] };
const allImageParams: NonNullable<MediaModelCapabilities["parameters"]> = {
  size: {}, aspectRatio: {}, quality: {}, format: {}, background: {}, outputCompression: { minimum: 0, maximum: 100 },
  seed: {}, count: { minimum: 1 }, creativity: {}, upscale: {}
};
const allVideoParams: NonNullable<MediaModelCapabilities["parameters"]> = {
  size: {}, aspectRatio: {}, durationSeconds: { minimum: 1 }, seed: {}, negativePrompt: {}, audio: {}
};

export function providerMediaCapabilities(api: string, id?: string): MediaModelCapabilities | undefined {
  if (api === "openai-responses-images") return { maxInputImages: 16, parameters: {
    size: { values: ["auto", "1024x1024", "1024x1536", "1536x1024"] }, quality: { values: ["auto", "low", "medium", "high"] },
    format: { values: ["png", "jpeg", "webp"] }, background: { values: ["auto", "opaque", "transparent"] }, outputCompression: { minimum: 0, maximum: 100 }
  } };
  if (api === "dashscope-images") return {
    operations: id && ["qwen-image", "qwen-image-plus", "qwen-image-max"].includes(id) ? ["text"] : ["text", "reference"],
    maxInputImages: 3, parameters: { size: {}, seed: { minimum: 0, maximum: 2147483647 }, count: { minimum: 1, maximum: id && ["qwen-image", "qwen-image-plus", "qwen-image-max"].includes(id) ? 1 : 6 }, negativePrompt: {} }
  };
  if (api === "dashscope-images-async") return { operations: ["text"], parameters: { size: {}, seed: {}, count: { minimum: 1, maximum: 4 }, negativePrompt: {} } };
  if (api === "volcengine-images") return { maxInputImages: 14, parameters: { size: {}, seed: { minimum: -1, maximum: 2147483647 } } };
  if (api === "zhipu-images") return { operations: ["text"], parameters: { size: {} } };
  if (api === "dashscope-videos") {
    const imageOnly = id && ["wan2.6-i2v", "wan2.5-i2v-preview", "wan2.2-i2v-flash", "wan2.2-i2v-plus"].includes(id);
    const textOnly = id && ["wan2.6-t2v", "wan2.5-t2v-preview"].includes(id);
    return { operations: imageOnly ? ["keyframe"] : textOnly ? ["text"] : ["text", "keyframe"], maxInputImages: 1,
      parameters: { size: imageOnly ? { values: ["480P", "720P", "1080P"] } : {}, durationSeconds: { minimum: 1, maximum: 15 }, seed: {}, negativePrompt: {}, audio: {} } };
  }
  if (api === "volcengine-videos") return { maxInputImages: 9, parameters: { size: { values: ["480p", "720p", "1080p"] },
    aspectRatio: { values: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"] }, durationSeconds: { minimum: 2, maximum: 15 }, seed: { minimum: -1, maximum: 4294967295 }, audio: {} } };
  if (api === "zhipu-videos") return { maxInputImages: 1, parameters: { size: {}, durationSeconds: { values: [5, 10] }, quality: { values: ["speed", "quality"] }, audio: {} } };
  if (api === "openai-images-text") return { operations: ["text"], parameters: { size: {} } };
  if (api === "openrouter-image-chat") return { maxInputImages: 3, parameters: { aspectRatio: { values: ["16:9", "9:16", "1:1"] } } };
  if (api === "xai-images") return { maxInputImages: 3, parameters: { size: { values: ["1k", "2k"] }, aspectRatio: { values: ["16:9", "9:16", "1:1"] } } };
  if (api === "krea-images") return { maxInputImages: 10, parameters: {
    size: { values: ["1K"] }, aspectRatio: { values: ["1:1", "4:3", "3:2", "16:9", "2.35:1", "4:5", "2:3", "9:16"] },
    creativity: { values: ["raw", "low", "medium", "high"] }, seed: {}, upscale: {}
  } };
  if (api === "openrouter-images") {
    if (!id) return { parameters: allImageParams };
    const entry = (openRouterImageCatalog as Record<string, {
      aspect_ratios: string[]; resolutions: string[]; quality: string[]; background: string[]; output_format: string[];
      compression: boolean; seed: boolean; max_n: number; max_refs: number;
    }>)[id];
    return { maxInputImages: entry?.max_refs ?? 16, parameters: {
      size: strings(entry?.resolutions), aspectRatio: strings(entry?.aspect_ratios), quality: strings(entry?.quality),
      format: strings(entry?.output_format), background: strings(entry?.background),
      outputCompression: entry?.compression ? { minimum: 0, maximum: 100 } : false,
      seed: entry?.seed ? {} : false, count: { minimum: 1, maximum: entry?.max_n ?? 1 }, creativity: false, upscale: false
    } };
  }
  if (api === "fal-images") {
    if (!id) return { parameters: allImageParams };
    const entry = falImageModel(id);
    if (!entry) return { operations: [], parameters: Object.fromEntries(Object.keys(allImageParams).map(key => [key, false])) };
    const supports = new Set(entry.supports);
    return { operations: entry.edit_endpoint ? ["text", "reference"] : ["text"], maxInputImages: entry.max_reference_images,
      parameters: {
        size: supports.has("resolution") ? {} : supports.has("image_size") ? { values: Object.values(entry.sizes).map(value => typeof value === "string" ? value : `${value.width}x${value.height}`) } : false,
        aspectRatio: supports.has("aspect_ratio") ? { values: Object.values(entry.sizes).filter((value): value is string => typeof value === "string") } : false,
        quality: supports.has("quality") ? {} : false, format: supports.has("output_format") ? {} : false,
        background: supports.has("background") ? {} : false, seed: supports.has("seed") ? {} : false,
        outputCompression: supports.has("output_compression") ? { minimum: 0, maximum: 100 } : false,
        count: supports.has("num_images") ? { minimum: 1 } : false,
        creativity: supports.has("creativity") ? {} : false, upscale: {}
      } };
  }
  if (api === "openai-videos-json") return { maxInputImages: 1, parameters: {
    size: { values: ["480p", "720p", "1080p"] }, aspectRatio: { values: ["16:9", "9:16", "1:1"] },
    durationSeconds: { minimum: 1, maximum: 10 }, negativePrompt: {}, seed: {}
  } };
  if (api === "xai-videos") return { maxInputImages: 7, parameters: {
    size: { values: ["480p", "720p"] }, aspectRatio: ratioRules, durationSeconds: { minimum: 1, maximum: 15 }
  } };
  if (api === "openrouter-videos") {
    if (!id) return { parameters: allVideoParams };
    const entry = openRouterVideoCatalog.find(entry => entry.id === id);
    // Unknown models can use the endpoint's basic fields; optional toggles require a catalog declaration.
    return { maxInputImages: 3, ...(entry ? { frameImages: entry.supported_frame_images as ("first_frame" | "last_frame")[] } : {}), parameters: {
      size: entry ? { values: entry.supported_resolutions } : {}, aspectRatio: entry ? { values: entry.supported_aspect_ratios } : {},
      durationSeconds: entry ? { values: entry.supported_durations } : { minimum: 1 },
      audio: entry?.generate_audio ? {} : false, seed: entry?.seed ? {} : false, negativePrompt: false
    } };
  }
  if (api === "fal-videos") {
    if (!id) return { parameters: allVideoParams };
    const entry = falVideoFamily(id);
    if (!entry) return { operations: [], parameters: Object.fromEntries(Object.keys(allVideoParams).map(key => [key, false])) };
    return { operations: entry.text_endpoint ? ["text", "reference", "keyframe"] : ["reference", "keyframe"], maxInputImages: 1, durationMaxBySize: entry.duration_cap_by_resolution, resolutionAliases: entry.resolution_aliases,
      parameters: { size: strings(entry.resolutions), aspectRatio: strings(entry.aspect_ratios),
        durationSeconds: entry.duration_enum ? { values: entry.duration_enum } : entry.durations ? { minimum: entry.durations[0], maximum: entry.durations[1] } : false,
        audio: entry.audio ? {} : false, negativePrompt: entry.negative ? {} : false, seed: entry.seed ? {} : false } };
  }
  return undefined;
}

export function openRouterVideoCapabilities(entry: Record<string, unknown>): MediaModelCapabilities {
  const durations = Array.isArray(entry.supported_durations) ? entry.supported_durations.filter((value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0) : [];
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && !!item) : [];
  const frames = strings(entry.supported_frame_images).filter((item): item is "first_frame" | "last_frame" => item === "first_frame" || item === "last_frame");
  return { operations: frames.length ? ["text", "reference", "keyframe"] : ["text"], maxInputImages: 3, frameImages: frames,
    parameters: {
      size: strings(entry.supported_resolutions).length ? { values: strings(entry.supported_resolutions), numericValues: { "1K": 1024, "2K": 1440, "4K": 2160 } } : {},
      aspectRatio: strings(entry.supported_aspect_ratios).length ? { values: strings(entry.supported_aspect_ratios) } : {},
      durationSeconds: durations.length ? { values: durations } : { minimum: 1, maximum: 30 },
      audio: entry.generate_audio ? {} : false, seed: entry.seed ? {} : false, negativePrompt: false
    } };
}

export function catalogModelIds(api: string): string[] | undefined {
  if (api === "dashscope-images") return ["qwen-image-plus", "qwen-image-max", "qwen-image-2.0-pro", "qwen-image-edit-plus"];
  if (api === "dashscope-images-async") return ["wanx2.1-t2i-turbo", "wanx2.1-t2i-plus"];
  if (api === "dashscope-videos") return ["wan2.6-t2v", "wan2.6-i2v", "wan2.5-t2v-preview", "wan2.5-i2v-preview"];
  if (api === "zhipu-images") return ["glm-image", "cogview-4", "cogview-3-flash"];
  if (api === "zhipu-videos") return ["cogvideox-3", "cogvideox-2", "cogvideox"];
  if (api === "fal-images") return Object.keys(falImages);
  if (api === "fal-videos") return Object.keys(falVideos);
  if (api === "krea-images") return Object.keys(kreaImages);
  return undefined;
}

export function adaptMediaInputParameters(api: string, id: string, generation: GenerationParameters, hasImages: boolean, notes?: string[]): GenerationParameters {
  if (!hasImages) return generation;
  const result = { ...generation, ...(generation.nativeParameters ? { nativeParameters: { ...generation.nativeParameters } } : {}) };
  const fields: Record<string, string> = { size: "image_size", aspectRatio: "aspect_ratio", quality: "quality", format: "output_format", background: "background", outputCompression: "output_compression", seed: "seed", count: "num_images", creativity: "creativity" };
  const remove = (key: keyof GenerationParameters) => { if (result[key] !== undefined) { delete result[key]; notes?.push(`${key} 不受当前图片输入模式支持，已省略`); } };
  if (api === "xai-images") { remove("size"); remove("aspectRatio"); }
  if (api === "fal-images") {
    const entry = falImageModel(id); const supported = entry?.edit_supports ?? [];
    if (entry?.size_style === "aspect_ratio") fields.size = "resolution";
    for (const [key, native] of Object.entries(fields)) if (!supported.includes(native)) remove(key as keyof GenerationParameters);
    for (const key of Object.keys(result.nativeParameters ?? {})) if (!supported.includes(key)) {
      delete result.nativeParameters![key]; notes?.push(`原生参数 ${key} 不受当前图片编辑模式支持，已省略`);
    }
    if (result.nativeParameters && !Object.keys(result.nativeParameters).length) delete result.nativeParameters;
  }
  if (api === "fal-videos") for (const key of falVideoFamily(id)?.image_drop_keys ?? []) {
    if (key === "aspect_ratio") remove("aspectRatio");
    if (key === "resolution") remove("size");
  }
  return result;
}

const commonNativeFields = new Set(["prompt", "image_urls", "image_url", "image_size", "aspect_ratio", "resolution", "quality", "output_format", "background", "output_compression", "seed", "num_images", "creativity"]);
export function nativeParameterRules(api: string, id: string): Record<string, GenerationParameterRule> {
  if (api === "openai-responses-images") return { model: { type: "string" }, input_fidelity: { values: ["low", "high"] }, moderation: { values: ["auto", "low"] } };
  if (api === "dashscope-images" || api === "dashscope-images-async") return { watermark: { type: "boolean" }, prompt_extend: { type: "boolean" } };
  if (api === "dashscope-videos") return { prompt_extend: { type: "boolean" }, watermark: { type: "boolean" } };
  if (api === "volcengine-images") return { watermark: { type: "boolean" } };
  if (api === "volcengine-videos") return { watermark: { type: "boolean" }, camera_fixed: { type: "boolean" }, return_last_frame: { type: "boolean" } };
  if (api === "zhipu-images" || api === "zhipu-videos") return { watermark_enabled: { type: "boolean" } };
  if (api === "krea-images") return { styles: { type: "json" }, moodboards: { type: "json" } };
  if (api !== "fal-images") return {};
  const entry = falImageModel(id);
  if (!entry) return {};
  return Object.fromEntries([...new Set([...entry.supports, ...(entry.edit_supports ?? [])])].filter(key => !commonNativeFields.has(key)).map(key => {
    const fallback = entry.defaults[key];
    const type = typeof fallback === "boolean" || ["enable_web_search", "limit_generations", "sync_mode", "enable_safety_checker", "enable_prompt_expansion", "expand_prompt"].includes(key) ? "boolean"
      : typeof fallback === "number" || ["num_inference_steps", "guidance_scale"].includes(key) ? "number"
      : ["colors", "background_color", "image_style_references"].includes(key) ? "json" : "string";
    return [key, { type }];
  }));
}

export type SpeechParameterRule = GenerationParameterRule & { label: string; defaultValue?: string; voices?: string[] };
export function speechParameterRules(api: string): Record<string, SpeechParameterRule> {
  if (api === "openai-audio-speech") return {
    voice: { label: "音色", defaultValue: "alloy", voices: ["alloy", "ash", "ballad", "cedar", "coral", "echo", "fable", "marin", "nova", "onyx", "sage", "shimmer", "verse"] },
    format: { label: "音频格式", values: ["mp3", "opus", "aac", "flac", "wav", "pcm"], defaultValue: "mp3" },
    speed: { label: "语速", type: "number", minimum: 0.25, maximum: 4 }, instructions: { label: "配音指令" },
    language: { label: "语言（兼容服务 lang_code）" }, consentAttestation: { label: "自定义音色授权声明" }
  };
  if (api === "elevenlabs-speech") return { voice: { label: "音色 ID", defaultValue: "pNInz6obpgDQGcFmaJgB" }, format: { label: "音频格式", values: ["mp3", "opus"], defaultValue: "mp3" } };
  if (api === "xai-speech") return { voice: { label: "音色 ID", defaultValue: "eve" }, format: { label: "音频格式", values: ["mp3", "wav"], defaultValue: "mp3" }, language: { label: "语言", defaultValue: "en" },
    speed: { label: "语速", type: "number", minimum: 0.7, maximum: 1.5 }, sampleRate: { label: "采样率", type: "integer", minimum: 1 }, bitRate: { label: "比特率", type: "integer", minimum: 1 },
    optimizeStreamingLatency: { label: "流式延迟优化", type: "integer", values: [0, 1, 2] }, textNormalization: { label: "文本规范化", type: "boolean" } };
  if (api === "minimax-speech") return { voice: { label: "音色 ID", defaultValue: "English_expressive_narrator" }, format: { label: "音频格式", values: ["mp3"], defaultValue: "mp3" },
    speed: { label: "语速", type: "number" }, volume: { label: "音量", type: "number" }, pitch: { label: "音高", type: "integer" }, emotion: { label: "情感" }, groupId: { label: "Group ID" },
    sampleRate: { label: "采样率", type: "integer", minimum: 1 }, bitRate: { label: "比特率", type: "integer", minimum: 1 } };
  if (api === "minimax-speech-legacy") return { voice: { label: "音色 ID", defaultValue: "English_expressive_narrator" }, format: { label: "音频格式", values: ["mp3"], defaultValue: "mp3" }, groupId: { label: "Group ID" } };
  if (api === "mistral-speech") return { voice: { label: "音色 ID", defaultValue: "c69964a6-ab8b-4f8a-9465-ec0925096ec8" }, format: { label: "音频格式", values: ["mp3", "opus", "wav", "flac"], defaultValue: "mp3" } };
  if (api === "google-speech") return { voice: { label: "音色", defaultValue: "Kore" }, format: { label: "音频格式", values: ["wav", "pcm"], defaultValue: "wav" }, instructions: { label: "配音 / 角色指令" } };
  if (["openai-audio-transcriptions", "mistral-transcriptions"].includes(api)) return { language: { label: "识别语言" }, prompt: { label: "转写词汇提示" } };
  if (api === "xai-transcriptions") return { language: { label: "识别语言" }, diarize: { label: "区分说话人", type: "boolean" }, textNormalization: { label: "格式化转写", type: "boolean" } };
  if (api === "elevenlabs-transcriptions") return { language: { label: "识别语言" }, diarize: { label: "区分说话人", type: "boolean" }, tagAudioEvents: { label: "标注声音事件", type: "boolean" } };
  return {};
}
