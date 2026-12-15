import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { mediaTaskCustomType } from "../core/media-task-registry.ts";
import { normalizeRpcMessages } from "../core/session-message-projection.ts";
import { resolveSessionEntryPath } from "../core/session-path.ts";
import { isAbortMessage } from "../shared/abort-message.ts";
import type { JsonValue, UiMessage, UiMessagePage } from "../core/types.ts";
import { compactSkillInvocationContent } from "../shared/skill-invocation.ts";
import { withTranscript, type EntryPointer } from "../core/transcript-index.ts";
import { recordedSystemPrompt } from "../core/recorded-system-prompt.ts";

export function normalizeSessionPathMessages(entries: SessionEntry[], leafId: string | null | undefined, contextMessages: unknown[]): UiMessage[] {
  const path = buildSessionPath(entries, leafId);
  if (path.length === 0) return [];
  const mediaPathByToolCallId = collectReadMediaPaths(path);

  const contextByEntryId = new Map<string, unknown>();
  for (const message of contextMessages) {
    const entryId = readContextMessageEntryId(message);
    if (entryId) contextByEntryId.set(entryId, message);
  }

  const normalized: UiMessage[] = [];
  for (const entry of path) {
    if (entry.type === "compaction") {
      const converted = normalizeCompactionEntry(entry);
      if (converted) normalized.push(converted);
      continue;
    }
    if (entry.type === "custom_message" && entry.customType === mediaTaskCustomType && entry.display !== false) {
      const converted = normalizeContextMessage({
        role: "custom",
        customType: entry.customType,
        content: entry.content,
        display: entry.display,
        details: entry.details,
        timestamp: Date.parse(entry.timestamp),
        entryId: entry.id
      }, entry.id);
      if (converted) normalized.push(converted);
      continue;
    }
    if (entry.type !== "message" || entry.message.role === "system") continue;
    const message = replacePersistedImageDataWithReferences(
      contextByEntryId.get(entry.id) ?? entry.message,
      mediaPathByToolCallId
    );
    const converted = normalizeContextMessage(message, entry.id);
    if (converted) normalized.push(withEntryTimestamp(converted, entry.timestamp));
  }
  return normalized.map((message, index) => ({ ...message, seq: index + 1 }));
}

export function replacePersistedImageDataWithReferences(
  value: unknown,
  mediaPathByToolCallId: ReadonlyMap<string, string> = new Map()
): unknown {
  if (!isRecord(value) || !Array.isArray(value.content)) return value;
  const preferredPaths = value.role === "toolResult" && typeof value.toolCallId === "string"
    ? [mediaPathByToolCallId.get(value.toolCallId) ?? ""]
    : value.role === "user"
      ? extractFileTagPaths(value.content)
      : [];
  let imageIndex = 0;
  let changed = false;
  const content = value.content.map((block) => {
    if (!isPersistedBase64Image(block)) return block;
    const path = preferredPaths[imageIndex] ?? "";
    imageIndex += 1;
    changed = true;
    return {
      type: "text",
      text: path
        ? `![图片](<${path.replace(/\\/g, "/")}>)`
        : "[image data omitted from web message flow]"
    };
  });
  return changed ? { ...value, content } : value;
}

export function createMessagePage(messages: UiMessage[], requestedCursor: string | undefined, requestedLimit: number | undefined, maxLimit: number): UiMessagePage {
  const total = messages.length;
  const limit = clampInteger(requestedLimit ?? total, 1, maxLimit);
  const cursorSeq = readCursorSeq(requestedCursor);
  const end = cursorSeq === undefined
    ? total
    : clampInteger(resolveCursorEndIndex(messages, cursorSeq), 0, total);
  const start = Math.max(0, end - limit);
  const pageMessages = messages.slice(start, end);
  const firstSeq = pageMessages[0]?.seq;
  return {
    messages: pageMessages,
    total,
    limit: pageMessages.length,
    hasMoreBefore: start > 0,
    ...(start > 0 && typeof firstSeq === "number" ? { nextCursor: String(firstSeq) } : {})
  };
}

