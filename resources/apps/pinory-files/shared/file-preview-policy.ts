// A small compressed file can still decode to hundreds of megabytes of pixels.
export const fileImagePreviewMaxBytes = 20 * 1024 * 1024;
export const fileImagePreviewMaxPixels = 16_000_000;
export const fileImagePreviewMaxSide = 8192;

export type FileImagePreviewMetadata = {
  width?: number;
  height?: number;
  imagePreviewBlocked?: boolean;
};
