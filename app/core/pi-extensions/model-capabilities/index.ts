import { currentSecurityContext } from "../../security/context.ts";
import { resolveHostFilePath } from "../../security/sandbox/environment.ts";
import { pathInside } from "../../security/resources.ts";
import { readProjectSecuritySettings } from "../../project-store.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createRastermill, readImageMetadataFromHeader, readImageProbeFromHeader } from "rastermill";
import { Type, type TSchema } from "typebox";
import { readEffectiveModelConfiguration, readModelsConfig, type UiCapabilityModelConfig, type UiModelCapabilityKind, type UiModelConfigProvider } from "../../model-config.ts";
import {
  createMediaTaskRequestHash,
  getMediaTaskRegistry,
  isActiveMediaTaskStatus,
  isTerminalMediaTaskStatus,
  mediaTaskCustomType,
  type MediaTaskKind,
  type MediaTaskRecord,
  type MediaTaskRegistry,
  type SubmittedMediaTask
} from "../../media-task-registry.ts";
import { isCapabilityToolEnabledInProject, readProjectRuntimeSettings } from "../../project-settings.ts";
import { mergeCapabilityRequestDefaults, speechAudioFormats, type CapabilityRequestDefaults } from "../../../shared/capability-request-defaults.ts";
import { speechParameterRules, openRouterVideoCapabilities, adaptMediaInputParameters } from "../../../shared/provider-capabilities.ts";
import type { MediaModelCapabilities } from "../../../shared/media-capabilities.ts";
import { resolveModelConnection } from '../../../shared/model-connections.ts';
import { modelRequestTransport, redactModelSecrets, sameModelConnection } from "../../model-request-boundary.ts";
import { requestResponsesImage } from "./responses-image.ts";
import { registerPiImageModel, requestPiImage } from "./pi-images.ts";
import { readMediaUsage, type MediaUsage } from "../../media-usage.ts";
import { requestNativeImage, requestNativeVideo } from "./native-media-adapters.ts";
import { requestProviderImage, requestProviderVideo, type AdapterHttp } from "./media-adapters.ts";
import { requestProviderSpeech } from "./speech-adapters.ts";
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
import { preferJsonSchemaConstrainedSampling } from "../constrained-sampling.ts";
import {
  defaultCapabilityProtocols,
  isSupportedCapabilityProtocol,
  mediaProtocolCapabilities,
  normalizeReferenceImageFormat,
  type MediaOperation,
  type CapabilityProtocolId
} from "../../../shared/model-capability-protocols.ts";

import { resolveMediaCapabilities, validateGenerationParameters, validateNativeParameter, generationParameterTypes, type GenerationParameters, type GenerationParameter, type NativeParameterValue } from "../../../shared/media-capabilities.ts";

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

const defaultCapabilityTimeoutMs: Record<ExecutableCapabilityKind, number> = {
  imageGeneration: 15 * 60_000,
  videoGeneration: 30 * 60_000,
  textToSpeech: 2 * 60_000,
  speechToText: 5 * 60_000
};
type CapabilityFetch = (
  input: string | URL | Request,
  init?: RequestInit & { dispatcher?: object }
) => Promise<Response>;

type CapabilityHttpRuntime = {
  fetch: CapabilityFetch;
  dispatcher: object;
  FormData: typeof FormData;
};

export type ReferenceImage = string | {
  bytes?: Buffer;
  mimeType?: string;
  sourceUrl?: string;
  sourcePath?: string;
};
export type GeneratedAsset = { bytes: Buffer; mimeType: string; extension: string; sourceUrl?: string; sourceUrlExpiresAt?: string; additionalAssets?: GeneratedAsset[]; warnings?: string[]; usage?: MediaUsage };
export type ImageRequestOptions = GenerationParameters & { prompt: string; inputImages: ReferenceImage[]; signal?: AbortSignal };
export type VideoRequestOptions = GenerationParameters & {
  prompt: string; inputImages: ReferenceImage[]; firstFrame?: ReferenceImage; lastFrame?: ReferenceImage;
  timeoutMs: number; signal?: AbortSignal;
};
export type SpeechRequestOptions = CapabilityRequestDefaults & { text: string; voice: string; format: string; requestedFormat: string; signal?: AbortSignal };
export type TranscriptionRequestOptions = CapabilityRequestDefaults & { audioPath: string; language: string; prompt: string; signal?: AbortSignal };

type CapabilityResponseContext = {
  operation: string;
  timeoutMs: number;
  externalSignal?: AbortSignal;
  timedOut: boolean;
  cleanup: () => void;
};

let capabilityHttpRuntimePromise: Promise<CapabilityHttpRuntime> | null = null;
let capabilityFetchOverride: CapabilityFetch | null = null;
const capabilityResponseContexts = new WeakMap<Response, CapabilityResponseContext>();
const capabilityToolPromptGuidance: Record<string, string> = {
  image_generate: "Use `image_generate` to create or edit images; pass image-to-image references in `inputImagePaths`. A detached generation ends the current turn, then wakes the session once with its result so you can continue the original request. Never poll, cancel, or resubmit it unless the user explicitly asks in a later turn.",
  video_generate: "Use `video_generate` to create videos. For style/content references use `inputImagePaths`; to animate an image as the starting frame use `firstFrameImagePath`, and use `lastFrameImagePath` for a final frame when supported. Do not mix references with keyframes. A detached generation ends the current turn, then wakes the session once with its result so you can continue the original request. Never poll, cancel, or resubmit it unless the user explicitly asks in a later turn.",
  text_to_speech: "Use `text_to_speech` when the user asks to read text aloud, create a voiceover, or generate speech audio.",
  speech_to_text: "Use `speech_to_text` when the user asks to transcribe, summarize spoken audio, or convert a voice file to text."
};

const generationParameterGuidance = "Only pass generation options explicitly requested by the user, preserving their requested values. Omit unspecified optional values so configured model defaults apply, followed by upstream defaults. The adapter normalizes duration, resolution and aspect ratio to supported ranges or nearest supported values, and omits unsupported options. Report any returned parameter adaptation notes. Never invent defaults, switch models, or hide structured requirements in the prompt.";

const mediaTaskQuickResultWaitMs = 1_000;

