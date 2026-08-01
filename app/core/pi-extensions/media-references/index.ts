import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type ImageBlock = { type: "image"; data: string; mimeType: string };
type MessageRecord = { role?: unknown; content?: unknown; [key: string]: unknown };

export default function piAgentUiMediaReferences(pi: ExtensionAPI): void {
  const transientImages = new Map<string, ImageBlock>();

  pi.on("tool_result", (event, ctx) => {
    if (!event.content.some(isImageBlock)) return;
    const preferredPaths = typeof event.input.path === "string" ? [event.input.path] : [];
    return {
      content: offloadImageBlocks(event.content, preferredPaths, ctx.cwd, transientImages) as typeof event.content
    };
  });

  pi.on("message_end", (event, ctx) => {
    if (!hasImageBlocks(event.message)) return;
    const message = event.message as unknown as MessageRecord;
    const preferredPaths = extractFileTagPaths(message.content);
    return {
      message: {
        ...event.message,
        content: offloadImageBlocks(message.content, preferredPaths, ctx.cwd, transientImages)
      } as typeof event.message
    };
  });

  pi.on("context", (event) => {
    if (transientImages.size === 0) return;
    let changed = false;
    const messages = event.messages.map((message) => {
      const record = message as unknown as MessageRecord;
      const paths = extractMediaReferencePaths(record.content);
      const images = paths.map((path) => transientImages.get(normalizeReferencePath(path))).filter(isImageBlock);
      if (images.length === 0) return message;
      changed = true;
      const content = Array.isArray(record.content)
        ? [...record.content, ...dedupeImages(images)]
        : [{ type: "text", text: typeof record.content === "string" ? record.content : "" }, ...dedupeImages(images)];
      return { ...message, content } as typeof message;
    });
    return changed ? { messages } : undefined;
  });

  pi.on("agent_settled", () => transientImages.clear());
  pi.on("session_shutdown", () => transientImages.clear());
}

export function offloadImageBlocks(
  content: unknown,
  preferredPaths: string[],
  cwd: string,
  transientImages: Map<string, ImageBlock>
): unknown {
  if (!Array.isArray(content)) return content;
  let imageIndex = 0;
  return content.map((block) => {
    if (!isImageBlock(block)) return block;
    const preferredPath = preferredPaths[imageIndex] ?? "";
    imageIndex += 1;
    const path = stableProjectMediaPath(preferredPath, cwd) || writeMediaCache(block, cwd);
    if (!path) return { type: "text", text: "[image omitted: no stable media reference]" };
    const normalizedPath = normalizeReferencePath(path);
    transientImages.set(normalizedPath, block);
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

function stableProjectMediaPath(input: string, cwd: string): string {
  if (!input.trim()) return "";
  const absolutePath = isAbsolute(input) ? resolve(input) : resolve(cwd, input);
  const relativePath = relative(resolve(cwd), absolutePath);
  if (!relativePath || relativePath.startsWith("..") || isAbsolute(relativePath) || !existsSync(absolutePath)) return "";
  return normalizeReferencePath(relativePath);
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

function extractFileTagPaths(content: unknown): string[] {
  return Array.from(contentText(content).matchAll(/<file\s+name="([^"]+)"/g), (match) => match[1] ?? "").filter(Boolean);
}

function extractMediaReferencePaths(content: unknown): string[] {
  const text = contentText(content);
  const paths = Array.from([
    ...text.matchAll(/!\[[^\]]*\]\(<([^>]+)>\)/g),
    ...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)
  ], (match) => match[1] ?? "").filter(Boolean);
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
    const key = `${image.mimeType}:${image.data.length}:${image.data.slice(0, 32)}`;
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
