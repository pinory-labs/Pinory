import type { ChatMessageBlock } from "./types";
import { browserImageMimeTypes } from "../../../resources/extension-runtime/browser-image-formats.ts";
import { chatMarkdownImages } from "./chat-markdown.ts";

export const imageMimeTypesByExtension: Readonly<Record<string, string>> = {
  ...browserImageMimeTypes,
  heic: "image/heic", heif: "image/heif", tif: "image/tiff", tiff: "image/tiff"
};
const imageMediaPath = new RegExp(`\\.(?:${Object.keys(imageMimeTypesByExtension).join("|")})(?:[?#].*)?$`, "i");

export function splitMarkdownMediaBlocks(text: string): ChatMessageBlock[] {
  if (!text.includes("![")) return [{ type: "text", text }];
  const standalone = new Map<number, ChatMessageBlock>();
  const inline: ChatMessageBlock[] = [];
  for (const {url, standaloneLine} of chatMarkdownImages(text)) {
    const block = isImageMediaPath(url) ? imageBlock(url) : isVideoMediaPath(url) ? videoBlock(url) : undefined;
    if (!block) continue;
    if (standaloneLine === undefined) inline.push(block);
    else standalone.set(standaloneLine, block);
  }
  if (!standalone.size && !inline.length) return [{ type: "text", text }];
  const blocks: ChatMessageBlock[] = [], seen = new Set<string>();
  const lines = text.split("\n");
  const appendText = (start: number, end: number) => {
    const value = lines.slice(start, end).join("\n").trim();
    if (value) blocks.push({ type: "text", text: value });
  };
  let start = 0;
  for (const [line, block] of standalone) {
    appendText(start, line);
    pushUniqueMediaBlock(blocks, seen, block);
    start = line + 1;
  }
  appendText(start, lines.length);
  for (const block of inline) pushUniqueMediaBlock(blocks, seen, block);
  return blocks;
}

export function mediaBlockDedupeKey(block: ChatMessageBlock): string {
  if (block.type !== "image" && block.type !== "video") return "";
  const sourceUrl = block.source?.type === "url" ? block.source.url ?? "" : "";
  if (sourceUrl) return `${block.type}:url:${sourceUrl}`;
  if (block.data) return `${block.type}:data:${block.mimeType ?? ""}:${block.data.length}:${block.data.slice(0, 32)}`;
  if (block.source?.type === "base64" && block.source.data) {
    return `${block.type}:base64:${block.source.media_type ?? ""}:${block.source.data.length}:${block.source.data.slice(0, 32)}`;
  }
  return "";
}

export function normalizeMarkdownMediaUrl(value: string): string {
  let normalized = value.trim();
  if (normalized.startsWith("<") && normalized.endsWith(">")) {
    normalized = normalized.slice(1, -1).trim();
  }
  const titled = /^(.*?)(?:\s+["'][^"']*["'])$/.exec(normalized);
  if (titled?.[1]) normalized = titled[1].trim();
  return normalized;
}

export function isVideoMediaPath(value: string): boolean {
  return /\.(?:mp4|m4v|mov|ogv|webm)(?:[?#].*)?$/i.test(value.trim());
}

export function isImageMediaPath(value: string): boolean {
  return imageMediaPath.test(value.trim());
}

function imageBlock(url: string): ChatMessageBlock {
  return { type: "image", source: { type: "url", url } };
}

function videoBlock(url: string): ChatMessageBlock {
  return { type: "video", source: { type: "url", url } };
}

function pushUniqueMediaBlock(blocks: ChatMessageBlock[], seen: Set<string>, block: ChatMessageBlock): void {
  const key = mediaBlockDedupeKey(block);
  if (!key) {
    blocks.push(block);
    return;
  }
  if (seen.has(key)) return;
  seen.add(key);
  blocks.push(block);
}
