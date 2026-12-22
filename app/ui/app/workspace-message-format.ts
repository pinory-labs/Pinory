import { resolveMediaUrl, mediaProjectRelativePath } from "./media-url.ts";
import type { ExecutionMode } from "../../shared/execution-mode.ts";
import { cacheStatus } from "../../shared/cache-usage.ts";
import { thinkingLevels } from "./constants.ts";
import { normalizeRuntimeMessageRole, shouldParseMessageTextMedia } from "./message-flow.ts";
import { isImageMediaPath, isVideoMediaPath, mediaBlockDedupeKey, normalizeMarkdownMediaUrl, splitMarkdownMediaBlocks } from "./markdown-media.ts";
import { stripPromptMetadataBlocks } from "./prompt-metadata.ts";
import { splitExplicitThinkingBlocks } from "./thinking-blocks.ts";
import { isAbortMessage } from "../../shared/abort-message.ts";
import { parseMediaTaskSummary } from "../../shared/media-task-summary.ts";
import { compactSkillInvocationContent } from "../../shared/skill-invocation.ts";
import { InlineAttachmentBudget, inlineAttachmentMaxChars, isInlineTextAttachment } from "../../shared/media-policy.ts";
import { inlineFileReferences, promptFilePattern, promptFileReferencePaths, unescapeXmlAttribute } from "../../shared/prompt-file-references.ts";
import type { Attachment, CapabilityItem, ChatMessage, ChatMessageBlock, ChatMessageContent, ChatMessageContentBlock, ChatMessageUsage, ThinkingLevelId, ToolEntry } from "./types";
import type { NormalizeEventMessageOptions, RecentMediaReference, TextMessageBlock, ImageMessageBlock, VideoMessageBlock } from "./workspace-types.ts";
import { currentInterfaceLanguage } from "./interface-language.ts";
import { currentInterfaceText } from "./interface-messages.ts";

export function capabilityDisplayPrefix(kind: CapabilityItem["kind"]): string {
  if (kind === "skill") return "Skill";
  return kind === "plugin" ? currentInterfaceText()("plugin") : currentInterfaceText()("capabilityLabel");
}

export function normalizeEventMessage(value: unknown, fallbackId: string, options: NormalizeEventMessageOptions = {}): ChatMessage | null {
  if (!isRecord(value)) return null;
  const role = normalizeRuntimeMessageRole(value.role, value.customType, value.display);
  if (!role) return null;

  const mediaTask = parseMediaTaskSummary(value.details);

  const content = normalizeMessageContent(role === "user" ? compactSkillInvocationContent(value.content) : value.content);
  const blocks = contentToMessageBlocks(content);
  const toolName = readOptionalString(value.toolName);
  const displayBlocks = options.cacheDisplayBlocks === false
    ? []
    : projectMessageBlocks(blocks, { role, toolName });
  const usage = readMessageUsage(value.usage);
  const rawStopReason = readOptionalString(value.stopReason);
  const rawErrorMessage = readOptionalString(value.errorMessage);
  const aborted = isAbortMessage(rawStopReason, rawErrorMessage);
  const timestamp = normalizeEventTimestamp(value.timestamp);
  return {
    id: readMessageId(value, fallbackId),
    role,
    content,
    text: blocksToMessageText(blocks),
    blocks: blocks.length > 0 ? blocks : undefined,
    displayBlocks: displayBlocks.length > 0 ? displayBlocks : undefined,
    time: timestamp ? formatEventTime(timestamp.getTime()) : undefined,
    timestamp: timestamp?.toISOString(),
    provider: readOptionalString(value.provider),
    model: readOptionalString(value.model) ?? mediaTask?.model,
    api: readOptionalString(value.api),
    stopReason: aborted ? "aborted" : rawStopReason,
    errorMessage: aborted ? undefined : rawErrorMessage,
    toolName: toolName ?? (mediaTask?.kind === "image"
      ? "image_generate"
      : mediaTask?.kind === "video"
        ? "video_generate"
        : undefined),
    toolCallId: readOptionalString(value.toolCallId),
    clientTurnId: readOptionalString(value.clientTurnId),
    clientMessageId: readOptionalString(value.clientMessageId),
    isError: aborted ? false : typeof value.isError === "boolean" ? value.isError : undefined,
    usage,
    mediaTask
  };
}

export function normalizeEventTimestamp(value: unknown): Date | null {
  const timestamp = typeof value === "number"
    ? new Date(value)
    : typeof value === "string"
      ? new Date(value)
      : null;
  return timestamp && Number.isFinite(timestamp.getTime()) ? timestamp : null;
}

