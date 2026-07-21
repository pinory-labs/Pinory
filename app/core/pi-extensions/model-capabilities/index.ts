import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createRastermill, readImageMetadataFromHeader, readImageProbeFromHeader } from "rastermill";
import { Type } from "typebox";
import {
  readModelsConfig,
  type UiCapabilityModelConfig,
  type UiModelCapabilityKind,
  type UiModelConfigProvider
} from "../../model-config.ts";
import { isCapabilityToolEnabledInProject, readProjectRuntimeSettings } from "../../project-settings.ts";
import {
  estimateBase64DecodedBytes,
  estimateDataUrlDecodedBytes,
  mediaInputDefaultMaxBytes,
  mediaInputDefaultMaxOutputPixels,
  mediaInputDefaultMaxOutputSide,
  mediaInputPngCompressionSteps,
  mediaInputProcessorMaxPixels,
  mediaInputQualitySteps,
  normalizePositiveInteger,
  resolveImageSideSteps,
  resolveMediaDecodeByteLimit
} from "../../../shared/media-policy.ts";

type ExecutableCapabilityKind = "imageGeneration" | "videoGeneration" | "textToSpeech" | "speechToText";

export type ResolvedCapabilityModel = {
  key: string;
  model: UiCapabilityModelConfig;
  provider?: UiModelConfigProvider;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
};

type CapabilityResponseErrorContext = {
  capabilityLabel?: string;
};

type ParsedResponseError = {
  message: string;
  type: string;
  code: string;
};

type ReferenceImageLimits = {
  maxBytes: number;
  maxDecodeBytes: number;
  maxOutputSide: number;
  maxOutputPixels: number;
};

const defaultTimeoutMs = 120000;
const openAiImageApis = new Set([
  "",
  "openai-images",
  // Legacy values are accepted at runtime for already-saved configs. New saves normalize these to api=openai-images + imageResponseMode.
  "openai-images-response-format-b64",
  "openai-images-response-format-url",
  "openai-images-extra-body-b64",
  "openai-images-extra-body-url",
  "openai-images-return-base64"
]);
const capabilityToolPromptGuidance: Record<string, string> = {
  image_generate: "Use `image_generate` when the user asks to create, generate, or render an image; for image-to-image, pass reference image paths in inputImagePaths.",
  video_generate: "Use `video_generate` when the user asks to create or generate a video; for image-to-video, pass reference image paths in inputImagePaths.",
  text_to_speech: "Use `text_to_speech` when the user asks to read text aloud, create a voiceover, or generate speech audio.",
  speech_to_text: "Use `speech_to_text` when the user asks to transcribe, summarize spoken audio, or convert a voice file to text."
};

