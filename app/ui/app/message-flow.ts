import { isActiveMediaTaskSummary, type MediaTaskSummary } from "../../shared/media-task-summary.ts";
import { isAbortMessage } from "../../shared/abort-message.ts";
import type { AssistantTimelineBlock } from "./conversation-turn.ts";
import type { ChatMessage, ChatMessageBlock, MessagePage } from "./types";

export type ClientTurnIds = {
  clientTurnId: string;
  clientMessageId: string;
};

export type MessagePageMode = "replace" | "prepend";

const markdownMediaToolNames = new Set(["image_generate", "video_generate"]);
export const mediaTaskCustomType = "pinory.media-task";

export function activeMediaTasks(messages: readonly ChatMessage[]): MediaTaskSummary[] {
  const active = new Map<string, MediaTaskSummary>();
  for (const message of messages) {
    const task = message.mediaTask;
    if (!task) continue;
    active.delete(task.taskId);
    if (isActiveMediaTaskSummary(task)) active.set(task.taskId, task);
  }
  return [...active.values()];
}

export function latestActiveMediaTask(messages: readonly ChatMessage[]): MediaTaskSummary | null {
  return activeMediaTasks(messages).at(-1) ?? null;
}

export function normalizeRuntimeMessageRole(
  role: unknown,
  customType?: unknown,
  display?: unknown
): ChatMessage["role"] | null {
  // Pi system messages configure the model; summary markers are projected separately.
  if (role === "user" || role === "assistant") return role;
  if (role === "toolResult" || role === "tool") return "tool";
  if (role === "custom" && customType === mediaTaskCustomType && display !== false) return "assistant";
  return null;
}

export function createClientTurnIds(createId: () => string): ClientTurnIds {
  return {
    clientTurnId: createId(),
    clientMessageId: createId()
  };
}

export function applyMessagePageToList(
  currentMessages: ChatMessage[],
  page: MessagePage,
  mode: MessagePageMode = "replace",
  preserveDisplayIds = false
): ChatMessage[] {
  // Older backends may still include internal Pi messages in history pages.
  const visibleMessages = page.messages.filter((message) => (
    message.role !== "system" || message.id.startsWith("compaction-")
  ));
  if (mode !== "prepend") {
    return preserveDisplayIds
      ? preserveMessageDisplayIds(currentMessages, visibleMessages)
      : visibleMessages;
  }

  const existingIds = new Set(currentMessages.map((message) => messageKey(message)));
  const olderMessages = visibleMessages.filter((message) => !existingIds.has(messageKey(message)));
  return [...olderMessages, ...currentMessages];
}

export function preserveMessageDisplayIds(
  currentMessages: readonly ChatMessage[],
  persistedMessages: readonly ChatMessage[]
): ChatMessage[] {
  const currentByIdentity = new Map<string, ChatMessage[]>();
  for (const message of currentMessages) {
    const identity = stableDisplayIdentity(message);
    if (!identity) continue;
    const matches = currentByIdentity.get(identity) ?? [];
    matches.push(message);
    currentByIdentity.set(identity, matches);
  }

  return persistedMessages.map((message) => {
    const identity = stableDisplayIdentity(message);
    const current = identity ? currentByIdentity.get(identity)?.shift() : undefined;
    if (!current || current.id === message.id || current.id === "streaming-message") return message;
    return { ...message, id: current.id };
  });
}

/** A history read started before replay may end just before the latest tool
 * or assistant result. The unfinished bubble stays separate from history. */
export function restoreConversationPage(page: MessagePage, replay: readonly ChatMessage[]): MessagePage {
  let firstNew = replay.length;
  while (firstNew > 0) {
    const message = replay[firstNew - 1]!;
    if (message.entryId || page.messages.some(saved => messageIdentityMatches(saved, message))) break;
    firstNew--;
  }
  if (firstNew === replay.length) return page;
  const tail = replay.slice(firstNew);
  return { ...page, total: page.total + tail.length, messages: [...page.messages, ...tail] };
}

/** Refresh the recent tail without throwing away previously fetched pages. */
export function reconcileRecentHistory(current: readonly ChatMessage[], page: MessagePage,
  earlier: Pick<MessagePage, "hasMoreBefore" | "nextCursor">): MessagePage {
  const first = page.messages[0]?.entryId;
  if (!first || !page.hasMoreBefore) return page;
  const overlap = current.findIndex(message => message.entryId === first);
  if (overlap <= 0) return page;
  return { ...page, ...earlier, messages: [...current.slice(0, overlap), ...page.messages] };
}

