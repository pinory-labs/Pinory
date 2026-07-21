import type { ChatMessage, ChatMessageBlock, MessagePage } from "./types";

export type ClientTurnIds = {
  clientTurnId: string;
  clientMessageId: string;
};

export type MessagePageMode = "replace" | "prepend";

const markdownMediaToolNames = new Set(["image_generate", "video_generate"]);

export function createClientTurnIds(createId: () => string): ClientTurnIds {
  return {
    clientTurnId: createId(),
    clientMessageId: createId()
  };
}

export function applyMessagePageToList(
  currentMessages: ChatMessage[],
  page: MessagePage,
  mode: MessagePageMode = "replace"
): ChatMessage[] {
  if (mode !== "prepend") return page.messages;

  const existingIds = new Set(currentMessages.map((message) => messageKey(message)));
  const olderMessages = page.messages.filter((message) => !existingIds.has(messageKey(message)));
  return [...olderMessages, ...currentMessages];
}

export function upsertMessageById(messages: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const index = messages.findIndex((item) => item.id === message.id);
  if (index < 0) return [...messages, message];
  return messages.map((item) => (item.id === message.id ? message : item));
}

export function appendRuntimeMessageToList(messages: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const index = messages.findIndex((item) => messageIdentityMatches(item, message));
  if (index < 0) return [...messages, message];
  return messages.map((item) => (messageIdentityMatches(item, message) ? reconcileRuntimeMessage(item, message) : item));
}

export function messageKey(message: ChatMessage): string {
  return message.entryId || message.id;
}

export function mergeToolResultMediaBlocks(
  assistantBlocks: ChatMessageBlock[],
  toolResultBlocks: (toolCallId: string) => ChatMessageBlock[] | undefined
): ChatMessageBlock[] {
  const merged: ChatMessageBlock[] = [];
  const seenMedia = new Set<string>();
  const push = (block: ChatMessageBlock) => {
    const key = mediaBlockKey(block);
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
  if (messagesMatchByClientId(left, right)) return true;
  return messageKey(left) === messageKey(right);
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
  if (!messagesMatchByClientId(existing, incoming)) return incoming;
  const nextBlocks = preservedLocalMediaBlocks(existing.blocks, incoming.blocks);
  const nextDisplayBlocks = preservedLocalMediaBlocks(existing.displayBlocks, incoming.displayBlocks);
  if (!nextBlocks && !nextDisplayBlocks) return incoming;
  return {
    ...incoming,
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
