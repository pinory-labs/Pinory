import { sessionImagePreview } from "../shared/session-image-reference.ts";

type ImageLikeBlock = {
  type?: unknown;
  data?: unknown;
  source?: unknown;
};

export function stripImageDataForTransport(value: unknown): unknown {
  const preview = sessionImagePreview(value);
  if (preview) return preview;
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
      const preview = sessionImagePreview(item);
      if (preview) {
        next = preview;
      } else if (isImageBlock(item) && hasEmbeddedImageData(item)) {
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
};

type TransportSessionTreeNode = {
  entry: unknown;
  children: TransportSessionTreeNode[];
  skipped?: number;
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
  while (source.children.length === 1) {
    source = source.children[0];
    skipped += 1;
  }
  const entry = stripImageDataForTransport(source.entry);
  if (entry && typeof entry === "object" && !Array.isArray(entry)) delete (entry as Record<string, unknown>).label;
  return {
    source,
    target: {
      entry,
      children: [],
      ...(skipped > 0 ? { skipped } : {})
    }
  };
}

function isImageBlock(value: unknown): value is ImageLikeBlock {
  return Boolean(value && typeof value === "object" && (value as { type?: unknown }).type === "image");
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