export function isAssistantAbortMessage(message: ChatMessage): boolean {
  return message.role === "assistant" && isAbortMessage(message.stopReason, message.errorMessage);
}

export function messageDisplayBlocks(message: ChatMessage): ChatMessageBlock[] {
  if (message.displayBlocks && message.displayBlocks.length > 0) {
    return message.role === "assistant" ? splitExplicitThinkingBlocks(message.displayBlocks) : message.displayBlocks;
  }
  if (message.blocks && message.blocks.length > 0) return projectMessageBlocks(message.blocks, message);
  const contentBlocks = contentToMessageBlocks(message.content);
  if (contentBlocks.length > 0) return projectMessageBlocks(contentBlocks, message);
  return message.text ? projectMessageBlocks([{ type: "text", text: message.text }], message) : [];
}

function projectMessageBlocks(blocks: readonly ChatMessageBlock[], message: Pick<ChatMessage, "role" | "toolName">): ChatMessageBlock[] {
  const parseTextMedia = shouldParseMessageTextMedia(message);
  const projectText = (block: ChatMessageBlock) => block.type === "text"
    ? displayTextAsBlocks(block.text, parseTextMedia, message.role === "assistant")
    : [block];
  const projected = blocks.flatMap(projectText);
  if (message.role !== "user") return dedupeDisplayMedia(projected);

  // A user file reference and a Markdown image use the same project-file boundary.
  const privatePath = (relative: string) => relative.split("/").some(part => part.toLowerCase() === ".pi");
  const visible = projected.filter(block => {
    if ((block.type !== "image" && block.type !== "video") || block.source?.type !== "url") return true;
    return !privatePath(mediaProjectRelativePath(block.source.url ?? ""));
  });
  const previews: ChatMessageBlock[] = [];
  for (const block of visible) {
    const paths = block.type === "attachment" ? [block.path ?? ""]
      : block.type === "text" ? inlineFileReferences(block.text) : [];
    for (const path of paths) {
      if (!isImageMediaPath(path)) continue;
      const relative = mediaProjectRelativePath(path);
      if (!relative || privatePath(relative)) continue;
      previews.push({ type: "image", source: { type: "url", url: path } });
    }
  }
  return dedupeDisplayMedia([...visible, ...previews]);
}

function dedupeDisplayMedia(blocks: ChatMessageBlock[]): ChatMessageBlock[] {
  const seenMediaKeys = new Set<string>();
  return blocks.filter((block) => {
    if (block.type === "text") return block.text.length > 0;
    const mediaKey = mediaBlockDedupeKey(block);
    if (!mediaKey) return true;
    if (seenMediaKeys.has(mediaKey)) return false;
    seenMediaKeys.add(mediaKey);
    return true;
  });
}

export function contentToMessageBlocks(content: unknown): ChatMessageBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];

  const blocks: ChatMessageBlock[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      if (item) blocks.push({ type: "text", text: item });
      continue;
    }
    if (!isRecord(item)) continue;
    if (item.type === "toolCall") {
      blocks.push({
        type: "toolCall",
        toolCallId: readToolCallId(item),
        toolName: readToolName(item),
        input: readToolInput(item)
      });
      continue;
    }
    if (item.type === "thinking") {
      const thinking = readBlockText(item, "thinking");
      if (thinking) blocks.push({ type: "thinking", thinking });
      continue;
    }
    if (item.type === "code") {
      const code = readBlockText(item, "code");
      if (code) blocks.push({ type: "code", code, language: readOptionalString(item.language) });
      continue;
    }
    if (item.type === "attachment") {
      const attachment = normalizeAttachmentContent(item);
      if (attachment) blocks.push(attachment);
      continue;
    }
    if (item.type === "image") {
      const image = normalizeImageContent(item);
      if (image) blocks.push(image);
      continue;
    }
    if (item.type === "video") {
      const video = normalizeVideoContent(item);
      if (video) blocks.push(video);
      continue;
    }
    const text = readBlockText(item, "text");
    if (text) blocks.push({ type: "text", text });
  }
  return blocks;
}

export function normalizeLiveAssistantBlocks(content: readonly Record<string, unknown>[]): ChatMessageBlock[] {
  return content.flatMap((item) => contentToMessageBlocks([item]).slice(0, 1));
}