export default function pinoryModelCapabilities(pi: ExtensionAPI, configuredKinds: readonly ExecutableCapabilityKind[] = [], cwd?: string): void {
  const groups = configuredKinds.length ? readModelsConfig(cwd).capabilityModels : undefined;
  const selected = (kind: ExecutableCapabilityKind) => {
    const group = groups?.[kind];
    return group?.models.find(model => capabilityModelKey(model) === group.defaultModel) ?? group?.models[0];
  };
  const enabledKinds = new Set(configuredKinds);
  const deliverPendingTasks = (_event: unknown, ctx: ExtensionContext) => {
    const sessionId = ctx.sessionManager.getSessionId();
    getMediaTaskRegistry(ctx.cwd).deliverPending(sessionId, (record) => deliverMediaTaskMessage(pi, ctx, record));
  };
  pi.on("session_start", (event, ctx) => {
    if (enabledKinds.has("imageGeneration")) {
      const config = readModelsConfig(ctx.cwd);
      for (const model of config.capabilityModels.imageGeneration.models) {
        const provider = config.providers.find(item => item.name === model.provider);
        const connection = resolveModelConnection(provider, model, "imageGeneration");
        registerPiImageModel(ctx.modelRegistry, { key: capabilityModelKey(model), id: model.id, name: model.name,
          baseUrl: connection.baseUrl, reference: mediaModelOperations(model).includes("reference") },
          () => resolveCapabilityModel("imageGeneration", capabilityModelKey(model), ctx.cwd), requestImage);
      }
    }
    deliverPendingTasks(event, ctx);
  });
  pi.on("session_tree", deliverPendingTasks);
  pi.on("agent_settled", deliverPendingTasks);

  if (enabledKinds.has("imageGeneration")) pi.registerTool({
    name: "image_generate",
    label: "Image Generate",
    description: "Generate an image file using the configured Pinory image generation capability model. Supports optional image-to-image inputs through inputImagePaths when the selected provider/model supports them. " + generationParameterGuidance,
    parameters: Type.Object({
      action: Type.Optional(Type.String({ description: "Optional action: generate (default), status, or cancel. Use status/cancel only when the user explicitly requests it in a later turn; never poll a running task." })),
      taskId: Type.Optional(Type.String({ description: "Task ID for an explicit status or cancel request. Omit it to use the latest image task in this session." })),
      prompt: Type.Optional(Type.String({ description: "Image prompt. Required for generate." })),
      ...mediaToolGenerationParameters("imageGeneration", selected("imageGeneration")),
      ...mediaToolImageParameters("imageGeneration", selected("imageGeneration")),
      outputFileName: Type.Optional(Type.String({ description: "Optional output file name. It will still be saved under Attachments." }))
    }),
    constrainedSampling: preferJsonSchemaConstrainedSampling,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const taskAction = normalizeMediaTaskAction(params.action);
      const sessionId = ctx.sessionManager.getSessionId();
      if (taskAction !== "generate") {
        return handleMediaTaskAction("image", taskAction, sessionId, normalizeString(params.taskId), ctx.cwd);
      }
      const prompt = normalizeString(params.prompt);
      if (!prompt) throw new Error("image_generate requires prompt");
      if (signal?.aborted) throw new DOMException("image_generate aborted", "AbortError");
      const requestContext = currentSecurityContext();
      const imageModel = requestContext?.sessionId === sessionId ? requestContext.appImageModel : undefined;
      const resolved = resolveCapabilityModel("imageGeneration", imageModel ?? "", ctx.cwd);
      const parameterNotes: string[] = [];
      let generation = validateMediaRequestParameters(resolved, mergeCapabilityRequestDefaults(resolved.model.defaults, params), parameterNotes);
      const inputImagePaths = normalizeStringArray(params.inputImagePaths);
      const inputImages = await resolveImageInputValues(resolved, "imageGeneration", ctx.cwd, inputImagePaths, "inputImagePaths", sessionId);
      generation = adaptMediaInputParameters(resolved.model.api, resolved.model.id, generation, inputImages.length > 0, parameterNotes);
      throwIfCapabilityAborted(signal, "image_generate");
      const registry = getMediaTaskRegistry(ctx.cwd);
      const submitted = registry.submit({
        kind: "image",
        sessionId,
        anchorEntryId: ctx.sessionManager.getLeafId() ?? undefined,
        cwd: ctx.cwd,
        requestHash: createMediaTaskRequestHash({
          kind: "image",
          model: resolved.key,
          prompt,
          ...generation,
          inputImagePaths
        }),
        model: resolved.key,
        timeoutMs: resolved.timeoutMs,
        deliver: (record) => deliverMediaTaskMessage(pi, ctx, record),
        run: async (taskSignal, updatePhase) => {
          updatePhase("waiting_upstream");
          const asset = await requestPiImage(ctx.modelRegistry, resolved, {
            prompt,
            ...generation,
            inputImages,
            signal: taskSignal
          }, requestImage);
          updatePhase("saving_result", "completed");
          const outputPath = writeMediaTaskAttachment(ctx.cwd, params.outputFileName, `image.${asset.extension}`, asset.bytes, "图片生成");
          const additionalFiles = (asset.additionalAssets ?? []).map((extra, index) => {
            const name = normalizeString(params.outputFileName);
            const extraPath = writeMediaTaskAttachment(ctx.cwd, name ? `${name.replace(/\.[^.]+$/, "")}-${index + 2}.${extra.extension}` : undefined,
              `image-${index + 2}.${extra.extension}`, extra.bytes, "图片生成");
            return { filePath: extraPath, projectPath: formatProjectPath(ctx.cwd, extraPath), mimeType: extra.mimeType, ...assetSourceMetadata(extra) };
          });
          return {
            filePath: outputPath,
            projectPath: formatProjectPath(ctx.cwd, outputPath),
            mimeType: asset.mimeType,
            ...assetSourceMetadata(asset),
            ...(asset.usage ? { usage: asset.usage } : {}),
            ...(additionalFiles.length ? { additionalFiles } : {})
          };
        }
      });
      return withGenerationParameterNotes(await finishOrDetachMediaTask(registry, submitted, "image"), generation, parameterNotes);
    }
  });

  if (enabledKinds.has("videoGeneration")) pi.registerTool({
    name: "video_generate",
    label: "Video Generate",
    description: "Generate a video file using the configured Pinory video generation capability model. Supports optional reference images through inputImagePaths when the selected provider/model supports it. " + generationParameterGuidance,
    parameters: Type.Object({
      action: Type.Optional(Type.String({ description: "Optional action: generate (default), status, or cancel. Use status/cancel only when the user explicitly requests it in a later turn; never poll a running task." })),
      taskId: Type.Optional(Type.String({ description: "Task ID for an explicit status or cancel request. Omit it to use the latest video task in this session." })),
      prompt: Type.Optional(Type.String({ description: "Video prompt. Required for generate." })),
      ...mediaToolGenerationParameters("videoGeneration", selected("videoGeneration")),
      ...mediaToolImageParameters("videoGeneration", selected("videoGeneration")),
      outputFileName: Type.Optional(Type.String({ description: "Optional output file name. It will still be saved under Attachments." })),
      timeoutMs: Type.Optional(Type.Integer({ minimum: 10000, maximum: 3600000, description: "Optional polling timeout in milliseconds." }))
    }),
    constrainedSampling: preferJsonSchemaConstrainedSampling,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const taskAction = normalizeMediaTaskAction(params.action);
      const sessionId = ctx.sessionManager.getSessionId();
      if (taskAction !== "generate") {
        return handleMediaTaskAction("video", taskAction, sessionId, normalizeString(params.taskId), ctx.cwd);
      }
      const prompt = normalizeString(params.prompt);
      if (!prompt) throw new Error("video_generate requires prompt");
      if (signal?.aborted) throw new DOMException("video_generate aborted", "AbortError");
      const resolved = await prepareMediaModel(resolveCapabilityModel("videoGeneration", "", ctx.cwd), signal);
      const parameterNotes: string[] = [];
      let generation = validateMediaRequestParameters(resolved, mergeCapabilityRequestDefaults(resolved.model.defaults, params), parameterNotes);
      const timeoutMs = readPositiveInteger(params.timeoutMs) ?? resolved.timeoutMs;
      const inputImagePaths = normalizeStringArray(params.inputImagePaths);
      const firstFramePath = normalizeString(params.firstFrameImagePath);
      const lastFramePath = normalizeString(params.lastFrameImagePath);
      assertVideoInputs(resolved, inputImagePaths.length, Boolean(firstFramePath), Boolean(lastFramePath));
      const allInputs = await resolveImageInputValues(resolved, "videoGeneration", ctx.cwd,
        [...inputImagePaths, ...[firstFramePath, lastFramePath].filter(Boolean)], "video images", sessionId);
      const inputImages = allInputs.slice(0, inputImagePaths.length);
      const firstFrame = firstFramePath ? allInputs[inputImagePaths.length] : undefined;
      const lastFrame = lastFramePath ? allInputs[inputImagePaths.length + (firstFramePath ? 1 : 0)] : undefined;
      generation = adaptMediaInputParameters(resolved.model.api, resolved.model.id, generation, allInputs.length > 0, parameterNotes);
      throwIfCapabilityAborted(signal, "video_generate");
      const registry = getMediaTaskRegistry(ctx.cwd);
      const submitted = registry.submit({
        kind: "video",
        sessionId,
        anchorEntryId: ctx.sessionManager.getLeafId() ?? undefined,
        cwd: ctx.cwd,
        requestHash: createMediaTaskRequestHash({
          kind: "video",
          model: resolved.key,
          prompt,
          ...generation,
          inputImagePaths,
          firstFramePath,
          lastFramePath
        }),
        model: resolved.key,
        timeoutMs,
        deliver: (record) => deliverMediaTaskMessage(pi, ctx, record),
        run: async (taskSignal, updatePhase) => {
          updatePhase("waiting_upstream");
          const asset = await requestVideo(resolved, {
            prompt,
            ...generation,
            inputImages,
            firstFrame,
            lastFrame,
            timeoutMs,
            signal: taskSignal
          });
          updatePhase("saving_result", "completed");
          const outputPath = writeMediaTaskAttachment(ctx.cwd, params.outputFileName, `video.${asset.extension}`, asset.bytes, "视频生成");
          return {
            filePath: outputPath,
            projectPath: formatProjectPath(ctx.cwd, outputPath),
            mimeType: asset.mimeType,
            ...assetSourceMetadata(asset)
          };
        }
      });
      return withGenerationParameterNotes(await finishOrDetachMediaTask(registry, submitted, "video"), generation, parameterNotes);
    }
  });

  if (enabledKinds.has("textToSpeech")) pi.registerTool({
    name: "text_to_speech",
    label: "Text to Speech",
    description: "Generate an audio file from text using the configured Pinory text-to-speech capability model.",
    parameters: Type.Object({
      text: Type.String({ description: "Text to synthesize." }),
      ...speechToolParameters("textToSpeech", selected("textToSpeech")),
      model: Type.Optional(Type.String({ description: "Optional provider/model override from the configured capability model list." })),
      outputFileName: Type.Optional(Type.String({ description: "Optional output file name. It will still be saved under Attachments." }))
    }),
    constrainedSampling: preferJsonSchemaConstrainedSampling,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const text = normalizeString(params.text);
      if (!text) throw new Error("text_to_speech requires text");
      const resolved = resolveCapabilityModel("textToSpeech", normalizeString(params.model), ctx.cwd);
      const parameterNotes: string[] = [];
      const options = validateSpeechRequestParameters(resolved.model.api, mergeCapabilityRequestDefaults(resolved.model.defaults, params), parameterNotes);
      const rules = speechParameterRules(resolved.model.api);
      const voice = normalizeString(options.voice) || rules.voice?.defaultValue || "alloy";
      const requestedFormat = normalizeString(options.format);
      const format = normalizeAudioFormat(requestedFormat || rules.format?.defaultValue);
      const bytes = await requestSpeech(resolved, {
        ...options,
        text,
        voice,
        format,
        requestedFormat,
        signal
      });
      const outputPath = writeAttachmentFile(ctx, params.outputFileName, `speech.${format}`, bytes);
      return {
        content: [{ type: "text", text: `已生成语音文件：${formatProjectPath(ctx.cwd, outputPath)}${parameterNotes.length ? `\n参数适配：${parameterNotes.join("；")}` : ""}` }],
        details: {
          model: resolved.key,
          voice,
          filePath: outputPath,
          format,
          parameterNotes
        }
      };
    }
  });

  if (enabledKinds.has("speechToText")) pi.registerTool({
    name: "speech_to_text",
    label: "Speech to Text",
    description: "Transcribe an audio file using the configured Pinory speech-to-text capability model.",
    parameters: Type.Object({
      audioPath: Type.String({ description: "Audio file path, relative to the current project when possible." }),
      ...speechToolParameters("speechToText", selected("speechToText")),
      model: Type.Optional(Type.String({ description: "Optional provider/model override from the configured capability model list." }))
    }),
    constrainedSampling: preferJsonSchemaConstrainedSampling,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const audioPath = resolveProjectFile(ctx.cwd, normalizeString(params.audioPath), "audioPath");
      const resolved = resolveCapabilityModel("speechToText", normalizeString(params.model), ctx.cwd);
      const parameterNotes: string[] = [];
      const options = validateSpeechRequestParameters(resolved.model.api, mergeCapabilityRequestDefaults(resolved.model.defaults, params), parameterNotes);
      const transcript = await requestTranscription(resolved, {
        ...options,
        audioPath,
        language: normalizeString(options.language),
        prompt: normalizeString(options.prompt),
        signal
      });
      return {
        content: [{ type: "text", text: (transcript || "转写完成，但服务没有返回文本。") + (parameterNotes.length ? `\n参数适配：${parameterNotes.join("；")}` : "") }],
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
    event.systemPromptOptions.sections.pinory_capabilities = `Capability tools:\n${lines.join("\n")}`;
  });
}

function resolveCapabilityModel(kind: ExecutableCapabilityKind, requested: string, cwd: string, requireProjectToolEnabled = true): ResolvedCapabilityModel {
  const { ui: config, config: runtime } = readEffectiveModelConfiguration(cwd);
  const group = config.capabilityModels[kind];
  const projectSettings = readProjectRuntimeSettings(cwd);
  if (requireProjectToolEnabled && !isCapabilityToolEnabledInProject(projectSettings, kind)) {
    throw new Error(`${capabilityKindLabel(kind)} built-in tool is disabled for this project`);
  }
  const enabledModels = group.models.filter((model) => model.id.trim());
  if (enabledModels.length === 0) {
    throw new Error(`${capabilityKindLabel(kind)} 能力模型未配置`);
  }

  const model = findCapabilityModel(enabledModels, group.defaultModel, requested);
  const provider = config.providers.find((item) => item.name === model.provider);
  const owner = runtime.providers[model.provider];
  const declaration = runtime.pinory?.capabilityModels?.[kind]?.models?.find(item =>
    item.id === model.id && (item.provider ?? "") === model.provider);
  if (declaration?.connectionUnavailable || !declaration?.apiKey && (owner?.connectionUnavailable ||
    owner?.credentialSource === "global" && declaration?.credentialSource !== "global"))
    throw new Error(`请为此模型配置可用的项目连接：${capabilityModelKey(model)}`);
  const connection = resolveModelConnection(provider && { ...provider, apiKey: owner?.apiKey ?? "" },
    { ...model, apiKey: declaration?.apiKey }, kind);
  const baseUrl = connection.baseUrl;
  if (!baseUrl) throw new Error(`${capabilityKindLabel(kind)} 模型缺少 API 地址：${capabilityModelKey(model)}`);
  if (connection.apiKey && connection.credentialInherited && !sameModelConnection(baseUrl, owner?.baseUrl ?? ""))
    throw new Error("This media endpoint requires its own API key");

  return {
    key: capabilityModelKey(model),
    model: { ...model, api: connection.api },
    provider,
    baseUrl,
    apiKey: resolveSecret(connection.apiKey),
    timeoutMs: resolveCapabilityTimeoutMs(kind, model.timeoutMs)
  };
}

/** Resolve the configured speech model for an explicit user action in the chat UI.
 * This is separate from whether the Agent may invoke the matching built-in tool. */
export function resolveSpeechCapabilityModel(kind: "textToSpeech" | "speechToText", cwd: string): ResolvedCapabilityModel {
  return resolveCapabilityModel(kind, "", cwd, false);
}

export function resolveCapabilityTimeoutMs(
  kind: ExecutableCapabilityKind,
  configuredTimeoutMs: number | null | undefined
): number {
  return normalizePositiveInteger(configuredTimeoutMs) ?? defaultCapabilityTimeoutMs[kind];
}

function findCapabilityModel(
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
    throw new Error(`指定的功能模型未配置：${requested}，请求未发送`);
  }

  const defaultMatch = defaultModel ? models.find((model) => capabilityModelKey(model) === defaultModel) : undefined;
  return defaultMatch ?? models[0];
}

export async function requestImage(
  resolved: ResolvedCapabilityModel,
  options: ImageRequestOptions
): Promise<GeneratedAsset> {
  ensureReferenceImageInputSupported(resolved, "imageGeneration", options.inputImages.length);
  assertMediaOperation(resolved, options.inputImages.length ? "reference" : "text");
  const adapter = resolveCapabilityAdapter("imageGeneration", resolved.model.api, imageGenerationAdapters);
  return adapter(resolved, validatedGenerationOptions(resolved, options));
}