export default function piAgentUiModelCapabilities(pi: ExtensionAPI): void {
  const enabledKinds = readEnabledCapabilityKinds();
  if (enabledKinds.has("imageGeneration")) pi.registerTool({
    name: "image_generate",
    label: "Image Generate",
    description: "Generate an image file using the configured PiAgentUI image generation capability model. Supports optional image-to-image inputs through inputImagePaths when the selected provider/model supports them.",
    promptSnippet: "Use image_generate when the user asks to create or generate an image, including image-to-image requests with an uploaded or referenced image path.",
    promptGuidelines: [
      "Use the current project context; generated images are saved under the project Attachments directory.",
      "Do not ask the user for API details or model names. Always use the configured default image generation capability model.",
      "For image-to-image requests, pass uploaded or referenced project image paths as inputImagePaths instead of claiming the tool cannot use reference images.",
      "Only say image-to-image is unsupported after image_generate fails with a provider/model capability error.",
      "The generated image is rendered from the tool result. Do not call read only to display it after a successful generation.",
      "Return the generated file path to the user."
    ],
    parameters: Type.Object({
      prompt: Type.String({ description: "Image prompt." }),
      size: Type.Optional(Type.String({ description: "Optional output size such as 1024x1024. Omit it to let the provider choose." })),
      quality: Type.Optional(Type.String({ description: "Optional provider-specific quality value." })),
      inputImagePaths: Type.Optional(Type.Array(Type.String({ description: "Project-local image path, data URL, or HTTP URL for image-to-image capable providers." }))),
      outputFileName: Type.Optional(Type.String({ description: "Optional output file name. It will still be saved under Attachments." }))
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const prompt = normalizeString(params.prompt);
      if (!prompt) throw new Error("image_generate requires prompt");
      const resolved = resolveCapabilityModel("imageGeneration", "", ctx.cwd);
      const inputImages = await resolveImageInputValues(resolved, "imageGeneration", ctx.cwd, normalizeStringArray(params.inputImagePaths), "inputImagePaths");
      const asset = await requestImage(resolved, {
        prompt,
        size: normalizeString(params.size),
        quality: normalizeString(params.quality),
        inputImages,
        signal
      });
      const outputPath = writeAttachmentFile(ctx, params.outputFileName, `image.${asset.extension}`, asset.bytes);
      const projectPath = formatProjectPath(ctx.cwd, outputPath);
      return {
        content: [{ type: "text", text: `已生成图片：\n\n![生成图片](<${projectPath}>)` }],
        details: {
          model: resolved.key,
          filePath: outputPath,
          mimeType: asset.mimeType
        }
      };
    }
  });

  if (enabledKinds.has("videoGeneration")) pi.registerTool({
    name: "video_generate",
    label: "Video Generate",
    description: "Generate a video file using the configured PiAgentUI video generation capability model. Supports optional reference images through inputImagePaths when the selected provider/model supports it.",
    promptSnippet: "Use video_generate when the user asks to create or generate a video, including image-to-video requests with uploaded or referenced image paths.",
    promptGuidelines: [
      "Use the current project context; generated videos are saved under the project Attachments directory.",
      "Do not ask the user for API details or model names. Always use the configured default video generation capability model.",
      "For image-to-video requests, pass uploaded or referenced project image paths as inputImagePaths.",
      "The generated video is rendered from the tool result. Do not call read only to display it after a successful generation.",
      "For long-running providers, wait for the task result and return the generated file path."
    ],
    parameters: Type.Object({
      prompt: Type.String({ description: "Video prompt." }),
      inputImagePaths: Type.Optional(Type.Array(Type.String({ description: "Project image path, data URL, or HTTP URL for image-to-video providers." }))),
      outputFileName: Type.Optional(Type.String({ description: "Optional output file name. It will still be saved under Attachments." })),
      timeoutMs: Type.Optional(Type.Integer({ minimum: 10000, maximum: 900000, description: "Optional polling timeout in milliseconds." }))
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const prompt = normalizeString(params.prompt);
      if (!prompt) throw new Error("video_generate requires prompt");
      const resolved = resolveCapabilityModel("videoGeneration", "", ctx.cwd);
      const inputImages = await resolveImageInputValues(resolved, "videoGeneration", ctx.cwd, normalizeStringArray(params.inputImagePaths), "inputImagePaths");
      const asset = await requestOpenAiVideo(resolved, {
        prompt,
        inputImages,
        timeoutMs: readPositiveInteger(params.timeoutMs) ?? resolved.timeoutMs,
        signal
      });
      const outputPath = writeAttachmentFile(ctx, params.outputFileName, `video.${asset.extension}`, asset.bytes);
      const projectPath = formatProjectPath(ctx.cwd, outputPath);
      return {
        content: [{ type: "text", text: `已生成视频：\n\n[生成视频](<${projectPath}>)` }],
        details: {
          model: resolved.key,
          filePath: outputPath,
          mimeType: asset.mimeType
        }
      };
    }
  });

  if (enabledKinds.has("textToSpeech")) pi.registerTool({
    name: "text_to_speech",
    label: "Text to Speech",
    description: "Generate an audio file from text using the configured PiAgentUI text-to-speech capability model.",
    promptSnippet: "Use text_to_speech when the user asks to read text aloud, create a voiceover, or generate speech audio.",
    promptGuidelines: [
      "Use the current project context; generated audio is saved under the project Attachments directory.",
      "Do not ask the user for API details. Use the configured text-to-speech capability model unless the user explicitly names a configured model.",
      "Return the generated file path to the user."
    ],
    parameters: Type.Object({
      text: Type.String({ description: "Text to synthesize." }),
      voice: Type.Optional(Type.String({ description: "Voice name when the provider supports it, for example alloy." })),
      format: Type.Optional(Type.String({ description: "Audio format, for example mp3, wav, flac, opus, or pcm." })),
      model: Type.Optional(Type.String({ description: "Optional provider/model override from the configured capability model list." })),
      outputFileName: Type.Optional(Type.String({ description: "Optional output file name. It will still be saved under Attachments." }))
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const text = normalizeString(params.text);
      if (!text) throw new Error("text_to_speech requires text");
      const resolved = resolveCapabilityModel("textToSpeech", normalizeString(params.model), ctx.cwd);
      const requestedFormat = normalizeString(params.format);
      const format = normalizeAudioFormat(requestedFormat);
      const bytes = await requestOpenAiSpeech(resolved, {
        text,
        voice: normalizeString(params.voice) || "alloy",
        format,
        requestedFormat,
        signal
      });
      const outputPath = writeAttachmentFile(ctx, params.outputFileName, `speech.${format}`, bytes);
      return {
        content: [{ type: "text", text: `已生成语音文件：${formatProjectPath(ctx.cwd, outputPath)}` }],
        details: {
          model: resolved.key,
          filePath: outputPath,
          format
        }
      };
    }
  });

  if (enabledKinds.has("speechToText")) pi.registerTool({
    name: "speech_to_text",
    label: "Speech to Text",
    description: "Transcribe an audio file using the configured PiAgentUI speech-to-text capability model.",
    promptSnippet: "Use speech_to_text when the user asks to transcribe, summarize spoken audio, or convert a voice file to text.",
    promptGuidelines: [
      "Only read audio files from the current project directory.",
      "Do not ask the user for API details. Use the configured speech-to-text capability model unless the user explicitly names a configured model.",
      "Return the transcript directly and include the source file path when helpful."
    ],
    parameters: Type.Object({
      audioPath: Type.String({ description: "Audio file path, relative to the current project when possible." }),
      language: Type.Optional(Type.String({ description: "Optional language hint such as zh, en, or ja." })),
      prompt: Type.Optional(Type.String({ description: "Optional transcription prompt or vocabulary hint." })),
      model: Type.Optional(Type.String({ description: "Optional provider/model override from the configured capability model list." }))
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const audioPath = resolveProjectFile(ctx.cwd, normalizeString(params.audioPath), "audioPath");
      const resolved = resolveCapabilityModel("speechToText", normalizeString(params.model), ctx.cwd);
      const transcript = await requestOpenAiTranscription(resolved, {
        audioPath,
        language: normalizeString(params.language),
        prompt: normalizeString(params.prompt),
        signal
      });
      return {
        content: [{ type: "text", text: transcript || "转写完成，但服务没有返回文本。" }],
        details: {
          model: resolved.key,
          filePath: audioPath,
          transcribed: true
        }
      };
    }
  });

  pi.on("before_agent_start", async (event) => {
    const activeTools = new Set(event.systemPromptOptions.selectedTools ?? []);
    const lines = Object.entries(capabilityToolPromptGuidance)
      .filter(([toolName]) => activeTools.has(toolName))
      .map(([, guidance]) => `- ${guidance}`);
    if (lines.length === 0) return undefined;
    return {
      systemPrompt: `${event.systemPrompt}\n\nPiAgentUI capability tools:\n${lines.join("\n")}`
    };
  });
}

function readEnabledCapabilityKinds(): Set<ExecutableCapabilityKind> {
  const raw = process.env.PIAGENTUI_MODEL_CAPABILITY_KINDS ?? "";
  const allowed = new Set<ExecutableCapabilityKind>(["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"]);
  return new Set(raw.split(",").filter((item): item is ExecutableCapabilityKind => allowed.has(item as ExecutableCapabilityKind)));
}

function resolveCapabilityModel(kind: ExecutableCapabilityKind, requested: string, cwd: string): ResolvedCapabilityModel {
  const config = readModelsConfig();
  const group = config.capabilityModels[kind];
  const projectSettings = readProjectRuntimeSettings(cwd);
  if (!isCapabilityToolEnabledInProject(projectSettings, kind)) {
    throw new Error(`${capabilityKindLabel(kind)} built-in tool is disabled for this project`);
  }
  const enabledModels = group.models.filter((model) => model.id.trim());
  if (enabledModels.length === 0) {
    throw new Error(`${capabilityKindLabel(kind)} 能力模型未配置`);
  }

  const model = findCapabilityModel(kind, enabledModels, group.defaultModel, requested);
  const provider = config.providers.find((item) => item.name === model.provider);
  const baseUrl = trimTrailingSlash(model.baseUrl.trim() || provider?.baseUrl.trim() || "");
  if (!baseUrl) throw new Error(`${capabilityKindLabel(kind)} 模型缺少 API 地址：${capabilityModelKey(model)}`);

  return {
    key: capabilityModelKey(model),
    model,
    provider,
    baseUrl,
    apiKey: resolveSecret(model.apiKey.trim() || provider?.apiKey.trim() || ""),
    timeoutMs: model.timeoutMs ?? defaultTimeoutMs
  };
}

function findCapabilityModel(
  kind: UiModelCapabilityKind,
  models: UiCapabilityModelConfig[],
  defaultModel: string,
  requested: string
): UiCapabilityModelConfig {
  if (requested) {
    const found = models.find((model) =>
      capabilityModelKey(model) === requested
      || model.id === requested
      || `${model.provider}/${model.id}` === requested
    );
    if (found) return found;
  }

  const defaultMatch = defaultModel ? models.find((model) => capabilityModelKey(model) === defaultModel) : undefined;
  return defaultMatch ?? models[0];
}

export async function requestImage(
  resolved: ResolvedCapabilityModel,
  options: { prompt: string; size: string; quality: string; inputImages: string[]; signal?: AbortSignal }
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  ensureReferenceImageInputSupported(resolved, "imageGeneration", options.inputImages.length);
  if (normalizeString(resolved.model.api) === "google-generative-ai") {
    return requestGeminiImage(resolved, options);
  }
  return requestOpenAiImage(resolved, options);
}

async function requestOpenAiImage(
  resolved: ResolvedCapabilityModel,
  options: { prompt: string; size: string; quality: string; inputImages: string[]; signal?: AbortSignal }
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  ensureImageApi(resolved);
  if (options.inputImages.length > 0) {
    return requestOpenAiImageEdit(resolved, options);
  }
  const response = await fetchWithTimeout(`${resolved.baseUrl}/images/generations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(resolved.apiKey)
    },
    body: JSON.stringify(buildOpenAiImageBody(resolved, options)),
    signal: options.signal
  }, resolved.timeoutMs);
  const parsed = await readJsonResponse(response, { capabilityLabel: "图片生成" });
  return resolveGeneratedAsset(resolved, parsed, options.signal, "png", { capabilityLabel: "图片生成" });
}

async function requestOpenAiImageEdit(
  resolved: ResolvedCapabilityModel,
  options: { prompt: string; size: string; quality: string; inputImages: string[]; signal?: AbortSignal }
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  const form = new FormData();
  form.set("model", resolved.model.id);
  form.set("prompt", options.prompt);
  if (options.size) form.set("size", options.size);
  if (options.quality) form.set("quality", options.quality);
  applyOpenAiImageResponseModeToForm(form, resolved.model);
  await appendOpenAiEditImages(form, resolved, options.inputImages, options.signal);

  const response = await fetchWithTimeout(`${resolved.baseUrl}/images/edits`, {
    method: "POST",
    headers: authHeaders(resolved.apiKey),
    body: form,
    signal: options.signal
  }, resolved.timeoutMs);
  const parsed = await readJsonResponse(response, { capabilityLabel: "图片编辑" });
  return resolveGeneratedAsset(resolved, parsed, options.signal, "png", { capabilityLabel: "图片编辑" });
}

function applyOpenAiImageResponseModeToForm(form: FormData, model: UiCapabilityModelConfig): void {
  const api = normalizeString(model.api) || "openai-images";
  const responseMode = normalizeImageResponseMode(model.imageResponseMode || legacyImageResponseMode(api));
  if (responseMode === "response-format-b64") {
    form.set("response_format", "b64_json");
  } else if (responseMode === "response-format-url") {
    form.set("response_format", "url");
  } else if (responseMode === "extra-body-b64") {
    form.set("extra_body", JSON.stringify({ response_format: "b64_json" }));
  } else if (responseMode === "extra-body-url") {
    form.set("extra_body", JSON.stringify({ response_format: "url" }));
  } else if (responseMode === "return-base64") {
    form.set("return_base64", "true");
  }
}

async function appendOpenAiEditImages(
  form: FormData,
  resolved: ResolvedCapabilityModel,
  inputImages: string[],
  signal: AbortSignal | undefined
): Promise<void> {
  const maxBytes = normalizePositiveInteger(resolved.model.maxInputBytes) ?? mediaInputDefaultMaxBytes;
  const fieldName = inputImages.length === 1 ? "image" : "image[]";
  let totalBytes = 0;

  for (let index = 0; index < inputImages.length; index += 1) {
    const upload = await loadOpenAiEditImage(inputImages[index] ?? "", index, resolved, signal, maxBytes - totalBytes);
    totalBytes += upload.bytes.byteLength;
    if (totalBytes > maxBytes) throwReferenceImageTooLarge("inputImagePaths", totalBytes, maxBytes);
    form.append(fieldName, new Blob([Uint8Array.from(upload.bytes)], { type: upload.mimeType }), upload.fileName);
  }
}

async function loadOpenAiEditImage(
  input: string,
  index: number,
  resolved: ResolvedCapabilityModel,
  signal: AbortSignal | undefined,
  remainingBytes: number
): Promise<{ bytes: Buffer; mimeType: string; fileName: string }> {
  let bytes: Buffer;
  let mimeType: string;
  const label = `inputImagePaths[${index}]`;

  if (/^data:/i.test(input)) {
    const parsed = parseDataUrl(input, Math.max(1, remainingBytes), label);
    if (!parsed) throw new Error(`${label} 不是有效的 data URL`);
    bytes = parsed.buffer;
    mimeType = parsed.mimeType;
  } else if (/^https?:\/\//i.test(input)) {
    const response = await fetchWithTimeout(input, { signal }, resolved.timeoutMs);
    if (!response.ok) throw new Error(await formatResponseError(response, { capabilityLabel: "图片编辑参考图" }));
    const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(contentLength) && contentLength > remainingBytes) {
      throwReferenceImageTooLarge(label, contentLength, remainingBytes);
    }
    bytes = Buffer.from(await response.arrayBuffer());
    mimeType = response.headers.get("content-type")?.split(";", 1)[0]?.trim() || "application/octet-stream";
  } else {
    throw new Error(`${label} 不是可上传的图片引用`);
  }

  if (bytes.byteLength > remainingBytes) throwReferenceImageTooLarge(label, bytes.byteLength, remainingBytes);
  mimeType = resolveReferenceImageMimeType(bytes, mimeType);
  if (!mimeType.startsWith("image/")) throw new Error(`${label} 不是图片文件：${mimeType}`);
  const extension = extensionFromMime(mimeType) || "png";
  return { bytes, mimeType, fileName: `image-${index + 1}.${extension}` };
}

async function requestGeminiImage(
  resolved: ResolvedCapabilityModel,
  options: { prompt: string; size: string; quality: string; inputImages: string[]; signal?: AbortSignal }
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  const baseUrl = resolved.baseUrl.trim().replace(/\/+$/, "").replace(/\/v1beta$/i, "").replace(/\/v1$/i, "");
  const modelId = resolved.model.id.trim().replace(/^models\//, "");
  if (!baseUrl) throw new Error("Gemini image model baseUrl is empty");
  if (!modelId) throw new Error("Gemini image model id is empty");
  if (!resolved.apiKey) throw new Error("Gemini image model apiKey is empty");

  const parts: Record<string, unknown>[] = [{ text: options.prompt }];
  for (const inputImage of options.inputImages) {
    const imagePart = geminiInputImagePart(inputImage);
    if (imagePart) parts.push(imagePart);
  }

  const response = await fetchWithTimeout(`${baseUrl}/v1beta/models/${encodeURIComponent(modelId)}:generateContent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": resolved.apiKey
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] }
    }),
    signal: options.signal
  }, resolved.timeoutMs);
  const parsed = await readJsonResponse(response, { capabilityLabel: "图片生成" });
  return resolveGeneratedAsset(resolved, parsed, options.signal, "png", { capabilityLabel: "图片生成" });
}

