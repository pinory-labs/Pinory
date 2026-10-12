export { estimateBase64DecodedBytes, estimateDataUrlDecodedBytes } from "../../resources/extension-runtime/media.ts";

export const mediaInputDefaultMaxBytes = 10 * 1024 * 1024;
export const mediaInputDefaultMaxDecodeBytes = 64 * 1024 * 1024;
export const mediaInputDefaultMaxOutputSide = 2560;
export const mediaInputDefaultMaxOutputPixels = 5_000_000;
export const mediaInputProcessorMaxPixels = 25_000_000;
export const mediaInputQualitySteps = [86, 78, 70, 62, 52, 42] as const;
export const mediaInputSideSteps = [2560, 2048, 1800, 1600, 1400, 1200, 1024, 800] as const;
export const mediaInputPngCompressionSteps = [6, 9] as const;

export const uploadImageCompressThresholdBytes = 1.5 * 1024 * 1024;
export const uploadImageMaxOutputSide = mediaInputDefaultMaxOutputSide;
export const uploadImageMaxOutputPixels = mediaInputDefaultMaxOutputPixels;
export const uploadImageJpegQuality = 0.86;
export const uploadImageWebpQuality = 0.9;

export const inlineAttachmentMaxChars = 120_000;

export function resolveMediaDecodeByteLimit(maxBytes: number): number {
  return Math.min(mediaInputDefaultMaxDecodeBytes, Math.max(maxBytes, maxBytes * 4));
}

export function normalizePositiveInteger(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

export function resolveImageSideSteps(maxSide: number): number[] {
  const side = Math.max(1, Math.floor(maxSide));
  const steps: number[] = mediaInputSideSteps.filter((step) => step <= side);
  if (!steps.includes(side)) steps.unshift(side);
  return steps;
}
