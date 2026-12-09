import { AsyncLocalStorage } from "node:async_hooks";
import { basename } from "node:path";
import type { AgentSession, SettingsManager } from "@earendil-works/pi-coding-agent";
import { type ImageContent } from "@earendil-works/pi-ai";
import { projectRelativePath } from "../../resources/extension-runtime/project-paths.mjs";
import { projectImageReadLimit, sessionImageBudget } from "../shared/media-policy.ts";
import { promptFileReferencePaths } from "../shared/prompt-file-references.ts";
import { isProjectImagePath, projectImageMimeType, type ProjectImageSource } from "../shared/session-image-reference.ts";
import { AgentWorkLimits } from "./agent-work-limits.ts";
import { enforceExecutionAsync } from "./execution-policy.ts";
import { imageDigest, imageKey } from "./pi-extensions/media-references/project-image-source.ts";
import { type ModelLike } from "./pi-types.ts";
import { readProjectImage } from "./project-image-file.ts";
import { currentSecurityContext } from "./security/context.ts";
import { preparePromptImageBytes, promptImageResize } from "./prompt-image-bytes.ts";

type PreparedImages = { images: ImageContent[]; sources: Map<string, ProjectImageSource> };
const sourceByBlock = new WeakMap<ImageContent, ProjectImageSource>();
const preflight = new AsyncLocalStorage<{ settings: SettingsManager; sources: PreparedImages["sources"]; normalizing: boolean }>();
const maxImages = 32;
const maxSourceBytesPerMessage = 64 * 1024 * 1024;
const imagePreparationLimits = new AgentWorkLimits(2, 1);
const uninterrupted = new AbortController().signal;

export async function prepareProjectPromptImages(cwd: string, message: string, model?: ModelLike): Promise<PreparedImages> {
  if (!model?.input.includes("image")) return { images: [], sources: new Map() };
  const paths = new Set(promptFileReferencePaths(message).map(value => {
    const normalized = value.replaceAll("\\", "/").replace(/^\.\/+/, "");
    return isProjectImagePath(normalized) ? normalized : projectRelativePath(cwd, value) ?? "";
  }).filter(isProjectImagePath));
  if (!paths.size) return { images: [], sources: new Map() };
  if (paths.size > maxImages) throw new Error(`一条消息最多引用 ${maxImages} 张图片`);
  const signal = currentSecurityContext()?.signal ?? uninterrupted;
  return imagePreparationLimits.run(cwd, signal, () => prepareImages(cwd, message, model, paths, signal));
}

async function prepareImages(cwd: string, message: string, model: ModelLike, paths: Set<string>, signal: AbortSignal): Promise<PreparedImages> {
  const prepared: PreparedImages = { images: [], sources: new Map() };
  const resize = promptImageResize("auto", model);
  const requestLimit = model.inputLimits?.maxRequestBytes;
  let encodedRemaining = requestLimit === undefined ? sessionImageBudget
    : Math.min(sessionImageBudget, requestLimit - Buffer.byteLength(JSON.stringify(message)) - 1024);
  let sourceRemaining = maxSourceBytesPerMessage;
  let hasCount = Math.min(model.inputLimits?.images?.maxPerMessage ?? maxImages, model.inputLimits?.images?.maxPerRequest ?? maxImages);
  for (const path of paths) {
    try {
      signal.throwIfAborted();
      if (encodedRemaining < 256) throw new Error("本条消息的图片已达到体积上限，请分次发送");
      const mimeType = projectImageMimeType(path)!;
      const bytes = await readProjectImage(cwd, path, Math.min(projectImageReadLimit, sourceRemaining), {
        authorize: async file => {
          await enforceExecutionAsync({ projectDir: cwd, source: "system", capability: "file-read", operation: "attachment.model-input", resourceKind: "path", resource: file });
        }
      });
      sourceRemaining -= bytes.length;
      const options = { ...resize, maxBytes: Math.min(resize.maxBytes, encodedRemaining) };
      const originalDigest = imageDigest(bytes);
      const originalKey = imageKey({ digest: originalDigest, mimeType });
      if (prepared.sources.has(originalKey)) continue;
      const { block, resize: applied } = await preparePromptImageBytes(bytes, mimeType, options, signal);
      const source: ProjectImageSource = applied ? { path, recipe: { originalDigest, resize: applied } } : { path };
      const key = applied ? imageKey({ digest: imageDigest(block.data), mimeType: block.mimeType }) : originalKey;
      if (prepared.sources.has(key)) continue;
      if (--hasCount < 0) throw new Error("本条消息的图片数量超过模型上限，请分次发送");
      prepared.images.push(block);
      prepared.sources.set(key, source);
      sourceByBlock.set(block, source);
      encodedRemaining -= block.data.length + 128;
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(`图片「${basename(path)}」未发送：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return prepared;
}

/** Pi uses one settings getter for user and tool images. Only bypass the second
 * resize for the prepared prompt, until Pi signals that prompt preparation ended. */
export function installPreparedPromptImagePolicy(settings: SettingsManager): void {
  const getDefault = settings.getImageAutoResize.bind(settings);
  settings.getImageAutoResize = () => {
    const state = preflight.getStore();
    return state?.settings === settings && state.normalizing ? false : getDefault();
  };
}

export function sendWithPreparedPromptImages<T>(
  settings: SettingsManager, prepared: PreparedImages,
  run: (options: NonNullable<Parameters<AgentSession["prompt"]>[1]>) => Promise<T>
): Promise<T> {
  if (!prepared.images.length) return run({});
  const state = { settings, sources: prepared.sources, normalizing: true };
  return preflight.run(state, async () => {
    try {
      return await run({ images: prepared.images, preflightResult: () => { state.normalizing = false; } });
    } finally {
      state.normalizing = false;
      state.sources.clear();
    }
  });
}

export function preparedProjectImageSource(block: ImageContent, key: string): ProjectImageSource | undefined {
  return sourceByBlock.get(block) ?? preflight.getStore()?.sources.get(key);
}
