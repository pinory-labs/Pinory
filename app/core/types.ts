import type { ExecutionMode } from "../shared/execution-mode.ts";
import type { ApprovalMode } from "../shared/permission-categories.ts";
import type { MediaTaskSummary } from "../shared/media-task-summary.ts";
import type { ExtensionDataScope, ExtensionInstallationScope } from "../shared/extension-scope.ts";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };


export type RpcCommand =
  | { id?: string; type: "prompt"; message: string; images?: UiImageContent[]; readProjectImages?: boolean; streamingBehavior?: "steer" | "followUp"; targetId?: string | null; clientTurnId?: string; clientMessageId?: string; promptProvider?: string; promptModelId?: string; promptThinkingLevel?: string; capabilities?: UiPreparedCapability[]; compressOldToolResults?: boolean }
  | { id?: string; type: "steer"; message: string; images?: UiImageContent[]; readProjectImages?: boolean; clientTurnId?: string; clientMessageId?: string; compressOldToolResults?: boolean }
  | { id?: string; type: "follow_up"; message: string; images?: UiImageContent[]; readProjectImages?: boolean; clientTurnId?: string; clientMessageId?: string; compressOldToolResults?: boolean }
  | { id?: string; type: "set_context_pruning"; enabled: boolean }
  | { id?: string; type: "abort" }
  | { id?: string; type: "clear_session_context" }
  | { id?: string; type: "new_session"; parentSession?: string }
  | { id?: string; type: "get_state" }
  | { id?: string; type: "get_available_models" }
  | { id?: string; type: "set_model"; provider: string; modelId: string }
  | { id?: string; type: "cycle_model" }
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
  | { id?: string; type: "navigate_tree"; targetId: string; summarize?: boolean; customInstructions?: string }
  | { id?: string; type: "abort_branch_summary" }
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
  [key: string]: JsonValue | undefined;
};

export type AgentStatus = "starting" | "ready" | "stopped" | "error";

export type HealthResponse = {
  ok: boolean;
  status: AgentStatus;
  piVersion?: string;
  agentDir: string;
  error?: string;
};

export type UiProject = {
  id: string;
  name: string;
  path: string;
  summary: string;
  executionMode?: ExecutionMode;
  managedStorage?: true;
};

export type UiProjectFile = {
  name: string;
  type: "file" | "folder" | "symlink";
  depth: number;
  path: string;
  size?: number;
  modifiedAt?: string;
  extension?: string;
  hidden?: boolean;
  canDelete: boolean;
  canWrite?: boolean;
  hasChildren?: boolean;
};

export type UiResourceItem = {
  name: string;
  scope: "builtin" | "global" | "project";
  type: "skill" | "prompt" | "extension";
  path: string;
  displayPath?: string;
  enabled: boolean;
  extensionLevel?: "system" | "global" | "project";
  canEnableGlobally?: boolean;
  canEnableForProject?: boolean;
  canUninstall?: boolean;
  systemPlugin?: boolean;
  globalEnabled?: boolean;
  projectEnabled?: boolean;
  globalConfigured?: boolean;
  projectConfigured?: boolean;
  globalBackgroundEnabled?: boolean;
  projectBackgroundEnabled?: boolean;
  projectBackgroundConfigured?: boolean;
  description?: string;
  pluginId?: string;
  compatibilityError?: string;
  manifest?: UiExtensionManifest;
  config?: UiExtensionConfigState;
  mcpWorkers?: UiMcpWorker[];
};

export type UiMcpWorker = {
  serverName: string;
  transport: UiMcpServerTransport;
  pid?: number;
  startedAt: string;
  status: "starting" | "running" | "stopping" | "stopped" | "crashed";
  lastError?: string;
  recentStderr?: string;
};

