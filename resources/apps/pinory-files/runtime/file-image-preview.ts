import { open } from "node:fs/promises";
import { fileImagePreviewMaxBytes, fileImagePreviewMaxPixels, fileImagePreviewMaxSide, type FileImagePreviewMetadata } from "../shared/file-preview-policy.ts";

// Header probing must never read the whole file or decode pixels.
const maxHeaderBytes = 256 * 1024;

export async function readFileImageMetadata(path: string, size: number): Promise<FileImagePreviewMetadata & { message?: string }> {
  if (size > fileImagePreviewMaxBytes) {
    return { imagePreviewBlocked: true, message: "图片超过 20 MB，请下载后查看。" };
  }
  try {
    const file = await open(path, "r");
    let dimensions;
    try {
      const header = Buffer.alloc(Math.min(size, maxHeaderBytes));
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      // Directory listings and text tools do not need the image library.
      const { readImageMetadataFromHeader } = await import("rastermill");
      dimensions = readImageMetadataFromHeader(header.subarray(0, bytesRead));
    } finally { await file.close(); }
    if (!dimensions) return { imagePreviewBlocked: true, message: "无法确认这张图片的尺寸，请下载后查看。" };
    if (dimensions.width * dimensions.height > fileImagePreviewMaxPixels || Math.max(dimensions.width, dimensions.height) > fileImagePreviewMaxSide) {
      return { ...dimensions, imagePreviewBlocked: true, message: "图片分辨率较高，直接预览会占用较多内存，请下载后查看。" };
    }
    return { ...dimensions, imagePreviewBlocked: false };
  } catch {
    return { imagePreviewBlocked: true, message: "无法读取图片尺寸，请下载后查看。" };
  }
}