function geminiInputImagePart(inputImage: string): Record<string, unknown> | null {
  if (!inputImage) return null;
  const dataUrl = inputImage.match(/^data:([^;,]+)?;base64,(.*)$/s);
  if (dataUrl) {
    return {
      inlineData: {
        mimeType: dataUrl[1] || "image/png",
        data: dataUrl[2] || ""
      }
    };
  }
  if (/^https?:\/\//i.test(inputImage)) {
    return {
      fileData: {
        mimeType: "image/png",
        fileUri: inputImage
      }
    };
  }
  return null;
}

function buildOpenAiImageBody(
  resolved: ResolvedCapabilityModel,
  options: { prompt: string; size: string; quality: string }
): Record<string, unknown> {
  const api = normalizeString(resolved.model.api) || "openai-images";
  const responseMode = normalizeImageResponseMode(resolved.model.imageResponseMode || legacyImageResponseMode(api));
  const body: Record<string, unknown> = {
    model: resolved.model.id,
    prompt: options.prompt,
    ...(options.size ? { size: options.size } : {}),
    ...(options.quality ? { quality: options.quality } : {})
  };
  const extraBody: Record<string, unknown> = {};

  if (responseMode === "response-format-b64") {
    body.response_format = "b64_json";
  } else if (responseMode === "response-format-url") {
    body.response_format = "url";
  } else if (responseMode === "extra-body-b64") {
    extraBody.response_format = "b64_json";
  } else if (responseMode === "extra-body-url") {
    extraBody.response_format = "url";
  } else if (responseMode === "return-base64") {
    body.return_base64 = true;
  }

  if (Object.keys(extraBody).length > 0) {
    body.extra_body = extraBody;
  }
  return body;
}