type ImageGenerationAdapter = (
  resolved: ResolvedCapabilityModel,
  options: ImageRequestOptions
) => Promise<GeneratedAsset>;

const imageGenerationAdapters = {
  "openai-images": requestOpenAiImage,
  "openai-responses-images": (resolved, options) => withAdapterHttp(resolved, options.signal, resolved.timeoutMs, http => requestResponsesImage(http, resolved, options)),
  "dashscope-images": nativeImageAdapter,
  "dashscope-images-async": nativeImageAdapter,
  "volcengine-images": nativeImageAdapter,
  "zhipu-images": nativeImageAdapter,
  "openai-images-text": requestOpenAiImage,
  "openrouter-images": providerImageAdapter,
  "openrouter-image-chat": providerImageAdapter,
  "fal-images": providerImageAdapter,
  "xai-images": providerImageAdapter,
  "krea-images": providerImageAdapter,
  "agnes-images": requestAgnesImage,
  "google-generative-ai": requestGeminiImage
} satisfies Record<CapabilityProtocolId<"imageGeneration">, ImageGenerationAdapter>;

type VideoGenerationAdapter = (
  resolved: ResolvedCapabilityModel,
  options: VideoRequestOptions
) => Promise<GeneratedAsset>;

const videoGenerationAdapters = {
  "openai-video-async": requestOpenAiVideo,
  "openai-videos": requestStandardOpenAiVideo,
  "agnes-video-async": requestAgnesVideo,
  "openai-videos-json": providerVideoAdapter,
  "dashscope-videos": nativeVideoAdapter,
  "volcengine-videos": nativeVideoAdapter,
  "zhipu-videos": nativeVideoAdapter,
  "openrouter-videos": providerVideoAdapter,
  "fal-videos": providerVideoAdapter,
  "xai-videos": providerVideoAdapter
} satisfies Record<CapabilityProtocolId<"videoGeneration">, VideoGenerationAdapter>;

type TextToSpeechAdapter = (
  resolved: ResolvedCapabilityModel,
  options: SpeechRequestOptions
) => Promise<Buffer>;

const textToSpeechAdapters = {
  "openai-audio-speech": requestOpenAiSpeech,
  "elevenlabs-speech": providerSpeechAdapter,
  "xai-speech": providerSpeechAdapter,
  "minimax-speech": providerSpeechAdapter,
  "minimax-speech-legacy": providerSpeechAdapter,
  "mistral-speech": providerSpeechAdapter,
  "google-speech": providerSpeechAdapter
} satisfies Record<CapabilityProtocolId<"textToSpeech">, TextToSpeechAdapter>;

type SpeechToTextAdapter = (
  resolved: ResolvedCapabilityModel,
  options: TranscriptionRequestOptions
) => Promise<string>;

const speechToTextAdapters = {
  "openai-audio-transcriptions": requestOpenAiTranscription,
  "mistral-transcriptions": requestOpenAiTranscription,
  "xai-transcriptions": requestProviderTranscription,
  "elevenlabs-transcriptions": requestProviderTranscription
} satisfies Record<CapabilityProtocolId<"speechToText">, SpeechToTextAdapter>;

function resolveCapabilityAdapter<
  Kind extends ExecutableCapabilityKind,
  Adapters extends Readonly<Record<CapabilityProtocolId<Kind>, unknown>>
>(
  kind: Kind,
  apiInput: string,
  adapters: Adapters
): Adapters[CapabilityProtocolId<Kind>] {
  const api = normalizeString(apiInput) || defaultCapabilityProtocols[kind];
  if (!isSupportedCapabilityProtocol(kind, api)) {
    throw new Error(`${capabilityKindLabel(kind)}协议 ${api} 没有已注册执行器`);
  }
  return adapters[api as CapabilityProtocolId<Kind>];
}

export function requestVideo(
  resolved: ResolvedCapabilityModel,
  options: VideoRequestOptions
): Promise<GeneratedAsset> {
  if (resolved.model.api === "openrouter-videos") return prepareMediaModel(resolved, options.signal).then(updated => executeVideoRequest(updated, options));
  return executeVideoRequest(resolved, options);
}

function executeVideoRequest(resolved: ResolvedCapabilityModel, options: VideoRequestOptions): Promise<GeneratedAsset> {
  assertVideoInputs(resolved, options.inputImages.length, Boolean(options.firstFrame), Boolean(options.lastFrame));
  return resolveCapabilityAdapter("videoGeneration", resolved.model.api, videoGenerationAdapters)(resolved, validatedGenerationOptions(resolved, options));
}

export function requestSpeech(
  resolved: ResolvedCapabilityModel,
  options: SpeechRequestOptions
): Promise<Buffer> {
  return resolveCapabilityAdapter("textToSpeech", resolved.model.api, textToSpeechAdapters)(resolved, { ...options, ...validateSpeechRequestParameters(resolved.model.api, options) });
}

export function requestTranscription(
  resolved: ResolvedCapabilityModel,
  options: TranscriptionRequestOptions
): Promise<string> {
  const parameters = validateSpeechRequestParameters(resolved.model.api, options);
  return resolveCapabilityAdapter("speechToText", resolved.model.api, speechToTextAdapters)(resolved, { ...options, ...parameters, language: parameters.language ?? "", prompt: parameters.prompt ?? "" });
}

