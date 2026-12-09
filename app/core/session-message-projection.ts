import { isAbortMessage } from "../shared/abort-message.ts";
import { cacheStatus } from "../shared/cache-usage.ts";
import { parseMediaTaskSummary } from "../shared/media-task-summary.ts";
import { sessionImagePreview } from "../shared/session-image-reference.ts";
import { mediaTaskCustomType } from "./media-task-registry.ts";
import type { JsonValue, UiMessage, UiMessageBlock, UiMessageContent, UiMessageContentBlock, UiMessageImageContent } from "./types.ts";

const uiProjectionTextLimit = 64 * 1024;

const uiProjectionToolInputStringLimit = 8 * 1024;

export type SessionCompactionMarker = {
  parentId?: string;
  message: UiMessage;
};

export function normalizeRpcMessages(value: JsonValue | undefined): UiMessage[] {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("messages" in value)) return [];
  const rawMessages = value.messages;
  if (!Array.isArray(rawMessages)) return [];
  const messages: UiMessage[] = [];
  rawMessages.forEach((message, index) => {
    const normalized = normalizeMessage(message, `rpc-${index}`);
    if (normalized && shouldKeepUiMessage(normalized)) messages.push(normalized);
  });
  return messages;
}

export function extractMessage(value: unknown): UiMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const fallbackId = readId(record) ?? createTemporaryId();
  if ("message" in record) return normalizeMessage(record.message, fallbackId);
  return normalizeMessage(value, fallbackId);
}

export function extractCompactionMarker(value: unknown): SessionCompactionMarker | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.type !== "compaction") return null;
  const id = readId(record) ?? createTemporaryId();
  const tokensBefore = readNumber(record.tokensBefore);
  const timestamp = readTimestamp(record.timestamp);
  const action = record.fromHook === true ? "自动总结" : "总结";
  const tokenText = tokensBefore === undefined ? "" : `，总结前约 ${formatTokenCount(tokensBefore)} tokens`;
  const text = `已在这里${action}上下文${tokenText}。`;
  return {
    parentId: typeof record.parentId === "string" ? record.parentId : undefined,
    message: {
      id: `compaction-${id}`,
      role: "system",
      text,
      blocks: [{ type: "text", text }],
      time: timestamp ? formatTime(timestamp) : undefined
    }
  };
}

function normalizeMessage(value: unknown, fallbackId: string): UiMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const role = normalizeRole(record);
  if (!role) return null;
  const mediaTask = parseMediaTaskSummary(record.details);
  const displayContent = Array.isArray(record.content) ? record.content.map(block => sessionImagePreview(block) ?? block) : record.content;
  const blocks = projectUiMessageBlocks(contentToBlocks(displayContent), role);
  const content = projectUiMessageContent(normalizeMessageContent(displayContent), role);
  const rawStopReason = typeof record.stopReason === "string" ? record.stopReason : undefined;
  const rawErrorMessage = typeof record.errorMessage === "string" ? record.errorMessage : undefined;
  const aborted = isAbortMessage(rawStopReason, rawErrorMessage);
  const timestamp = readTimestamp(record.timestamp);
  return {
    id: readId(record) ?? fallbackId,
    entryId: typeof record.entryId === "string" ? record.entryId : fallbackId,
    role,
    content,
    text: blocksToText(blocks),
    blocks: blocks.length > 0 ? blocks : undefined,
    time: timestamp ? formatTime(timestamp) : undefined,
    timestamp: timestamp?.toISOString(),
    provider: typeof record.provider === "string" ? record.provider : undefined,
    model: typeof record.model === "string"
      ? record.model
      : mediaTask?.model
        ? mediaTask.model
        : undefined,
    api: typeof record.api === "string" ? record.api : undefined,
    stopReason: aborted ? "aborted" : rawStopReason,
    errorMessage: aborted ? undefined : rawErrorMessage,
    toolName: typeof record.toolName === "string"
      ? record.toolName
      : mediaTask?.kind === "image"
        ? "image_generate"
        : mediaTask?.kind === "video"
          ? "video_generate"
          : undefined,
    toolCallId: typeof record.toolCallId === "string" ? record.toolCallId : undefined,
    clientTurnId: typeof record.clientTurnId === "string" ? record.clientTurnId : undefined,
    clientMessageId: typeof record.clientMessageId === "string" ? record.clientMessageId : undefined,
    isError: aborted ? false : typeof record.isError === "boolean" ? record.isError : undefined,
    usage: readUsage(record.usage),
    mediaTask
  };
}

