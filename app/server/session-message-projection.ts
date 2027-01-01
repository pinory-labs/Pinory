import { dirname } from "node:path";
import type { SessionEntry, SessionManager, buildSessionContext } from "@earendil-works/pi-coding-agent";
import { mediaTaskCustomType } from "../core/media-task-registry.ts";
import { projectSessionTreeForTransport } from "../core/history-images.ts";
import { compactionMessage, normalizeRpcMessages } from "../core/session-message-projection.ts";
import { resolveSessionEntryPath } from "../core/session-path.ts";
import { isAbortMessage } from "../shared/abort-message.ts";
import type { JsonValue, UiMessage, UiMessagePage } from "../core/types.ts";
import { compactSkillInvocationContent } from "../shared/skill-invocation.ts";
import { TranscriptIndexError, withTranscript } from "../core/transcript-index.ts";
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

type PiStore = { SessionManager: typeof SessionManager; buildSessionContext: typeof buildSessionContext };
type TreeSnapshot = { kind: "tree"; leafId: string | null; tree: JsonValue };

export function piSessionProjection(pi: PiStore, file: string, requestedLeaf: string | null | undefined, includeTree: boolean) {
  const manager = pi.SessionManager.open(file, dirname(file)), entries = manager.getEntries();
  const leafId = requestedLeaf === undefined ? manager.getLeafId() ?? entries.at(-1)?.id ?? null : requestedLeaf;
  const context = pi.buildSessionContext(entries, leafId), header = manager.getHeader();
  return {
    kind: "messages" as const, leafId, tree: includeTree ? projectSessionTreeForTransport(manager.getTree()) as JsonValue : null,
    header: header ? { id: header.id, cwd: header.cwd ?? "", timestamp: header.timestamp } : null,
    sessionName: manager.getSessionName() ?? "",
    contextSettings: { systemPrompt: recordedSystemPrompt(context.messages), thinkingLevel: context.thinkingLevel, model: context.model },
    pathProjection: prepareSessionPathMessageProjection(entries, leafId, context.messages),
  };
}

export function piTreeSnapshot(pi: PiStore, file: string): TreeSnapshot {
  const manager = pi.SessionManager.open(file, dirname(file));
  return { kind: "tree", leafId: manager.getLeafId() ?? manager.getEntries().at(-1)?.id ?? null,
    tree: projectSessionTreeForTransport(manager.getTree()) as JsonValue };
}

/** Only the chat view needs a page. Export, editing and agent execution still use Pi's full transcript. */
export function indexedChatProjection(file: string, leaf: string | null | undefined, cursor: string | undefined,
  limit: number | undefined, max: number, buildContext: typeof buildSessionContext) {
  return withTranscript(file, describeEntry, ({ header, branch: findBranch, sessionInfo, read }) => {
    const branch = findBranch(leaf);
    const title = sessionInfo();
    const info = title && read([title])[0];
    const sessionName = info?.type === "session_info" ? info.name?.trim() ?? "" : "";
    if (!branch) {
      const context = buildContext([]);
      return { kind: "messages" as const, leafId: leaf ?? null, tree: null,
        header: { id: header.id, cwd: header.cwd ?? "", timestamp: header.timestamp }, sessionName,
        pathProjection: prepareSessionPathMessageProjection([], null, []),
        contextSettings: { systemPrompt: null, thinkingLevel: context.thinkingLevel, model: null } };
    }
    const { start: requestedStart, end } = pageRange(branch.total, cursor, limit, max);
    const available = branch.page(requestedStart, end);
    if (available.length !== end - requestedStart) throw new TranscriptIndexError("repair");
    // Keep the newest contiguous part of the requested page; the cursor still reaches the rest.
    let bytes = 0, first = available.length;
    while (first) {
      const next = available[first - 1]!.length;
      if (bytes && bytes + next > 8 * 1024 * 1024) break;
      bytes += next; first--;
    }
    const page = available.slice(first), start = requestedStart + first;
    const checkpoint = branch.last("compaction");
    const assistant = branch.last("assistant");
    const model = branch.last("model_change");
    // Pi folds all system deltas since the last checkpoint, including section removals.
    const required = new Map(page.map(row => [row.start, row]));
    for (const row of [branch.first("user"), branch.last("thinking_level_change"), checkpoint,
      (assistant?.start ?? 0) > (model?.start ?? 0) ? assistant : model,
      ...branch.records("system", checkpoint?.start), ...branch.records("context_edit")]) {
      if (row) required.set(row.start, row);
    }
    const selected = [...required.values()];
    const values = read(selected);
    const loaded = new Map(selected.map((row, i) => [row.start, values[i]!]));
    const latestCheckpoint = checkpoint && loaded.get(checkpoint.start);
    if (latestCheckpoint?.type === "compaction") {
      const firstKept = branch.entry(latestCheckpoint.firstKeptEntryId);
      if (firstKept && !loaded.has(firstKept.start)) {
        // Pi needs the boundary, not the body of the oldest retained message.
        loaded.set(firstKept.start, { type: "custom", customType: "pinory-history-boundary", data: null,
          id: firstKept.id, parentId: null, timestamp: latestCheckpoint.timestamp });
      }
    }
    const media = new Set<string>();
    for (const entry of values) {
      if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.content?.some(isPersistedBase64Image)) {
        media.add(entry.message.toolCallId);
      }
    }
    // The read call can be on the previous page. Fetch only its record, never the image payload twice.
    const extras = branch.mediaCalls(media).filter(row => !required.has(row.start));
    read(extras).forEach((value, i) => loaded.set(extras[i]!.start, value));
    const subset: SessionEntry[] = [];
    for (const [, entry] of [...loaded].sort(([a], [b]) => a - b)) {
      subset.push({ ...entry, parentId: subset.at(-1)?.id ?? null });
    }
    const context = buildContext(subset);
    const projection = prepareSessionPathMessageProjection(subset, undefined, context.messages);
    const ids = new Set(page.map(row => row.id));
    projection.candidates = projection.candidates.filter(c => ids.has(c.entryId));
    if (projection.candidates.length !== page.length) throw new TranscriptIndexError("repair");
    if (projection.firstMessage) projection.firstMessage = projection.firstMessage.slice(0, 512);
    projection.window = { start, total: branch.total };
    return {
      kind: "messages" as const, leafId: leaf ?? branch.leafId, header: { id: header.id, cwd: header.cwd ?? "", timestamp: header.timestamp },
      tree: null, sessionName, pathProjection: projection,
      contextSettings: { systemPrompt: recordedSystemPrompt(context.messages), thinkingLevel: context.thinkingLevel,
        model: context.model ? { ...context.model } : null }
    };
  });
}

