import type { AgentSession, AgentSessionEvent, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";

export interface ContextUsage {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

export type ModelLike = Model<Api>;

export interface ToolInfo {
  name: string;
  description?: string;
  parameters?: unknown;
}

export interface NavigateTreeResult {
  editorText?: string;
  cancelled: boolean;
  aborted?: boolean;
}

export type AgentSessionLike = AgentSession & {
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  readonly autoCompactionEnabled: boolean;
  readonly autoRetryEnabled: boolean;
  readonly model: ModelLike | undefined;
  readonly modelRuntime: { getModel: (provider: string, modelId: string) => ModelLike | undefined };
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  readonly agent: AgentSession["agent"] & { state?: { systemPrompt?: string; thinkingLevel?: string } };
  readonly messages: unknown[];

  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
  bindExtensions(bindings: Record<string, never>): Promise<void>;
  dispose(): void;
  prompt(text: string, options?: {
    expandPromptTemplates?: boolean;
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    source?: "interactive" | "rpc" | "extension";
    streamingBehavior?: "steer" | "followUp";
  }): Promise<void>;
  abort(): Promise<void>;
  setModel(model: ModelLike): Promise<void>;
  navigateTree(targetId: string, options?: { summarize?: boolean }): Promise<NavigateTreeResult>;
  setThinkingLevel(level: string): void;
  compact(customInstructions?: string): Promise<unknown>;
  setAutoCompactionEnabled(enabled: boolean): void;
  setAutoRetryEnabled(enabled: boolean): void;
  steer(text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): ReturnType<AgentSession["steer"]>;
  followUp(text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): ReturnType<AgentSession["followUp"]>;
  getAllTools(): ToolInfo[];
  getActiveToolNames(): string[];
  setActiveToolsByName(names: string[]): void;
  abortCompaction(): void;
  abortRetry(): void;
  abortBash(): void;
  getContextUsage(): ContextUsage | undefined;
};