function normalizeRole(record: Record<string, unknown>): UiMessage["role"] | null {
  const role = record.role;
  if (role === "user" || role === "assistant") return role;
  if (role === "toolResult") return "tool";
  if (role === "custom" && record.customType === mediaTaskCustomType && record.display !== false) return "assistant";
  return null;
}

export function shouldKeepUiMessage(message: UiMessage): boolean {
  if (message.role !== "assistant") return true;
  if (!isAbortMessage(message.stopReason, message.errorMessage) && (message.stopReason === "error" || message.errorMessage)) return true;
  if ((message.blocks ?? []).some((block) => block.type === "thinking" || block.type === "toolCall" || block.type === "image")) return true;
  return message.text.trim().length > 0;
}

function projectUiMessageBlocks(blocks: UiMessageBlock[], role: UiMessage["role"]): UiMessageBlock[] {
  if (role !== "tool") return blocks;
  return blocks.map((block) => block.type === "text" ? { ...block, text: limitUiProjectionText(block.text) } : block);
}

function projectUiMessageContent(content: UiMessageContent | undefined, role: UiMessage["role"]): UiMessageContent | undefined {
  if (role !== "tool" || content === undefined) return content;
  if (typeof content === "string") return limitUiProjectionText(content);
  return content.map((block) => block.type === "text" ? { ...block, text: limitUiProjectionText(block.text) } : block);
}

function limitUiProjectionText(value: string): string {
  if (value.length <= uiProjectionTextLimit) return value;
  return `${value.slice(0, uiProjectionTextLimit)}\n\n... UI 展示已截断，原始会话记录保留完整文本（共 ${value.length.toLocaleString()} 字符）。`;
}

function contentToBlocks(content: unknown): UiMessageBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks: UiMessageBlock[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      if (part) blocks.push({ type: "text", text: part });
      continue;
    }
    if (typeof part !== "object" || part === null) continue;
    const record = part as Record<string, unknown>;
    if (record.type === "toolCall") {
      blocks.push({
        type: "toolCall",
        toolCallId: readToolCallId(record),
        toolName: readToolName(record),
        input: readToolInput(record)
      });
      continue;
    }
    if (record.type === "thinking") {
      const thinkingText = readBlockText(record, "thinking");
      if (thinkingText) blocks.push({ type: "thinking", thinking: thinkingText });
      continue;
    }
    if (record.type === "image") {
      const image = normalizeImageContent(record);
      if (image) blocks.push(image);
      continue;
    }
    const text = readBlockText(record, "text");
    const phase = readTextPhase(record.textSignature ?? record.phase);
    if (text) blocks.push({ type: "text", text, ...(phase ? { phase } : {}) });
  }
  return blocks;
}

function normalizeMessageContent(content: unknown): UiMessageContent | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const blocks = content
    .map((item) => normalizeMessageContentBlock(item))
    .filter((item): item is UiMessageContentBlock => item !== null);
  return blocks.length > 0 ? blocks : undefined;
}