export type UiExtensionManifest = {
  toolDisplayLocales?: Record<string, import("../shared/extension-display.ts").DisplayLocales>;
  displayLocales?: import("../shared/extension-display.ts").DisplayLocales;
  executionRequirements?: import('../../resources/extension-runtime/package-contract.ts').ExecutionRequirements;
  id: string;
  name?: string;
  description?: string;
  version?: string;
  lifecycle: UiPluginLifecycle;
  format: "plugin" | "app" | "none";
  manifestPath?: string;
  skills: string[];
  /** Named private data roots, filtered by installation scope at authorization time. */
  dataScopes: ExtensionDataScope[];
  installationScope?: ExtensionInstallationScope;
  runtimeEntries: string[];
  projectServices: Record<string, UiExtensionProjectService>;
  serverApis: Record<string, UiExtensionServerApi>;
  configPanel?: UiPluginConfigPanel;
  uiPanels: UiPluginPanel[];
  secrets?: UiPluginSecrets;
  secretProvider?: UiPluginSecretProvider;
  mcp?: UiPluginMcpManifest;
  channels: Record<string, UiPluginChannel>;
  contracts?: Record<string, string[]>;
  toolMetadata: Record<string, UiPluginToolMetadata>;
  activation?: UiPluginActivation;
  capabilitySets: UiPluginCapabilitySet[];
  configSchema?: JsonValue;
  uiHints: Record<string, UiPluginConfigUiHint>;
};

export type UiPluginSecrets = {
  permissions: UiPluginSecretPermission[];
};

export type UiPluginSecretPermission = {
  secretRef?: UiSecretRef;
  secretRefConfig?: string;
  secretRefProvider?: string;
  actions: string[];
};

export type UiResolvedPluginSecrets = {
  permissions: Array<{
    secretRef?: UiSecretRef;
    provider?: string;
    actions: string[];
  }>;
};

export type UiSecretRef = {
  source: "provider";
  provider: string;
  id: string;
};

export type UiPluginSecretProvider = {
  provider: string;
  entry: string;
  factory: string;
};

export type UiPluginPanel = {
  placement: "right";
  id: string;
  label: string;
  entry: string;
  icon?: string;
  order: number;
};

export type UiPluginLifecycle = "static" | "lazy" | "project";

export type UiExtensionProjectService = {
  entry: string;
  /** Reference to a declared HTTP business backend; start/run/stop are paths. */
  api?: string;
  start: string;
  stop?: string;
  network?: "allow" | "deny";
  mode?: "continuous" | "scheduled";
  run?: string;
};

export type UiExtensionServerApi = {
  entry: string;
  handler: string;
  transport?: "json" | "http";
  process?: ExtensionBackendProcess;
  /** Node export accepting an HTTP upgrade. Process backends handle upgrades themselves. */
  websocket?: string;
};

/** Any language can serve this HTTP contract; language is an environment hint, not a permission. */
export type ExtensionBackendProcess = {
  /** Package-relative launch file. The child process still runs from the project root. */
  entry: string;
  /** Optional interpreter or command from the managed environment/PATH. Omit for native binaries. */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  environment?: import("../../resources/extension-runtime/runtime-manager.mjs").RuntimeEnvironmentDeclaration;
  readyTimeoutMs?: number;
};

export type ExtensionMcpAdapter = {
  api: string;
  tools: Array<UiMcpToolConfig & { path: string }>;
};

export type UiPluginChannel = {
  label?: string;
  description?: string;
};

export type UiPluginToolMetadata = {
  optional?: boolean;
  aliases?: string[];
  authProviders?: string[];
};

export type UiPluginActivation = {
  onStartup?: boolean;
  onProviders?: string[];
  onAgentHarnesses?: string[];
  onCommands?: string[];
  onChannels?: string[];
  onRoutes?: string[];
  onConfigPaths?: string[];
  onCapabilities?: Array<"provider" | "channel" | "tool" | "hook">;
};

export type UiPluginCapabilitySet = {
  id: string;
  label?: string;
  description?: string;
  skills: string[];
  mcpServers: string[];
  tools: string[];
};

export type UiPluginConfigPanel = import("../shared/extension-config.ts").ExtensionConfigPanel;

export type UiPluginMcpManifest = {
  servers: Record<string, UiMcpServerConfig>;
};

export type UiMcpServerTransport = "stdio" | "sse" | "streamable-http";

