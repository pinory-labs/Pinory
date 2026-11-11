import { type TurnPlanState } from "../../shared/turn-plan";
import type { ChatMessage, ChatMessageBlock, ModelCapabilityKind, ModelConfigModel, ModelConfigProvider, ThinkingLevelId } from "./types";

export type BranchTreeRow = {
  id: string;
  label: string;
  role: string | null;
  skipped: number;
  isLast: boolean;
  parentLines: boolean[];
  isActive: boolean;
  isOnPath: boolean;
};

export type VoiceControlsHandle = {
  speak: (text: string, key?: string) => Promise<boolean>;
  stopSpeech: () => void;
  activeSpeechKey: string;
};

export type ProjectDeleteMode = "keepData" | "deleteData";

export type SendThinkingLevelId = "auto" | ThinkingLevelId;

export type ModelManagerTab = "chat" | ModelCapabilityKind;

export type ExecutableCapabilityKind = Exclude<ModelCapabilityKind, "embedding">;

export type CapabilityQuickModelOption = {
  key: string;
  label: string;
};

export type ImageViewerState = {
  src: string;
  downloadUrl: string;
  name: string;
  path: string;
  mimeType: string;
  size: number | null;
  naturalWidth: number;
  naturalHeight: number;
  zoom: number;
  fitMode: boolean;
};

export type PluginTransactionSummary = {
  phases?: Array<{
    name: string;
    status: "completed" | "failed" | "skipped";
    error?: string;
  }>;
};

export type CapabilityQuickItem = {
  kind: ExecutableCapabilityKind;
  label: string;
  enabled: boolean;
  configured: boolean;
  defaultModel: string;
  statusLabel: string;
  modelOptions: CapabilityQuickModelOption[];
};

export type SendThinkingLevelOption = {
  id: SendThinkingLevelId;
  label: string;
  description: string;
};

export type TurnPlanView = TurnPlanState & { finished: boolean };

export type RuntimeEventPayload = {
  assistantDelta?: boolean;
  cleared?: boolean;
  type?: string;
  stats?: unknown;
  sessionId?: unknown;
  reason?: unknown;
  changedAt?: unknown;
  sessionSource?: unknown;
  message?: unknown;
  messages?: unknown;
  assistantMessageEvent?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  partialResult?: unknown;
  result?: unknown;
  errorMessage?: unknown;
  aborted?: unknown;
  attempt?: unknown;
  maxAttempts?: unknown;
  delayMs?: unknown;
  stage?: unknown;
  success?: unknown;
  source?: unknown;
  eventSeq?: unknown;
  eventStreamId?: unknown;
  latestEventSeq?: unknown;
  replayed?: boolean;
  replayReset?: boolean;
};

export type StreamingState = {
  isStreaming: boolean;
  streamingMessage: ChatMessage | null;
};

export type StreamAction =
  | { type: "start" }
  | { type: "update"; message: ChatMessage }
  | { type: "end" }
  | { type: "reset" };

export type NormalizeEventMessageOptions = {
  cacheDisplayBlocks?: boolean;
};

export type PluginConfigGroup = {
  id: string;
  label: string;
};

export type ModelPatternOption = {
  value: string;
  label: string;
  provider: string;
  providerLabel: string;
  kind?: ModelManagerTab;
};

export type PreparedPromptImage = {
  type: "image";
  data: string;
  mimeType: string;
};

export type PreparedPromptMessage = {
  message: string;
  images: PreparedPromptImage[];
  optimizedCount: number;
  skippedCount: number;
  recentMediaCount: number;
};

export type RecentMediaReference = {
  kind: "image" | "video";
  path: string;
  name: string;
};

export type PromptImageReferenceMatch = {
  path: string;
  start: number;
  end: number;
  escapeXml: boolean;
};

export type PreparedPromptImageReference = {
  path: string;
  replacement: string;
  image: PreparedPromptImage | null;
  optimized: boolean;
  skipped: boolean;
};

export type ChatProviderTreeItem = {
  key: string;
  label: string;
  provider: ModelConfigProvider | null;
  models: ModelConfigModel[];
};

export type TextMessageBlock = Extract<ChatMessageBlock, { type: "text" }>;

export type ImageMessageBlock = Extract<ChatMessageBlock, { type: "image" }>;

export type VideoMessageBlock = Extract<ChatMessageBlock, { type: "video" }>;

export type ToolCallMessageBlock = Extract<ChatMessageBlock, { type: "toolCall" }>;
