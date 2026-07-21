import type { ChatMessageBlock } from "./types";

const mediaExtensions = "png|jpg|jpeg|gif|webp|bmp|tiff|tif|heic|heif|mp4|m4v|mov|ogv|webm";
const markdownMediaPattern = new RegExp(
  `!\\[([^\\]\\n]*)\\]\\((<[^>\\n]+>|[^)\\n]+)\\)`
    + `|\\[([^\\]\\n]+)\\]\\((<[^>\\n]+>|[^)\\n]+)\\)`
    + `|\`([^\`\\n]+\\.(?:${mediaExtensions})(?:[?#][^\`\\s]*)?)\``,
  "gi"
);

export function splitMarkdownMediaBlocks(text: string): ChatMessageBlock[] {
  const blocks: ChatMessageBlock[] = [];
  const inlinePreviews: ChatMessageBlock[] = [];
  const seenInlinePreviewKeys = new Set<string>();
  const seenOutputMediaKeys = new Set<string>();
  const pattern = new RegExp(markdownMediaPattern.source, markdownMediaPattern.flags);
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const mediaBlock = markdownMediaBlockFromMatch(match);
    if (!mediaBlock) continue;
    if (!isStandaloneMarkdownMediaMatch(text, match.index, pattern.lastIndex)) {
      pushUniqueMediaBlock(inlinePreviews, seenInlinePreviewKeys, mediaBlock);
      continue;
    }
    const before = text.slice(lastIndex, match.index).trim();
    if (before) blocks.push({ type: "text", text: before });
    pushUniqueMediaBlock(blocks, seenOutputMediaKeys, mediaBlock);
    lastIndex = pattern.lastIndex;
  }

  const after = text.slice(lastIndex).trim();
  if (after) blocks.push({ type: "text", text: after });
  for (const preview of inlinePreviews) {
    pushUniqueMediaBlock(blocks, seenOutputMediaKeys, preview);
  }
  return blocks.length > 0 ? blocks : [{ type: "text", text }];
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
  return /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif)(?:[?#].*)?$/i.test(value.trim());
}

function markdownMediaBlockFromMatch(match: RegExpExecArray): ChatMessageBlock | null {
  const imageUrl = normalizeMarkdownMediaUrl(match[2] ?? "");
  const linkUrl = normalizeMarkdownMediaUrl(match[4] ?? "");
  const inlineMediaPath = normalizeMarkdownMediaUrl(match[5] ?? "");
  if (isImageMediaPath(imageUrl)) return imageBlock(imageUrl);
  if (isImageMediaPath(linkUrl)) return imageBlock(linkUrl);
  if (isVideoMediaPath(linkUrl)) return videoBlock(linkUrl);
  if (!isExplicitInlineMediaPath(inlineMediaPath)) return null;
  if (isImageMediaPath(inlineMediaPath)) return imageBlock(inlineMediaPath);
  if (isVideoMediaPath(inlineMediaPath)) return videoBlock(inlineMediaPath);
  return null;
}

function imageBlock(url: string): ChatMessageBlock {
  return { type: "image", source: { type: "url", url } };
}

function videoBlock(url: string): ChatMessageBlock {
  return { type: "video", source: { type: "url", url } };
}

function isExplicitInlineMediaPath(value: string): boolean {
  if (!isImageMediaPath(value) && !isVideoMediaPath(value)) return false;
  if (/^(?:https?:\/\/|\/?api\/file-download\?|[a-z]:[\\/]|\\\\|\/\/|\.{1,2}[\\/])/i.test(value)) return true;
  return /[\\/]/.test(value);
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

function isStandaloneMarkdownMediaMatch(text: string, start: number, end: number): boolean {
  const line = markdownLineAt(text, start);
  if (line.text.trim().startsWith("|")) return false;
  return text.slice(line.start, start).trim() === "" && text.slice(end, line.end).trim() === "";
}

function markdownLineAt(text: string, index: number): { start: number; end: number; text: string } {
  const start = text.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  const nextNewline = text.indexOf("\n", index);
  const end = nextNewline === -1 ? text.length : nextNewline;
  return { start, end, text: text.slice(start, end) };
}
