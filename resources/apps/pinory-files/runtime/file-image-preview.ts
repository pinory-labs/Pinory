import { open } from "node:fs/promises";
import { browserImageMimeType, svgImageMimeType, svgImagePreviewMaxBytes } from "../../../extension-runtime/browser-image-formats.ts";
import { imagePreviewHeaderBytes, probeRasterPreviewHeader } from "../../../extension-runtime/image-preview-metadata.ts";
import { fileImagePreviewMaxBytes, fileImagePreviewMaxPixels, fileImagePreviewMaxSide, type FileImagePreviewMetadata } from "../shared/file-preview-policy.ts";

async function inspectImagePreview(size: number, mimeType: string, readHeader: () => Promise<Buffer>): Promise<FileImagePreviewMetadata & { message?: string }> {
  // SVG may have a viewBox without intrinsic pixel dimensions. Let the browser
  // parse it in image mode, without reading or interpreting XML on the server.
  if (mimeType === svgImageMimeType) return { imagePreviewBlocked: !size || size > svgImagePreviewMaxBytes };
  if (size > fileImagePreviewMaxBytes) {
    return { imagePreviewBlocked: true, message: "图片超过 20 MB，请下载后查看。" };
  }
  try {
    const dimensions = await probeRasterPreviewHeader(await readHeader(), mimeType);
    if (!dimensions) return { imagePreviewBlocked: true, message: "无法确认这张图片的尺寸，请下载后查看。" };
    if (dimensions.width * dimensions.height > fileImagePreviewMaxPixels || Math.max(dimensions.width, dimensions.height) > fileImagePreviewMaxSide) {
      return { ...dimensions, imagePreviewBlocked: true, message: "图片分辨率较高，直接预览会占用较多内存，请下载后查看。" };
    }
    return { ...dimensions, imagePreviewBlocked: false };
  } catch {
    return { imagePreviewBlocked: true, message: "无法读取图片尺寸，请下载后查看。" };
  }
}

export function readFileImageMetadata(path: string, size: number, mimeType = browserImageMimeType(path) ?? "") {
  return inspectImagePreview(size, mimeType, async () => {
    const file = await open(path, "r");
    try {
      const header = Buffer.alloc(Math.min(size, imagePreviewHeaderBytes));
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      return header.subarray(0, bytesRead);
    } finally { await file.close(); }
  });
}

export function readFileImageBufferMetadata(bytes: Buffer, mimeType: string) {
  return inspectImagePreview(bytes.length, mimeType, async () => bytes.subarray(0, imagePreviewHeaderBytes));
}