async function requestOpenAiImage(
  resolved: ResolvedCapabilityModel,
  options: Parameters<ImageGenerationAdapter>[1]
): Promise<GeneratedAsset> {
  if (options.inputImages.length > 0) {
    return requestOpenAiImageEdit(resolved, options);
  }
  const response = await modelFetch(resolved, `${resolved.baseUrl}/images/generations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(resolved.apiKey)
    },
    body: JSON.stringify(buildOpenAiImageBody(resolved, options)),
    signal: options.signal
  }, resolved.timeoutMs, "图片生成");
  const parsed = await readJsonResponse(response, { capabilityLabel: "图片生成" });
  return resolveImageAssets(resolved, parsed, options.signal, options.format || "png", { capabilityLabel: "图片生成" });
}

async function requestOpenAiImageEdit(
  resolved: ResolvedCapabilityModel,
  options: Parameters<ImageGenerationAdapter>[1]
): Promise<GeneratedAsset> {
  const form = new (await capabilityHttpRuntime()).FormData();
  form.set("model", resolved.model.id);
  form.set("prompt", options.prompt);
  if (options.size) form.set("size", options.size);
  if (options.quality) form.set("quality", options.quality);
  if (options.format) form.set("output_format", options.format);
  if (options.background) form.set("background", options.background);
  if (options.outputCompression !== undefined) form.set("output_compression", String(options.outputCompression));
  if (options.count !== undefined) form.set("n", String(options.count));
  applyOpenAiImageResponseModeToForm(form, resolved.model);
  await appendOpenAiEditImages(form, resolved, options.inputImages, options.signal);

  const response = await modelFetch(resolved, `${resolved.baseUrl}/images/edits`, {
    method: "POST",
    headers: authHeaders(resolved.apiKey),
    body: form,
    signal: options.signal
  }, resolved.timeoutMs, "图片编辑");
  const parsed = await readJsonResponse(response, { capabilityLabel: "图片编辑" });
  return resolveImageAssets(resolved, parsed, options.signal, options.format || "png", { capabilityLabel: "图片编辑" });
}

async function requestAgnesImage(resolved: ResolvedCapabilityModel, options: Parameters<ImageGenerationAdapter>[1]): Promise<GeneratedAsset> {
  const responseMode = imageResponseMode(resolved.model);
  if (responseMode.startsWith("response-format-")) {
    throw new CapabilityRequestSetupError("图片生成", new Error("Agnes 图片协议不接受顶层 response_format，请选择 extra_body 返回格式"));
  }
  const body: Record<string, unknown> = {
    model: resolved.model.id, prompt: options.prompt,
    size: options.size || "1K",
    ...(options.aspectRatio ? { ratio: options.aspectRatio } : {})
  };
  const extra: Record<string, unknown> = {};
  if (options.inputImages.length) extra.image = await referenceImageValues(options.inputImages, resolved, options.signal);
  if (responseMode === "extra-body-b64") extra.response_format = "b64_json";
  else if (responseMode === "extra-body-url") extra.response_format = "url";
  else if (responseMode === "return-base64") {
    if (options.inputImages.length) extra.response_format = "b64_json";
    else body.return_base64 = true;
  }
  if (Object.keys(extra).length) body.extra_body = extra;
  const response = await modelFetch(resolved, `${resolved.baseUrl}/images/generations`, {
    method: "POST", headers: { "Content-Type": "application/json", ...authHeaders(resolved.apiKey) },
    body: JSON.stringify(body), signal: options.signal
  }, resolved.timeoutMs, "图片生成");
  const parsed = await readJsonResponse(response, { capabilityLabel: "图片生成" });
  return resolveGeneratedAsset(resolved, parsed, options.signal, "png", { capabilityLabel: "图片生成" });
}

function applyOpenAiImageResponseModeToForm(form: FormData, model: UiCapabilityModelConfig): void {
  const responseMode = imageResponseMode(model);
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
  inputImages: ReferenceImage[],
  signal: AbortSignal | undefined
): Promise<void> {
  const maxBytes = normalizePositiveInteger(resolved.model.limits?.maxInputBytes) ?? mediaInputDefaultMaxBytes;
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
  reference: ReferenceImage,
  index: number,
  resolved: ResolvedCapabilityModel,
  signal: AbortSignal | undefined,
  remainingBytes: number
): Promise<{ bytes: Buffer; mimeType: string; fileName: string }> {
  let bytes: Buffer;
  let mimeType: string;
  const label = `inputImagePaths[${index}]`;

  const input = typeof reference === "string" ? reference : reference.sourceUrl ?? "";
  if (typeof reference !== "string" && reference.bytes) {
    bytes = reference.bytes;
    mimeType = reference.mimeType ?? "";
  } else if (/^data:/i.test(input)) {
    const parsed = parseDataUrl(input, Math.max(1, remainingBytes), label);
    if (!parsed) throw new Error(`${label} 不是有效的 data URL`);
    bytes = parsed.buffer;
    mimeType = parsed.mimeType;
  } else if (/^https?:\/\//i.test(input)) {
    const response = await fetchWithTimeout(input, { signal }, resolved.timeoutMs, "参考图片下载");
    if (!response.ok) throw new CapabilityUpstreamResponseError(await formatResponseError(response, { capabilityLabel: "图片编辑参考图" }));
    const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(contentLength) && contentLength > remainingBytes) {
      await discardCapabilityResponse(response);
      throwReferenceImageTooLarge(label, contentLength, remainingBytes);
    }
    bytes = await readCapabilityResponseBytes(response);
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
  options: Parameters<ImageGenerationAdapter>[1]
): Promise<GeneratedAsset> {
  const baseUrl = resolved.baseUrl.trim().replace(/\/+$/, "").replace(/\/v1beta$/i, "").replace(/\/v1$/i, "");
  const modelId = resolved.model.id.trim().replace(/^models\//, "");
  if (!baseUrl) throw new Error("Gemini image model baseUrl is empty");
  if (!modelId) throw new Error("Gemini image model id is empty");
  if (!resolved.apiKey) throw new Error("Gemini image model apiKey is empty");

  const parts: Record<string, unknown>[] = [{ text: options.prompt }];
  for (const inputImage of await referenceImageValues(options.inputImages, resolved, options.signal)) {
    const imagePart = geminiInputImagePart(inputImage);
    if (imagePart) parts.push(imagePart);
  }

  const response = await modelFetch(resolved, `${baseUrl}/v1beta/models/${encodeURIComponent(modelId)}:generateContent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": resolved.apiKey
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        ...((options.size || options.aspectRatio) ? { imageConfig: {
          ...(options.size ? { imageSize: options.size } : {}),
          ...(options.aspectRatio ? { aspectRatio: options.aspectRatio } : {})
        } } : {})
      }
    }),
    signal: options.signal
  }, resolved.timeoutMs, "图片生成");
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
  options: ImageRequestOptions
): Record<string, unknown> {
  const responseMode = imageResponseMode(resolved.model);
  const body: Record<string, unknown> = {
    model: resolved.model.id,
    prompt: options.prompt,
    ...(options.size ? { size: options.size } : {}),
    ...(options.quality ? { quality: options.quality } : {}),
    ...(options.format ? { output_format: options.format } : {}),
    ...(options.background ? { background: options.background } : {}),
    ...(options.outputCompression !== undefined ? { output_compression: options.outputCompression } : {}),
    ...(options.count !== undefined ? { n: options.count } : {})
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

function imageResponseMode(model: UiCapabilityModelConfig): string {
  return normalizeImageResponseMode(model.transport?.imageResponseMode || (model.api === "agnes-images" ? "extra-body-url" : "auto"));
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

function isFailedVideoStatus(status: string): boolean {
  return ["failed", "error", "cancelled", "canceled"].includes(status);
}

async function requestOpenAiVideo(
  resolved: ResolvedCapabilityModel,
  options: VideoRequestOptions
): Promise<GeneratedAsset> {
  const body: Record<string, unknown> = {
    model: resolved.model.id,
    prompt: options.prompt
  };
  if (options.size) body.size = options.size;
  if (options.durationSeconds !== undefined) body.seconds = String(options.durationSeconds);
  const imageInput = normalizeImageRequestInput(await referenceImageValues(options.inputImages, resolved, options.signal));
  if (imageInput) {
    body.image = imageInput;
  }
  const response = await requestVideoCreate(resolved, body, options);
  const parsed = await readJsonResponse(response, { capabilityLabel: "视频生成" });
  const status = extractStatus(parsed);
  if (isFailedVideoStatus(status)) throw new VideoGenerationTaskFailedError(formatTaskFailure("视频生成失败", status, parsed));
  const immediate = isPendingStatus(status) ? null : await tryResolveGeneratedAsset(resolved, parsed, options.signal, "mp4", { capabilityLabel: "视频生成" });
  if (immediate) return immediate;

  const taskId = extractTaskId(parsed);
  if (!taskId) {
    throw new Error("视频生成接口没有返回视频文件、URL 或任务 ID");
  }
  return pollVideoTask(resolved, taskId, options.timeoutMs, options.signal);
}

async function requestAgnesVideo(resolved: ResolvedCapabilityModel, options: VideoRequestOptions): Promise<GeneratedAsset> {
  const keyframes = Boolean(options.firstFrame || options.lastFrame);
  const body: Record<string, unknown> = {
    model: resolved.model.id, prompt: options.prompt,
    mode: keyframes ? "keyframe" : options.inputImages.length ? "reference" : "text"
  };
  if (options.size) body.size = options.size;
  if (options.durationSeconds !== undefined) body.seconds = String(options.durationSeconds);
  if (options.aspectRatio) body.aspect_ratio = options.aspectRatio;
  const images = await referenceImageValues([...options.inputImages, ...[options.firstFrame, options.lastFrame].filter((image): image is ReferenceImage => Boolean(image))], resolved, options.signal);
  if (options.firstFrame) body.first_frame = images[options.inputImages.length];
  if (options.lastFrame) body.last_frame = images[options.inputImages.length + Number(Boolean(options.firstFrame))];
  if (options.inputImages.length) body.images = images.slice(0, options.inputImages.length);
  const response = await modelFetch(resolved, `${resolved.baseUrl}/videos`, {
    method: "POST", headers: { "Content-Type": "application/json", ...authHeaders(resolved.apiKey) },
    body: JSON.stringify(body), signal: options.signal
  }, options.timeoutMs, "视频生成");
  const parsed = await readJsonResponse(response, { capabilityLabel: "视频生成" });
  const videoId = readStringField(parsed, "video_id");
  if (!videoId) throw new Error("Agnes 视频创建响应缺少 video_id，不能使用 task_id 代替查询");
  const url = `${trimVersionSuffix(resolved.baseUrl)}/agnesapi?video_id=${encodeURIComponent(videoId)}&model_name=${encodeURIComponent(resolved.model.id)}`;
  // This protocol defines its status route next to the versioned API, not below it.
  const statusPath = new URL(url).pathname;
  return pollVideoTask(resolved, videoId, options.timeoutMs, options.signal, [url], undefined, path => path === statusPath);
}

async function requestStandardOpenAiVideo(resolved: ResolvedCapabilityModel, options: VideoRequestOptions): Promise<GeneratedAsset> {
  const form = new (await capabilityHttpRuntime()).FormData();
  form.set("model", resolved.model.id);
  form.set("prompt", options.prompt);
  if (options.size) form.set("size", options.size);
  if (options.durationSeconds !== undefined) form.set("seconds", String(options.durationSeconds));
  if (options.firstFrame) {
    const upload = await loadOpenAiEditImage(options.firstFrame, 0, resolved, options.signal,
      normalizePositiveInteger(resolved.model.limits?.maxInputBytes) ?? mediaInputDefaultMaxBytes);
    form.set("input_reference", new Blob([Uint8Array.from(upload.bytes)], { type: upload.mimeType }), upload.fileName);
  }
  const response = await modelFetch(resolved, `${resolved.baseUrl}/videos`, {
    method: "POST", headers: authHeaders(resolved.apiKey), body: form, signal: options.signal
  }, options.timeoutMs, "视频生成");
  const parsed = await readJsonResponse(response, { capabilityLabel: "视频生成" });
  const taskId = readStringField(parsed, "id");
  if (!taskId) throw new Error("OpenAI 视频创建响应缺少 id");
  const taskUrl = `${resolved.baseUrl}/videos/${encodeURIComponent(taskId)}`;
  return pollVideoTask(resolved, taskId, options.timeoutMs, options.signal, [taskUrl], `${taskUrl}/content`);
}

async function requestVideoCreate(
  resolved: ResolvedCapabilityModel,
  body: Record<string, unknown>,
  options: { timeoutMs: number; signal?: AbortSignal }
): Promise<Response> {
  const mode = normalizeVideoCreateEndpointMode(resolved.model.transport?.videoCreateEndpointMode || "auto");
  const paths = mode === "videos"
    ? ["/videos"]
    : mode === "videos-generations"
      ? ["/videos/generations"]
      : ["/videos", "/videos/generations"];
  for (let index = 0; index < paths.length; index += 1) {
    const path = paths[index] ?? "/videos";
    const response = await modelFetch(resolved, `${resolved.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(resolved.apiKey)
      },
      body: JSON.stringify(body),
      signal: options.signal
    }, options.timeoutMs, "视频生成");
    const hasFallback = index < paths.length - 1;
    if (response.ok || !hasFallback || !isEndpointFallbackStatus(response.status)) return response;
    await discardCapabilityResponse(response);
  }
  throw new Error("视频生成接口没有可用的创建端点");
}

async function pollVideoTask(
  resolved: ResolvedCapabilityModel,
  taskId: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  queryUrls?: string[],
  contentUrl?: string,
  allowQueryPath?: (path: string) => boolean
): Promise<GeneratedAsset> {
  const startedAt = Date.now();
  const urls = queryUrls ?? [
    `${resolved.baseUrl}/videos/${encodeURIComponent(taskId)}`,
    `${resolved.baseUrl}/videos/generations/${encodeURIComponent(taskId)}`,
    `${resolved.baseUrl}/tasks/${encodeURIComponent(taskId)}`
  ];
  let lastError = "";
  while (Date.now() - startedAt < timeoutMs) {
    throwIfCapabilityAborted(signal, "video_generate");
    let sawPending = false;
    let terminalWithoutAsset = "";
    let unavailableEndpoints = 0;
    for (const url of urls) {
      try {
        const response = await modelFetch(resolved, url, {
          method: "GET",
          headers: authHeaders(resolved.apiKey),
          signal
        }, Math.max(1, Math.min(30000, timeoutMs - (Date.now() - startedAt))), "视频任务查询", allowQueryPath);
        if (urls.length > 1 && isEndpointFallbackStatus(response.status)) {
          await discardCapabilityResponse(response);
          unavailableEndpoints++;
          continue;
        }
        const parsed = await readJsonResponse(response, { capabilityLabel: "视频生成" });
        const status = extractStatus(parsed);
        if (isFailedVideoStatus(status)) {
          throw new VideoGenerationTaskFailedError(formatTaskFailure("视频生成失败", status, parsed));
        }
        if (isPendingStatus(status)) {
          sawPending = true;
          break;
        }
        if (!status || isSuccessfulStatus(status)) {
          if (contentUrl && isSuccessfulStatus(status)) {
            const download = await modelFetch(resolved, contentUrl, { headers: authHeaders(resolved.apiKey), signal }, Math.max(1, timeoutMs - (Date.now() - startedAt)), "视频下载");
            return { bytes: await readBinaryResponse(download, { capabilityLabel: "视频下载" }), mimeType: "video/mp4", extension: "mp4" };
          }
          const asset = await tryResolveGeneratedAsset(resolved, parsed, signal, "mp4", { capabilityLabel: "视频生成" });
          if (asset) return asset;
          if (isSuccessfulStatus(status)) terminalWithoutAsset = "视频任务已完成，但响应里没有可识别的视频文件或 URL";
          continue;
        }
      } catch (error) {
        if (error instanceof VideoGenerationTaskFailedError || isAbortError(error)) throw error;
        if (error instanceof CapabilityUpstreamResponseError && error.status && error.status < 500 && error.status !== 408 && error.status !== 429) throw new VideoTaskQueryError(error.message, error);
        if (!sawPending) lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (unavailableEndpoints === urls.length) throw new Error("视频任务查询端点均不可用；上游任务状态未知，请勿重复提交生成请求");
    if (terminalWithoutAsset && !sawPending) throw new Error(terminalWithoutAsset);
    await sleep(Math.max(1, Math.min(3000, timeoutMs - (Date.now() - startedAt))), signal);
  }
  throw new Error(lastError ? `视频生成超时：${lastError}` : "视频生成超时");
}

async function requestOpenAiSpeech(
  resolved: ResolvedCapabilityModel,
  options: SpeechRequestOptions
): Promise<Buffer> {
  const body: Record<string, unknown> = {
    model: resolved.model.id,
    input: options.text,
    voice: options.voice
  };
  if (options.speed !== undefined && options.speed !== 1) body.speed = options.speed;
  if (options.instructions) body.instructions = options.instructions;
  if (options.language) body.lang_code = options.language;
  if (options.consentAttestation) body.consent_attestation = options.consentAttestation;
  const formatMode = normalizeOptionalParamMode(resolved.model.transport?.speechFormatMode || "auto", "auto");
  if (formatMode === "never" && options.requestedFormat) throw new CapabilityRequestSetupError("文字转语音", new Error("当前协议兼容配置不支持显式音频格式，请求未发送"));
  if (formatMode === "always" || (formatMode === "auto" && options.requestedFormat)) {
    body.response_format = options.format;
  }
  const response = await modelFetch(resolved, `${resolved.baseUrl}/audio/speech`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(resolved.apiKey)
    },
    body: JSON.stringify(body),
    signal: options.signal
  }, resolved.timeoutMs, "文字转语音");
  return readBinaryResponse(response, { capabilityLabel: "文字转语音" });
}

async function requestOpenAiTranscription(
  resolved: ResolvedCapabilityModel,
  options: TranscriptionRequestOptions
): Promise<string> {
  const form = new (await capabilityHttpRuntime()).FormData();
  form.set("model", resolved.model.id);
  form.set("file", new Blob([readFileSync(options.audioPath)]), basename(options.audioPath));
  if (normalizeOptionalParamMode(resolved.model.transport?.transcriptionFormatMode || "auto", "auto") === "always") {
    form.set("response_format", "json");
  }
  if (options.language) {
    if (resolved.model.id === "gpt-transcribe") form.set("languages", JSON.stringify([options.language]));
    else form.set("language", options.language);
  }
  if (options.prompt) form.set("prompt", options.prompt);

  const response = await modelFetch(resolved, `${resolved.baseUrl}/audio/transcriptions`, {
    method: "POST",
    headers: authHeaders(resolved.apiKey),
    body: form,
    signal: options.signal
  }, resolved.timeoutMs, "语音转文字");
  if (!response.ok) throw new CapabilityUpstreamResponseError(await formatResponseError(response, { capabilityLabel: "语音转文字" }), response.status);
  const raw = await readCapabilityResponseText(response);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return raw.trim(); }
  const text = readStringField(parsed, "text");
  if (text) return text;
  return JSON.stringify(parsed);
}

async function requestProviderTranscription(resolved: ResolvedCapabilityModel, options: TranscriptionRequestOptions): Promise<string> {
  const form = new (await capabilityHttpRuntime()).FormData();
  form.set("file", new Blob([readFileSync(options.audioPath)]), basename(options.audioPath));
  const elevenlabs = resolved.model.api === "elevenlabs-transcriptions";
  if (elevenlabs) {
    form.set("model_id", resolved.model.id);
    if (options.language) form.set("language_code", options.language);
    form.set("diarize", String(options.diarize ?? false));
    form.set("tag_audio_events", String(options.tagAudioEvents ?? false));
  } else {
    if (options.language) form.set("language", options.language);
    if (options.diarize !== undefined) form.set("diarize", String(options.diarize));
    form.set("format", String(options.textNormalization ?? true));
  }
  const response = await modelFetch(resolved, `${resolved.baseUrl}/${elevenlabs ? "speech-to-text" : "stt"}`, {
    method: "POST", headers: elevenlabs ? { "xi-api-key": resolved.apiKey } : authHeaders(resolved.apiKey), body: form, signal: options.signal
  }, resolved.timeoutMs, "语音转文字");
  const parsed = await readJsonResponse(response, { capabilityLabel: "语音转文字" });
  return readStringField(parsed, "text").replace(/^\s*language\s+[\w.-]+(?:\s*<audio_language>[^<]*<\/audio_language>)?\s*<asr_text>\s*/i, "").trim();
}

async function withAdapterHttp<T>(resolved: ResolvedCapabilityModel, signal: AbortSignal | undefined, timeoutMs: number, run: (http: AdapterHttp) => Promise<T>): Promise<T> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const merged = mergeAbortSignals(signal, controller.signal);
  const remaining = () => { if (Date.now() - started >= timeoutMs) throw new CapabilityRequestTimeoutError("功能模型", timeoutMs); return Math.max(1, timeoutMs - (Date.now() - started)); };
  const url = (path: string) => /^https?:\/\//i.test(path) ? path : resolved.baseUrl + path;
  const headers = (custom: Record<string, string> = {}) => ({
    ...("xi-api-key" in custom || "x-goog-api-key" in custom ? {} : resolved.model.api === "fal-images" || resolved.model.api === "fal-videos"
      ? { Authorization: `Key ${resolved.apiKey}` } : authHeaders(resolved.apiKey)), ...custom
  });
  const http: AdapterHttp = {
    async json(path, body, custom) {
      const response = await modelFetch(resolved, url(path), { method: body === undefined ? "GET" : "POST",
        headers: headers({ ...(body === undefined ? {} : { "Content-Type": "application/json", "x-idempotency-key": randomUUID() }), ...custom }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: merged.signal
      }, remaining(), "功能模型请求");
      return readJsonResponse(response, { capabilityLabel: "功能模型" });
    },
    async binary(path, init) {
      const response = await modelFetch(resolved, url(path), { ...init, headers: headers(init?.headers as Record<string, string>), signal: merged.signal }, remaining(), "生成结果下载");
      return readBinaryResponse(response, { capabilityLabel: "功能模型" });
    },
    asset: (payload, extension) => resolveGeneratedAsset({ ...resolved, timeoutMs: remaining() }, payload, merged.signal, extension),
    references: images => referenceImageValues(images, { ...resolved, timeoutMs: remaining() }, merged.signal),
    pause: ms => sleep(Math.min(ms, remaining()), merged.signal)
  };
  try { return await run(http); }
  catch (error) { if (controller.signal.aborted && !signal?.aborted) throw new CapabilityRequestTimeoutError("功能模型", timeoutMs, error); throw error; }
  finally { clearTimeout(timer); merged.cleanup(); }
}
function nativeImageAdapter(resolved: ResolvedCapabilityModel, options: ImageRequestOptions): Promise<GeneratedAsset> {
  return withAdapterHttp(resolved, options.signal, resolved.timeoutMs, http => requestNativeImage(http, resolved, options));
}
function nativeVideoAdapter(resolved: ResolvedCapabilityModel, options: VideoRequestOptions): Promise<GeneratedAsset> {
  return withAdapterHttp(resolved, options.signal, options.timeoutMs, http => requestNativeVideo(http, resolved, options));
}
function providerImageAdapter(resolved: ResolvedCapabilityModel, options: ImageRequestOptions): Promise<GeneratedAsset> {
  return withAdapterHttp(resolved, options.signal, resolved.timeoutMs, http => requestProviderImage(http, resolved, options));
}
function providerVideoAdapter(resolved: ResolvedCapabilityModel, options: VideoRequestOptions): Promise<GeneratedAsset> {
  return withAdapterHttp(resolved, options.signal, options.timeoutMs, http => requestProviderVideo(http, resolved, options));
}
function providerSpeechAdapter(resolved: ResolvedCapabilityModel, options: SpeechRequestOptions): Promise<Buffer> {
  return withAdapterHttp(resolved, options.signal, resolved.timeoutMs, http => requestProviderSpeech(http, resolved, options));
}

const videoCatalogCache = new Map<string, { at: number; models: Record<string, MediaModelCapabilities> }>();
async function prepareMediaModel(resolved: ResolvedCapabilityModel, signal?: AbortSignal): Promise<ResolvedCapabilityModel> {
  if (resolved.model.api !== "openrouter-videos") return resolved;
  const key = createHash("sha256").update(resolved.baseUrl + "\0" + resolved.apiKey).digest("hex");
  let cached = videoCatalogCache.get(key);
  if (!cached || Date.now() - cached.at > 300_000) {
    try {
      const payload = await withAdapterHttp(resolved, signal, Math.min(10_000, resolved.timeoutMs), http => http.json("/videos/models"));
      const entries = isRecord(payload) && Array.isArray(payload.data) ? payload.data.filter(isRecord) : [];
      cached = { at: Date.now(), models: Object.fromEntries(entries.filter(entry => typeof entry.id === "string").map(entry => [String(entry.id), openRouterVideoCapabilities(entry)])) };
      if (videoCatalogCache.size >= 32) videoCatalogCache.delete(videoCatalogCache.keys().next().value!);
      videoCatalogCache.set(key, cached);
    } catch (error) {
      if (signal?.aborted) throw error;
      return resolved;
    }
  }
  const catalog = cached.models[resolved.model.id];
  return catalog ? { ...resolved, model: { ...resolved.model, catalog } } : resolved;
}

export function validateSpeechRequestParameters(api: string, input: Record<string, unknown>, notes?: string[]): CapabilityRequestDefaults {
  const rules = speechParameterRules(api);
  const result: CapabilityRequestDefaults = {};
  for (const [key, raw] of Object.entries(input)) {
    if (["text", "audioPath", "model", "signal", "outputFileName", "requestedFormat"].includes(key) || raw === undefined || raw === "") continue;
    const rule = rules[key];
    if (!rule) { notes?.push(`${key} 不受当前协议支持，已省略`); continue; }
    const value = validateNativeParameter(key, typeof raw === "string" ? raw.trim() : raw as NativeParameterValue, rule);
    if (value !== raw) notes?.push(`${key}=${raw} 已适配为 ${value}`);
    Object.assign(result, { [key]: value });
  }
  return result;
}

export function speechToolParameters(kind: "textToSpeech" | "speechToText", model?: UiCapabilityModelConfig) {
  return Object.fromEntries(Object.entries(speechParameterRules(model?.api ?? defaultCapabilityProtocols[kind])).map(([name, rule]) => {
    const options = { description: `${rule.label} override. Omit when unspecified to use configured defaults.` };
    return [name, Type.Optional(rule.type === "boolean" ? Type.Boolean(options) : rule.type === "number" || rule.type === "integer" ? Type.Number(options) : Type.String(options))];
  }));
}

export class CapabilityRequestTimeoutError extends Error {
  readonly code = "PINORY_CAPABILITY_REQUEST_TIMEOUT";
  readonly timeoutMs: number;

  constructor(operation: string, timeoutMs: number, cause?: unknown) {
    super(
      `${operation}等待超过 ${formatTimeoutDuration(timeoutMs)}，Pinory 已停止等待；上游任务可能仍在运行或计费，请勿立即重试。可在功能模型设置中调大超时。`,
      cause === undefined ? undefined : { cause }
    );
    this.name = "CapabilityRequestTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class CapabilityTransportError extends Error {
  readonly code = "PINORY_CAPABILITY_TRANSPORT_ERROR";

  constructor(operation: string, cause: unknown) {
    const details = formatTransportErrorCause(cause);
    super(
      `${operation}连接在收到上游最终响应前中断${details ? `：${details}` : ""}。未收到上游最终结果；请求可能已被上游接收，生成类操作可能仍在运行或计费，请勿自动重试。`,
      { cause }
    );
    this.name = "CapabilityTransportError";
  }
}

export class CapabilityRequestSetupError extends Error {
  readonly code = "PINORY_CAPABILITY_REQUEST_SETUP_ERROR";

  constructor(operation: string, cause: unknown) {
    const details = formatTransportErrorCause(cause);
    super(
      `${operation}请求未发送：本地 HTTP 请求配置错误${details ? `：${details}` : ""}。上游未收到本次功能模型请求。`,
      { cause }
    );
    this.name = "CapabilityRequestSetupError";
  }
}

export class CapabilityUpstreamResponseError extends Error {
  readonly code = "PINORY_CAPABILITY_UPSTREAM_ERROR";
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "CapabilityUpstreamResponseError";
    this.status = status;
  }
}

class VideoGenerationTaskFailedError extends CapabilityUpstreamResponseError {
  constructor(message: string) {
    super(message);
    this.name = "VideoGenerationTaskFailedError";
  }
}

class VideoTaskQueryError extends Error {
  readonly code = "PINORY_CAPABILITY_TASK_QUERY_ERROR";

  constructor(message: string, cause: unknown) {
    super(`${message}。视频生成已提交，但无法确认上游最终状态，请勿重复提交生成请求。`, { cause });
    this.name = "VideoTaskQueryError";
  }
}

class MediaOutputSaveError extends Error {
  readonly code = "PINORY_MEDIA_OUTPUT_SAVE_ERROR";

  constructor(operation: string, cause: unknown) {
    const details = formatTransportErrorCause(cause);
    super(
      `${operation}上游已返回结果，但本地保存失败${details ? `：${details}` : ""}。上游可能已经计费，请先处理磁盘空间或写入权限问题，不要立即重复提交。`,
      { cause }
    );
    this.name = "MediaOutputSaveError";
  }
}

function formatTimeoutDuration(timeoutMs: number): string {
  const totalSeconds = Math.max(1, Math.round(timeoutMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0 ? `${minutes} 分钟` : `${minutes} 分 ${seconds} 秒`;
}

const mediaResponseCredentials = new WeakMap<Response, string>();

function modelFetch(resolved: ResolvedCapabilityModel, url: string, init: RequestInit, timeoutMs: number, operation?: string,
  allowPath?: (path: string) => boolean) {
  return fetchWithTimeout(url, init, timeoutMs, operation, resolved, allowPath);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  operation = "功能模型请求",
  connection?: ResolvedCapabilityModel,
  allowPath?: (path: string) => boolean
): Promise<Response> {
  const controller = new AbortController();
  const responseContext: CapabilityResponseContext = {
    operation,
    timeoutMs,
    externalSignal: init.signal ?? undefined,
    timedOut: false,
    cleanup: () => undefined
  };
  const timer = setTimeout(() => {
    responseContext.timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  const merged = mergeAbortSignals(init.signal ?? undefined, controller.signal);
  responseContext.cleanup = () => {
    clearTimeout(timer);
    merged.cleanup();
  };
  let response: Response | undefined;
  try {
    const runtime = await capabilityHttpRuntime();
    const implementation = capabilityFetchOverride ?? runtime.fetch;
    let send: CapabilityFetch = implementation;
    if (connection) {
      const base = new URL(connection.baseUrl);
      const googlePath = new Headers(init.headers).has("x-goog-api-key")
        ? base.pathname.replace(/\/v1(?:beta)?\/?$/i, "").replace(/\/+$/, "") + "/v1beta/models/" : undefined;
      send = modelRequestTransport(connection.baseUrl, implementation as typeof fetch,
        path => allowPath?.(path) === true || !!googlePath && path.startsWith(googlePath));
    }
    response = await send(url, {
      ...init,
      signal: merged.signal,
      dispatcher: runtime.dispatcher
    });
    capabilityResponseContexts.set(response, responseContext);
    if (connection?.apiKey) mediaResponseCredentials.set(response, connection.apiKey);
    return response;
  } catch (error) {
    if (responseContext.timedOut && !init.signal?.aborted) {
      throw new CapabilityRequestTimeoutError(operation, timeoutMs, error);
    }
    if (!init.signal?.aborted && isPreDispatchError(error)) {
      throw new CapabilityRequestSetupError(operation, error);
    }
    if (!init.signal?.aborted && !isAbortError(error)) {
      throw new CapabilityTransportError(operation, error);
    }
    throw error;
  } finally {
    if (!response) responseContext.cleanup();
  }
}

function cleanupCapabilityResponse(response: Response): void {
  const context = capabilityResponseContexts.get(response);
  if (!context) return;
  capabilityResponseContexts.delete(response);
  context.cleanup();
}

async function discardCapabilityResponse(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The response is being discarded because another endpoint will be tried.
  } finally {
    cleanupCapabilityResponse(response);
  }
}

function classifyCapabilityResponseReadError(response: Response, error: unknown): never {
  const context = capabilityResponseContexts.get(response);
  if (context?.timedOut && !context.externalSignal?.aborted) {
    throw new CapabilityRequestTimeoutError(context.operation, context.timeoutMs, error);
  }
  if (!context?.externalSignal?.aborted && !isAbortError(error)) {
    throw new CapabilityTransportError(context?.operation ?? "功能模型响应", error);
  }
  throw error;
}

async function readCapabilityResponseText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    return classifyCapabilityResponseReadError(response, error);
  } finally {
    cleanupCapabilityResponse(response);
  }
}

async function readCapabilityResponseBytes(response: Response): Promise<Buffer> {
  try {
    return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    return classifyCapabilityResponseReadError(response, error);
  } finally {
    cleanupCapabilityResponse(response);
  }
}

function capabilityHttpRuntime(): Promise<CapabilityHttpRuntime> {
  capabilityHttpRuntimePromise ??= import("undici").then(({ Agent, fetch: undiciFetch, FormData: UndiciFormData }) => ({
    // The fetch implementation and dispatcher must come from the same Undici
    // version. Mixing Node's bundled fetch with a package Agent breaks the
    // dispatcher handler contract before the request is sent.
    fetch: undiciFetch as unknown as CapabilityFetch,
    FormData: UndiciFormData as unknown as typeof FormData,
    dispatcher: new Agent({
      // Every capability request already has its own AbortSignal timeout.
      headersTimeout: 0,
      bodyTimeout: 0
    })
  }));
  return capabilityHttpRuntimePromise;
}

export function setCapabilityFetchForTests(fetchImplementation: CapabilityFetch | null): void {
  capabilityFetchOverride = fetchImplementation;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isPreDispatchError(error: unknown): boolean {
  return new Set([
    "UND_ERR_INVALID_ARG",
    "ERR_INVALID_ARG_TYPE",
    "ERR_INVALID_ARG_VALUE"
  ]).has(transportErrorCode(error));
}

function formatTransportErrorCause(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  const source = cause instanceof Error ? cause : error instanceof Error ? error : null;
  if (!source) return normalizeString(error);
  const code = readErrorCode(source);
  const message = source.message.trim();
  if (message && code) return `${message} (${code})`;
  return message || code;
}

function readErrorCode(error: Error): string {
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === "string" ? code.trim() : "";
}

function transportErrorCode(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error) return readErrorCode(cause);
  return error instanceof Error ? readErrorCode(error) : "";
}

function mergeAbortSignals(
  signalA: AbortSignal | undefined,
  signalB: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  if (!signalA) return { signal: signalB, cleanup: () => undefined };
  const controller = new AbortController();
  const abortFromA = () => controller.abort(signalA.reason);
  const abortFromB = () => controller.abort(signalB.reason);
  if (signalA.aborted) {
    abortFromA();
  } else if (signalB.aborted) {
    abortFromB();
  } else {
    signalA.addEventListener("abort", abortFromA, { once: true });
    signalB.addEventListener("abort", abortFromB, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      signalA.removeEventListener("abort", abortFromA);
      signalB.removeEventListener("abort", abortFromB);
    }
  };
}

async function readBinaryResponse(response: Response, context: CapabilityResponseErrorContext = {}): Promise<Buffer> {
  if (!response.ok) throw new CapabilityUpstreamResponseError(await formatResponseError(response, context), response.status);
  return readCapabilityResponseBytes(response);
}

async function readJsonResponse(response: Response, context: CapabilityResponseErrorContext = {}): Promise<unknown> {
  const text = redactModelSecrets(await readCapabilityResponseText(response), [mediaResponseCredentials.get(response)]);
  if (!response.ok) throw new CapabilityUpstreamResponseError(formatResponseErrorText(response.status, text, context), response.status);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { text };
  }
}

async function formatResponseError(response: Response, context: CapabilityResponseErrorContext = {}): Promise<string> {
  const text = await readCapabilityResponseText(response);
  return formatResponseErrorText(response.status, redactModelSecrets(text, [mediaResponseCredentials.get(response)]), context);
}

async function resolveImageAssets(resolved: ResolvedCapabilityModel, parsed: unknown, signal: AbortSignal | undefined, extension: string, context: CapabilityResponseErrorContext): Promise<GeneratedAsset> {
  const entries = isRecord(parsed) && Array.isArray(parsed.data) && parsed.data.length ? parsed.data : [parsed];
  const assets: GeneratedAsset[] = [];
  for (const entry of entries) assets.push(await resolveGeneratedAsset(resolved, entry, signal, extension, context));
  const usage = readMediaUsage(isRecord(parsed) ? parsed.usage : undefined);
  return { ...assets[0]!, ...(usage ? { usage } : {}), ...(assets.length > 1 ? { additionalAssets: assets.slice(1) } : {}) };
}
async function resolveGeneratedAsset(
  resolved: ResolvedCapabilityModel,
  parsed: unknown,
  signal: AbortSignal | undefined,
  fallbackExtension: string,
  context: CapabilityResponseErrorContext = {}
): Promise<GeneratedAsset> {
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
): Promise<GeneratedAsset | null> {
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
  const asset = await downloadAsset(resolved, direct.value, signal, fallbackExtension, context);
  const expiry = isRecord(parsed) ? parsed.expires_at : undefined;
  const expiryMs = typeof expiry === "number" ? expiry * 1000 : typeof expiry === "string" ? Date.parse(expiry) : NaN;
  return Number.isFinite(expiryMs) ? { ...asset, sourceUrlExpiresAt: new Date(expiryMs).toISOString() } : asset;
}

async function downloadAsset(
  resolved: ResolvedCapabilityModel,
  url: string,
  signal: AbortSignal | undefined,
  fallbackExtension: string,
  context: CapabilityResponseErrorContext = {}
): Promise<GeneratedAsset> {
  if (redactModelSecrets(url, [resolved.apiKey]) !== url) throw new Error("Refusing to reveal a model credential in an asset URL");
  let publiclyAccessible = true;
  let response = await fetchWithTimeout(url, {
    method: "GET",
    headers: {},
    signal
  }, resolved.timeoutMs, `${context.capabilityLabel || "生成结果"}下载`);
  if ((response.status === 401 || response.status === 403) && resolved.apiKey && new URL(url).origin === new URL(resolved.baseUrl).origin) {
    publiclyAccessible = false;
    await discardCapabilityResponse(response);
    response = await modelFetch(resolved, url, {
      method: "GET",
      headers: authHeaders(resolved.apiKey),
      signal
    }, resolved.timeoutMs, `${context.capabilityLabel || "生成结果"}下载`);
  }
  if (!response.ok) throw new CapabilityUpstreamResponseError(await formatResponseError(response, context));
  const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim() || mimeFromExtension(fallbackExtension);
  return {
    ...(publiclyAccessible ? { sourceUrl: url } : {}),
    bytes: await readCapabilityResponseBytes(response),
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

type MediaTaskAction = "generate" | "status" | "cancel";

function normalizeMediaTaskAction(value: unknown): MediaTaskAction {
  const normalized = normalizeString(value).toLowerCase();
  if (!normalized || normalized === "generate") return "generate";
  if (normalized === "status" || normalized === "cancel") return normalized;
  throw new Error(`不支持的媒体任务操作：${normalized}`);
}

export async function finishOrDetachMediaTask(
  registry: MediaTaskRegistry,
  submitted: SubmittedMediaTask,
  kind: MediaTaskKind,
  quickResultWaitMs = mediaTaskQuickResultWaitMs
) {
  if (!submitted.duplicate && submitted.completion) {
    const terminal = await waitForQuickMediaTaskResult(submitted.completion, quickResultWaitMs);
    if (terminal) {
      registry.consumeTerminal(terminal.id);
      return completedMediaTaskToolResult(terminal);
    }
  }
  if (!submitted.duplicate) registry.releaseDelivery(submitted.record.id);
  return runningMediaTaskToolResult(submitted.record, kind, submitted.duplicate);
}

async function waitForQuickMediaTaskResult(
  completion: Promise<MediaTaskRecord>,
  quickResultWaitMs: number
): Promise<MediaTaskRecord | undefined> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      completion,
      new Promise<undefined>((resolveWait) => {
        timer = setTimeout(resolveWait, Math.max(0, quickResultWaitMs));
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function completedMediaTaskToolResult(record: MediaTaskRecord) {
  if (record.status !== "succeeded" || !record.output) {
    throw new Error(record.error || `${mediaTaskKindLabel(record.kind)}任务失败`);
  }
  const media = mediaOutputMarkdown(record);
  return {
    content: [{ type: "text" as const, text: `已生成${mediaTaskKindLabel(record.kind)}：\n\n${media}` }],
    details: mediaTaskDetails(record)
  };
}

function runningMediaTaskToolResult(record: MediaTaskRecord, kind: MediaTaskKind, duplicate: boolean) {
  const prefix = duplicate ? "相同请求已在运行" : `${mediaTaskKindLabel(kind)}任务已提交`;
  return {
    content: [{
      type: "text" as const,
      text: `${prefix}（任务 ID：${record.id}）。后台任务已接管，当前回合结束；完成或失败后会自动写回并唤醒当前会话继续原任务。不要轮询、取消或重复提交，除非用户稍后明确要求。`
    }],
    details: {
      ...mediaTaskDetails(record),
      async: true,
      duplicate
    },
    terminate: true
  };
}

function handleMediaTaskAction(
  kind: MediaTaskKind,
  action: Exclude<MediaTaskAction, "generate">,
  sessionId: string,
  taskId: string,
  projectDir: string
) {
  const registry = getMediaTaskRegistry(projectDir);
  const selected = taskId ? registry.get(taskId) : registry.latest(sessionId, kind);
  if (!selected || selected.sessionId !== sessionId || selected.kind !== kind) {
    throw new Error(`当前会话没有可用的${mediaTaskKindLabel(kind)}任务${taskId ? `：${taskId}` : ""}`);
  }
  let record = action === "cancel"
    ? registry.cancel(selected.id, sessionId) ?? selected
    : selected;
  if (action === "status" && isTerminalMediaTaskStatus(record.status)) {
    record = registry.consumeTerminal(record.id) ?? record;
  }
  return mediaTaskActionToolResult(record, action);
}

export function mediaTaskActionToolResult(
  record: MediaTaskRecord,
  action: Exclude<MediaTaskAction, "generate">
) {
  const elapsed = formatMediaTaskElapsed(record);
  const statusText = mediaTaskStatusLabel(record.status);
  const warning = record.upstreamState === "unknown"
    ? "；上游状态未知，可能仍在运行或计费"
    : "";
  const output = record.status === "succeeded" && record.output
    ? record.kind === "image"
      ? `\n\n![生成图片](<${record.output.projectPath}>)`
      : `\n\n[生成视频](<${record.output.projectPath}>)`
    : "";
  const terminate = action === "cancel" || isActiveMediaTaskStatus(record.status);
  return {
    content: [{
      type: "text" as const,
      text: `${mediaTaskKindLabel(record.kind)}任务 ${record.id}：${statusText}${elapsed ? `，已用时 ${elapsed}` : ""}${warning}。${output}`
    }],
    details: {
      ...mediaTaskDetails(record),
      action
    },
    // A running check ends the turn to prevent model-driven polling. A terminal
    // result stays in the same turn so the agent can continue the original work.
    ...(terminate ? { terminate: true } : {})
  };
}

export function deliverMediaTaskMessage(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  record: MediaTaskRecord
): boolean {
  if (ctx.sessionManager.getSessionId() !== record.sessionId || !ctx.isIdle()) return false;
  if (record.anchorEntryId && !ctx.sessionManager.getBranch().some((entry) => entry.id === record.anchorEntryId)) return false;
  if (hasPersistedMediaTaskMessage(ctx, record.id)) return true;
  pi.sendMessage({
    customType: mediaTaskCustomType,
    content: mediaTaskCompletionText(record),
    display: true,
    details: mediaTaskDetails(record)
  }, { triggerTurn: false });
  // ExtensionAPI.sendMessage is fire-and-forget. Pi currently appends idle
  // custom messages synchronously, so verify the entry instead of claiming a
  // delivery that may have failed because the session file was not writable.
  if (!hasPersistedMediaTaskMessage(ctx, record.id)) return false;
  pi.sendMessage({
    customType: `${mediaTaskCustomType}.resume`,
    content: mediaTaskResumeInstruction(record),
    display: false,
    details: mediaTaskDetails(record)
  }, { triggerTurn: true });
  return true;
}

function hasPersistedMediaTaskMessage(ctx: ExtensionContext, taskId: string): boolean {
  return ctx.sessionManager.getEntries().some((entry) => {
    if (entry.type !== "custom_message" || entry.customType !== mediaTaskCustomType) return false;
    return isRecord(entry.details) && entry.details.taskId === taskId;
  });
}

function mediaTaskCompletionText(record: MediaTaskRecord): string {
  const label = mediaTaskKindLabel(record.kind);
  if (record.status === "succeeded" && record.output) {
    const media = mediaOutputMarkdown(record);
    return `${label}任务已完成（${record.id}）：\n\n${media}`;
  }
  const warning = record.upstreamState === "unknown"
    ? "\n\n上游状态未知，任务可能仍在运行或计费；请先核对上游记录，不要立即重复提交。"
    : "";
  return `${label}任务${mediaTaskStatusLabel(record.status)}（${record.id}）：${record.error || "没有可用结果"}${warning}`;
}

function mediaOutputMarkdown(record: MediaTaskRecord): string {
  if (!record.output) return "";
  const media = [record.output, ...(record.output.additionalFiles ?? [])].map(output => record.kind === "image"
    ? `![生成图片](<${output.projectPath}>)` : `[生成视频](<${output.projectPath}>)`).join("\n\n");
  return media + (record.output.warnings?.length ? `\n\n${record.output.warnings.join("\n")}` : "");
}

function mediaTaskResumeInstruction(record: MediaTaskRecord): string {
  if (record.status === "succeeded") {
    return `The ${mediaTaskKindLabel(record.kind)} task ${record.id} completed and its visible result is immediately above. Continue the user's original request from where it paused. Do not query or resubmit this task.`;
  }
  return `The ${mediaTaskKindLabel(record.kind)} task ${record.id} ended with status ${mediaTaskStatusLabel(record.status)}. Explain the original upstream error clearly and do not resubmit the paid request unless the user explicitly asks.`;
}

function mediaTaskDetails(record: MediaTaskRecord): Record<string, unknown> {
  return {
    mediaTask: true,
    taskId: record.id,
    kind: record.kind,
    status: record.status,
    phase: record.phase,
    model: record.model,
    timeoutMs: record.timeoutMs,
    startedAt: record.startedAt,
    upstreamState: record.upstreamState,
    ...(record.output ? { filePath: record.output.filePath, projectPath: record.output.projectPath, mimeType: record.output.mimeType, additionalFiles: record.output.additionalFiles } : {}),
    ...(record.error ? { error: record.error } : {})
  };
}

function mediaTaskKindLabel(kind: MediaTaskKind): string {
  return kind === "image" ? "图片生成" : "视频生成";
}

function mediaTaskStatusLabel(status: MediaTaskRecord["status"]): string {
  const labels: Record<MediaTaskRecord["status"], string> = {
    running: "运行中",
    cancelling: "正在取消",
    succeeded: "已完成",
    failed: "失败",
    timed_out: "等待超时",
    cancelled: "已取消",
    interrupted: "已中断"
  };
  return labels[status];
}

function formatMediaTaskElapsed(record: MediaTaskRecord): string {
  const startedAt = Date.parse(record.startedAt);
  const endedAt = record.endedAt ? Date.parse(record.endedAt) : Date.now();
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return "";
  const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${seconds % 60} 秒`;
}

function writeAttachmentFile(ctx: ExtensionContext, requestedName: unknown, fallbackName: string, bytes: Buffer): string {
  return writeAttachmentFileForCwd(ctx.cwd, requestedName, fallbackName, bytes);
}

function writeMediaTaskAttachment(
  cwd: string,
  requestedName: unknown,
  fallbackName: string,
  bytes: Buffer,
  operation: string
): string {
  const { attachmentsDir, target } = resolveAttachmentTarget(cwd, requestedName, fallbackName);
  const temporaryFile = join(attachmentsDir, `.pinory-${randomUUID()}.partial`);
  try {
    writeFileSync(temporaryFile, bytes);
    renameSync(temporaryFile, target);
    return target;
  } catch (error) {
    throw new MediaOutputSaveError(operation, error);
  } finally {
    if (existsSync(temporaryFile)) {
      try {
        rmSync(temporaryFile, { force: true });
      } catch {
        // Do not replace the original save error with temporary-file cleanup.
      }
    }
  }
}

function writeAttachmentFileForCwd(cwd: string, requestedName: unknown, fallbackName: string, bytes: Buffer): string {
  const { target } = resolveAttachmentTarget(cwd, requestedName, fallbackName);
  writeFileSync(target, bytes);
  return target;
}

function resolveAttachmentTarget(
  cwd: string,
  requestedName: unknown,
  fallbackName: string
): { attachmentsDir: string; target: string } {
  const attachmentsDir = join(cwd, "Attachments");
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
  return { attachmentsDir, target };
}

function resolveProjectFile(cwd: string, input: string, label: string): string {
  if (!input) throw new Error(`${label} is required`);
  const isolated = readProjectSecuritySettings(cwd).executionMode === "project-isolated";
  const local = resolveHostFilePath(cwd, input, isolated ? "mapped" : "host");
  if (local.kind !== "host" || !pathInside(cwd, local.path)) {
    throw new Error(`${label} 只能读取当前项目目录内的文件：${input}`);
  }
  const resolved = resolve(cwd, local.path);
  if (!existsSync(resolved)) throw new Error(`文件不存在：${input}`);
  return resolved;
}

function throwIfCapabilityAborted(signal: AbortSignal | undefined, operation: string): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException(`${operation} aborted`, "AbortError");
}

export async function resolveImageInputValues(resolved: ResolvedCapabilityModel, kind: ExecutableCapabilityKind, cwd: string, inputs: string[], label: string, sessionId?: string): Promise<ReferenceImage[]> {
  ensureReferenceImageInputSupported(resolved, kind, inputs.length);
  const maxImages = normalizePositiveInteger(resolveMediaCapabilities(resolved.model).maxInputImages);
  if (maxImages !== null && inputs.length > maxImages) {
    throw new Error(`${capabilityKindLabel(kind)} 参考图过多：当前 ${inputs.length} 张，当前模型最多支持 ${maxImages} 张。`);
  }

  const maxBytes = normalizePositiveInteger(resolved.model.limits?.maxInputBytes) ?? mediaInputDefaultMaxBytes;
  const imageLimits = resolveReferenceImageLimits(resolved.model, maxBytes);
  const localInputCount = Math.max(1, inputs.filter((input) => !/^https?:\/\//i.test(input)).length);
  const perImageMaxBytes = Math.max(1, Math.floor(maxBytes / localInputCount));
  let totalBytes = 0;
  const resolvedInputs: ReferenceImage[] = [];

  for (const input of inputs) {
    if (/^https?:\/\//i.test(input)) {
      resolvedInputs.push({ sourceUrl: input });
      continue;
    }
    if (/^data:/i.test(input)) {
      const prepared = await prepareReferenceImageDataUrl(input, { ...imageLimits, maxBytes: perImageMaxBytes }, `${label} data URL`);
      totalBytes += prepared.bytes;
      assertReferenceImageByteLimit(kind, totalBytes, maxBytes);
      const asset = dataUrlToAsset(prepared.dataUrl, "png");
      resolvedInputs.push({ bytes: asset.bytes, mimeType: asset.mimeType });
      continue;
    }

    const filePath = resolveProjectFile(cwd, input, label);
    const prepared = await prepareReferenceImageFile(filePath, { ...imageLimits, maxBytes: perImageMaxBytes }, input);
    totalBytes += prepared.bytes;
    assertReferenceImageByteLimit(kind, totalBytes, maxBytes);
    const asset = dataUrlToAsset(prepared.dataUrl, "png");
    const output = sessionId ? getMediaTaskRegistry(cwd).list(sessionId, "image")
      .filter(record => record.status === "succeeded" && record.output)
      .flatMap(record => [record.output!, ...(record.output!.additionalFiles ?? [])])
      .find(output => resolve(output.filePath) === filePath) : undefined;
    // Reuse a URL only for the exact original file, never a modified or resized image.
    const originalHash = createHash("sha256").update(readFileSync(filePath)).digest("hex");
    const sourceUrl = output?.sourceUrl && output.contentHash === originalHash
      && output.contentHash === createHash("sha256").update(asset.bytes).digest("hex")
      && (!output.sourceUrlExpiresAt || Date.parse(output.sourceUrlExpiresAt) > Date.now())
      ? output.sourceUrl : undefined;
    resolvedInputs.push({ bytes: asset.bytes, mimeType: asset.mimeType, sourcePath: filePath, ...(sourceUrl ? { sourceUrl } : {}) });
  }

  return resolvedInputs;
}

async function referenceImageValues(images: ReferenceImage[], resolved: ResolvedCapabilityModel, signal?: AbortSignal): Promise<string[]> {
  const configured = normalizeReferenceImageFormat(resolved.model.transport?.referenceImageFormat);
  const format = configured === "auto" ? mediaProtocolCapabilities(resolved.model.api).referenceFormat : configured;
  let remainingBytes = normalizePositiveInteger(resolved.model.limits?.maxInputBytes) ?? mediaInputDefaultMaxBytes;
  const values: string[] = [];
  try {
    for (let index = 0; index < images.length; index++) {
      let image = images[index]!;
      const sourceUrl = typeof image === "string" ? image : image.sourceUrl ?? "";
      if (format === "data-url" && !(typeof image !== "string" && image.bytes) && /^https?:\/\//i.test(sourceUrl)) {
        const limits = resolveReferenceImageLimits(resolved.model, remainingBytes);
        const downloaded = await loadOpenAiEditImage(image, index, resolved, signal, limits.maxDecodeBytes);
        const prepared = await prepareReferenceImageBuffer(downloaded.bytes, downloaded.mimeType, limits, `reference[${index}]`);
        image = prepared.dataUrl;
      }
      const value = referenceImageValue(image, resolved);
      if (value.startsWith("data:")) {
        const bytes = estimateDataUrlDecodedBytes(value);
        if (bytes > remainingBytes) throwReferenceImageTooLarge(`reference[${index}]`, bytes, remainingBytes);
        remainingBytes -= bytes;
      }
      values.push(value);
    }
    return values;
  } catch (error) {
    if (isAbortError(error) || error instanceof CapabilityRequestSetupError) throw error;
    throw new CapabilityRequestSetupError("参考图片准备", error);
  }
}

function referenceImageValue(image: ReferenceImage, resolved: ResolvedCapabilityModel): string {
  const configured = normalizeReferenceImageFormat(resolved.model.transport?.referenceImageFormat);
  const format = configured === "auto" ? mediaProtocolCapabilities(resolved.model.api).referenceFormat : configured;
  const sourceUrl = typeof image === "string" ? (/^https?:\/\//i.test(image) ? image : "") : image.sourceUrl ?? "";
  if (format === "url") {
    if (sourceUrl) return sourceUrl;
    throw new CapabilityRequestSetupError("参考图片", new Error("当前协议需要可访问的图片 URL；此本地附件没有可复用的生成来源 URL。请提供有效图片 URL 或选择支持本地图片的协议；不会自动上传到外部图床。"));
  }
  if (typeof image === "string") return image;
  if (image.bytes) return `data:${image.mimeType || "image/png"};base64,${image.bytes.toString("base64")}`;
  if (sourceUrl) return sourceUrl;
  throw new CapabilityRequestSetupError("参考图片", new Error("图片引用没有可读取的内容或 URL"));
}

function assetSourceMetadata(asset: GeneratedAsset): { sourceUrl?: string; contentHash?: string; sourceUrlExpiresAt?: string; warnings?: string[] } {
  return { ...(asset.sourceUrl ? { sourceUrl: asset.sourceUrl, contentHash: createHash("sha256").update(asset.bytes).digest("hex"),
    ...(asset.sourceUrlExpiresAt ? { sourceUrlExpiresAt: asset.sourceUrlExpiresAt } : {}) } : {}), ...(asset.warnings?.length ? { warnings: asset.warnings } : {}) };
}

export function mediaModelOperations(model: UiCapabilityModelConfig): MediaOperation[] {
  return resolveMediaCapabilities(model).operations;
}

function assertMediaOperation(resolved: ResolvedCapabilityModel, operation: MediaOperation): void {
  if (!mediaModelOperations(resolved.model).includes(operation)) {
    throw new CapabilityRequestSetupError("媒体生成", new Error(`当前协议 / 模型未声明支持 ${operation} 输入用途`));
  }
}

function assertVideoInputs(resolved: ResolvedCapabilityModel, references: number, firstFrame: boolean, lastFrame: boolean): void {
  const caps = resolveMediaCapabilities(resolved.model);
  if (references && (firstFrame || lastFrame)) throw new CapabilityRequestSetupError("视频生成", new Error("参考图和首尾帧不能混用，请明确图片用途"));
  if ((firstFrame && !caps.firstFrame) || (lastFrame && !caps.lastFrame)) throw new CapabilityRequestSetupError("视频生成", new Error("当前视频协议不支持指定的首帧 / 尾帧"));
  ensureReferenceImageInputSupported(resolved, "videoGeneration", references + Number(firstFrame) + Number(lastFrame));
  const max = normalizePositiveInteger(resolveMediaCapabilities(resolved.model).maxInputImages);
  if (max && references + Number(firstFrame) + Number(lastFrame) > max) throw new CapabilityRequestSetupError("视频生成", new Error(`当前模型最多支持 ${max} 张图片`));
  assertMediaOperation(resolved, firstFrame || lastFrame ? "keyframe" : references ? "reference" : "text");
}

export function mediaToolGenerationParameters(_kind: "imageGeneration" | "videoGeneration", model?: UiCapabilityModelConfig): Record<string, TSchema> {
  const parameters = model ? resolveMediaCapabilities(model).parameters : {};
  const descriptions: Partial<Record<GenerationParameter, string>> = {
    size: "Output dimensions or resolution tier as supported by this model. Only set when the user specifies it.",
    quality: "User-requested output quality.", format: "User-requested image file format (not URL/Base64 transport).",
    aspectRatio: "User-requested output aspect ratio.", durationSeconds: "User-requested video duration in seconds. The adapter converts to whole seconds."
  };
  const fields = Object.fromEntries(Object.entries(parameters).filter(([, rule]) => rule !== false).map(([name, rule]) => {
    const supported = rule && rule.values ? ` Supported output values: ${rule.values.join(" / ")}.` : "";
    const range = rule && (rule.minimum !== undefined || rule.maximum !== undefined)
      ? ` Supported output range: ${rule.minimum ?? 1}–${rule.maximum ?? "unbounded"}.` : "";
    const options = { description: (descriptions[name as GenerationParameter] ?? name + " generation option.") + supported + range
      + " Pass the user's requested value; the adapter handles adaptation. Omit when unspecified." };
    const type = generationParameterTypes[name as GenerationParameter];
    return [name, Type.Optional(type === "integer" ? Type.Number(options) : type === "boolean" ? Type.Boolean(options) : Type.String(options))];
  }));
  const native = model ? resolveMediaCapabilities(model).nativeParameters : {};
  const nativeParameters = Object.keys(native).length ? Type.Optional(Type.Object(Object.fromEntries(Object.entries(native).map(([name, rule]) => {
    const options = { description: `${name} provider option. Only set if explicitly requested.` };
    return [name, Type.Optional(rule.type === "boolean" ? Type.Boolean(options) : rule.type === "number" || rule.type === "integer" ? Type.Number(options) : rule.type === "json" ? Type.Union([Type.Array(Type.Any()), Type.Record(Type.String(), Type.Any())], options) : Type.String(options))];
  })), { additionalProperties: false })) : undefined;
  const result: Record<string, TSchema> = fields;
  if (nativeParameters) result.nativeParameters = nativeParameters;
  return result;
}

function validateMediaRequestParameters(resolved: ResolvedCapabilityModel, options: Record<string, unknown>, notes?: string[]): GenerationParameters {
  try {
    const input = Object.fromEntries([...Object.keys(generationParameterTypes), "nativeParameters"].map(key =>
      [key, typeof options[key] === "string" ? options[key].trim() : options[key]]));
    return validateGenerationParameters(resolved.model, input as GenerationParameters, notes);
  } catch (error) { throw new CapabilityRequestSetupError("媒体生成参数", error); }
}

function withGenerationParameterNotes<T extends { content: { type: "text"; text: string }[]; details: object }>(
  result: T, generation: GenerationParameters, notes: string[]
): T {
  if (!notes.length) return result;
  return { ...result, content: [...result.content, { type: "text", text: `参数适配：\n${notes.join("\n")}` }],
    details: { ...result.details, generationParameters: generation, parameterNotes: notes } };
}

function validatedGenerationOptions<T extends GenerationParameters>(resolved: ResolvedCapabilityModel, options: T): T {
  const images = options as Partial<VideoRequestOptions>;
  const generation = adaptMediaInputParameters(resolved.model.api, resolved.model.id, validateMediaRequestParameters(resolved, options), Boolean(images.inputImages?.length || images.firstFrame || images.lastFrame));
  const rest = Object.fromEntries(Object.entries(options).filter(([key]) => !(key in generationParameterTypes) && key !== "nativeParameters"));
  return { ...rest, ...generation } as T;
}

export function mediaToolImageParameters(kind: "imageGeneration" | "videoGeneration", model?: UiCapabilityModelConfig) {
  const operations = model ? mediaModelOperations(model) : ["text", "reference"];
  const caps = model ? resolveMediaCapabilities(model) : mediaProtocolCapabilities(defaultCapabilityProtocols[kind]);
  const maxItems = model ? resolveMediaCapabilities(model).maxInputImages : undefined;
  return {
    ...(operations.includes("reference") ? {
      inputImagePaths: Type.Optional(Type.Array(Type.String({ description: "Project-local image path, data URL, or HTTP URL used as a content/style reference." }), maxItems ? { maxItems } : {}))
    } : {}),
    ...(kind === "videoGeneration" && operations.includes("keyframe") && caps.firstFrame ? {
      firstFrameImagePath: Type.Optional(Type.String({ description: "Project image path, data URL, or HTTP URL to animate as the first frame." }))
    } : {}),
    ...(kind === "videoGeneration" && operations.includes("keyframe") && caps.lastFrame ? {
      lastFrameImagePath: Type.Optional(Type.String({ description: "Project image path, data URL, or HTTP URL used as the final frame." }))
    } : {})
  };
}

function ensureReferenceImageInputSupported(resolved: ResolvedCapabilityModel, kind: ExecutableCapabilityKind, inputCount: number): void {
  const maxImages = normalizePositiveInteger(resolveMediaCapabilities(resolved.model).maxInputImages);
  if (maxImages && inputCount > maxImages) throw new CapabilityRequestSetupError("参考图片", new Error(`当前模型最多支持 ${maxImages} 张参考图`));
  if (inputCount === 0 || resolved.model.input.includes("image")) return;
  throw new Error(`${capabilityKindLabel(kind)} 当前模型未声明支持图片输入，不能使用 inputImagePaths。请使用支持此输入用途的模型。`);
}

function resolveReferenceImageLimits(model: UiCapabilityModelConfig, maxBytes: number): ReferenceImageLimits {
  return {
    maxBytes,
    maxDecodeBytes: resolveMediaDecodeByteLimit(maxBytes),
    maxOutputSide: normalizePositiveInteger(model.limits?.maxInputImageSide) ?? mediaInputDefaultMaxOutputSide,
    maxOutputPixels: normalizePositiveInteger(model.limits?.maxInputImagePixels) ?? mediaInputDefaultMaxOutputPixels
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
      prefix: "pinory-img-"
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
  if (!normalized) return "mp3"; // The speech protocol defaults to MP3.
  if (!speechAudioFormats.includes(normalized as typeof speechAudioFormats[number])) {
    throw new CapabilityRequestSetupError("文字转语音", new Error(`不支持音频格式 ${normalized}；允许值：mp3 / opus / aac / flac / wav / pcm，请求未发送`));
  }
  return normalized;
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
