import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { normalizeRpcMessages } from "../core/project-store.ts";
import type { JsonValue, UiMessage, UiMessagePage } from "../core/types.ts";

export function normalizeSessionPathMessages(entries: SessionEntry[], leafId: string | null | undefined, contextMessages: unknown[]): UiMessage[] {
  const path = buildSessionPath(entries, leafId);
  if (path.length === 0) return [];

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
    if (entry.type !== "message") continue;
    const message = contextByEntryId.get(entry.id) ?? entry.message;
    const converted = normalizeContextMessage(message, entry.id);
    if (converted) normalized.push(converted);
  }
  return normalized.map((message, index) => ({ ...message, seq: index + 1 }));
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
    time: timestamp ? formatDisplayTime(timestamp) : undefined
  };
}

function buildSessionPath(entries: SessionEntry[], leafId: string | null | undefined): SessionEntry[] {
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);

  let targetLeaf: SessionEntry | undefined;
  if (leafId === null) return [];
  if (leafId) targetLeaf = byId.get(leafId);
  if (!targetLeaf) targetLeaf = entries[entries.length - 1];
  if (!targetLeaf) return [];

  const path: SessionEntry[] = [];
  let current: SessionEntry | undefined = targetLeaf;
  while (current) {
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }

  return path;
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
  const normalized = normalizeRpcMessages({ messages: [cloneJsonValue(value)] })[0];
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

function formatDisplayTime(date: Date): string {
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