export function normalizeSessionPathMessagePage(
  entries: SessionEntry[],
  leafId: string | null | undefined,
  contextMessages: unknown[],
  requestedCursor: string | undefined,
  requestedLimit: number | undefined,
  maxLimit: number,
  includeEntryIds = false
): { messagePage: UiMessagePage; entryIds?: string[]; firstMessage?: string } {
  const projection = prepareSessionPathMessageProjection(entries, leafId, contextMessages);
  return projectSessionPathMessagePage(projection, requestedCursor, requestedLimit, maxLimit, includeEntryIds);
}

export type SessionPathMessageCandidate = { entryId: string; timestamp: unknown; source?: unknown; converted?: UiMessage };

export type SessionPathMessageProjection = {
  candidates: SessionPathMessageCandidate[];
  mediaPathByToolCallId: ReadonlyMap<string, string>;
  firstMessage?: string;
  window?: { start: number; total: number };
};

function describeEntry(entry: SessionEntry) {
  if (entry.type === "message") {
    const message = entry.message;
    const reads = message.role === "assistant" ? [...collectReadMediaPaths([entry]).keys()] : [];
    return { tag: message.role, visible: message.role !== "system" && isVisibleSessionMessage(message),
      ...(reads.length && { reads }) };
  }
  const visible = entry.type === "compaction" || (entry.type === "custom_message"
    && entry.customType === mediaTaskCustomType && entry.display !== false
    && prepareSessionPathMessageProjection([{ ...entry, parentId: null }], entry.id, []).candidates.length > 0);
  return { tag: entry.type, visible };
}

function pageRange(total: number, cursor: string | undefined, requested: number | undefined, max: number) {
  const seq = readCursorSeq(cursor);
  const end = seq === undefined ? total : clampInteger(seq - 1, 0, total);
  return { start: Math.max(0, end - clampInteger(requested ?? total, 1, max)), end };
}

/** Only the chat view needs a page. Export, editing and agent execution still use Pi's full transcript. */
export function indexedChatProjection(file: string, leaf: string | null | undefined, cursor: string | undefined,
  limit: number | undefined, max: number, buildContext: typeof import("@earendil-works/pi-coding-agent").buildSessionContext) {
  return withTranscript(file, describeEntry, ({ header, entries, read }) => {
    const leafId = leaf === undefined ? entries.at(-1)!.id : leaf;
    const { path, recovered } = resolveSessionEntryPath(entries, leafId);
    if (recovered || !path.length) return;
    const visible = path.filter(entry => entry.visible);
    const { start, end } = pageRange(visible.length, cursor, limit, max);
    const page = visible.slice(start, end);
    const firstUser = visible.find(row => row.tag === "user");
    const required = new Set<EntryPointer>(page);
    if (firstUser) required.add(firstUser);
    // Pi folds all system deltas since the last checkpoint, including section removals.
    let model = false, thinking = false, checkpoint = false;
    for (let i = path.length - 1; i >= 0; i--) {
      const row = path[i]!;
      if (!model && (row.tag === "assistant" || row.tag === "model_change")) {
        required.add(row); model = true;
      }
      if (!thinking && row.tag === "thinking_level_change") {
        required.add(row); thinking = true;
      }
      if (!checkpoint && (row.tag === "system" || row.tag === "compaction")) {
        required.add(row);
        checkpoint = row.tag === "compaction";
      }
      if (row.tag === "context_edit") required.add(row);
    }
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i]!.tag === "session_info") { required.add(entries[i]!); break; }
    }
    const selected = [...required];
    const values = read(selected);
    const loaded = new Map(selected.map((row, i) => [row, values[i]!]));
    const media = new Set<string>();
    for (const entry of values) {
      if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.content?.some(isPersistedBase64Image)) {
        media.add(entry.message.toolCallId);
      }
    }
    // The read call can be on the previous page. Fetch only its record, never the image payload twice.
    const extras = path.filter(row => !required.has(row) && row.reads?.some(id => media.has(id)));
    read(extras).forEach((value, i) => loaded.set(extras[i]!, value));
    const subset: SessionEntry[] = [];
    for (const row of path) {
      const entry = loaded.get(row);
      if (entry) subset.push({ ...entry, parentId: subset.at(-1)?.id ?? null });
    }
    const context = buildContext(subset);
    const projection = prepareSessionPathMessageProjection(subset, undefined, context.messages);
    const ids = new Set(page.map(row => row.id));
    projection.candidates = projection.candidates.filter(c => ids.has(c.entryId));
    if (projection.candidates.length !== page.length) return;
    projection.window = { start, total: visible.length };
    const info = values.find((entry): entry is Extract<SessionEntry, { type: "session_info" }> => entry.type === "session_info");
    return {
      kind: "messages" as const, leafId, header: { id: header.id, cwd: header.cwd ?? "", timestamp: header.timestamp },
      tree: null, sessionName: info?.name?.trim() ?? "", pathProjection: projection,
      contextSettings: { systemPrompt: recordedSystemPrompt(context.messages), thinkingLevel: context.thinkingLevel,
        model: context.model ? { ...context.model } : null }
    };
  });
}