export function upsertMessageById(messages: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const index = messages.findIndex((item) => item.id === message.id);
  if (index < 0) return [...messages, message];
  return messages.map((item) => (item.id === message.id ? message : item));
}

export function appendRuntimeMessageToList(messages: ChatMessage[], message: ChatMessage): ChatMessage[] {
  // History omits empty assistant replies, including an immediate abort. Keep
  // the live count aligned so the saved user entry can replace its local copy.
  if (!shouldKeepRuntimeMessage(message)) return messages;
  const index = messages.findIndex((item) => messageIdentityMatches(item, message));
  if (index < 0) return [...messages, message];
  return messages.map((item) => (messageIdentityMatches(item, message) ? reconcileRuntimeMessage(item, message) : item));
}

function shouldKeepRuntimeMessage(message: ChatMessage): boolean {
  if (message.role !== "assistant") return true;
  if (!isAbortMessage(message.stopReason, message.errorMessage) && (message.stopReason === "error" || message.errorMessage)) return true;
  return message.text.trim().length > 0
    || (message.blocks ?? []).some((block) => block.type !== "text");
}

export function messageKey(message: ChatMessage): string {
  return message.entryId || message.id;
}

export function mergeToolResultMediaBlocks<T extends AssistantTimelineBlock>(
  assistantBlocks: readonly T[],
  toolResultBlocks: (toolCallId: string) => ChatMessageBlock[] | undefined
): Array<T | Extract<ChatMessageBlock, { type: "image" | "video" }>> {
  const merged: Array<T | Extract<ChatMessageBlock, { type: "image" | "video" }>> = [];
  const seenMedia = new Set<string>();
  const push = (block: typeof merged[number]) => {
    const key = block.type === "compaction" || block.type === "modelRecovery" ? undefined : mediaBlockKey(block);
    if (key && seenMedia.has(key)) return;
    if (key) seenMedia.add(key);
    merged.push(block);
  };

  for (const block of assistantBlocks) {
    push(block);
    if (block.type !== "toolCall" || !block.toolCallId) continue;
    for (const resultBlock of toolResultBlocks(block.toolCallId) ?? []) {
      if (resultBlock.type === "image" || resultBlock.type === "video") push(resultBlock);
    }
  }
  return merged;
}

export function shouldParseMessageTextMedia(message: Pick<ChatMessage, "role" | "toolName">): boolean {
  return message.role !== "tool" || markdownMediaToolNames.has(message.toolName ?? "");
}

export function messageIdentityMatches(left: ChatMessage, right: ChatMessage): boolean {
  if (left.role !== right.role) return false;
  if (messagesMatchByClientId(left, right)) return true;
  if (messageKey(left) === messageKey(right)) return true;
  // The terminal event can repeat an error-only assistant with a new event ID.
  if (left.role === "assistant" && left.stopReason === "error" && right.stopReason === "error"
    && (!left.entryId || !right.entryId) && left.timestamp && left.timestamp === right.timestamp
    && left.provider === right.provider && left.model === right.model
    && left.errorMessage === right.errorMessage) return true;
  if (left.toolCallId || right.toolCallId) return Boolean(left.toolCallId && left.toolCallId === right.toolCallId);
  const leftCalls = assistantToolCallIds(left), rightCalls = assistantToolCallIds(right);
  if (leftCalls.length || rightCalls.length) {
    return leftCalls.length > 0 && leftCalls.length === rightCalls.length
      && leftCalls.every((id, index) => id === rightCalls[index]);
  }
  const text = normalizeMessageText(left.text);
  if (!text) return false;
  const leftTimestamp = left.timestamp ? Date.parse(left.timestamp) : NaN;
  const rightTimestamp = right.timestamp ? Date.parse(right.timestamp) : NaN;
  return Boolean(Number.isFinite(leftTimestamp) && Number.isFinite(rightTimestamp)
    && Math.abs(leftTimestamp - rightTimestamp) <= 2_000
    && left.provider === right.provider
    && left.model === right.model
    && text === normalizeMessageText(right.text));
}

function assistantToolCallIds(message: ChatMessage): string[] {
  return (message.blocks ?? []).flatMap(block => block.type === "toolCall" && block.toolCallId ? [block.toolCallId] : []);
}

export function hasMatchingRealMessageFrom(sourceMessages: ChatMessage[], pending: ChatMessage): boolean {
  return sourceMessages.some((message) => (
    message.role === pending.role &&
    (
      messagesMatchByClientId(message, pending) ||
      (!message.clientMessageId && !pending.clientMessageId && normalizeMessageText(message.text) === normalizeMessageText(pending.text))
    )
  ));
}

