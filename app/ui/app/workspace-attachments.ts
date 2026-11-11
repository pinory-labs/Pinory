import { type PreparedAttachmentUpload } from "./attachment-upload";
import { mediaInputDefaultMaxDecodeBytes, uploadImageCompressThresholdBytes, uploadImageJpegQuality, uploadImageMaxOutputPixels, uploadImageMaxOutputSide, uploadImageWebpQuality } from "../../shared/media-policy";
import { formatBytes } from './workspace-preferences';

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("文件读取失败"));
        return;
      }
      resolve(result.split(",", 2)[1] ?? "");
    });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("文件读取失败")));
    reader.readAsDataURL(file);
  });
}

export async function readAttachmentUploadError(response: Response): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: string } | null;
  if (response.status === 413) {
    return `单文件超过 ${formatBytes(mediaInputDefaultMaxDecodeBytes)} 上限`;
  }
  return data?.error?.trim() || `HTTP ${response.status}`;
}

export function hasDraggedFiles(event: DragEvent): boolean {
  const transfer = event.dataTransfer;
  if (!transfer) return false;
  return Array.from(transfer.types).some((type) => type.toLowerCase() === "files") || transfer.files.length > 0;
}

export async function prepareAttachmentFileForUpload(file: File, forceImageOptimization = false): Promise<PreparedAttachmentUpload> {
  if (!shouldOptimizeUploadImage(file, forceImageOptimization)) {
    return {
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      content: file,
      optimized: false
    };
  }

  try {
    const originalDataUrl = await readFileAsDataUrl(file);
    const image = await loadImageElement(originalDataUrl);
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    const { width, height } = getUploadImageTargetDimensions(sourceWidth, sourceHeight);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      return {
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        content: file,
        optimized: false
      };
    }

    context.drawImage(image, 0, 0, width, height);
    const outputMimeType = getUploadImageOutputMimeType(file.type);
    const quality = outputMimeType === "image/webp" ? uploadImageWebpQuality : uploadImageJpegQuality;
    const optimizedBlob = await canvasToBlob(canvas, outputMimeType, quality);
    if (optimizedBlob.size >= file.size * 0.98) {
      return {
        name: file.name,
        mimeType: file.type || outputMimeType,
        content: file,
        optimized: false
      };
    }

    return {
      name: replaceFileExtension(file.name, extensionForUploadMime(outputMimeType)),
      mimeType: outputMimeType,
      content: optimizedBlob,
      optimized: true
    };
  } catch {
    return {
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      content: file,
      optimized: false
    };
  }
}

export function shouldOptimizeUploadImage(file: File, force = false): boolean {
  const mimeType = file.type.toLowerCase();
  return (force || file.size > uploadImageCompressThresholdBytes)
    && mimeType.startsWith("image/")
    && mimeType !== "image/gif"
    && mimeType !== "image/svg+xml";
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("文件读取失败"));
        return;
      }
      resolve(result);
    });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("文件读取失败")));
    reader.readAsDataURL(file);
  });
}

export function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image), { once: true });
    image.addEventListener("error", () => reject(new Error("图片加载失败")), { once: true });
    image.src = dataUrl;
  });
}

export function getUploadImageTargetDimensions(width: number, height: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 1, height: 1 };
  const sideScale = Math.min(1, uploadImageMaxOutputSide / Math.max(width, height));
  const pixelScale = Math.min(1, Math.sqrt(uploadImageMaxOutputPixels / (width * height)));
  const scale = Math.min(sideScale, pixelScale);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

export function getUploadImageOutputMimeType(inputMimeType: string): "image/jpeg" | "image/webp" {
  const normalized = inputMimeType.toLowerCase();
  return normalized === "image/png" || normalized === "image/webp" ? "image/webp" : "image/jpeg";
}

export function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("图片导出失败"));
        return;
      }
      resolve(blob);
    }, mimeType, quality);
  });
}

export function extensionForUploadMime(mimeType: string): string {
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/jpeg") return "jpg";
  return "png";
}

export function replaceFileExtension(fileName: string, extension: string): string {
  const dotIndex = fileName.lastIndexOf(".");
  const base = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  return `${base}.${extension}`;
}