export function prepareSessionPathMessageProjection(
  entries: SessionEntry[],
  leafId: string | null | undefined,
  contextMessages: unknown[]
): SessionPathMessageProjection {
  const path = buildSessionPath(entries, leafId);
  const mediaPathByToolCallId = collectReadMediaPaths(path);
  const contextByEntryId = new Map<string, unknown>();
  for (const message of contextMessages) {
    const entryId = readContextMessageEntryId(message);
    if (entryId) contextByEntryId.set(entryId, message);
  }

  const candidates: SessionPathMessageCandidate[] = [];
  let firstUserSeen = false;
  let firstMessage: string | undefined;
  for (const entry of path) {
    if (entry.type === "compaction") {
      candidates.push({ entryId: entry.id, timestamp: entry.timestamp, converted: normalizeCompactionEntry(entry) });
      continue;
    }
    if (entry.type === "custom_message" && entry.customType === mediaTaskCustomType && entry.display !== false) {
      const converted = normalizeContextMessage({
        role: "custom",
        customType: entry.customType,
        content: entry.content,
        display: entry.display,
        details: entry.details,
        timestamp: Date.parse(entry.timestamp),
        entryId: entry.id
      }, entry.id);
      if (converted) candidates.push({ entryId: entry.id, timestamp: entry.timestamp, converted });
      continue;
    }
    if (entry.type !== "message" || entry.message.role === "system") continue;
    const source = contextByEntryId.get(entry.id) ?? entry.message;
    if (!isVisibleSessionMessage(source)) continue;
    const candidate: SessionPathMessageCandidate = {
      entryId: entry.id,
      timestamp: entry.timestamp,
      source: replacePersistedImageDataWithReferences(source, mediaPathByToolCallId)
    };
    if (!firstUserSeen && isRecord(source) && source.role === "user") {
      firstUserSeen = true;
      const normalized = normalizeSessionEntryMessage(candidate.source, entry.id, mediaPathByToolCallId);
      const converted = normalized ? withEntryTimestamp(normalized, entry.timestamp) : null;
      if (!converted) continue;
      candidate.converted = converted;
      firstMessage = firstUserMessageText([converted]);
    }
    candidates.push(candidate);
  }

  return { candidates, mediaPathByToolCallId, ...(firstMessage ? { firstMessage } : {}) };
}

