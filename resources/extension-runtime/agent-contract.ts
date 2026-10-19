/** Session choice, presentation and tool access are independent. */
export type AgentSessionTarget =
  | { mode: "app"; key: string; title?: string }
  | { mode: "existing"; id: string }
  | { mode: "current" }
  | { mode: "temporary" };
export type AgentRequestOptions = {
  session?: AgentSessionTarget;
  output?: "full" | "text" | "final";
  /** Omit to use tools enabled for the project Agent or target session; false disables them; a list only narrows access. */
  tools?: false | string[];
  context?: unknown;
};
export type AgentToolCall = {
  id: string; name: string; status: "running" | "completed" | "failed";
  parentToolCallId?: string; arguments?: unknown; result?: unknown;
};
export type AgentWorkProgress = {
  event: string; text?: string; messageId?: string; toolCallId?: string; toolName?: string;
  parentToolCallId?: string; arguments?: unknown; result?: unknown; isError?: boolean;
};
export type AgentWork = {
  id: string; originId?: string; sessionId?: string; temporary: boolean;
  output: "full" | "text" | "final";
  status: "queued" | "running" | "cancelling" | "cancelled" | "completed" | "failed";
  context: unknown; text: string; sequence: number;
  result?: unknown; error?: string; progress?: AgentWorkProgress;
  toolCalls?: AgentToolCall[]; expiresAt?: number;
};
