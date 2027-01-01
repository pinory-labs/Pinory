import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Stats } from "node:fs";
import { browserImageMimeType, browserImageMimeTypes, svgImageMimeType, svgImagePreviewMaxBytes } from "../../resources/extension-runtime/browser-image-formats.ts";
import { probeRasterPreviewHeader } from "../../resources/extension-runtime/image-preview-metadata.ts";
import { chatImagePreviewVersion, mediaInputProcessorMaxPixels, projectImageReadLimit } from "../shared/media-policy.ts";
import { isPublicProjectImagePath } from "../shared/session-image-reference.ts";
import { readProjectPreviewImage } from "../core/project-image-file.ts";
import { HttpError, svgImageResponseHeaders } from "./http.ts";

const previewSide = 960;
const previewBytes = 256 * 1024;
const nativePreviewBytes = 4 * 1024 * 1024;
const maxConcurrentPreviews = 2;
const maxQueuedPreviews = 24;
let active = 0;
const waiting: Array<() => void> = [];

/** This handler only runs after the original file's authorization check. */
export async function sendChatImagePreview(request: IncomingMessage, response: ServerResponse,
  root: string, path: string, stats: Stats): Promise<void> {
  const mimeType = browserImageMimeType(path);
  if (!mimeType || !isPublicProjectImagePath(path)) throw new HttpError(415, "此图片没有缩略图，请打开原文件");
  const isSvg = mimeType === svgImageMimeType;
  // Keep formats the browser can decode but the resizer cannot in their native representation.
  const native = isSvg || mimeType === browserImageMimeTypes.ico || mimeType === browserImageMimeTypes.avif;
  const limit = isSvg ? svgImagePreviewMaxBytes : native ? nativePreviewBytes : projectImageReadLimit;
  if (stats.size > limit) throw new HttpError(413, "图片太大，无法生成缩略图；请打开原图");
  const etag = `"${createHash("sha256").update(JSON.stringify([
    chatImagePreviewVersion, path, stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs
  ])).digest("base64url")}"`;
  const cache = { "Cache-Control": "private, no-cache", ETag: etag, "X-Content-Type-Options": "nosniff", ...svgImageResponseHeaders(mimeType) };
  if (request.headers["if-none-match"]?.split(",").some(tag => tag.trim() === etag)) {
    response.writeHead(304, cache).end();
    return;
  }
  if (active >= maxConcurrentPreviews) {
    if (waiting.length >= maxQueuedPreviews) throw new HttpError(503, "缩略图正在生成，请稍后再试");
    await new Promise<void>(resolve => waiting.push(resolve));
  } else active++;
  try {
    if (response.destroyed) return;
    const bytes = await readProjectPreviewImage(root, path, limit, stats);
    const probe = isSvg ? undefined : await probeRasterPreviewHeader(bytes, mimeType);
    if (!isSvg && (!probe || probe.width * probe.height > mediaInputProcessorMaxPixels))
      throw new HttpError(415, "无法生成缩略图，请打开原图");
    let result = bytes, outputMime = mimeType;
    if (!native && probe && (bytes.length > previewBytes || probe.width > previewSide || probe.height > previewSide || mimeType === "image/bmp")) {
      const { resizeImage } = await import("@earendil-works/pi-coding-agent");
      const thumbnail = await resizeImage(bytes, mimeType, {
        maxWidth: previewSide, maxHeight: previewSide,
        maxBytes: Math.min(Math.floor(previewBytes / 3) * 4, Math.ceil(bytes.length / 3) * 4), jpegQuality: 76
      });
      if (!thumbnail?.wasResized) throw new HttpError(415, "无法生成缩略图，请打开原图");
      result = Buffer.from(thumbnail.data, "base64");
      outputMime = thumbnail.mimeType;
    }
    if (!response.destroyed) {
      response.writeHead(200, { ...cache, "Content-Type": outputMime, "Content-Length": result.length });
      response.end(request.method === "HEAD" ? undefined : result);
    }
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
