import { resizeImage } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { readImageProbeFromHeader } from "rastermill";
import { mediaInputProcessorMaxPixels, sessionImageBudget } from "../shared/media-policy.ts";
import type { ImageResize } from "../shared/session-image-reference.ts";
import type { ModelLike } from "./pi-types.ts";

const supportedMime = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Automatic chat sizing, with a tighter preset available for future callers. */
export function promptImageResize(quality: "auto" | "compress", model: Pick<ModelLike, "inputLimits">): Required<ImageResize> {
  const limits = model.inputLimits?.images?.resize;
  const constrained = (provider: number | undefined, automatic: number, compressed: number) =>
    quality === "compress" ? Math.min(provider ?? automatic, compressed) : (provider ?? automatic);
  return {
    maxWidth: Math.min(8192, constrained(limits?.maxWidth, 2000, 1280)),
    maxHeight: Math.min(8192, constrained(limits?.maxHeight, 2000, 1280)),
    maxBytes: Math.min(sessionImageBudget, model.inputLimits?.maxRequestBytes ?? sessionImageBudget,
      constrained(limits?.maxBytes, 4.5 * 1024 * 1024, 1.5 * 1024 * 1024)),
    jpegQuality: limits?.jpegQuality ?? 80,
  };
}

/** The caller owns file access. This layer only validates and prepares given bytes. */
export async function preparePromptImageBytes(bytes: Uint8Array, mimeType: string, options: Required<ImageResize>, signal: AbortSignal) {
  signal.throwIfAborted();
  const probe = readImageProbeFromHeader(bytes);
  if (!probe || `image/${probe.format}` !== mimeType) throw new Error("图片无法读取，或文件扩展名与实际格式不符");
  if (probe.width * probe.height > mediaInputProcessorMaxPixels) throw new Error("图片像素过多，请先缩小或裁剪");
  const encodedBytes = Math.ceil(bytes.length / 3) * 4;
  if (supportedMime.has(mimeType) && probe.width <= options.maxWidth && probe.height <= options.maxHeight && encodedBytes <= options.maxBytes) {
    const block: ImageContent = { type: "image", mimeType, data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64") };
    return { block };
  }
  if (mimeType === "image/gif") throw new Error("GIF 超过模型读图上限，请使用较小的 GIF 或提取一帧");
  const resize = supportedMime.has(mimeType) ? options : { ...options, maxBytes: Math.min(options.maxBytes, encodedBytes) };
  const image = await resizeImage(bytes, mimeType, resize);
  signal.throwIfAborted();
  if (!image?.wasResized || !supportedMime.has(image.mimeType)) throw new Error("无法压缩到读图上限，请缩小图片或改用 PNG/JPG");
  const block: ImageContent = { type: "image", data: image.data, mimeType: image.mimeType };
  return { block, resize };
}