/** Link offsets first, then read only branch points, leaves, and sibling timestamps. */
export function indexedTreeSnapshot(file: string): TreeSnapshot | undefined {
  return withTranscript(file, describeEntry, ({ entries, leafId, read }) => {
    type Pointer = Parameters<typeof read>[0][number];
    type Link = { row: Pointer; children: Link[] };
    type Node = { entry: JsonValue; children: Node[]; skipped?: number };
    const links = new Map<string, Link>(), roots: Link[] = [], tree: Node[] = [];
    for (const row of entries()) {
      const link: Link = { row, children: [] };
      const parent = row.parentId === null ? undefined : links.get(row.parentId);
      (parent?.children ?? roots).push(link);
      links.set(row.id, link);
    }
    const pending = [{ links: roots, target: tree, sort: false }];
    while (pending.length) {
      const group = pending.pop()!;
      const rows = group.sort && group.links.length > 1
        ? group.links.map(link => ({ link, time: Date.parse(read([link.row])[0]!.timestamp) }))
          .sort((a, b) => a.time - b.time).map(item => item.link)
        : group.links;
      for (let link of rows) {
        let skipped = 0;
        while (link.children.length === 1) { link = link.children[0]!; skipped++; }
        const node: Node = { entry: treeEntry(read([link.row])[0]!), children: [], ...(skipped ? { skipped } : {}) };
        group.target.push(node);
        if (link.children.length) pending.push({ links: link.children, target: node.children, sort: true });
      }
    }
    return { kind: "tree", leafId: leafId(), tree };
  });
}

function treeEntry(entry: SessionEntry): JsonValue {
  const { id, parentId, type, timestamp } = entry;
  const base = { id, parentId, type, timestamp };
  if (entry.type === "message") {
    const { role, content } = entry.message as { role: string; content?: unknown };
    return { ...base, message: { role, content: shortTreeText(Array.isArray(content) ? content : [content]) } };
  }
  if (entry.type === "compaction" || entry.type === "branch_summary") return { ...base, summary: shortTreeText([entry.summary]) };
  if ("customType" in entry) return { ...base, customType: entry.customType };
  return base;
}

function shortTreeText(parts: unknown[]) {
  let text = "", space = false;
  for (const item of parts) {
    const part = typeof item === "string" ? item
      : isRecord(item) && typeof item.text === "string" ? item.text
      : isRecord(item) && typeof item.content === "string" ? item.content : "";
    for (const char of part) {
      if (/\s/u.test(char)) { space = Boolean(text); continue; }
      text += (space ? " " : "") + char; space = false;
      if (text.length > 40) return text;
    }
    space = Boolean(text);
  }
  return text;
}

export function windowSessionProjection(source: SessionPathMessageProjection, cursor?: string, limit?: number, max = 1000): SessionPathMessageProjection {
  const total = source.candidates.length, { start, end } = pageRange(total, cursor, limit, max);
  return { ...source, candidates: source.candidates.slice(start, end), firstMessage: source.firstMessage?.slice(0, 512),
    window: { start, total } };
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
  const range = pageRange(total, requestedCursor, requestedLimit, maxLimit);
  const start = projection.window?.start ?? range.start;
  const selected = projection.window ? candidates : candidates.slice(start, range.end);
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
  return compactionMessage(entry.id, record.tokensBefore, readTimestamp(record.timestamp));
}

function withEntryTimestamp(message: UiMessage, value: unknown): UiMessage {
  const timestamp = readTimestamp(value);
  if (!timestamp) return message;
  return {
    ...message,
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
    return compactionMessage(fallbackId, value.tokensBefore);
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

function readTimestamp(value: unknown): Date | undefined {
  const date = typeof value === "number"
    ? new Date(value)
    : typeof value === "string"
      ? new Date(value)
      : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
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
