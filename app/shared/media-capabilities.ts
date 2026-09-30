import { mediaProtocolCapabilities, type MediaOperation, type ReferenceImageFormat } from "./model-capability-protocols.ts";

export type GenerationParameter = "size" | "aspectRatio" | "durationSeconds" | "quality" | "format";
export type GenerationParameterRule = {
  values?: (string | number)[];
  minimum?: number;
  maximum?: number;
};
export type MediaModelCapabilities = {
  operations?: MediaOperation[];
  maxInputImages?: number;
  parameters?: Partial<Record<GenerationParameter, GenerationParameterRule | false>>;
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
  capabilities?: MediaModelCapabilities;
  transport?: CapabilityTransport;
  limits?: MediaInputLimits;
};
type MediaModel = CapabilityModelDetails & { api: string; id: string; input: string[] };
export type GenerationParameters = Partial<Record<Exclude<GenerationParameter, "durationSeconds">, string>> & { durationSeconds?: number };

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
  "openai-images/dall-e-3": { operations: ["text"], parameters: { size: { values: ["1024x1024", "1024x1792", "1792x1024"] }, quality: { values: ["standard", "hd"] }, format: false } },
  "openai-images/dall-e-2": { maxInputImages: 1, parameters: { size: { values: ["256x256", "512x512", "1024x1024"] }, quality: false, format: false } },
  "google-generative-ai/gemini-2.5-flash-image": { parameters: { size: false, aspectRatio: { values: geminiRatios.filter(ratio => !["1:4", "4:1", "1:8", "8:1"].includes(ratio)) } } }
};

export function readCapabilityModelDetails(value: Record<string, unknown>): CapabilityModelDetails {
  const result: Record<string, unknown> = {};
  for (const field of ["capabilities", "transport", "limits"]) {
    const details = value[field];
    if (details === undefined) continue;
    if (!details || typeof details !== "object" || Array.isArray(details)) throw new Error(`${field} 必须是对象`);
    result[field] = structuredClone(details);
  }
  const details = result as CapabilityModelDetails;
  const caps = details.capabilities;
  if (caps?.operations !== undefined && (!Array.isArray(caps.operations) || caps.operations.some(operation => !["text", "reference", "keyframe"].includes(operation)))) {
    throw new Error("模型输入用途必须是 text / reference / keyframe");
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
      if (!["size", "aspectRatio", "durationSeconds", "quality", "format"].includes(name)) throw new Error(`未知生成参数 ${name}`);
      if (rule === false) continue;
      if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw new Error(`${name} 能力规则无效`);
      for (const bound of [rule.minimum, rule.maximum]) if (bound !== undefined && (!Number.isSafeInteger(bound) || bound < 1)) throw new Error(`${name} 范围必须是正整数`);
      if (rule.minimum !== undefined && rule.maximum !== undefined && rule.minimum > rule.maximum) throw new Error(`${name} 范围倒置`);
      if (rule.values !== undefined && (!Array.isArray(rule.values) || rule.values.length === 0 || rule.values.some(item => name === "durationSeconds" ? typeof item !== "number" || !Number.isSafeInteger(item) || item < 1 : typeof item !== "string" || !item))) throw new Error(`${name} 允许值无效`);
    }
  }
  return details;
}

function protocolParameters(api: string): MediaModelCapabilities["parameters"] {
  if (api === "openai-images") return { size: {}, quality: {}, format: { values: ["png", "jpeg", "webp"] } };
  if (api === "agnes-images") return { size: { values: ["1K", "2K", "3K", "4K"] }, aspectRatio: { values: imageRatios } };
  if (api === "google-generative-ai") return { size: { values: ["512", "1K", "2K", "4K"] }, aspectRatio: { values: geminiRatios } };
  if (api === "agnes-video-async") return { size: { values: ["720P", "1080P", "1K", "2K"] }, aspectRatio: { values: ratios }, durationSeconds: { minimum: 4, maximum: 12 } };
  if (api === "openai-videos") return { size: { values: ["720x1280", "1280x720", "1024x1792", "1792x1024"] }, aspectRatio: { values: ["16:9", "9:16"] }, durationSeconds: { values: [4, 8, 12] } };
  if (api === "openai-video-async") return { size: {}, durationSeconds: { minimum: 1 } };
  return {};
}