function normalizeMessageContentBlock(value: unknown): UiMessageContentBlock | null {
  if (typeof value === "string") return value ? { type: "text", text: value } : null;
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;

  if (record.type === "text") {
    const text = readBlockText(record, "text");
    const phase = readTextPhase(record.textSignature ?? record.phase);
    return text ? { type: "text", text, ...(phase ? { phase } : {}) } : null;
  }
  if (record.type === "thinking") {
    const thinking = readBlockText(record, "thinking");
    return thinking ? { type: "thinking", thinking } : null;
  }
  if (record.type === "toolCall") {
    return {
      type: "toolCall",
      toolCallId: readToolCallId(record),
      toolName: readToolName(record),
      input: readToolInput(record)
    };
  }
  if (record.type === "image") return normalizeImageContent(record);

  const text = readBlockText(record, "text");
  return text ? { type: "text", text } : null;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeImageContent(record: Record<string, unknown>): UiMessageImageContent | null {
  if (isJsonRecord(record.source)) {
    const type = record.source.type === "url" ? "url" : record.source.type === "base64" ? "base64" : null;
    if (!type) return null;
    return {
      type: "image",
      source: {
        type,
        media_type: typeof record.source.media_type === "string" ? record.source.media_type : undefined,
        data: typeof record.source.data === "string" ? record.source.data : undefined,
        url: typeof record.source.url === "string" ? record.source.url : undefined
      }
    };
  }

  const data = typeof record.data === "string" ? record.data : undefined;
  const mimeType = typeof record.mimeType === "string" ? record.mimeType : undefined;
  return data || mimeType ? { type: "image", data, mimeType } : null;
}

function blocksToText(blocks: UiMessageBlock[]): string {
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .filter(Boolean)
    .join("\n");
}

function readBlockText(record: Record<string, unknown>, primaryKey: string): string {
  const primary = record[primaryKey];
  if (typeof primary === "string") return primary;
  if (typeof record.text === "string") return record.text;
  if (typeof record.content === "string") return record.content;
  return "";
}

function readTextPhase(value: unknown): "commentary" | "final_answer" | undefined {
  if (value === "commentary" || value === "final_answer") return value;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const phase = (value as Record<string, unknown>).phase;
    return phase === "commentary" || phase === "final_answer" ? phase : undefined;
  }
  if (typeof value !== "string") return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const phase = (parsed as Record<string, unknown>).phase;
      return phase === "commentary" || phase === "final_answer" ? phase : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function readToolCallId(record: Record<string, unknown>): string {
  if (typeof record.toolCallId === "string") return record.toolCallId;
  if (typeof record.id === "string") return record.id;
  return "";
}

function readToolName(record: Record<string, unknown>): string {
  if (typeof record.toolName === "string") return record.toolName;
  if (typeof record.name === "string") return record.name;
  return "";
}

function readToolInput(record: Record<string, unknown>): Record<string, JsonValue> {
  const input = readJsonRecord(record.input);
  if (input) return limitToolInputRecordForUi(input);
  return limitToolInputRecordForUi(readJsonRecord(record.arguments) ?? {});
}

function limitToolInputRecordForUi(record: Record<string, JsonValue>): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(record)) {
    result[key] = limitToolInputValueForUi(value);
  }
  return result;
}

function limitToolInputValueForUi(value: JsonValue): JsonValue {
  if (typeof value === "string") return limitToolInputStringForUi(value);
  if (Array.isArray(value)) return value.map((item) => limitToolInputValueForUi(item));
  if (isJsonRecord(value)) return limitToolInputRecordForUi(value);
  return value;
}

function limitToolInputStringForUi(value: string): string {
  if (value.length <= uiProjectionToolInputStringLimit) return value;
  return `${value.slice(0, uiProjectionToolInputStringLimit)}... [UI 展示已截断，原始长度 ${value.length.toLocaleString()} 字符]`;
}

function readUsage(value: unknown): UiMessage["usage"] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const input = readNumber(record.input);
  const output = readNumber(record.output);
  const cacheRead = readNumber(record.cacheRead);
  const cacheWrite = readNumber(record.cacheWrite);
  const cost = typeof record.cost === "object" && record.cost !== null && !Array.isArray(record.cost)
    ? readNumber((record.cost as Record<string, unknown>).total)
    : 0;
  if (input + output + cacheRead + cacheWrite + cost <= 0) return undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    cacheStatus: cacheStatus(record),
    ...(cost > 0 ? { cost: { total: cost } } : {})
  };
}

function readNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function readJsonRecord(value: unknown): Record<string, JsonValue> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = readJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
}

function readJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value) {
      const jsonValue = readJsonValue(item);
      if (jsonValue !== undefined) items.push(jsonValue);
    }
    return items;
  }
  if (typeof value !== "object") return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = readJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
}

function readId(record: Record<string, unknown>): string | undefined {
  if (typeof record.id === "string") return record.id;
  if (typeof record.entryId === "string") return record.entryId;
  return undefined;
}

function readTimestamp(value: unknown): Date | undefined {
  const date = typeof value === "number"
    ? new Date(value)
    : typeof value === "string"
      ? new Date(value)
      : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

function createTemporaryId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function formatTime(date: Date): string {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  }
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}m`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}