export function normalizeMessageContent(content: unknown): ChatMessageContent | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const blocks = content
    .map((item) => normalizeMessageContentBlock(item))
    .filter((item): item is ChatMessageContentBlock => item !== null);
  return blocks.length > 0 ? blocks : undefined;
}

export function normalizeMessageContentBlock(value: unknown): ChatMessageContentBlock | null {
  if (typeof value === "string") return value ? { type: "text", text: value } : null;
  if (!isRecord(value)) return null;

  if (value.type === "text") {
    const text = readBlockText(value, "text");
    return text ? { type: "text", text } : null;
  }
  if (value.type === "thinking") {
    const thinking = readBlockText(value, "thinking");
    return thinking ? { type: "thinking", thinking } : null;
  }
  if (value.type === "code") {
    const code = readBlockText(value, "code");
    return code ? { type: "code", code, language: readOptionalString(value.language) } : null;
  }
  if (value.type === "attachment") {
    return normalizeAttachmentContent(value);
  }
  if (value.type === "toolCall") {
    return {
      type: "toolCall",
      toolCallId: readToolCallId(value),
      toolName: readToolName(value),
      input: readToolInput(value)
    };
  }
  if (value.type === "image") {
    return normalizeImageContent(value);
  }
  if (value.type === "video") {
    return normalizeVideoContent(value);
  }

  const text = readBlockText(value, "text");
  return text ? { type: "text", text } : null;
}

export function normalizeImageContent(value: Record<string, unknown>): ChatMessageContentBlock | null {
  if (isRecord(value.source)) {
    const sourceType = value.source.type === "url" ? "url" : value.source.type === "base64" ? "base64" : null;
    if (!sourceType) return null;
    return {
      type: "image",
      source: {
        type: sourceType,
        media_type: typeof value.source.media_type === "string" ? value.source.media_type : undefined,
        data: typeof value.source.data === "string" ? value.source.data : undefined,
        url: typeof value.source.url === "string" ? value.source.url : undefined
      }
    };
  }
  const data = typeof value.data === "string" ? value.data : undefined;
  const mimeType = typeof value.mimeType === "string" ? value.mimeType : undefined;
  return data || mimeType ? { type: "image", data, mimeType } : null;
}

export function normalizeVideoContent(value: Record<string, unknown>): ChatMessageContentBlock | null {
  if (isRecord(value.source)) {
    const sourceType = value.source.type === "url" ? "url" : value.source.type === "base64" ? "base64" : null;
    if (!sourceType) return null;
    return {
      type: "video",
      source: {
        type: sourceType,
        media_type: typeof value.source.media_type === "string" ? value.source.media_type : undefined,
        data: typeof value.source.data === "string" ? value.source.data : undefined,
        url: typeof value.source.url === "string" ? value.source.url : undefined
      }
    };
  }
  const data = typeof value.data === "string" ? value.data : undefined;
  const mimeType = typeof value.mimeType === "string" ? value.mimeType : undefined;
  return data || mimeType ? { type: "video", data, mimeType } : null;
}

export function normalizeAttachmentContent(value: Record<string, unknown>): ChatMessageContentBlock | null {
  const name = readOptionalString(value.name) || basenameForDisplay(readOptionalString(value.path) || "");
  if (!name) return null;
  return {
    type: "attachment",
    name,
    path: readOptionalString(value.path)
  };
}

export function blocksToMessageText(blocks: readonly ChatMessageBlock[]): string {
  const text = blocks
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "code") {
        const language = block.language?.trim();
        return language ? `\`\`\`${language}\n${block.code}\n\`\`\`` : `\`\`\`\n${block.code}\n\`\`\``;
      }
      if (block.type === "attachment") return currentInterfaceText()("attachmentNamed", { name: block.name });
      if (block.type === "video") return currentInterfaceText()("videoLabel");
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
  return displayPromptFileBlocks(text);
}

export function createDisplayBlocks(text: string): ChatMessageBlock[] | undefined {
  const blocks = projectMessageBlocks([{ type: "text", text }], { role: "user" });
  return blocks.length > 0 ? blocks : undefined;
}

export function clampImageViewerZoom(zoom: number): number {
  return Math.min(8, Math.max(0.02, zoom));
}

export function messageImageMimeType(block: ImageMessageBlock, path: string): string {
  if (block.source?.type === "base64") return block.source.media_type ?? block.mimeType ?? "image/png";
  if (block.mimeType) return block.mimeType;
  const extension = stripMediaUrlSuffix(path).match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  return extension ? imageMimeTypesByExtension[extension] ?? "" : "";
}