function legacyImageResponseMode(api: string): string {
  if (api === "openai-images-response-format-b64") return "response-format-b64";
  if (api === "openai-images-response-format-url") return "response-format-url";
  if (api === "openai-images-extra-body-b64") return "extra-body-b64";
  if (api === "openai-images-extra-body-url") return "extra-body-url";
  if (api === "openai-images-return-base64") return "return-base64";
  return "auto";
}

function normalizeImageResponseMode(value: string): string {
  return ["auto", "response-format-b64", "response-format-url", "extra-body-url", "extra-body-b64", "return-base64"].includes(value)
    ? value
    : "auto";
}

function normalizeVideoCreateEndpointMode(value: string): string {
  return ["auto", "videos", "videos-generations"].includes(value) ? value : "auto";
}

function normalizeOptionalParamMode(value: string, fallback: "auto" | "always" | "never"): "auto" | "always" | "never" {
  return value === "auto" || value === "always" || value === "never" ? value : fallback;
}

function isEndpointFallbackStatus(status: number): boolean {
  return status === 404 || status === 405 || status === 501;
}

function isPendingStatus(status: string): boolean {
  return ["queued", "pending", "running", "processing", "in_progress", "submitted"].includes(status);
}

function isSuccessfulStatus(status: string): boolean {
  return ["completed", "complete", "succeeded", "success", "done"].includes(status);
}

async function requestOpenAiVideo(
  resolved: ResolvedCapabilityModel,
  options: { prompt: string; inputImages: string[]; timeoutMs: number; signal?: AbortSignal }
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  ensureApi(resolved, "openai-video-async", "视频生成");
  const body: Record<string, unknown> = {
    model: resolved.model.id,
    prompt: options.prompt
  };
  const imageInput = normalizeImageRequestInput(options.inputImages);
  if (imageInput) {
    body.image = imageInput;
  }
  const response = await requestVideoCreate(resolved, body, options);
  const parsed = await readJsonResponse(response, { capabilityLabel: "视频生成" });
  const immediate = await tryResolveGeneratedAsset(resolved, parsed, options.signal, "mp4", { capabilityLabel: "视频生成" });
  if (immediate) return immediate;

  const taskId = extractTaskId(parsed);
  if (!taskId) {
    throw new Error("视频生成接口没有返回视频文件、URL 或任务 ID");
  }
  return pollVideoTask(resolved, taskId, options.timeoutMs, options.signal);
}