export function projectSessionPathMessagePage(
  projection: SessionPathMessageProjection,
  requestedCursor: string | undefined,
  requestedLimit: number | undefined,
  maxLimit: number,
  includeEntryIds = false
): { messagePage: UiMessagePage; entryIds?: string[]; firstMessage?: string } {
  const { candidates, mediaPathByToolCallId } = projection;
  const total = projection.window?.total ?? candidates.length;
  const { start, end } = pageRange(total, requestedCursor, requestedLimit, maxLimit);
  const selected = projection.window ? candidates : candidates.slice(start, end);
  const pageMessages = selected.flatMap((candidate, index) => {
    const message = candidate.converted ?? normalizeSessionEntryMessage(candidate.source, candidate.entryId, mediaPathByToolCallId);
    if (!message) return [];
    const timestamped = candidate.converted ? message : withEntryTimestamp(message, candidate.timestamp);
    return [{ ...timestamped, seq: start + index + 1 }];
  });
  const firstSeq = pageMessages[0]?.seq;
  const messagePage: UiMessagePage = {
    messages: pageMessages,
    total,
    limit: pageMessages.length,
    hasMoreBefore: start > 0,
    ...(start > 0 && typeof firstSeq === "number" ? { nextCursor: String(firstSeq) } : {})
  };

  return {
    messagePage,
    ...(includeEntryIds ? { entryIds: candidates.map(candidate => sessionEntryId(candidate)) } : {}),
    ...(projection.firstMessage ? { firstMessage: projection.firstMessage } : {})
  };
}

function normalizeSessionEntryMessage(value: unknown, entryId: string, mediaPathByToolCallId: ReadonlyMap<string, string>): UiMessage | null {
  return normalizeContextMessage(replacePersistedImageDataWithReferences(value, mediaPathByToolCallId), entryId);
}

function sessionEntryId(candidate: SessionPathMessageCandidate): string {
  if (candidate.converted?.entryId) return candidate.converted.entryId;
  if (isRecord(candidate.source)) {
    const normalizedId = typeof candidate.source.id === "string" && !candidate.source.id.startsWith("rpc-")
      ? candidate.source.id
      : candidate.entryId;
    const entryId = candidate.source.entryId;
    return typeof entryId === "string" && entryId && !entryId.startsWith("rpc-") ? entryId : normalizedId;
  }
  return candidate.entryId;
}

function isVisibleSessionMessage(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (isCompactionSummary(value)) return true;
  if (value.role === "user" || value.role === "toolResult") return true;
  if (value.role !== "assistant" && !(value.role === "custom" && value.customType === mediaTaskCustomType && value.display !== false)) return false;
  const stopReason = typeof value.stopReason === "string" ? value.stopReason : undefined;
  const errorMessage = typeof value.errorMessage === "string" ? value.errorMessage : undefined;
  if (!isAbortMessage(stopReason, errorMessage) && (stopReason === "error" || errorMessage)) return true;
  return hasVisibleAssistantContent(value.content);
}

function hasVisibleAssistantContent(content: unknown): boolean {
  if (typeof content === "string") return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  for (const part of content) {
    if (typeof part === "string") {
      if (part.trim()) return true;
      continue;
    }
    if (!isRecord(part)) continue;
    if (part.type === "toolCall") return true;
    if (part.type === "image") {
      if (isPersistedBase64Image(part)) return true;
      continue;
    }
    const primary = part.type === "thinking" ? part.thinking : part.text;
    const text = typeof primary === "string" ? primary
      : typeof part.text === "string" ? part.text
        : typeof part.content === "string" ? part.content
          : "";
    if (text.trim()) return true;
  }
  return false;
}

export function firstUserMessageText(messages: UiMessage[]): string | undefined {
  const message = messages.find((item) => item.role === "user");
  const text = message?.text?.trim();
  return text || undefined;
}

function normalizeCompactionEntry(entry: SessionEntry): UiMessage {
  const record = entry as unknown as Record<string, unknown>;
  const action = record.fromHook === true ? "auto summary" : "summary";
  const text = `Context ${action}${formatCompactionTokens(record.tokensBefore)}.`;
  const timestamp = readTimestamp(record.timestamp);
  return {
    id: `compaction-${entry.id}`,
    entryId: entry.id,
    role: "system",
    content: [{ type: "text", text }],
    text,
    blocks: [{ type: "text", text }],
    time: timestamp ? formatDisplayTime(timestamp) : undefined,
    timestamp: timestamp?.toISOString()
  };
}

function withEntryTimestamp(message: UiMessage, value: unknown): UiMessage {
  const timestamp = readTimestamp(value);
  if (!timestamp) return message;
  return {
    ...message,
    time: message.time ?? formatDisplayTime(timestamp),
    timestamp: timestamp.toISOString()
  };
}

