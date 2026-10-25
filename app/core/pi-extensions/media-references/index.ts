import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { isSameOrInsideDirectory } from "../../path-utils.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type ImageBlock = { type: "image"; data: string; mimeType: string };
type MessageRecord = { role?: unknown; content?: unknown; [key: string]: unknown };
const retainedImageBytes = 32 * 1024 * 1024;
const retainedImageCount = 32;

export default function pinoryMediaReferences(pi: ExtensionAPI): void {
  const transientImages = new Map<string, ImageBlock>();

  pi.on("tool_result", (event, ctx) => {
    if (!event.content.some(isImageBlock)) return;
    return {
      content: offloadImageBlocks(event.content, ctx.cwd, transientImages) as typeof event.content
    };
  });

  pi.on("message_end", (event, ctx) => {
    if (!hasImageBlocks(event.message)) return;
    const message = event.message as unknown as MessageRecord;
    return {
      message: {
        ...event.message,
        content: offloadImageBlocks(message.content, ctx.cwd, transientImages)
      } as typeof event.message
    };
  });

  pi.on("context", (event, ctx) => {
    restoreContextImages(event.messages, transientImages, ctx.cwd);
    if (!transientImages.size) return;
    return { messages: hydrateTransientImages(event.messages, transientImages) as typeof event.messages };
  });

  pi.on("session_compact", () => transientImages.clear());
  pi.on("session_shutdown", () => transientImages.clear());
}

export function offloadImageBlocks(
  content: unknown,
  cwd: string,
  transientImages: Map<string, ImageBlock>
): unknown {
  if (!Array.isArray(content)) return content;
  return content.map((block) => {
    if (!isImageBlock(block)) return block;
    // Immutable content-addressed bytes survive source-file edits and session eviction.
    const path = writeMediaCache(block, cwd);
    if (!path) return { type: "text", text: "[image omitted: no stable media reference]" };
    const normalizedPath = normalizeReferencePath(path);
    transientImages.set(normalizedPath, block);
    trimImages(transientImages);
    return { type: "text", text: `![图片](<${normalizedPath}>)` };
  });
}

export function hydrateTransientImages(messages: unknown[], transientImages: Map<string, ImageBlock>): unknown[] {
  return messages.map((message) => {
    if (!isRecord(message)) return message;
    const images = extractMediaReferencePaths(message.content)
      .map((path) => transientImages.get(normalizeReferencePath(path)))
      .filter(isImageBlock);
    if (images.length === 0) return message;
    const content = Array.isArray(message.content)
      ? [...message.content, ...dedupeImages(images)]
      : [{ type: "text", text: typeof message.content === "string" ? message.content : "" }, ...dedupeImages(images)];
    return { ...message, content };
  });
}

function hasImageBlocks(message: unknown): boolean {
  return isRecord(message) && Array.isArray(message.content) && message.content.some(isImageBlock);
}

function trimImages(images: Map<string, ImageBlock>): void {
  let bytes = [...images.values()].reduce((sum, image) => sum + image.data.length, 0);
  while (images.size > retainedImageCount || bytes > retainedImageBytes) {
    const key = images.keys().next().value!; bytes -= images.get(key)!.data.length; images.delete(key);
  }
}

export function restoreContextImages(messages: unknown[], images: Map<string, ImageBlock>, cwd: string): void {
  const paths = [...new Set(messages.filter(isRecord).flatMap(message => extractMediaReferencePaths(message.content)).reverse())].slice(0, retainedImageCount);
  const retained = new Map<string, ImageBlock>();
  let bytes = 0;
  for (const path of paths) {
    let image = images.get(path);
    if (!image && /^\.pi\/media-cache\/[a-f0-9]{24}\.(png|jpg|webp|gif|bmp)$/.test(path)) {
      try {
        const file = realpathSync(join(cwd, path)), root = realpathSync(join(cwd, ".pi", "media-cache"));
        if (!isSameOrInsideDirectory(realpathSync(cwd), root) || !isSameOrInsideDirectory(root, file)) continue;
        if (Math.ceil(statSync(file).size / 3) * 4 + bytes > retainedImageBytes) continue;
        const data = readFileSync(file);
        if (!path.includes(createHash("sha256").update(data).digest("hex").slice(0, 24))) continue;
        const extension = extname(file).slice(1);
        image = { type: "image", mimeType: `image/${extension === "jpg" ? "jpeg" : extension}`, data: data.toString("base64") };
      } catch { /* A missing image remains an explicit readable file reference. */ }
    }
    if (image && bytes + image.data.length <= retainedImageBytes) { retained.set(path, image); bytes += image.data.length; }
  }
  images.clear();
  for (const [path, image] of [...retained].reverse()) images.set(path, image);
}

function writeMediaCache(image: ImageBlock, cwd: string): string {
  try {
    const bytes = decodeImageData(image.data);
    if (bytes.length === 0) return "";
    const extension = mediaExtension(image.mimeType);
    const name = `${createHash("sha256").update(bytes).digest("hex").slice(0, 24)}.${extension}`;
    const relativePath = `.pi/media-cache/${name}`;
    const outputPath = join(cwd, ".pi", "media-cache", name);
    if (!existsSync(outputPath)) {
      mkdirSync(join(cwd, ".pi", "media-cache"), { recursive: true });
      writeFileSync(outputPath, bytes);
    }
    return relativePath;
  } catch {
    return "";
  }
}

function decodeImageData(value: string): Buffer {
  const comma = value.startsWith("data:") ? value.indexOf(",") : -1;
  return Buffer.from(comma >= 0 ? value.slice(comma + 1) : value, "base64");
}

function mediaExtension(mimeType: string): string {
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("jpeg")) return "jpg";
  if (normalized.includes("webp")) return "webp";
  if (normalized.includes("gif")) return "gif";
  if (normalized.includes("bmp")) return "bmp";
  return extname(normalized).replace(/^\./, "") || "png";
}

function extractMediaReferencePaths(content: unknown): string[] {
  const text = contentText(content);
  const paths = Array.from(text.matchAll(/!\[[^\]]*\]\((?:<([^>]+)>|([^)\s<>]+))\)/g),
    match => match[1] ?? match[2] ?? "").filter(Boolean);
  return [...new Set(paths)];
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : "").join("\n");
}

function dedupeImages(images: ImageBlock[]): ImageBlock[] {
  const seen = new Set<string>();
  return images.filter((image) => {
    const key = `${image.mimeType}:${createHash("sha256").update(image.data).digest("hex")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeReferencePath(value: string): string {
  return value.replace(/\\/g, "/");
}

function isImageBlock(value: unknown): value is ImageBlock {
  return isRecord(value) && value.type === "image" && typeof value.data === "string" && typeof value.mimeType === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