async function requestVideoCreate(
  resolved: ResolvedCapabilityModel,
  body: Record<string, unknown>,
  options: { timeoutMs: number; signal?: AbortSignal }
): Promise<Response> {
  const mode = normalizeVideoCreateEndpointMode(resolved.model.videoCreateEndpointMode);
  const paths = mode === "videos"
    ? ["/videos"]
    : mode === "videos-generations"
      ? ["/videos/generations"]
      : ["/videos", "/videos/generations"];
  let lastResponse: Response | undefined;
  for (const path of paths) {
    const response = await fetchWithTimeout(`${resolved.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(resolved.apiKey)
      },
      body: JSON.stringify(body),
      signal: options.signal
    }, options.timeoutMs);
    if (response.ok || paths.length === 1 || !isEndpointFallbackStatus(response.status)) return response;
    lastResponse = response;
  }
  return lastResponse ?? fetchWithTimeout(`${resolved.baseUrl}/videos`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(resolved.apiKey)
    },
    body: JSON.stringify(body),
    signal: options.signal
  }, options.timeoutMs);
}

async function pollVideoTask(
  resolved: ResolvedCapabilityModel,
  taskId: string,
  timeoutMs: number,
  signal: AbortSignal | undefined
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  const startedAt = Date.now();
  const rootBaseUrl = trimVersionSuffix(resolved.baseUrl);
  const urls = [
    `${rootBaseUrl}/agnesapi?video_id=${encodeURIComponent(taskId)}&model_name=${encodeURIComponent(resolved.model.id)}`,
    `${rootBaseUrl}/agnesapi?video_id=${encodeURIComponent(taskId)}`,
    `${resolved.baseUrl}/agnesapi?video_id=${encodeURIComponent(taskId)}`,
    `${resolved.baseUrl}/videos/${encodeURIComponent(taskId)}`,
    `${resolved.baseUrl}/videos/generations/${encodeURIComponent(taskId)}`,
    `${resolved.baseUrl}/tasks/${encodeURIComponent(taskId)}`
  ];
  let lastError = "";
  while (Date.now() - startedAt < timeoutMs) {
    if (signal?.aborted) throw new Error("video_generate aborted");
    let sawPending = false;
    let terminalWithoutAsset = "";
    for (const url of urls) {
      try {
        const response = await fetchWithTimeout(url, {
          method: "GET",
          headers: authHeaders(resolved.apiKey),
          signal
        }, Math.min(30000, timeoutMs));
        if (response.status === 404) continue;
        const parsed = await readJsonResponse(response, { capabilityLabel: "视频生成" });
        const asset = await tryResolveGeneratedAsset(resolved, parsed, signal, "mp4", { capabilityLabel: "视频生成" });
        if (asset) return asset;
        const status = extractStatus(parsed);
        if (status === "failed" || status === "error" || status === "cancelled") {
          throw new Error(formatTaskFailure("视频生成失败", status, parsed));
        }
        if (isPendingStatus(status)) {
          sawPending = true;
          break;
        }
        if (isSuccessfulStatus(status)) {
          terminalWithoutAsset = "视频任务已完成，但响应里没有可识别的视频文件或 URL";
          continue;
        }
      } catch (error) {
        if (!sawPending) lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (terminalWithoutAsset && !sawPending) throw new Error(terminalWithoutAsset);
    await sleep(3000, signal);
  }
  throw new Error(lastError ? `视频生成超时：${lastError}` : "视频生成超时");
}

async function requestOpenAiSpeech(
  resolved: ResolvedCapabilityModel,
  options: { text: string; voice: string; format: string; requestedFormat: string; signal?: AbortSignal }
): Promise<Buffer> {
  ensureApi(resolved, "openai-audio-speech", "文字转语音");
  const body: Record<string, unknown> = {
    model: resolved.model.id,
    input: options.text,
    voice: options.voice
  };
  const formatMode = normalizeOptionalParamMode(resolved.model.speechFormatMode, "auto");
  if (formatMode === "always" || (formatMode === "auto" && options.requestedFormat)) {
    body.response_format = options.format;
  }
  const response = await fetchWithTimeout(`${resolved.baseUrl}/audio/speech`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(resolved.apiKey)
    },
    body: JSON.stringify(body),
    signal: options.signal
  }, resolved.timeoutMs);
  return readBinaryResponse(response, { capabilityLabel: "文字转语音" });
}

async function requestOpenAiTranscription(
  resolved: ResolvedCapabilityModel,
  options: { audioPath: string; language: string; prompt: string; signal?: AbortSignal }
): Promise<string> {
  ensureApi(resolved, "openai-audio-transcriptions", "语音转文字");
  const form = new FormData();
  form.set("model", resolved.model.id);
  form.set("file", new Blob([readFileSync(options.audioPath)]), basename(options.audioPath));
  if (normalizeOptionalParamMode(resolved.model.transcriptionFormatMode, "auto") === "always") {
    form.set("response_format", "json");
  }
  if (options.language) form.set("language", options.language);
  if (options.prompt) form.set("prompt", options.prompt);

  const response = await fetchWithTimeout(`${resolved.baseUrl}/audio/transcriptions`, {
    method: "POST",
    headers: authHeaders(resolved.apiKey),
    body: form,
    signal: options.signal
  }, resolved.timeoutMs);
  const parsed = await readJsonResponse(response, { capabilityLabel: "语音转文字" });
  const text = readStringField(parsed, "text");
  if (text) return text;
  return JSON.stringify(parsed);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  const signal = mergeAbortSignals(init.signal ?? undefined, controller.signal);
  try {
    return await fetch(url, { ...init, signal });
  } finally {
    clearTimeout(timer);
  }
}

function mergeAbortSignals(signalA: AbortSignal | undefined, signalB: AbortSignal): AbortSignal {
  if (!signalA) return signalB;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signalA.aborted || signalB.aborted) {
    controller.abort();
  } else {
    signalA.addEventListener("abort", abort, { once: true });
    signalB.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}

async function readBinaryResponse(response: Response, context: CapabilityResponseErrorContext = {}): Promise<Buffer> {
  if (!response.ok) throw new Error(await formatResponseError(response, context));
  return Buffer.from(await response.arrayBuffer());
}

async function readJsonResponse(response: Response, context: CapabilityResponseErrorContext = {}): Promise<unknown> {
  const text = await response.text();
  if (!response.ok) throw new Error(formatResponseErrorText(response.status, text, context));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { text };
  }
}

async function formatResponseError(response: Response, context: CapabilityResponseErrorContext = {}): Promise<string> {
  const text = await response.text();
  return formatResponseErrorText(response.status, text, context);
}

async function resolveGeneratedAsset(
  resolved: ResolvedCapabilityModel,
  parsed: unknown,
  signal: AbortSignal | undefined,
  fallbackExtension: string,
  context: CapabilityResponseErrorContext = {}
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  const asset = await tryResolveGeneratedAsset(resolved, parsed, signal, fallbackExtension, context);
  if (!asset) throw new Error("生成接口没有返回可识别的文件内容或 URL");
  return asset;
}

async function tryResolveGeneratedAsset(
  resolved: ResolvedCapabilityModel,
  parsed: unknown,
  signal: AbortSignal | undefined,
  fallbackExtension: string,
  context: CapabilityResponseErrorContext = {}
): Promise<{ bytes: Buffer; mimeType: string; extension: string } | null> {
  const direct = extractAssetPayload(parsed);
  if (!direct) return null;
  if (direct.kind === "base64") {
    return {
      bytes: Buffer.from(stripBase64Prefix(direct.value), "base64"),
      mimeType: direct.mimeType || mimeFromExtension(fallbackExtension),
      extension: extensionFromMime(direct.mimeType) || fallbackExtension
    };
  }
  if (direct.value.startsWith("data:")) {
    return dataUrlToAsset(direct.value, fallbackExtension);
  }
  return downloadAsset(resolved, direct.value, signal, fallbackExtension, context);
}

async function downloadAsset(
  resolved: ResolvedCapabilityModel,
  url: string,
  signal: AbortSignal | undefined,
  fallbackExtension: string,
  context: CapabilityResponseErrorContext = {}
): Promise<{ bytes: Buffer; mimeType: string; extension: string }> {
  let response = await fetchWithTimeout(url, {
    method: "GET",
    headers: {},
    signal
  }, resolved.timeoutMs);
  if ((response.status === 401 || response.status === 403) && resolved.apiKey) {
    response = await fetchWithTimeout(url, {
      method: "GET",
      headers: authHeaders(resolved.apiKey),
      signal
    }, resolved.timeoutMs);
  }
  if (!response.ok) throw new Error(await formatResponseError(response, context));
  const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim() || mimeFromExtension(fallbackExtension);
  return {
    bytes: Buffer.from(await response.arrayBuffer()),
    mimeType,
    extension: extensionFromMime(mimeType) || extensionFromUrl(url) || fallbackExtension
  };
}

function extractAssetPayload(value: unknown): { kind: "base64" | "url"; value: string; mimeType?: string } | null {
  if (typeof value === "string") {
    if (value.startsWith("data:")) return { kind: "url", value };
    if (/^https?:\/\//i.test(value)) return { kind: "url", value };
    if (looksLikeBase64(value)) return { kind: "base64", value };
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractAssetPayload(item);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  for (const key of ["b64_json", "base64", "image_base64", "video_base64", "contentBase64", "data"]) {
    const item = value[key];
    if (typeof item === "string" && item.trim()) return { kind: "base64", value: item, mimeType: readStringField(value, "mimeType") || readStringField(value, "mime_type") };
  }
  for (const key of ["url", "file_url", "image_url", "video_url", "output_url", "download_url"]) {
    const item = value[key];
    if (typeof item === "string" && item.trim()) return { kind: "url", value: item };
  }
  for (const key of ["candidates", "content", "parts", "inlineData", "inline_data", "remixed_from_video_id", "video", "media", "data", "output", "outputs", "result", "results", "file", "files", "artifact", "artifacts"]) {
    const found = extractAssetPayload(value[key]);
    if (found) return found;
  }
  return null;
}

function extractTaskId(value: unknown): string {
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = extractTaskId(item);
      if (nested) return nested;
    }
    return "";
  }
  if (!isRecord(value)) return "";
  for (const key of ["video_id", "videoId", "id", "task_id", "taskId", "job_id", "jobId", "request_id", "requestId"]) {
    const item = value[key];
    if (typeof item === "string" && item.trim()) return item.trim();
  }
  for (const key of ["data", "result", "task", "job"]) {
    const nested = extractTaskId(value[key]);
    if (nested) return nested;
  }
  return "";
}

function extractStatus(value: unknown): string {
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = extractStatus(item);
      if (nested) return nested;
    }
    return "";
  }
  if (!isRecord(value)) return "";
  for (const key of ["status", "state", "phase"]) {
    const item = value[key];
    if (typeof item === "string") return item.trim().toLowerCase();
  }
  for (const key of ["data", "result", "task", "job"]) {
    const nested = extractStatus(value[key]);
    if (nested) return nested;
  }
  return "";
}

function formatResponseErrorText(status: number, text: string, context: CapabilityResponseErrorContext): string {
  const details = extractResponseErrorDetails(text);
  const http = formatHttpError(status, details);
  const upstream = formatUpstreamError(details, text);
  const prefix = context.capabilityLabel
    ? `${context.capabilityLabel}失败：上游返回 ${http}`
    : `请求失败：上游返回 ${http}`;
  return `${prefix}${upstream ? `：${upstream}` : `：${trimText(text) || "空响应"}`}`;
}

function formatTaskFailure(prefix: string, status: string, payload: unknown): string {
  const details = readResponseErrorDetails(payload);
  const tags = [details.type, details.code].filter((item, index, items) => item && items.indexOf(item) === index);
  const upstream = formatUpstreamError(details, stringifyPayloadForError(payload));
  return `${prefix}：${status}${tags.length > 0 ? `（${tags.join(" / ")}）` : ""}${upstream ? `：${upstream}` : ""}`;
}

function formatHttpError(status: number, details: ParsedResponseError): string {
  const tags = [details.type, details.code].filter((item, index, items) => item && items.indexOf(item) === index);
  return tags.length > 0 ? `HTTP ${status}（${tags.join(" / ")}）` : `HTTP ${status}`;
}

function formatUpstreamError(details: ParsedResponseError, text: string): string {
  if (details.message) return trimText(details.message);
  return trimText(text.trim());
}

function stringifyPayloadForError(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function extractResponseErrorDetails(text: string): ParsedResponseError {
  let result: ParsedResponseError = { message: "", type: "", code: "" };
  for (const parsed of parseResponseJsonValues(text)) {
    result = mergeResponseErrorDetails(result, readResponseErrorDetails(parsed));
    if (result.message && result.type && result.code) break;
  }
  return result;
}

function parseResponseJsonValues(text: string): unknown[] {
  const values: unknown[] = [];
  const trimmed = text.trim();
  pushParsedJson(values, trimmed);

  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*data:\s*(.+)\s*$/);
    const payload = match?.[1]?.trim();
    if (payload && payload !== "[DONE]") pushParsedJson(values, payload);
  }

  const firstJson = parseFirstJsonValue(trimmed);
  if (firstJson !== undefined) values.push(firstJson);
  return values;
}

function pushParsedJson(values: unknown[], text: string): void {
  if (!text) return;
  try {
    values.push(JSON.parse(text) as unknown);
  } catch {
    // Some providers append SSE frames after an initial JSON error body.
  }
}

function parseFirstJsonValue(text: string): unknown | undefined {
  const start = text.search(/[\[{]/);
  if (start < 0) return undefined;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      continue;
    }

    if (char === "\"") {
      inString = true;
    } else if (char === "{" || char === "[") {
      depth += 1;
    } else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1)) as unknown;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

function readResponseErrorDetails(value: unknown, depth = 0): ParsedResponseError {
  if (depth > 8) return { message: "", type: "", code: "" };
  if (typeof value === "string") return { message: value.trim(), type: "", code: "" };
  if (Array.isArray(value)) {
    return value.reduce<ParsedResponseError>(
      (result, item) => mergeResponseErrorDetails(result, readResponseErrorDetails(item, depth + 1)),
      { message: "", type: "", code: "" }
    );
  }
  if (!isRecord(value)) return { message: "", type: "", code: "" };

  let result: ParsedResponseError = {
    message: readStringField(value, "message")
      || readStringField(value, "error_description")
      || readStringField(value, "detail")
      || readStringField(value, "details"),
    type: readStringField(value, "type") || readStringField(value, "error_type"),
    code: readStringField(value, "code") || readStringField(value, "error_code")
  };

  if (typeof value.error === "string" && !result.message) {
    result = { ...result, message: value.error.trim() };
  }

  for (const key of ["error", "errors", "data", "details", "response", "body", "result", "cause"]) {
    result = mergeResponseErrorDetails(result, readResponseErrorDetails(value[key], depth + 1));
    if (result.message && result.type && result.code) break;
  }
  return result;
}

function mergeResponseErrorDetails(current: ParsedResponseError, next: ParsedResponseError): ParsedResponseError {
  return {
    message: mergeErrorMessages(current.message, next.message),
    type: current.type || next.type,
    code: current.code || next.code
  };
}

function mergeErrorMessages(current: string, next: string): string {
  const left = current.trim();
  const right = next.trim();
  if (!left) return right;
  if (!right) return left;
  const leftLower = left.toLowerCase();
  const rightLower = right.toLowerCase();
  if (leftLower.includes(rightLower) || rightLower.includes(leftLower)) return left.length >= right.length ? left : right;
  return `${left}; ${right}`;
}

function writeAttachmentFile(ctx: ExtensionContext, requestedName: unknown, fallbackName: string, bytes: Buffer): string {
  const attachmentsDir = join(ctx.cwd, "Attachments");
  mkdirSync(attachmentsDir, { recursive: true });
  const safeName = safeFileName(normalizeString(requestedName) || fallbackName);
  const extension = extname(safeName);
  const baseName = extension ? safeName.slice(0, -extension.length) : safeName;
  let target = join(attachmentsDir, safeName);
  let index = 2;
  while (existsSync(target)) {
    target = join(attachmentsDir, `${baseName}-${index}${extension}`);
    index += 1;
  }
  writeFileSync(target, bytes);
  return target;
}

function resolveProjectFile(cwd: string, input: string, label: string): string {
  if (!input) throw new Error(`${label} is required`);
  const resolved = isAbsolute(input) ? resolve(input) : resolve(cwd, input);
  const rel = relative(resolve(cwd), resolved);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`${label} 只能读取当前项目目录内的文件：${input}`);
  }
  if (!existsSync(resolved)) throw new Error(`文件不存在：${input}`);
  return resolved;
}

async function resolveImageInputValues(resolved: ResolvedCapabilityModel, kind: ExecutableCapabilityKind, cwd: string, inputs: string[], label: string): Promise<string[]> {
  ensureReferenceImageInputSupported(resolved, kind, inputs.length);
  const maxImages = normalizePositiveInteger(resolved.model.maxInputImages);
  if (maxImages !== null && inputs.length > maxImages) {
    throw new Error(`${capabilityKindLabel(kind)} 参考图过多：当前 ${inputs.length} 张，当前模型最多支持 ${maxImages} 张。`);
  }

  const maxBytes = normalizePositiveInteger(resolved.model.maxInputBytes) ?? mediaInputDefaultMaxBytes;
  const imageLimits = resolveReferenceImageLimits(resolved.model, maxBytes);
  const localInputCount = Math.max(1, inputs.filter((input) => !/^https?:\/\//i.test(input)).length);
  const perImageMaxBytes = Math.max(1, Math.floor(maxBytes / localInputCount));
  let totalBytes = 0;
  const resolvedInputs: string[] = [];

  for (const input of inputs) {
    if (/^https?:\/\//i.test(input)) {
      resolvedInputs.push(input);
      continue;
    }
    if (/^data:/i.test(input)) {
      const prepared = await prepareReferenceImageDataUrl(input, { ...imageLimits, maxBytes: perImageMaxBytes }, `${label} data URL`);
      totalBytes += prepared.bytes;
      assertReferenceImageByteLimit(kind, totalBytes, maxBytes);
      resolvedInputs.push(prepared.dataUrl);
      continue;
    }

    const filePath = resolveProjectFile(cwd, input, label);
    const prepared = await prepareReferenceImageFile(filePath, { ...imageLimits, maxBytes: perImageMaxBytes }, input);
    totalBytes += prepared.bytes;
    assertReferenceImageByteLimit(kind, totalBytes, maxBytes);
    resolvedInputs.push(prepared.dataUrl);
  }

  return resolvedInputs;
}

function ensureReferenceImageInputSupported(resolved: ResolvedCapabilityModel, kind: ExecutableCapabilityKind, inputCount: number): void {
  if (inputCount === 0 || resolved.model.input.includes("image")) return;
  throw new Error(`${capabilityKindLabel(kind)} 当前模型未声明支持图片输入，不能使用 inputImagePaths。请在模型设置中启用“支持图像输入”，并确认上游模型确实支持参考图。`);
}

function resolveReferenceImageLimits(model: UiCapabilityModelConfig, maxBytes: number): ReferenceImageLimits {
  return {
    maxBytes,
    maxDecodeBytes: resolveMediaDecodeByteLimit(maxBytes),
    maxOutputSide: normalizePositiveInteger(model.maxInputImageSide) ?? mediaInputDefaultMaxOutputSide,
    maxOutputPixels: normalizePositiveInteger(model.maxInputImagePixels) ?? mediaInputDefaultMaxOutputPixels
  };
}

async function prepareReferenceImageFile(filePath: string, limits: ReferenceImageLimits, label: string): Promise<{ dataUrl: string; bytes: number }> {
  const buffer = readFileSync(filePath);
  const mimeType = mimeFromExtension(extname(filePath).replace(/^\./, "")) || "application/octet-stream";
  return prepareReferenceImageBuffer(buffer, mimeType, limits, label);
}

async function prepareReferenceImageDataUrl(value: string, limits: ReferenceImageLimits, label: string): Promise<{ dataUrl: string; bytes: number }> {
  const parsed = parseDataUrl(value, limits.maxDecodeBytes, label);
  if (!parsed) {
    const bytes = estimateDataUrlDecodedBytes(value);
    if (bytes > limits.maxDecodeBytes) throwReferenceImageTooLarge(label, bytes, limits.maxDecodeBytes);
    return { dataUrl: value, bytes };
  }
  return prepareReferenceImageBuffer(parsed.buffer, parsed.mimeType, limits, label);
}

function parseDataUrl(value: string, maxDecodeBytes: number, label: string): { buffer: Buffer; mimeType: string } | null {
  const match = value.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (!match) return null;
  const mimeType = match[1] || "application/octet-stream";
  const payload = match[3] ?? "";
  if (match[2]) {
    const estimatedBytes = estimateBase64DecodedBytes(payload);
    if (estimatedBytes > maxDecodeBytes) throwReferenceImageTooLarge(label, estimatedBytes, maxDecodeBytes);
    return { buffer: Buffer.from(payload.replace(/\s/g, ""), "base64"), mimeType };
  }
  try {
    return { buffer: Buffer.from(decodeURIComponent(payload), "utf8"), mimeType };
  } catch {
    return { buffer: Buffer.from(payload, "utf8"), mimeType };
  }
}

async function prepareReferenceImageBuffer(buffer: Buffer, mimeType: string, limits: ReferenceImageLimits, label: string): Promise<{ dataUrl: string; bytes: number }> {
  const normalizedMimeType = resolveReferenceImageMimeType(buffer, mimeType);
  if (!normalizedMimeType.startsWith("image/")) {
    throw new Error(`${label} 不是图片文件：${mimeType || "unknown"}`);
  }

  if (canUseOriginalReferenceImage(buffer, normalizedMimeType, limits)) {
    return { dataUrl: bufferToDataUrl(buffer, normalizedMimeType), bytes: buffer.byteLength };
  }
  if (normalizedMimeType === "image/gif" || normalizedMimeType === "image/svg+xml") {
    throwReferenceImageTooLarge(label, buffer.byteLength, limits.maxBytes);
  }

  try {
    const optimized = await getReferenceImageProcessor().encode(buffer, {
      format: "auto",
      maxBytes: limits.maxBytes,
      limits: {
        maxWidth: limits.maxOutputSide,
        maxHeight: limits.maxOutputSide,
        maxPixels: limits.maxOutputPixels
      },
      opaque: { format: "jpeg", quality: 86 },
      transparent: { format: "png", compressionLevel: 9 },
      search: {
        maxSide: resolveImageSideSteps(limits.maxOutputSide),
        quality: mediaInputQualitySteps,
        compressionLevel: mediaInputPngCompressionSteps
      },
      transparency: "auto",
      autoOrient: true
    });
    if (optimized.bytes > limits.maxBytes) throwReferenceImageTooLarge(label, optimized.bytes, limits.maxBytes);
    return { dataUrl: bufferToDataUrl(optimized.data, optimized.mimeType), bytes: optimized.bytes };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} 无法压缩到 ${formatBytes(limits.maxBytes)} 以内：${message}`);
  }
}

