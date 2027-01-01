export const browserImageMimeTypes = {
  avif: "image/avif", bmp: "image/bmp", gif: "image/gif", ico: "image/x-icon",
  jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", svg: "image/svg+xml", webp: "image/webp"
} as const;

export const svgImageMimeType = browserImageMimeTypes.svg;
export const svgImagePreviewMaxBytes = 4 * 1024 * 1024;

export function browserImageMimeType(path: string): string | undefined {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  if (extension && Object.hasOwn(browserImageMimeTypes, extension))
    return browserImageMimeTypes[extension as keyof typeof browserImageMimeTypes];
}