export function resolveMediaCapabilities(model: MediaModel) {
  const protocol = mediaProtocolCapabilities(model.api);
  const catalog = modelCatalog[`${model.api}/${model.id.replace(/^models\//, "")}`];
  const overrides = model.capabilities;
  const parameters = { ...protocolParameters(model.api) };
  for (const source of [catalog, overrides]) {
    for (const [key, rule] of Object.entries(source?.parameters ?? {})) {
      const name = key as GenerationParameter;
      const existing = parameters[name];
      if (!existing || rule === false) { parameters[name] = false; continue; }
      if (rule) parameters[name] = {
        ...existing, ...rule,
        ...(existing.values && rule.values ? { values: existing.values.filter(value => rule.values!.includes(value)) } : {}),
        ...(existing.minimum !== undefined ? { minimum: Math.max(existing.minimum, rule.minimum ?? existing.minimum) } : {}),
        ...(existing.maximum !== undefined ? { maximum: Math.min(existing.maximum, rule.maximum ?? existing.maximum) } : {})
      };
    }
  }
  const operations = protocol.operations.filter(operation =>
    (!catalog?.operations || catalog.operations.includes(operation))
    && (!overrides?.operations || overrides.operations.includes(operation))
    && model.input.includes(operation === "text" ? "text" : "image"));
  const counts = [model.api === "openai-videos" ? 1 : undefined, catalog?.maxInputImages, overrides?.maxInputImages]
    .filter((value): value is number => typeof value === "number" && value > 0);
  return { ...protocol, operations, parameters, maxInputImages: counts.length ? Math.min(...counts) : undefined };
}

export function validateGenerationParameters(model: MediaModel, input: GenerationParameters): GenerationParameters {
  const { parameters } = resolveMediaCapabilities(model);
  const result: GenerationParameters = {};
  for (const [key, raw] of Object.entries(input)) {
    if (raw === undefined || raw === "") continue;
    const name = key as GenerationParameter;
    const rule = parameters[name];
    if (!rule) throw new Error(`当前协议 / 模型不支持参数 ${name}，请求未发送`);
    let value = raw;
    if (name === "durationSeconds") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error("durationSeconds 必须是正整数，请求未发送");
      if ((rule.minimum !== undefined && value < rule.minimum) || (rule.maximum !== undefined && value > rule.maximum)) {
        throw new Error(`durationSeconds 超出支持范围 ${rule.minimum ?? 1}–${rule.maximum ?? "不限"}，请求未发送`);
      }
    } else if (typeof value !== "string") throw new Error(`${name} 必须是字符串，请求未发送`);
    if (rule.values) {
      // Case-only normalization preserves the requested value (e.g. 720p → 720P).
      const canonical = rule.values.find(candidate => typeof candidate === "string" && typeof value === "string"
        ? candidate.toLowerCase() === value.toLowerCase() : candidate === value);
      if (canonical === undefined) throw new Error(`${name} 不支持 ${value}；允许值：${rule.values.join(" / ")}，请求未发送`);
      value = canonical;
    }
    Object.assign(result, { [name]: value });
  }
  if (model.api === "agnes-video-async" && result.size === "1K" && result.aspectRatio && result.aspectRatio !== "1:1") {
    throw new Error("Agnes 1K 视频固定为 1024x1024，不能同时要求其它比例，请求未发送");
  }
  if (model.api === "openai-videos" && result.aspectRatio) {
    const portrait = result.aspectRatio === "9:16";
    if (result.size) {
      const [width, height] = result.size.split("x").map(Number);
      if ((width! < height!) !== portrait) throw new Error("视频尺寸与比例冲突，请求未发送");
    } else result.size = portrait ? "720x1280" : "1280x720";
    delete result.aspectRatio; // Native API encodes orientation in size.
  }
  return result;
}
