import { estimateBase64DecodedBytes, estimateDataUrlDecodedBytes } from "../shared/media-policy.ts";

const prunedHistoryImageMarker =
  "[image data removed from older history; use recent attachment paths when needed]";
const prunedHistoryMediaReferenceMarker =
  "[media reference removed from older history]";

const preserveRecentCompletedTurns = 3;
const mediaReferenceFileTagPattern =
  /<file\s+name="[^"]+\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|mp4|webm|mov|m4v|ogv|mp3|wav|m4a|aac|ogg|oga|opus|weba|flac)"[^>]*>[\s\S]*?<\/file>/gi;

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

export function stripImageDataForTransport(value: unknown): unknown {
  if (isImageBlock(value) && hasEmbeddedImageData(value)) {
    return { type: "text", text: "[image available through its media reference]" };
  }
  if (!isTransportContainer(value)) return value;

  const root: unknown[] | Record<string, unknown> = Array.isArray(value) ? [] : {};
  const seen = new WeakSet<object>([value]);
  const pending: Array<{
    source: unknown[] | Record<string, unknown>;
    target: unknown[] | Record<string, unknown>;
  }> = [{ source: value, target: root }];

  while (pending.length > 0) {
    const frame = pending.pop();
    if (!frame) break;
    for (const [key, item] of Object.entries(frame.source)) {
      let next: unknown = item;
      if (isImageBlock(item) && hasEmbeddedImageData(item)) {
        next = { type: "text", text: "[image available through its media reference]" };
      } else if (isTransportContainer(item)) {
        if (seen.has(item)) {
          next = "[repeated object omitted from transport]";
        } else {
          seen.add(item);
          const nextContainer: unknown[] | Record<string, unknown> = Array.isArray(item) ? [] : {};
          next = nextContainer;
          pending.push({ source: item, target: nextContainer });
        }
      }
      if (Array.isArray(frame.target)) {
        frame.target[Number(key)] = next;
      } else {
        frame.target[key] = next;
      }
    }
  }

  return root;
}

type SessionTreeLike = {
  entry: unknown;
  children: SessionTreeLike[];
  label?: string;
  labelTimestamp?: string;
};

type TransportSessionTreeNode = {
  entry: unknown;
  children: TransportSessionTreeNode[];
  skipped?: number;
  label?: string;
  labelTimestamp?: string;
};

export function projectSessionTreeForTransport(value: unknown): unknown {
  if (!Array.isArray(value) || !value.every(isSessionTreeLike)) {
    return stripImageDataForTransport(value);
  }

  const roots: TransportSessionTreeNode[] = [];
  const pending: Array<{ source: SessionTreeLike; target: TransportSessionTreeNode }> = [];
  for (const root of value) {
    const projected = projectLinearSessionTreeNode(root);
    roots.push(projected.target);
    pending.push(projected);
  }

  while (pending.length > 0) {
    const frame = pending.pop();
    if (!frame) break;
    for (const child of frame.source.children) {
      const projected = projectLinearSessionTreeNode(child);
      frame.target.children.push(projected.target);
      pending.push(projected);
    }
  }

  return roots;
}

function projectLinearSessionTreeNode(node: SessionTreeLike): {
  source: SessionTreeLike;
  target: TransportSessionTreeNode;
} {
  let source = node;
  let skipped = 0;
  while (!source.label && source.children.length === 1) {
    source = source.children[0];
    skipped += 1;
  }
  return {
    source,
    target: {
      entry: stripImageDataForTransport(source.entry),
      children: [],
      ...(source.label ? { label: source.label, labelTimestamp: source.labelTimestamp } : {}),
      ...(skipped > 0 ? { skipped } : {})
    }
  };
}

export function pruneHistoryImageBlocks(messages: unknown, options: { pruneAllImages?: boolean } = {}): HistoryImagePruneResult {
  const result: HistoryImagePruneResult = {
    changed: false,
    prunedBlocks: 0,
    prunedBase64Bytes: 0,
    prunedTextReferences: 0
  };
  if (!Array.isArray(messages)) return result;

  const pruneBeforeIndex = resolvePruneBeforeIndex(messages);
  if (pruneBeforeIndex < 0 && !options.pruneAllImages) return result;

  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex];
    if (!isMutableMessage(message)) continue;
    const canPruneText = messageIndex < pruneBeforeIndex && (message.role === "user" || message.role === "toolResult");
    const canPruneImages = options.pruneAllImages || canPruneText;
    if (!canPruneText && !canPruneImages) continue;

    if (typeof message.content === "string") {
      if (!canPruneText) continue;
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
        if (!canPruneText) continue;
        const pruned = pruneHistoryMediaReferenceText(block.text, result);
        if (pruned !== block.text) {
          nextContent ??= message.content.slice();
          nextContent[blockIndex] = { ...block, text: pruned };
          result.changed = true;
        }
        continue;
      }
      if (!canPruneImages || !isImageBlock(block) || !hasEmbeddedImageData(block)) continue;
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
  const value = direct || source;
  return value.startsWith("data:") ? estimateDataUrlDecodedBytes(value) : estimateBase64DecodedBytes(value);
}

function hasEmbeddedImageData(block: ImageLikeBlock): boolean {
  if (typeof block.data === "string" && block.data.length > 0) return true;
  return isRecord(block.source) && block.source.type === "base64" && typeof block.source.data === "string" && block.source.data.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object");
}

function isTransportContainer(value: unknown): value is unknown[] | Record<string, unknown> {
  return Array.isArray(value) || isRecord(value);
}

function isSessionTreeLike(value: unknown): value is SessionTreeLike {
  return isRecord(value) && "entry" in value && Array.isArray(value.children);
}
