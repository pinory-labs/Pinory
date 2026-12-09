export { estimateBase64DecodedBytes, estimateDataUrlDecodedBytes } from "../../resources/extension-runtime/media.ts";

export const mediaInputDefaultMaxBytes = 10 * 1024 * 1024;
export const mediaInputDefaultMaxDecodeBytes = 64 * 1024 * 1024;
export const mediaInputDefaultMaxOutputSide = 2560;
export const mediaInputDefaultMaxOutputPixels = 5_000_000;
export const mediaInputProcessorMaxPixels = 25_000_000;
export const mediaInputQualitySteps = [86, 78, 70, 62, 52, 42] as const;
export const mediaInputSideSteps = [2560, 2048, 1800, 1600, 1400, 1200, 1024, 800] as const;
export const mediaInputPngCompressionSteps = [6, 9] as const;

export const sessionImageBudget = 32 * 1024 * 1024;
export const projectImageReadLimit = 32 * 1024 * 1024;
export const chatImagePreviewVersion = "1";

export const inlineAttachmentMaxChars = 24_000;
const inlineAttachmentExtensions = new Set(
  "bat c cmd cpp cs css csv go h hpp html ini java js json jsonl jsx log md php ps1 py rb rs sh sql toml ts tsx tsv txt xml yaml yml".split(" "),
);
const inlineAttachmentMimeTypes = new Set(
  "application/json application/javascript application/typescript application/xml application/x-yaml application/yaml".split(" "),
);

export function isInlineTextAttachment(name: string, mimeType = ""): boolean {
  const mime = mimeType.toLowerCase();
  const dot = name.lastIndexOf(".");
  return mime.startsWith("text/") || inlineAttachmentMimeTypes.has(mime) ||
    dot !== -1 && inlineAttachmentExtensions.has(name.slice(dot + 1).toLowerCase());
}

/** Whole small files only; reserve a single shared budget per message. */
export class InlineAttachmentBudget {
  private remaining = inlineAttachmentMaxChars;

  take(text: string, overhead: number): string | undefined {
    const normalized = text.replace(/\r\n/g, "\n");
    const cost = normalized.length + overhead;
    if (cost > this.remaining || normalized.includes("\0")) return;
    this.remaining -= cost;
    return normalized;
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
