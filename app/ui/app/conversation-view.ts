import type { ChatMessage, ChatMessageBlock } from "./types";
import type { AssistantProcessViewEntry, ToolActivityItem } from "./tool-activity";
import type { ModelFailureDetail } from "./model-failure";

// A presentation snapshot, separate from the session and connection owners.
// Renderers never call the controller to derive state while rendering a row.
export type ConversationBlockView = {
  block: ChatMessageBlock;
  index: number;
  mediaUrl: string;
  imageFileHref?: string;
  imageAlt?: string;
  referenceable: boolean;
  language: string;
  copied: boolean;
};

// Match the original path emitted by the message projection. A generic image
// or a model snapshot is not evidence that a particular attachment is shown.
function imagePreviewPath({ block, mediaUrl }: ConversationBlockView): string | undefined {
  if (mediaUrl && block.type === "image" && block.source?.type === "url") return block.source.url;
}

export function userMessageBlockViews(views: ConversationBlockView[]): ConversationBlockView[] {
  const previewPaths = new Set<string>();
  for (const view of views) {
    const path = imagePreviewPath(view);
    if (path) previewPaths.add(path);
  }
  if (!previewPaths.size) return views;

  const labels = new Map<string, string>();
  const visible = views.filter(({ block }) => {
    if (block.type !== "attachment" || !block.path || !previewPaths.has(block.path)) return true;
    labels.set(block.path, block.name);
    return false;
  });
  if (!labels.size) return views;
  return visible.map(view => {
    const path = imagePreviewPath(view);
    const imageAlt = path ? labels.get(path) : undefined;
    return imageAlt ? { ...view, imageAlt } : view;
  });
}

export type ConversationItemView = {
  key: string;
  visible: boolean;
  divider: boolean;
} & (
  | { kind: "block"; content: ConversationBlockView }
  | { kind: "toolGroup"; items: ToolActivityItem[] }
  | { kind: "processGroup"; active: boolean; expanded: boolean | undefined; inline?: boolean; entries: AssistantProcessViewEntry[]; liveToolEntryKey?: string }
);

export type ConversationMessageView = {
  message: ChatMessage;
  className: string;
  blocks: ConversationBlockView[];
  items: ConversationItemView[];
  standaloneProcess: boolean;
  header: string | null;
  toolItems: ToolActivityItem[];
  completedProcess: { expanded: boolean; label: string } | null;
  error: { title: string; attempts: ModelFailureDetail[] } | null;
  footer: { label: string; speech: boolean; speaking: boolean } | null;
  copied: boolean;
  editable: boolean;
  editDisabled: boolean;
  forkable: boolean;
  collapsible: boolean;
  expanded: boolean;
};

export type ConversationActions = {
  onFile: (href: string) => void;
  onImage: (block: Extract<ChatMessageBlock, { type: "image" }>) => void;
  onReference: (block: ChatMessageBlock) => void;
  onCopyCode: (message: ChatMessage, block: Extract<ChatMessageBlock, { type: "code" }>, index: number) => void;
  onCopy: (message: ChatMessage) => void;
  onEdit: (message: ChatMessage) => void;
  onFork: (message: ChatMessage) => void;
  onExpandUser: (message: ChatMessage) => void;
  onExpandProcess: (message: ChatMessage) => void;
  onExpandProcessGroup: (message: ChatMessage, index: number, expanded: boolean) => void;
  onSpeech: (message: ChatMessage) => void;
  onToggleTool: (id: string) => void;
};
