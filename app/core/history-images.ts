const prunedHistoryImageMarker =
  "[image data removed from older history; use recent attachment paths when needed]";
const prunedHistoryMediaReferenceMarker =
  "[media reference removed from older history]";

const preserveRecentCompletedTurns = 3;
const mediaReferenceFileTagPattern =
  /<file\s+name="[^"]+\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|mp4|webm|mov)"[^>]*>[\s\S]*?<\/file>/gi;

type MutableMessage = {
  role?: unknown;
  content?: unknown;
};

type ImageLikeBlock = {
  type?: unknown;
  data?: unknown;
  source?: unknown;
};

export type HistoryImagePruneResult = {
  changed: boolean;
  prunedBlocks: number;
  prunedBase64Bytes: number;
  prunedTextReferences: number;
};

export function pruneHistoryImageBlocks(messages: unknown): HistoryImagePruneResult {
  const result: HistoryImagePruneResult = {
    changed: false,
    prunedBlocks: 0,
    prunedBase64Bytes: 0,
    prunedTextReferences: 0
  };
  if (!Array.isArray(messages)) return result;

  const pruneBeforeIndex = resolvePruneBeforeIndex(messages);
  if (pruneBeforeIndex < 0) return result;

  for (let messageIndex = 0; messageIndex < pruneBeforeIndex; messageIndex += 1) {
    const message = messages[messageIndex];
    if (!isMutableMessage(message)) continue;
    if (message.role !== "user" && message.role !== "toolResult") continue;

    if (typeof message.content === "string") {
      const pruned = pruneHistoryMediaReferenceText(message.content, result);
      if (pruned !== message.content) {
        message.content = pruned;
        result.changed = true;
      }
      continue;
    }

    if (!Array.isArray(message.content)) continue;

    let nextContent: unknown[] | null = null;
    for (let blockIndex = 0; blockIndex < message.content.length; blockIndex += 1) {
      const block = message.content[blockIndex];
      if (isTextBlock(block)) {
        const pruned = pruneHistoryMediaReferenceText(block.text, result);
        if (pruned !== block.text) {
          nextContent ??= message.content.slice();
          nextContent[blockIndex] = { ...block, text: pruned };
          result.changed = true;
        }
        continue;
      }
      if (!isImageBlock(block)) continue;
      nextContent ??= message.content.slice();
      result.changed = true;
      result.prunedBlocks += 1;
      result.prunedBase64Bytes += estimateImageBase64Bytes(block);
      nextContent[blockIndex] = {
        type: "text",
        text: prunedHistoryImageMarker
      };
    }
    if (nextContent) {
      message.content = nextContent;
    }
  }

  return result;
}

function resolvePruneBeforeIndex(messages: unknown[]): number {
  const completedTurnStarts: number[] = [];
  let currentTurnStart = -1;
  let currentTurnHasAssistantReply = false;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const role = isMutableMessage(message) ? message.role : undefined;
    if (role === "user") {
      if (currentTurnStart >= 0 && currentTurnHasAssistantReply) {
        completedTurnStarts.push(currentTurnStart);
      }
      currentTurnStart = index;
      currentTurnHasAssistantReply = false;
      continue;
    }
    if (role === "toolResult") {
      if (currentTurnStart < 0) currentTurnStart = index;
      continue;
    }
    if (role === "assistant" && currentTurnStart >= 0) {
      currentTurnHasAssistantReply = true;
    }
  }

  if (currentTurnStart >= 0 && currentTurnHasAssistantReply) {
    completedTurnStarts.push(currentTurnStart);
  }
  if (completedTurnStarts.length <= preserveRecentCompletedTurns) return -1;
  return completedTurnStarts[completedTurnStarts.length - preserveRecentCompletedTurns];
}

function pruneHistoryMediaReferenceText(text: string, result: HistoryImagePruneResult): string {
  return text.replace(mediaReferenceFileTagPattern, () => {
    result.prunedTextReferences += 1;
    return prunedHistoryMediaReferenceMarker;
  });
}

function isMutableMessage(value: unknown): value is MutableMessage {
  return Boolean(value && typeof value === "object");
}

function isImageBlock(value: unknown): value is ImageLikeBlock {
  return Boolean(value && typeof value === "object" && (value as { type?: unknown }).type === "image");
}

function isTextBlock(value: unknown): value is { type: "text"; text: string } {
  return Boolean(
    value
      && typeof value === "object"
      && (value as { type?: unknown }).type === "text"
      && typeof (value as { text?: unknown }).text === "string"
  );
}

function estimateImageBase64Bytes(block: ImageLikeBlock): number {
  const direct = typeof block.data === "string" ? block.data : "";
  const source = isRecord(block.source) && typeof block.source.data === "string" ? block.source.data : "";
  return base64ByteLength(direct || source);
}

function base64ByteLength(value: string): number {
  const cleaned = value.replace(/\s/g, "");
  if (!cleaned) return 0;
  const payload = cleaned.startsWith("data:") ? cleaned.slice(cleaned.indexOf(",") + 1) : cleaned;
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object");
}