function buildSessionPath(entries: SessionEntry[], leafId: string | null | undefined): SessionEntry[] {
  return resolveSessionEntryPath(entries, leafId).path;
}

function collectReadMediaPaths(entries: SessionEntry[]): Map<string, string> {
  const paths = new Map<string, string>();
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message as unknown;
    if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== "toolCall") continue;
      const toolName = typeof block.name === "string" ? block.name : typeof block.toolName === "string" ? block.toolName : "";
      if (toolName !== "read") continue;
      const id = typeof block.id === "string" ? block.id : typeof block.toolCallId === "string" ? block.toolCallId : "";
      const input = isRecord(block.arguments) ? block.arguments : isRecord(block.input) ? block.input : undefined;
      const path = input && typeof input.path === "string" ? input.path : "";
      if (id && path) paths.set(id, path);
    }
  }
  return paths;
}

function extractFileTagPaths(content: unknown[]): string[] {
  const text = content.map((block) => isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : "").join("\n");
  return Array.from(text.matchAll(/<file\s+name="([^"]+)"/g), (match) => match[1] ?? "").filter(Boolean);
}

function isPersistedBase64Image(value: unknown): boolean {
  if (!isRecord(value) || value.type !== "image") return false;
  if (typeof value.data === "string") return true;
  return isRecord(value.source) && value.source.type === "base64" && typeof value.source.data === "string";
}

function readContextMessageEntryId(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.entryId === "string") return value.entryId;
  if (typeof value.id === "string") return value.id;
  return undefined;
}

function normalizeContextMessage(value: unknown, fallbackId: string): UiMessage | null {
  if (isCompactionSummary(value)) {
    const text = `Context summarized here${formatCompactionTokens(value.tokensBefore)}.`;
    return {
      id: fallbackId.startsWith("compaction-") ? fallbackId : `compaction-${fallbackId}`,
      entryId: fallbackId,
      role: "system",
      content: [{ type: "text", text }],
      text,
      blocks: [{ type: "text", text }]
    };
  }
  const projected = compactSkillInvocationMessage(value);
  const normalized = normalizeRpcMessages({ messages: [cloneJsonValue(projected)] })[0];
  if (!normalized) return null;
  const normalizedId = normalized.id.startsWith("rpc-") ? fallbackId : normalized.id;
  const entryId = !normalized.entryId || normalized.entryId.startsWith("rpc-")
    ? normalizedId
    : normalized.entryId;
  return {
    ...normalized,
    id: normalizedId,
    entryId
  };
}

function compactSkillInvocationMessage(value: unknown): unknown {
  if (!isRecord(value) || value.role !== "user") return value;
  const content = compactSkillInvocationContent(value.content);
  return content === value.content ? value : { ...value, content };
}

function isCompactionSummary(value: unknown): value is { role: "compactionSummary"; tokensBefore?: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    (value as Record<string, unknown>).role === "compactionSummary";
}

function formatCompactionTokens(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return `, about ${formatTokenCount(value)} tokens before summary`;
}

function formatTokenCount(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

function readTimestamp(value: unknown): Date | undefined {
  const date = typeof value === "number"
    ? new Date(value)
    : typeof value === "string"
      ? new Date(value)
      : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

const todayTimeFormatter = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });
const historyTimeFormatter = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

function formatDisplayTime(date: Date): string {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) {
    return todayTimeFormatter.format(date);
  }
  return historyTimeFormatter.format(date);
}

function cloneJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function readCursorSeq(cursor: string | undefined): number | undefined {
  if (!cursor) return undefined;
  const normalized = cursor.startsWith("seq:") ? cursor.slice(4) : cursor;
  if (!/^\d+$/.test(normalized)) return undefined;
  const value = Number(normalized);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function resolveCursorEndIndex(messages: UiMessage[], cursorSeq: number): number {
  const index = messages.findIndex((message, fallbackIndex) => {
    const seq = typeof message.seq === "number" ? message.seq : fallbackIndex + 1;
    return seq >= cursorSeq;
  });
  return index < 0 ? messages.length : index;
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.trunc(value), min), max);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