let referenceImageProcessor: ReturnType<typeof createRastermill> | null = null;

function getReferenceImageProcessor(): ReturnType<typeof createRastermill> {
  referenceImageProcessor ??= createRastermill({
    execution: "auto",
    limits: {
      inputPixels: mediaInputProcessorMaxPixels,
      outputPixels: mediaInputProcessorMaxPixels
    },
    temp: {
      prefix: "piagentui-img-"
    }
  });
  return referenceImageProcessor;
}

function canUseOriginalReferenceImage(buffer: Buffer, mimeType: string, limits: ReferenceImageLimits): boolean {
  if (buffer.byteLength > limits.maxBytes) return false;
  if (mimeType === "image/gif" || mimeType === "image/svg+xml") return true;
  const metadata = readImageMetadataFromHeader(buffer);
  if (!metadata) return true;
  return Math.max(metadata.width, metadata.height) <= limits.maxOutputSide
    && metadata.width * metadata.height <= limits.maxOutputPixels;
}

function resolveReferenceImageMimeType(buffer: Buffer, fallback: string): string {
  const probed = readImageProbeFromHeader(buffer)?.format;
  if (probed === "jpeg") return "image/jpeg";
  if (probed === "png") return "image/png";
  if (probed === "webp") return "image/webp";
  if (probed === "gif") return "image/gif";
  if (probed === "bmp") return "image/bmp";
  if (probed === "tiff") return "image/tiff";
  if (probed === "heif") return "image/heif";
  if (probed === "avif") return "image/avif";
  return fallback.toLowerCase();
}