export const imageMimeTypesByExtension: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  tif: "image/tiff",
  tiff: "image/tiff",
  webp: "image/webp"
};

export function messageImageSrc(block: ImageMessageBlock, projectId?: string, projectPath?: string, mode?: ExecutionMode): string {
  if (block.source?.type === "url") {
    return resolveMediaUrl(block.source.url ?? "", projectId, projectPath, mode);
  }
  if (block.source?.type === "base64") {
    const mimeType = block.source.media_type ?? "image/png";
    return block.source.data ? `data:${mimeType};base64,${block.source.data}` : "";
  }
  const mimeType = block.mimeType ?? "image/png";
  return block.data ? `data:${mimeType};base64,${block.data}` : "";
}

export function messageVideoSrc(block: VideoMessageBlock, projectId?: string, projectPath?: string, mode?: ExecutionMode): string {
  if (block.source?.type === "url") {
    return resolveMediaUrl(block.source.url ?? "", projectId, projectPath, mode);
  }
  if (block.source?.type === "base64") {
    const mimeType = block.source.media_type ?? "video/mp4";
    return block.source.data ? `data:${mimeType};base64,${block.source.data}` : "";
  }
  const mimeType = block.mimeType ?? "video/mp4";
  return block.data ? `data:${mimeType};base64,${block.data}` : "";
}

export function mediaReferencePathForBlock(block: ChatMessageBlock, projectPath?: string): string {
  if (block.type !== "image" && block.type !== "video") return "";
  if (block.source?.type !== "url") return "";
  return mediaReferencePathFromUrl(block.source.url ?? "", projectPath);
}

