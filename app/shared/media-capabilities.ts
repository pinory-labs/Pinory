import { mediaProtocolCapabilities, type MediaOperation, type ReferenceImageFormat } from "./model-capability-protocols.ts";
import type { CapabilityProtocolKind } from "./model-capability-protocols.ts";
import { readCapabilityRequestDefaults, type CapabilityRequestDefaults } from "./capability-request-defaults.ts";
import { providerMediaCapabilities, nativeParameterRules } from "./provider-capabilities.ts";

export const generationParameterTypes = {
  size: "string", aspectRatio: "string", durationSeconds: "integer", quality: "string", format: "string",
  background: "string", outputCompression: "integer", seed: "integer", negativePrompt: "string",
  audio: "boolean", count: "integer", creativity: "string", upscale: "boolean"
} as const;
export type GenerationParameter = keyof typeof generationParameterTypes;
export type GenerationParameterRule = {
  type?: "string" | "number" | "integer" | "boolean" | "json";
  values?: (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  numericValues?: Record<string, number>;
  aspectRatios?: Record<string, string[]>;
};
export type MediaModelCapabilities = {
  operations?: MediaOperation[];
  maxInputImages?: number;
  parameters?: Partial<Record<GenerationParameter, GenerationParameterRule | false>>;
  nativeParameters?: Record<string, GenerationParameterRule | false>;
  frameImages?: ("first_frame" | "last_frame")[];
  durationMaxBySize?: Record<string, number>;
  resolutionAliases?: Record<string, string>;
};
export type CapabilityTransport = {
  referenceImageFormat?: ReferenceImageFormat;
  imageResponseMode?: string;
  videoCreateEndpointMode?: string;
  speechFormatMode?: string;
  transcriptionFormatMode?: string;
};
export type MediaInputLimits = {
  maxInputBytes?: number;
  maxInputImageSide?: number;
  maxInputImagePixels?: number;
};
export type CapabilityModelDetails = {
  protocolMode?: "auto" | "manual";
  defaults?: CapabilityRequestDefaults;
  catalog?: MediaModelCapabilities;
  capabilities?: MediaModelCapabilities;
  transport?: CapabilityTransport;
  limits?: MediaInputLimits;
};
type MediaModel = CapabilityModelDetails & { api: string; id: string; input: string[] };
export type NativeParameterValue = string | number | boolean | null | NativeParameterValue[] | { [key: string]: NativeParameterValue };
export type GenerationParameters = {
  size?: string; aspectRatio?: string; durationSeconds?: number; quality?: string; format?: string;
  background?: string; outputCompression?: number; seed?: number; negativePrompt?: string;
  audio?: boolean; count?: number; creativity?: string; upscale?: boolean;
  nativeParameters?: Record<string, NativeParameterValue>;
};

const ratios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
const imageRatios = ["1:1", "3:4", "4:3", "16:9", "9:16", "2:3", "3:2", "21:9"];
const geminiRatios = ["1:1", "1:4", "4:1", "1:8", "8:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const imageSizes = ["1024x1024", "1024x1536", "1536x1024", "auto"];
const imageQuality = ["auto", "low", "medium", "high"];

// Exact catalog IDs with documented capabilities; never infer from a name substring.
// Sources: Agnes Image/Video 2.5 docs; OpenAI image/video API reference;
// Google Gemini image-generation docs. Unknown IDs retain the protocol contract.
const modelCatalog: Record<string, MediaModelCapabilities> = {
  "agnes-video-async/agnes-video-2.5-flash": { maxInputImages: 5, parameters: { size: { values: ["720P"] } } },
  "agnes-video-async/agnes-video-2.5": { maxInputImages: 8 },
  "openai-images/gpt-image-1": { maxInputImages: 16, parameters: { size: { values: imageSizes }, quality: { values: imageQuality } } },
  "openai-images/gpt-image-1-mini": { maxInputImages: 16, parameters: { size: { values: imageSizes }, quality: { values: imageQuality } } },
  "openai-images/gpt-image-1.5": { maxInputImages: 16, parameters: { size: { values: imageSizes }, quality: { values: imageQuality } } },
  "openai-images/dall-e-3": { operations: ["text"], parameters: { size: { values: ["1024x1024", "1024x1792", "1792x1024"] }, quality: { values: ["standard", "hd"] }, count: { values: [1] }, format: false, background: false, outputCompression: false } },
  "openai-images/dall-e-2": { maxInputImages: 1, parameters: { size: { values: ["256x256", "512x512", "1024x1024"] }, quality: false, format: false, background: false, outputCompression: false } },
  "openai-images/gpt-image-2": { maxInputImages: 16, parameters: { quality: { values: imageQuality }, background: { values: ["auto", "opaque"] } } },
  "openai-images/gpt-image-2.5-flare": { maxInputImages: 16, parameters: { quality: { values: ["auto", "low", "medium", "high", "xhigh", "max"] } } },
  "openai-images/gpt-image-2.5-sunburst": { maxInputImages: 16, parameters: { quality: { values: ["auto", "low", "medium", "high", "xhigh", "max"] } } },
  "google-generative-ai/gemini-2.5-flash-image": { parameters: { size: false, aspectRatio: { values: geminiRatios.filter(ratio => !["1:4", "4:1", "1:8", "8:1"].includes(ratio)) } } }
};

export function readCapabilityModelDetails(value: Record<string, unknown>, kind?: CapabilityProtocolKind): CapabilityModelDetails {
  const result: Record<string, unknown> = {};
  if (value.protocolMode !== undefined) {
    if (value.protocolMode !== "auto" && value.protocolMode !== "manual") throw new Error("protocolMode 无效");
    result.protocolMode = value.protocolMode;
  }
  for (const field of ["capabilities", "catalog", "transport", "limits"]) {
    const details = value[field];
    if (details === undefined) continue;
    if (!details || typeof details !== "object" || Array.isArray(details)) throw new Error(`${field} 必须是对象`);
    result[field] = structuredClone(details);
  }
  const details = result as CapabilityModelDetails;
  if (details.catalog) readCapabilityModelDetails({ capabilities: details.catalog }, kind);
  const defaults = readCapabilityRequestDefaults(value.defaults, kind);
  if (defaults) details.defaults = defaults;
  const caps = details.capabilities;
  if (caps?.operations !== undefined && (!Array.isArray(caps.operations) || caps.operations.some(operation => !["text", "reference", "keyframe"].includes(operation)))) {
    throw new Error("模型输入用途必须是 text / reference / keyframe");
  }
  if (caps?.frameImages !== undefined && (!Array.isArray(caps.frameImages) || caps.frameImages.some(frame => frame !== "first_frame" && frame !== "last_frame"))) throw new Error("frameImages 必须是 first_frame / last_frame 数组");
  for (const key of ["durationMaxBySize", "resolutionAliases"] as const) {
    const values = caps?.[key];
    if (values === undefined) continue;
    if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error(`${key} 必须是对象`);
    for (const [name, value] of Object.entries(values)) {
      if (!name.trim() || (key === "durationMaxBySize" ? typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 : typeof value !== "string" || !value.trim())) throw new Error(`${key} 包含无效映射`);
    }
  }
  for (const [name, number] of Object.entries({ maxInputImages: caps?.maxInputImages, ...details.limits })) {
    if (number !== undefined && (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0)) throw new Error(`${name} 必须是正整数`);
  }
  const transportEnums = {
    referenceImageFormat: ["auto", "data-url", "url"],
    imageResponseMode: ["auto", "response-format-b64", "response-format-url", "extra-body-url", "extra-body-b64", "return-base64"],
    videoCreateEndpointMode: ["auto", "videos", "videos-generations"],
    speechFormatMode: ["auto", "always", "never"], transcriptionFormatMode: ["auto", "always", "never"]
  };
  for (const [name, allowed] of Object.entries(transportEnums)) {
    const setting = details.transport?.[name as keyof CapabilityTransport];
    if (setting !== undefined && !allowed.includes(setting)) throw new Error(`${name} 无效；允许值：${allowed.join(" / ")}`);
  }
  if (caps?.parameters !== undefined) {
    if (!caps.parameters || typeof caps.parameters !== "object" || Array.isArray(caps.parameters)) throw new Error("parameters 必须是对象");
    for (const [name, rule] of Object.entries(caps.parameters)) {
      if (!(name in generationParameterTypes)) throw new Error(`未知生成参数 ${name}`);
      if (rule === false) continue;
      if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw new Error(`${name} 能力规则无效`);
      for (const bound of [rule.minimum, rule.maximum]) if (bound !== undefined && !Number.isFinite(bound)) throw new Error(`${name} 范围必须是有限数值`);
      if (rule.minimum !== undefined && rule.maximum !== undefined && rule.minimum > rule.maximum) throw new Error(`${name} 范围倒置`);
      if (rule.values !== undefined && (!Array.isArray(rule.values) || rule.values.length === 0 || rule.values.some(item => typeof item !== (generationParameterTypes[name as GenerationParameter] === "integer" ? "number" : generationParameterTypes[name as GenerationParameter])))) throw new Error(`${name} 允许值无效`);
      if (rule.numericValues !== undefined && (name !== "size" || !isRecord(rule.numericValues)
        || Object.values(rule.numericValues).some(value => typeof value !== "number" || !Number.isFinite(value) || value <= 0))) throw new Error(`${name} 数值映射无效`);
      if (rule.aspectRatios !== undefined && (name !== "size" || !isRecord(rule.aspectRatios)
        || Object.values(rule.aspectRatios).some(value => !Array.isArray(value) || !value.length || value.some(ratio => typeof ratio !== "string" || ratioValue(ratio) === undefined)))) throw new Error(`${name} 比例约束无效`);
    }
  }
  return details;
}

function protocolParameters(api: string): MediaModelCapabilities["parameters"] {
  if (api === "openai-images") return { size: {}, quality: {}, format: { values: ["png", "jpeg", "webp"] }, background: { values: ["auto", "opaque", "transparent"] }, outputCompression: { minimum: 0, maximum: 100 }, count: { minimum: 1, maximum: 10 } };
  if (api === "agnes-images") return { size: { values: ["1K", "2K", "3K", "4K"] }, aspectRatio: { values: imageRatios } };
  if (api === "google-generative-ai") return { size: { values: ["512", "1K", "2K", "4K"] }, aspectRatio: { values: geminiRatios } };
  if (api === "agnes-video-async") return { size: { values: ["720P", "1080P", "1K", "2K"], numericValues: { "2K": 1440 }, aspectRatios: { "1K": ["1:1"] } }, aspectRatio: { values: ratios }, durationSeconds: { minimum: 4, maximum: 12 } };
  if (api === "openai-videos") return { size: { values: ["720x1280", "1280x720", "1024x1792", "1792x1024"] }, aspectRatio: { values: ["16:9", "9:16"] }, durationSeconds: { values: [4, 8, 12] } };
  if (api === "openai-video-async") return { size: {}, durationSeconds: { minimum: 1 } };
  return providerMediaCapabilities(api)?.parameters ?? {};
}

export function resolveMediaCapabilities(model: MediaModel) {
  const protocol = mediaProtocolCapabilities(model.api);
  const catalog = model.catalog ?? modelCatalog[`${model.api}/${model.id.replace(/^models\//, "")}`] ?? providerMediaCapabilities(model.api, model.id);
  const overrides = model.capabilities;
  const parameters = { ...protocolParameters(model.api) };
  for (const source of [catalog, overrides]) {
    for (const [key, rule] of Object.entries(source?.parameters ?? {})) {
      const name = key as GenerationParameter;
      const existing = parameters[name];
      if (!existing || rule === false) { parameters[name] = false; continue; }
      if (rule) parameters[name] = {
        ...existing, ...rule,
        ...(existing.numericValues || rule.numericValues ? { numericValues: { ...existing.numericValues, ...rule.numericValues } } : {}),
        ...(existing.aspectRatios || rule.aspectRatios ? { aspectRatios: { ...existing.aspectRatios, ...rule.aspectRatios } } : {}),
        ...(existing.values && rule.values ? { values: existing.values.filter(value => rule.values!.includes(value)) } : {}),
        ...(existing.minimum !== undefined ? { minimum: Math.max(existing.minimum, rule.minimum ?? existing.minimum) } : {}),
        ...(existing.maximum !== undefined ? { maximum: Math.min(existing.maximum, rule.maximum ?? existing.maximum) } : {})
      };
      // An override can only narrow a documented combination constraint.
      if (rule && existing.aspectRatios) {
        const merged = parameters[name] as GenerationParameterRule;
        for (const [value, allowed] of Object.entries(existing.aspectRatios)) {
          merged.aspectRatios![value] = allowed.filter(ratio => !rule.aspectRatios?.[value] || rule.aspectRatios[value].includes(ratio));
        }
      }
    }
  }
  for (const [name, rule] of Object.entries(parameters)) {
    if (!rule) continue;
    if (rule.minimum !== undefined && rule.maximum !== undefined && rule.minimum > rule.maximum) {
      parameters[name as GenerationParameter] = false;
      continue;
    }
    if (!rule.values) continue;
    if (name === "durationSeconds") rule.values = rule.values.filter(value => typeof value === "number"
      && (rule.minimum === undefined || value >= rule.minimum) && (rule.maximum === undefined || value <= rule.maximum));
    if (!rule.values.length) parameters[name as GenerationParameter] = false;
  }
  const operations = protocol.operations.filter(operation =>
    (!catalog?.operations || catalog.operations.includes(operation))
    && (!overrides?.operations || overrides.operations.includes(operation))
    && model.input.includes(operation === "text" ? "text" : "image"));
  const counts = [model.api === "openai-videos" ? 1 : undefined, catalog?.maxInputImages, overrides?.maxInputImages]
    .filter((value): value is number => typeof value === "number" && value > 0);
  const nativeParameters = nativeParameterRules(model.api, model.id);
  return { ...protocol,
    firstFrame: protocol.firstFrame && (!catalog?.frameImages || catalog.frameImages.includes("first_frame")),
    lastFrame: protocol.lastFrame && (!catalog?.frameImages || catalog.frameImages.includes("last_frame")),
    operations, parameters, nativeParameters, durationMaxBySize: catalog?.durationMaxBySize, resolutionAliases: catalog?.resolutionAliases, maxInputImages: counts.length ? Math.min(...counts) : undefined };
}

export function validateGenerationParameters(model: MediaModel, input: GenerationParameters, notes?: string[]): GenerationParameters {
  const { parameters, aspectRatioInSize, durationMaxBySize, resolutionAliases } = resolveMediaCapabilities(model);
  const result: GenerationParameters = {};
  for (const [key, raw] of Object.entries(input)) {
    if (raw === undefined || (typeof raw === "string" && !raw.trim())) continue;
    const name = key as GenerationParameter;
    if (key === "nativeParameters") continue;
    if (!(name in generationParameterTypes)) throw new Error(`未知生成参数 ${name}`);
    let value: string | number | boolean | undefined = typeof raw === "string" ? raw.trim() : raw as string | number | boolean;
    const type = generationParameterTypes[name];
    if (type === "integer") {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${name} 必须是有限数值，请求未发送`);
    } else if (typeof value !== type) throw new Error(`${name} 必须是${type === "string" ? "字符串" : "布尔值"}，请求未发送`);
    const rule = parameters[name];
    // Adapters drop fields that the selected model does not declare.
    if (!rule) continue;
    if (name === "size" && typeof value === "string") value = resolutionAliases?.[value.toLowerCase()] ?? value;
    if (type === "integer") {
      const duration = Math.max(rule.minimum ?? (name === "durationSeconds" || name === "count" ? 1 : Number.MIN_SAFE_INTEGER), Math.min(rule.maximum ?? Number.MAX_SAFE_INTEGER, Math.trunc(value as number)));
      value = rule.values ? nearestNumeric(duration, rule.values.filter((item): item is number => typeof item === "number")) : duration;
    }
    if (rule.values) {
      const canonical = rule.values.find(candidate => typeof candidate === "string" && typeof value === "string"
        ? candidate.toLowerCase() === value.toLowerCase() : candidate === value);
      value = canonical ?? (typeof value === "string" ? nearestString(name, value, rule) : undefined);
      // Unknown / invalid enums use the endpoint default rather than a made-up value.
      if (value === undefined) continue;
    }
    Object.assign(result, { [name]: value });
  }
  if (result.size && result.durationSeconds !== undefined && durationMaxBySize?.[result.size] !== undefined) result.durationSeconds = Math.min(result.durationSeconds, durationMaxBySize[result.size]);
  const sizeRule = parameters.size;
  if (sizeRule && result.size && result.aspectRatio) {
    const allowed = sizeRule.aspectRatios?.[result.size];
    if (allowed && !allowed.includes(result.aspectRatio)) {
      const compatible = sizeRule.values?.filter(value => typeof value === "string"
        && (!sizeRule.aspectRatios?.[value] || sizeRule.aspectRatios[value].includes(result.aspectRatio!)));
      const size = nearestString("size", result.size, { ...sizeRule, values: compatible });
      if (size) result.size = size;
      else {
        const declaredRatios = parameters.aspectRatio ? parameters.aspectRatio.values : undefined;
        const ratio = nearestString("aspectRatio", result.aspectRatio, {
          values: allowed.filter(value => !declaredRatios || declaredRatios.includes(value))
        });
        if (ratio) result.aspectRatio = ratio;
        else delete result.aspectRatio;
      }
    }
  }
  const ratioEncodedInSize = Boolean(aspectRatioInSize && result.aspectRatio && sizeRule);
  if (ratioEncodedInSize && result.aspectRatio && sizeRule) {
    const ratio = ratioValue(result.aspectRatio)!;
    const sizes = (sizeRule.values ?? []).filter((value): value is string => typeof value === "string" && dimensions(value) !== undefined);
    const oriented = sizes.filter(value => { const [w, h] = dimensions(value)!; return Math.sign(w - h) === Math.sign(ratio - 1); });
    const closestRatio = nearestNumeric(ratio, sizes.map(value => { const [w, h] = dimensions(value)!; return w / h; }));
    const matching = oriented.length ? oriented : sizes.filter(value => { const [w, h] = dimensions(value)!; return w / h === closestRatio; });
    const requested = dimensions(result.size ?? "");
    const target = requested ? (ratio < 1 ? [...requested].sort((a, b) => a - b) : [...requested].sort((a, b) => b - a)).join("x") : undefined;
    const size = target ? nearestString("size", target, { ...sizeRule, values: matching }) : matching[0];
    if (size) result.size = size;
    delete result.aspectRatio; // This protocol encodes orientation in size.
  }
  if (input.nativeParameters) {
    const supported = nativeParameterRules(model.api, model.id);
    const native: Record<string, NativeParameterValue> = {};
    for (const [key, value] of Object.entries(input.nativeParameters)) {
      const rule = supported[key];
      if (!rule) { notes?.push(`原生参数 ${key} 不受当前模型支持，已省略`); continue; }
      native[key] = validateNativeParameter(key, value, rule);
    }
    if (Object.keys(native).length) result.nativeParameters = native;
  }
  for (const [key, raw] of Object.entries(input)) {
    if (key === "nativeParameters") continue;
    if (raw === undefined || (typeof raw === "string" && !raw.trim())) continue;
    const name = key as GenerationParameter;
    if (name === "aspectRatio" && ratioEncodedInSize && result.size) notes?.push(`aspectRatio=${raw} 已映射为 size=${result.size}`);
    else if (result[name] === undefined) notes?.push(`${name}=${raw} 不受当前协议 / 模型支持，已省略，沿用上游默认`);
    else if (String(result[name]).toLowerCase() !== String(raw).trim().toLowerCase()) notes?.push(`${name}=${raw} 已适配为 ${result[name]}`);
  }
  return result;
}

export function validateNativeParameter(key: string, value: NativeParameterValue, rule: GenerationParameterRule): NativeParameterValue {
  if (rule.type === "json") {
    if (!value || typeof value !== "object") throw new Error(`${key} 必须是 JSON 数组或对象`);
    return structuredClone(value);
  }
  const type = rule.type === "integer" ? "number" : rule.type ?? "string";
  if (typeof value !== type || (typeof value === "number" && !Number.isFinite(value))) throw new Error(`${key} 类型无效`);
  if (rule.values && !rule.values.includes(value as string | number | boolean)) throw new Error(`${key} 允许值：${rule.values.join(" / ")}`);
  if (typeof value === "number") return Math.max(rule.minimum ?? -Infinity, Math.min(rule.maximum ?? Infinity, rule.type === "integer" ? Math.trunc(value) : value));
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function ratioValue(value: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value);
  if (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0) return undefined;
  const ratio = Number(match[1]) / Number(match[2]);
  return Number.isFinite(ratio) ? ratio : undefined;
}

function dimensions(value: string): [number, number] | undefined {
  const match = /^(\d+)x(\d+)$/i.exec(value);
  const width = Number(match?.[1]), height = Number(match?.[2]);
  return Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0 ? [width, height] : undefined;
}

function resolutionValue(value: string, rule: GenerationParameterRule): number | undefined {
  const declared = Object.entries(rule.numericValues ?? {}).find(([key]) => key.toLowerCase() === value.toLowerCase());
  if (declared) return declared[1];
  const pixels = dimensions(value);
  if (pixels) return Math.min(...pixels);
  const match = /^(\d+(?:\.\d+)?)([pk])?$/i.exec(value);
  const numeric = match ? Number(match[1]) * (match[2]?.toLowerCase() === "k" ? 1024 : 1) : undefined;
  return numeric !== undefined && numeric > 0 && Number.isFinite(numeric) ? numeric : undefined;
}

function nearestNumeric(value: number, supported: number[]): number | undefined {
  return supported.reduce<number | undefined>((best, candidate) => best === undefined || Math.abs(candidate - value) < Math.abs(best - value)
    || (Math.abs(candidate - value) === Math.abs(best - value) && candidate < best) ? candidate : best, undefined);
}

function nearestString(name: GenerationParameter, value: string, rule: GenerationParameterRule): string | undefined {
  const supported = (rule.values ?? []).filter((item): item is string => typeof item === "string");
  const targetPixels = name === "size" ? dimensions(value) : undefined;
  const target = name === "aspectRatio" ? ratioValue(value) : name === "size" ? resolutionValue(value, rule) : undefined;
  if (target === undefined) return undefined;
  const scored = supported.flatMap(candidate => {
    const pixels = name === "size" ? dimensions(candidate) : undefined;
    const numeric = name === "aspectRatio" ? ratioValue(candidate) : resolutionValue(candidate, rule);
    if (numeric === undefined) return [];
    const distance = targetPixels && pixels ? Math.hypot(pixels[0] - targetPixels[0], pixels[1] - targetPixels[1]) : Math.abs(numeric - target);
    return [{ candidate, distance }];
  });
  return scored.reduce<{ candidate: string; distance: number } | undefined>((best, entry) => !best || entry.distance < best.distance ? entry : best, undefined)?.candidate;
}