function bufferToDataUrl(buffer: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

function throwReferenceImageTooLarge(label: string, bytes: number, maxBytes: number): never {
  throw new Error(`${label} 参考图太大：当前约 ${formatBytes(bytes)}，限制 ${formatBytes(maxBytes)}。请减少参考图数量，或先压缩图片。`);
}

function assertReferenceImageByteLimit(kind: ExecutableCapabilityKind, totalBytes: number, maxBytes: number): void {
  if (totalBytes <= maxBytes) return;
  throw new Error(`${capabilityKindLabel(kind)} 参考图太大：当前约 ${formatBytes(totalBytes)}，限制 ${formatBytes(maxBytes)}。请减少参考图数量，或先压缩图片。`);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function normalizeImageRequestInput(inputImages: string[]): string | string[] {
  if (inputImages.length === 0) return "";
  return inputImages.length === 1 ? inputImages[0] : inputImages;
}

function ensureImageApi(resolved: ResolvedCapabilityModel): void {
  const api = resolved.model.api.trim();
  if (!openAiImageApis.has(api)) {
    throw new Error(`图片生成当前内置执行只支持 OpenAI-compatible Images 档位，当前模型协议是 ${api}`);
  }
}

function ensureApi(resolved: ResolvedCapabilityModel, expected: string, label: string): void {
  const api = resolved.model.api.trim();
  if (api && api !== expected) {
    throw new Error(`${label} 当前内置执行只支持 ${expected}，当前模型协议是 ${api}`);
  }
}

function authHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function resolveSecret(value: string): string {
  if (!value) return "";
  if (value.startsWith("!")) throw new Error("能力模型暂不执行命令型 API Key，请改用明文或 $ENV 环境变量");
  return value.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (_match, braced: string | undefined, bare: string | undefined) => {
    const name = braced ?? bare ?? "";
    const envValue = process.env[name];
    if (!envValue) throw new Error(`环境变量 ${name} 未设置`);
    return envValue;
  });
}

function normalizeAudioFormat(value: unknown): string {
  const normalized = normalizeString(value).toLowerCase();
  return ["mp3", "opus", "aac", "flac", "wav", "pcm"].includes(normalized) ? normalized : "mp3";
}

function readPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function dataUrlToAsset(value: string, fallbackExtension: string): { bytes: Buffer; mimeType: string; extension: string } {
  const match = value.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/s);
  if (!match) {
    return {
      bytes: Buffer.from(value),
      mimeType: mimeFromExtension(fallbackExtension),
      extension: fallbackExtension
    };
  }
  const mimeType = match[1] || mimeFromExtension(fallbackExtension);
  return {
    bytes: Buffer.from(decodeURIComponent(match[2] ?? ""), value.includes(";base64,") ? "base64" : "utf8"),
    mimeType,
    extension: extensionFromMime(mimeType) || fallbackExtension
  };
}