export function mediaReferencePathFromUrl(url: string, projectPath?: string): string {
  const value = url.trim();
  if (!value || /^(?:data:|blob:)/i.test(value)) return "";
  const apiPath = readFileDownloadPath(value);
  if (apiPath) return normalizeLocalMediaReference(apiPath, projectPath);
  if (/^https?:\/\//i.test(value)) return isImageMediaPath(value) || isVideoMediaPath(value) ? value : "";
  return normalizeLocalMediaReference(value, projectPath);
}

export function readFileDownloadPath(value: string): string {
  if (!value.includes("/api/attachments")) return "";
  try {
    const baseUrl = typeof window === "undefined" ? "http://localhost" : window.location.origin;
    const parsed = new URL(value, baseUrl);
    if (parsed.pathname !== "/api/attachments" || parsed.searchParams.get("operation") !== "download") return "";
    return parsed.searchParams.get("path") ?? "";
  } catch {
    return "";
  }
}

export function normalizeLocalMediaReference(value: string, projectPath?: string): string {
  const relativePath = stripMediaUrlSuffix(mediaProjectRelativePath(value, projectPath));
  return isImageMediaPath(relativePath) || isVideoMediaPath(relativePath) ? relativePath : "";
}

export function stripMediaUrlSuffix(value: string): string {
  const suffixIndex = value.search(/[?#]/u);
  return suffixIndex === -1 ? value : value.slice(0, suffixIndex);
}

export function codeBlockId(message: ChatMessage, index: number): string {
  return `${message.id}-code-${index}`;
}

export function codeBlockLanguage(block: Extract<ChatMessageBlock, { type: "code" }>): string {
  return block.language?.trim() || "code";
}

export function readBlockText(record: Record<string, unknown>, primaryKey: string): string {
  const primary = record[primaryKey];
  if (typeof primary === "string") return primary;
  if (typeof record.text === "string") return record.text;
  if (typeof record.content === "string") return record.content;
  return "";
}

export function readToolCallId(record: Record<string, unknown>): string {
  if (typeof record.toolCallId === "string") return record.toolCallId;
  if (typeof record.id === "string") return record.id;
  return "";
}

export function readToolName(record: Record<string, unknown>): string {
  const name = typeof record.toolName === "string" ? record.toolName : typeof record.name === "string" ? record.name : "";
  const input = isRecord(record.input) ? record.input : record.arguments;
  return name === "pinory_call_tool" && isRecord(input) && typeof input.name === "string" && input.name.startsWith("mcp__")
    ? input.name : name;
}

export function readToolInput(record: Record<string, unknown>): Record<string, unknown> {
  if (isRecord(record.input)) return record.input;
  if (isRecord(record.arguments)) return record.arguments;
  return {};
}

export function readMessageUsage(value: unknown): ChatMessageUsage | undefined {
  if (!isRecord(value)) return undefined;
  const input = readNumber(value.input);
  const output = readNumber(value.output);
  const cacheRead = readNumber(value.cacheRead);
  const cacheWrite = readNumber(value.cacheWrite);
  const costTotal = isRecord(value.cost) ? readNumber(value.cost.total) : 0;
  if (input + output + cacheRead + cacheWrite + costTotal <= 0) return undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    cacheStatus: cacheStatus(value),
    ...(costTotal > 0 ? { cost: { total: costTotal } } : {})
  };
}

export function readMessageId(record: Record<string, unknown>, fallbackId: string): string {
  if (typeof record.id === "string") return record.id;
  if (typeof record.entryId === "string") return record.entryId;
  return fallbackId;
}

export function formatEventTime(timestamp: number, locale = currentInterfaceLanguage()): string {
  return formatDisplayTime(new Date(timestamp), locale);
}

export function sessionDescription(session: { time: string; branch: string }, includeBranch = true) {
  const time = session.time.includes("T") ? Date.parse(session.time) : NaN;
  const label = Number.isFinite(time) ? formatEventTime(time) : session.time;
  if (!includeBranch || !session.branch) return label;
  const branch = session.branch === "main" ? currentInterfaceText()("sessionMainBranch")
    : session.branch === "child" ? currentInterfaceText()("sessionChildBranch") : session.branch;
  return [label, branch].filter(Boolean).join(" · ");
}

let timeFormats: { locale: string; today: Intl.DateTimeFormat; history: Intl.DateTimeFormat } | undefined;
export function formatDisplayTime(date: Date, locale = currentInterfaceLanguage()): string {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (timeFormats?.locale !== locale) {
    const time = { hour: "2-digit", minute: "2-digit" } as const;
    timeFormats = { locale, today: new Intl.DateTimeFormat(locale, time),
      history: new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", ...time }) };
  }
  return (isToday ? timeFormats.today : timeFormats.history).format(date);
}

export function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function readNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function isThinkingLevelId(value: unknown): value is ThinkingLevelId {
  return typeof value === "string" && thinkingLevels.some((level) => level.id === value);
}

export function normalizeToolEntries(value: ToolEntry[] | { tools?: ToolEntry[] } | undefined): ToolEntry[] {
  if (Array.isArray(value)) return value;
  return value?.tools ?? [];
}

export function isTextMessageBlock(block: ChatMessageBlock): block is TextMessageBlock {
  return block.type === "text";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function promptImageReferencePaths(text: string): string[] {
  return promptFileReferencePaths(text).filter(isImageMediaPath);
}

export function displayPromptFileBlocks(text: string): string {
  const visibleText = stripPromptMetadataBlocks(text);
  if (!visibleText.includes("<file")) return visibleText;
  return visibleText
    .replace(promptFilePattern, (_match, encodedName: string) => {
      const fileName = basenameForDisplay(unescapeXmlAttribute(encodedName));
      return currentInterfaceText()("attachmentNamed", { name: fileName || currentInterfaceText()("attachmentFile") });
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function displayTextAsBlocks(text: string, parseTextMedia = true, parseThinking = false): ChatMessageBlock[] {
  const visibleText = stripPromptMetadataBlocks(text);
  if (!visibleText) return [];
  if (!visibleText.includes("<file")) return splitMarkdownCodeBlocks(visibleText, parseTextMedia, parseThinking);
  const blocks: ChatMessageBlock[] = [];
  let lastIndex = 0;
  for (const match of visibleText.matchAll(promptFilePattern)) {
    blocks.push(...splitMarkdownCodeBlocks(visibleText.slice(lastIndex, match.index), parseTextMedia, parseThinking));
    const path = unescapeXmlAttribute(match[1] ?? "");
    blocks.push({ type: "attachment", name: basenameForDisplay(path) || currentInterfaceText()("attachmentFile"), path });
    lastIndex = match.index + match[0].length;
  }
  blocks.push(...splitMarkdownCodeBlocks(visibleText.slice(lastIndex), parseTextMedia, parseThinking));
  return blocks.length > 0 ? blocks : [{ type: "text", text: visibleText }];
}

export function splitMarkdownCodeBlocks(text: string, parseTextMedia = true, parseThinking = false): ChatMessageBlock[] {
  if (!text) return [];

  const blocks: ChatMessageBlock[] = [];
  const lines = text.split(/\r?\n/);
  const textLines: string[] = [];
  let codeFence: { marker: string; size: number; language: string } | null = null;
  let codeLines: string[] = [];

  const flushText = () => {
      const value = textLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      if (value) {
        const textBlocks = parseTextMedia ? splitMarkdownMediaBlocks(value) : [{ type: "text" as const, text: value }];
        blocks.push(...(parseThinking ? splitExplicitThinkingBlocks(textBlocks) : textBlocks));
      }
      textLines.length = 0;
    };

  const flushCode = () => {
    const code = codeLines.join("\n").replace(/\s+$/u, "");
    blocks.push({ type: "code", code, language: codeFence?.language || undefined });
    codeLines = [];
  };

  for (const line of lines) {
    if (!codeFence) {
      const openMatch = line.match(/^ {0,3}((`{3,})|(~{3,}))\s*(.*)$/);
      if (openMatch) {
        flushText();
        const fence = openMatch[1];
        const info = openMatch[4]?.trim() ?? "";
        codeFence = {
          marker: fence[0] ?? "`",
          size: fence.length,
          language: info.split(/\s+/)[0] ?? ""
        };
        codeLines = [];
        continue;
      }
      textLines.push(line);
      continue;
    }

    const closeMatch = line.match(/^ {0,3}((`{3,})|(~{3,}))\s*$/);
    if (closeMatch && closeMatch[1][0] === codeFence.marker && closeMatch[1].length >= codeFence.size) {
      flushCode();
      codeFence = null;
      continue;
    }
    codeLines.push(line);
  }

  if (codeFence) flushCode();
  flushText();
  return blocks;
}

export function extractRecentMediaReferencesFromText(text: string): RecentMediaReference[] {
  if (!text) return [];
  const refs: RecentMediaReference[] = [];
  const mediaPathPattern = /(?:^|[\s"'`(（:：])((?:Attachments\/|\.\/Attachments\/|\/?api\/file-download\?)[^\r\n<>"'`]*?\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|mp4|m4v|mov|ogv|webm)(?:[?#][^\s<>"'`]*)?)/gi;
  for (const match of stripPromptMetadataBlocks(text).replace(/\\/g, "/").matchAll(mediaPathPattern)) {
    const rawPath = normalizeMarkdownMediaUrl(match[1] ?? "");
    if (!rawPath) continue;
    const apiPath = readFileDownloadPath(rawPath);
    const path = apiPath || rawPath;
    if (isImageMediaPath(path)) {
      refs.push({ kind: "image", path, name: basenameForDisplay(path) });
    } else if (isVideoMediaPath(path)) {
      refs.push({ kind: "video", path, name: basenameForDisplay(path) });
    }
  }
  return refs;
}

export function basenameForDisplay(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const name = normalized.split("/").filter(Boolean).pop() ?? filePath;
  return name.replace(/^\d{10,}-(.+)$/u, "$1");
}


export function normalizeModelInput(value: string[] | undefined): string[] {
  const normalized = (value ?? ["text"]).filter((item) => item === "text" || item === "image");
  return normalized.length > 0 ? Array.from(new Set(normalized)) : ["text"];
}

function formatAttachmentForPrompt(attachment: Attachment, budget: InlineAttachmentBudget): string {
  if (attachment.mimeType.toLowerCase().startsWith("image/")) {
    return `<file name="${escapeXmlAttribute(attachment.path)}">[参考图路径。图生图/图生视频时放入 inputImagePaths。]</file>`;
  }
  const path = escapeXmlAttribute(attachment.path);
  const text = attachment.textContent !== undefined && !attachment.textTruncated
    ? budget.take(attachment.textContent, path.length + 23) : undefined;
  return `<file name="${path}">${text === undefined
    ? "[附件已上传到此路径，内容未内联。需要查看时请读取这个文件。]" : `\n${text}\n`}</file>`;
}

export function formatAttachmentsForPrompt(attachments: readonly Attachment[]): string {
  const budget = new InlineAttachmentBudget();
  return attachments.map(attachment => formatAttachmentForPrompt(attachment, budget)).join("\n");
}

export async function readInlineAttachmentTextSnippet(file: File, name: string, mimeType: string): Promise<{ text: string; truncated: boolean } | null> {
  if (!isInlineTextAttachment(name, mimeType)) return null;
  const maxBytes = inlineAttachmentMaxChars * 4;
  const text = await file.slice(0, maxBytes).text();
  const normalized = text.replace(/\r\n/g, "\n");
  return {
    text: normalized.slice(0, inlineAttachmentMaxChars),
    truncated: file.size > maxBytes || normalized.length > inlineAttachmentMaxChars
  };
}

export function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
