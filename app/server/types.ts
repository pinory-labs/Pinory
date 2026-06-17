export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type RpcCommand =
  | { id?: string; type: "prompt"; message: string; images?: UiImageContent[]; streamingBehavior?: "steer" | "followUp" }
  | { id?: string; type: "steer"; message: string; images?: UiImageContent[] }
  | { id?: string; type: "follow_up"; message: string; images?: UiImageContent[] }
  | { id?: string; type: "abort" }
  | { id?: string; type: "new_session"; parentSession?: string }
  | { id?: string; type: "get_state" }
  | { id?: string; type: "set_model"; provider: string; modelId: string }
  | { id?: string; type: "cycle_model" }
  | { id?: string; type: "get_available_models" }
  | { id?: string; type: "set_thinking_level"; level: string }
  | { id?: string; type: "cycle_thinking_level" }
  | { id?: string; type: "set_steering_mode"; mode: "all" | "one-at-a-time" }
  | { id?: string; type: "set_follow_up_mode"; mode: "all" | "one-at-a-time" }
  | { id?: string; type: "compact"; customInstructions?: string }
  | { id?: string; type: "abort_compaction" }
  | { id?: string; type: "set_auto_compaction"; enabled: boolean }
  | { id?: string; type: "set_auto_retry"; enabled: boolean }
  | { id?: string; type: "abort_retry" }
  | { id?: string; type: "bash"; command: string; excludeFromContext?: boolean }
  | { id?: string; type: "abort_bash" }
  | { id?: string; type: "get_session_stats" }
  | { id?: string; type: "export_html"; outputPath?: string }
  | { id?: string; type: "switch_session"; sessionPath: string }
  | { id?: string; type: "fork"; entryId: string }
  | { id?: string; type: "navigate_tree"; targetId: string }
  | { id?: string; type: "clone" }
  | { id?: string; type: "get_session_tree" }
  | { id?: string; type: "get_branch_messages" }
  | { id?: string; type: "get_fork_messages" }
  | { id?: string; type: "get_last_assistant_text" }
  | { id?: string; type: "get_messages" }
  | { id?: string; type: "get_commands" }
  | { id?: string; type: "get_tools" }
  | { id?: string; type: "set_tools"; toolNames: string[] }
  | { id?: string; type: "set_session_name"; name: string };

export type RpcResponse = {
  id?: string;
  type: "response";
  command: string;
  success: boolean;
  data?: JsonValue;
  error?: string;
};

export type RpcEvent = {
  type: string;
  [key: string]: JsonValue;
};

export type AgentStatus = "starting" | "ready" | "stopped" | "error";

export type HealthResponse = {
  ok: boolean;
  status: AgentStatus;
  piVersion?: string;
  cwd: string;
  agentDir: string;
  sessionDir: string;
  error?: string;
};

export type UiProject = {
  id: string;
  name: string;
  path: string;
  summary: string;
};

export type UiProjectFile = {
  name: string;
  type: "file" | "folder";
  depth: number;
  path: string;
  meta?: string;
};

export type UiResourceItem = {
  name: string;
  scope: "builtin" | "global" | "project";
  type: "skill" | "prompt" | "extension";
  path: string;
  enabled: boolean;
  globalEnabled?: boolean;
  projectEnabled?: boolean;
  description?: string;
};

export type UiSkillItem = {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  disableModelInvocation: boolean;
  sourceInfo: {
    source?: string;
    scope?: "builtin" | "user" | "project" | "temporary";
  };
};

export type UiToolEntry = {
  name: string;
  description: string;
  active: boolean;
};

export type UiFilePreview = {
  kind: "text" | "image" | "audio" | "pdf" | "docx" | "binary";
  path: string;
  name: string;
  size: number;
  mime: string;
  language: string;
  content?: string;
  contentBase64?: string;
  truncated?: boolean;
  message?: string;
};

export type UiConfigSummary = {
  projectRoot: string;
  resourcesDir: string;
  userDataDir: string;
  agentDir: string;
  projectDir: string;
  globalSettingsPath: string;
  projectSettingsPath: string;
  modelsPath: string;
  hasGlobalSettings: boolean;
  hasProjectSettings: boolean;
  hasModels: boolean;
};

export type UiPromptFile = {
  label: string;
  path: string;
  scope: "builtin" | "global" | "project";
  exists: boolean;
  content: string;
};

export type UiSession = {
  id: string;
  projectId: string;
  title: string;
  time: string;
  branch: string;
  depth: number;
  parentSessionId?: string;
  path?: string;
};

export type UiMessage = {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  blocks?: UiMessageBlock[];
  time?: string;
  provider?: string;
  model?: string;
  api?: string;
  stopReason?: string;
  errorMessage?: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  usage?: UiMessageUsage;
};

export type UiMessageBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "toolCall"; toolCallId: string; toolName: string; input: Record<string, JsonValue> };

export type UiMessageUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost?: {
    total: number;
  };
};

export type UiMessagePage = {
  messages: UiMessage[];
  total: number;
  offset: number;
  limit: number;
  hasMoreBefore: boolean;
};

export type UiImageContent = {
  type: "image";
  data: string;
  mimeType: string;
};

export type UiSessionStats = {
  totalMessages: number;
  userMessages: number;
  assistantMessages: number;
  toolResults: number;
  estimatedTokens: number;
  contextPercentage?: number;
};

export type BootstrapResponse = {
  health: HealthResponse;
  projects: UiProject[];
  sessions: UiSession[];
  files: UiProjectFile[];
  messages: UiMessage[];
  messagePage: UiMessagePage;
};