function stripBase64Prefix(value: string): string {
  const commaIndex = value.indexOf(",");
  return value.startsWith("data:") && commaIndex >= 0 ? value.slice(commaIndex + 1) : value;
}

function looksLikeBase64(value: string): boolean {
  const trimmed = stripBase64Prefix(value).trim();
  return trimmed.length > 80 && /^[A-Za-z0-9+/=\r\n]+$/.test(trimmed);
}

function extensionFromUrl(value: string): string {
  try {
    const pathname = new URL(value).pathname;
    const extension = extname(pathname).replace(/^\./, "").toLowerCase();
    return extension || "";
  } catch {
    return "";
  }
}

function extensionFromMime(mimeType: string | undefined): string {
  const normalized = (mimeType ?? "").toLowerCase();
  if (normalized.includes("png")) return "png";
  if (normalized.includes("jpeg") || normalized.includes("jpg")) return "jpg";
  if (normalized.includes("webp")) return "webp";
  if (normalized.includes("gif")) return "gif";
  if (normalized.includes("mp4")) return "mp4";
  if (normalized.includes("webm")) return "webm";
  if (normalized.includes("quicktime")) return "mov";
  if (normalized.includes("mpeg")) return "mp3";
  if (normalized.includes("wav")) return "wav";
  if (normalized.includes("flac")) return "flac";
  if (normalized.includes("ogg") || normalized.includes("opus")) return "opus";
  return "";
}

function mimeFromExtension(extension: string): string {
  const normalized = extension.replace(/^\./, "").toLowerCase();
  if (normalized === "png") return "image/png";
  if (normalized === "jpg" || normalized === "jpeg") return "image/jpeg";
  if (normalized === "webp") return "image/webp";
  if (normalized === "gif") return "image/gif";
  if (normalized === "mp4") return "video/mp4";
  if (normalized === "webm") return "video/webm";
  if (normalized === "mov") return "video/quicktime";
  if (normalized === "wav") return "audio/wav";
  if (normalized === "flac") return "audio/flac";
  if (normalized === "opus") return "audio/ogg";
  if (normalized === "aac") return "audio/aac";
  return "audio/mpeg";
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error("aborted"));
  return new Promise((resolveSleep, reject) => {
    const timer = setTimeout(resolveSleep, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    }, { once: true });
  });
}

function capabilityModelKey(model: Pick<UiCapabilityModelConfig, "provider" | "id">): string {
  return `${model.provider.trim() || "custom"}/${model.id.trim()}`.replace(/^\/+/, "");
}

function capabilityKindLabel(kind: UiModelCapabilityKind): string {
  if (kind === "textToSpeech") return "文字转语音";
  if (kind === "speechToText") return "语音转文字";
  if (kind === "imageGeneration") return "图片生成";
  if (kind === "videoGeneration") return "视频生成";
  return "Embedding";
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function trimVersionSuffix(value: string): string {
  return trimTrailingSlash(value).replace(/\/v\d+(?:\.\d+)?$/i, "");
}

function safeFileName(value: string): string {
  const cleaned = value.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_").trim();
  return cleaned || "speech.mp3";
}

function normalizeString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => normalizeString(item)).filter(Boolean)
    : [];
}

function trimText(value: string): string {
  return value.length > 500 ? `${value.slice(0, 500)}...` : value;
}

function formatProjectPath(cwd: string, filePath: string): string {
  return relative(cwd, filePath).replace(/\\/g, "/");
}

function readStringField(record: unknown, key: string): string {
  return isRecord(record) && typeof record[key] === "string" ? record[key] : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