export type UiMcpServerConfig = {
  transport: UiMcpServerTransport;
  /** Package-owned standard HTTP MCP handler (alternative to a network URL). */
  entry?: string;
  handler?: string;
  /** Package handler needs authority outside its isolated workspace. */
  requiresProjectHost?: boolean;
  adapter?: ExtensionMcpAdapter;
  protocolVersion?: "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25" | "2026-07-28";
  command?: string;
  environment?: import("../../resources/extension-runtime/runtime-manager.mjs").RuntimeEnvironmentDeclaration;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  connectionTimeoutMs?: number;
  requestTimeoutMs?: number;
  toolTimeouts?: Record<string, number>;
  idleTimeoutMs?: number;
  restartMaxAttempts?: number;
  restartBackoffMs?: number;
  tools?: UiMcpToolConfig[];
};

export type UiMcpToolConfig = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: JsonValue;
  _meta?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};

export type UiPluginConfigUiHint = import("../shared/extension-config.ts").ExtensionConfigHint;

export type UiExtensionConfigState = import("../shared/extension-config.ts").ExtensionConfigState<JsonValue>;

export type UiSkillItem = {
  ownerExtensionId?: string;
  id?: string;
  name: string;
  description: string;
  filePath: string;
  displayPath?: string;
  baseDir: string;
  disableModelInvocation: boolean;
  sourceInfo: {
    source?: string;
    scope?: "builtin" | "user" | "project" | "temporary";
  };
};

export type UiCapabilityKind = "skill" | "plugin" | "app" | "tool-set";
export type UiCapabilityAvailability = "available" | "plugin-disabled" | "metadata-pending" | "unavailable";

export type UiCapability = {
  extensionKind?: "app" | "plugin";
  id: string;
  kind: UiCapabilityKind;
  label: string;
  description: string;
  skillName?: string;
  pluginId?: string;
  pluginEnabled?: boolean;
  manualOnly: boolean;
  toolSets: string[];
  availability: UiCapabilityAvailability;
};

export type UiPreparedCapability = {
  id: string;
  kind: UiCapabilityKind;
  label: string;
  skillName?: string;
  toolNames: string[];
};

export type UiToolEntry = {
  name: string;
  description: string;
  active: boolean;
};

export type UiConfigSummary = {
  projectRoot: string;
  resourcesDir: string;
  userDataDir: string;
  agentDir: string;
  projectDir: string;
  executionMode: ExecutionMode;
  approvalMode: ApprovalMode;
  approvalTimeoutMs: number;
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
  agentId?: string;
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
  compaction?: { tokensBefore?: number };
  originalToolChars?: number;
  id: string;
  entryId?: string;
  seq?: number;
  role: "user" | "assistant" | "tool" | "system";
  content?: UiMessageContent;
  text: string;
  blocks?: UiMessageBlock[];
  time?: string;
  timestamp?: string;
  provider?: string;
  model?: string;
  api?: string;
  stopReason?: string;
  errorMessage?: string;
  toolName?: string;
  toolCallId?: string;
  clientTurnId?: string;
  clientMessageId?: string;
  isError?: boolean;
  usage?: UiMessageUsage;
  mediaTask?: MediaTaskSummary;
};

export type UiMessageContent = string | UiMessageContentBlock[];

export type UiMessageContentBlock =
  | UiTextContent
  | UiMessageImageContent
  | UiThinkingContent
  | UiToolCallContent;

export type UiTextPhase = "commentary" | "final_answer";

export type UiTextContent = { type: "text"; text: string; phase?: UiTextPhase };

export type UiMessageImageContent = {
  type: "image";
  source?: {
    type: "base64" | "url";
    media_type?: string;
    data?: string;
    url?: string;
  };
  data?: string;
  mimeType?: string;
};

export type UiThinkingContent = { type: "thinking"; thinking: string };

export type UiToolCallContent = { type: "toolCall"; toolCallId: string; toolName: string; input: Record<string, JsonValue> };

export type UiMessageBlock =
  | UiTextContent
  | UiMessageImageContent
  | UiThinkingContent
  | UiToolCallContent;

export type UiMessageUsage = {
  cacheStatus?: import("../shared/cache-usage.ts").CacheStatus;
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
  limit: number;
  hasMoreBefore: boolean;
  nextCursor?: string;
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
  projectId: string;
  sessions: UiSession[];
  files: UiProjectFile[];
  messages: UiMessage[];
  messagePage: UiMessagePage;
};
