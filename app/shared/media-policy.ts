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

export function estimateBase64DecodedBytes(base64: string): number {
  let effectiveLength = 0;
  for (let index = 0; index < base64.length; index += 1) {
    if (base64.charCodeAt(index) <= 0x20) continue;
    effectiveLength += 1;
  }
  if (effectiveLength === 0) return 0;

  let padding = 0;
  let end = base64.length - 1;
  while (end >= 0 && base64.charCodeAt(end) <= 0x20) end -= 1;
  if (end >= 0 && base64.charCodeAt(end) === 0x3d) {
    padding += 1;
    end -= 1;
    while (end >= 0 && base64.charCodeAt(end) <= 0x20) end -= 1;
    if (end >= 0 && base64.charCodeAt(end) === 0x3d) padding += 1;
  }

  return Math.max(0, Math.floor((effectiveLength * 3) / 4) - padding);
}

export function estimateDataUrlDecodedBytes(value: string): number {
  const match = value.match(/^data:[^,]*,(.*)$/s);
  if (!match) return utf8ByteLength(value);
  const payload = match[1] ?? "";
  if (/^data:[^,]*;base64,/i.test(value)) return estimateBase64DecodedBytes(payload);
  try {
    return utf8ByteLength(decodeURIComponent(payload));
  } catch {
    return utf8ByteLength(payload);
  }
}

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

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
