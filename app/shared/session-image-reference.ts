export const projectImageMimeTypes: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp"
};

export type ImageResize = { maxWidth?: number; maxHeight?: number; maxBytes?: number; jpegQuality?: number };
export type ProjectImageSource = { path: string; recipe?: { originalDigest: string; resize: ImageResize } };
export type SessionImageReference = { digest: string; mimeType: string; encodedBytes: number; source?: ProjectImageSource };
export type SessionImageBlock = { type: "text"; text: string; pinoryImage: SessionImageReference };

export function projectImageMimeType(path: string): string | undefined {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  return extension && Object.hasOwn(projectImageMimeTypes, extension) ? projectImageMimeTypes[extension] : undefined;
}

export function isProjectImagePath(path: string): boolean {
  return !!projectImageMimeType(path) && isPublicProjectImagePath(path);
}

export function isPublicProjectImagePath(path: string): boolean {
  return !/[:\\<>\u0000-\u001f]/.test(path)
    && path.split("/").every(part => part && part !== "." && part !== ".." && part.toLowerCase() !== ".pi");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function readSessionImageReference(block: unknown): SessionImageReference | undefined {
  if (!isRecord(block) || block.type !== "text" || !isRecord(block.pinoryImage)) return;
  const { digest, mimeType, encodedBytes, source } = block.pinoryImage;
  if (!isDigest(digest) || typeof mimeType !== "string" || !/^image\/[a-z0-9.+-]+$/.test(mimeType)
    || typeof encodedBytes !== "number" || !Number.isSafeInteger(encodedBytes) || encodedBytes < 0) return;
  const image = { digest, mimeType, encodedBytes };
  if (!isRecord(source) || typeof source.path !== "string" || !isProjectImagePath(source.path)) return image;
  const recipe = source.recipe;
  if (isRecord(recipe) && isDigest(recipe.originalDigest) && isRecord(recipe.resize)) {
    const resize = readImageResize(recipe.resize);
    if (resize) return { ...image, source: { path: source.path, recipe: { originalDigest: recipe.originalDigest, resize } } };
  }
  return { ...image, source: { path: source.path } };
}

function readImageResize(value: Record<string, unknown>): ImageResize | undefined {
  const resize: ImageResize = {};
  for (const [key, max] of [["maxWidth", 8192], ["maxHeight", 8192], ["maxBytes", 32 * 1024 * 1024], ["jpegQuality", 100]] as const) {
    const option = value[key];
    if (option === undefined) continue;
    if (typeof option !== "number" || !Number.isSafeInteger(option) || option < 1 || option > max) return;
    resize[key] = option;
  }
  return resize;
}

export function sessionImagePreview(block: unknown): { type: "image"; source: { type: "url"; url: string } } | undefined {
  const path = readSessionImageReference(block)?.source?.path;
  return path ? { type: "image", source: { type: "url", url: path } } : undefined;
}
