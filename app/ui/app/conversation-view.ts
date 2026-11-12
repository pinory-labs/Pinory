import type { ChatMessage, ChatMessageBlock } from "./types";
import type { AssistantProcessViewEntry, ToolActivityItem } from "./tool-activity";

// A presentation snapshot, separate from the session and connection owners.
// Renderers never call the controller to derive state while rendering a row.
export type ConversationBlockView = {
  block: ChatMessageBlock;
  index: number;
  mediaUrl: string;
  referenceable: boolean;
  language: string;
  copied: boolean;
};

export type ConversationItemView = {
  key: string;
  visible: boolean;
  divider: boolean;
} & (
  | { kind: "block"; content: ConversationBlockView }
  | { kind: "toolGroup"; items: ToolActivityItem[] }
  | { kind: "processGroup"; active: boolean; expanded: boolean | undefined; entries: AssistantProcessViewEntry[] }
);

export type ConversationMessageView = {
  message: ChatMessage;
  className: string;
  blocks: ConversationBlockView[];
  items: ConversationItemView[];
  compact: boolean;
  compactText: string;
  header: string | null;
  toolItems: ToolActivityItem[];
  completedProcess: { expanded: boolean; label: string } | null;
  error: { title: string; detail: string } | null;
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