export function hasMatchingPendingMessage(pendingMessages: ChatMessage[], message: ChatMessage): boolean {
  return pendingMessages.some((pending) => (
    pending.role === message.role &&
    (
      messagesMatchByClientId(pending, message) ||
      (!pending.clientMessageId && !message.clientMessageId && normalizeMessageText(pending.text) === normalizeMessageText(message.text))
    )
  ));
}

export function filterResolvedPendingMessages(pendingMessages: ChatMessage[], sourceMessages: ChatMessage[]): ChatMessage[] {
  if (pendingMessages.length === 0) return pendingMessages;
  return pendingMessages.filter((message) => !hasMatchingRealMessageFrom(sourceMessages, message));
}

export function mergeDisplayAndPendingMessages(
  displayMessages: ChatMessage[],
  pendingMessagesToMerge: ChatMessage[]
): ChatMessage[] {
  if (pendingMessagesToMerge.length === 0) return displayMessages;
  const result = [...displayMessages];
  const anchorOffsets = new Map<string, number>();
  for (const pending of pendingMessagesToMerge) {
    const anchorKey = pending.pendingAnchorKey;
    if (!anchorKey) {
      result.push(pending);
      continue;
    }
    const anchorIndex = result.findIndex((message) => messageKey(message) === anchorKey);
    if (anchorIndex === -1) {
      result.push(pending);
      continue;
    }
    const offset = anchorOffsets.get(anchorKey) ?? 0;
    result.splice(anchorIndex + 1 + offset, 0, pending);
    anchorOffsets.set(anchorKey, offset + 1);
  }
  return result;
}

function reconcileRuntimeMessage(existing: ChatMessage, incoming: ChatMessage): ChatMessage {
  const nextBlocks = preservedLocalMediaBlocks(existing.blocks, incoming.blocks);
  const nextDisplayBlocks = preservedLocalMediaBlocks(existing.displayBlocks, incoming.displayBlocks);
  const persistedIdentity = existing.entryId
    ? { id: existing.id, entryId: existing.entryId, ...(existing.seq !== undefined ? { seq: existing.seq } : {}) }
    : {};
  if (!nextBlocks && !nextDisplayBlocks && Object.keys(persistedIdentity).length === 0) return incoming;
  return {
    ...incoming,
    ...persistedIdentity,
    ...(nextBlocks ? { blocks: nextBlocks } : {}),
    ...(nextDisplayBlocks ? { displayBlocks: nextDisplayBlocks } : {})
  };
}

function preservedLocalMediaBlocks(existing?: ChatMessageBlock[], incoming?: ChatMessageBlock[]): ChatMessageBlock[] | undefined {
  if (!existing || existing.length === 0 || !messageBlocksHaveMedia(existing)) return undefined;
  if (messageBlocksHaveMedia(incoming)) return undefined;
  return existing;
}

function messageBlocksHaveMedia(blocks?: ChatMessageBlock[]): boolean {
  return Boolean(blocks?.some((block) => block.type === "image" || block.type === "video"));
}

function stableDisplayIdentity(message: ChatMessage): string {
  if (message.clientMessageId) return `client:${message.clientMessageId}`;
  if (message.toolCallId) return `tool-result:${message.toolCallId}`;

  const toolCallIds = (message.blocks ?? [])
    .flatMap((block) => block.type === "toolCall" && block.toolCallId ? [block.toolCallId] : []);
  if (toolCallIds.length > 0) return `tool-calls:${toolCallIds.join(",")}`;

  const text = normalizeMessageText(message.text);
  if (text) return `text:${message.role}:${message.provider ?? ""}:${message.model ?? ""}:${text}`;
  return message.entryId ? `entry:${message.entryId}` : "";
}

function mediaBlockKey(block: ChatMessageBlock): string {
  if (block.type !== "image" && block.type !== "video") return "";
  if (block.source?.type === "url" && block.source.url) return `${block.type}:url:${block.source.url}`;
  const data = block.source?.type === "base64" ? block.source.data : block.data;
  const mimeType = block.source?.type === "base64" ? block.source.media_type : block.mimeType;
  return data ? `${block.type}:data:${mimeType ?? ""}:${data.length}:${data.slice(0, 32)}` : "";
}

function messagesMatchByClientId(left: ChatMessage, right: ChatMessage): boolean {
  return Boolean(left.clientMessageId && right.clientMessageId && left.clientMessageId === right.clientMessageId);
}

function normalizeMessageText(text: string): string {
  return text.trim().replace(/\r\n/g, "\n");
}
