import type { ExecutionMode } from "../../shared/execution-mode.ts";
import type { ApprovalMode } from "../../shared/permission-categories.ts";
import type { ExtensionDataScope } from "../../shared/extension-scope.ts";
import type { MediaTaskSummary } from "../../shared/media-task-summary";
import type { ProjectAgent, WorkspaceShellPolicy } from "../../shared/agents.ts";

export type SettingsPageKey = "modelManager" | "skillManager" | "account" | "appearance" | "agent" | "applications" | "permissions" | "projectStorage";

export type DialogKey =
  | "newSession"
  | "fork"
  | "compact"
  | null;

export type TopPanelKey = "branches" | "system";

export type Project = {
  id: string;
  name: string;
  path: string;
  summary: string;
  executionMode?: ExecutionMode;
  managedStorage?: true;
};

export type Session = {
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

export type ProjectFile = {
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

export type GitReviewFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

export type GitReviewFile = {
  path: string;
  previousPath?: string;
  status: GitReviewFileStatus;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  additions: number;
  deletions: number;
  binary: boolean;
};

export type TurnReviewFile = {
  undoToken?:string;
  undone?:boolean;
  path: string;
  operation: "edited" | "written" | "mixed";
  additions: number;
  deletions: number;
  truncated: boolean;
};

export type TurnReviewSummary = {
  sessionId: string;
  files: TurnReviewFile[];
  additions: number;
  deletions: number;
  truncated: boolean;
  error?: string;
};

export type GitReviewSummary = {
  repository: boolean;
  files: GitReviewFile[];
  additions: number;
  deletions: number;
  error?: string;
};

export type ResourceItem = {
  globalBackgroundEnabled?: boolean;
  projectBackgroundEnabled?: boolean;
  projectBackgroundConfigured?: boolean;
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
  description?: string;
  pluginId?: string;
  compatibilityError?: string;
  manifest?: PluginManifest;
  config?: PluginConfigState;
  mcpWorkers?: McpWorker[];
};

export type McpWorker = {
  serverName: string;
  transport: McpServerTransport;
  pid?: number;
  startedAt: string;
  status: "starting" | "running" | "stopping" | "stopped" | "crashed";
  lastError?: string;
  recentStderr?: string;
};

export type PluginManifest = {
  languages?: string[];
  toolDisplayLocales?: Record<string, import("../../shared/extension-display.ts").DisplayLocales>;
  displayLocales?: import("../../shared/extension-display.ts").DisplayLocales;
  id: string;
  dataScopes?: ExtensionDataScope[];
  name?: string;
  description?: string;
  version?: string;
  lifecycle: "static" | "lazy" | "project";
  format: "plugin" | "openclaw" | "none";
  manifestPath?: string;
  skills: string[];
  runtimeEntries: string[];
  projectServices: Record<string, ExtensionProjectService>;
  configPanel?: PluginConfigPanel;
  uiPanels: PluginPanel[];
  secrets?: PluginSecrets;
  secretProvider?: PluginSecretProvider;
  mcp?: PluginMcpManifest;
  channels: Record<string, PluginChannel>;
  capabilities?: PluginCapabilities;
  contracts?: Record<string, string[]>;
  toolMetadata: Record<string, PluginToolMetadata>;
  activation?: PluginActivation;
  capabilitySets: PluginCapabilitySet[];
  configSchema?: unknown;
  uiHints: Record<string, PluginConfigUiHint>;
};

export type PluginSecrets = {
  permissions: Array<{
    secretRef?: { source: "provider"; provider: string; id: string };
    secretRefConfig?: string;
    secretRefProvider?: string;
    actions: string[];
  }>;
};

export type PluginSecretProvider = {
  provider: string;
  entry: string;
  factory: string;
};

export type PluginPanel = {
  placement: "right";
  id: string;
  label: string;
  entry: string;
  icon?: string;
  order: number;
};

export type ExtensionProjectService = {
  entry: string;
  start: string;
  stop?: string;
};

export type PluginChannel = {
  label?: string;
  description?: string;
};

export type PluginCapabilities = {
  contracts?: Record<string, string[]>;
};

export type PluginToolMetadata = {
  optional?: boolean;
  aliases?: string[];
  authProviders?: string[];
};

export type PluginActivation = {
  onStartup?: boolean;
  onProviders?: string[];
  onAgentHarnesses?: string[];
  onCommands?: string[];
  onChannels?: string[];
  onRoutes?: string[];
  onConfigPaths?: string[];
  onCapabilities?: Array<"provider" | "channel" | "tool" | "hook">;
};

export type PluginCapabilitySet = {
  id: string;
  label?: string;
  description?: string;
  skills: string[];
  mcpServers: string[];
  tools: string[];
};

export type PluginConfigPanel = import("../../shared/extension-config").ExtensionConfigPanel;

export type PluginMcpManifest = {
  servers: Record<string, McpServerConfig>;
};

export type McpServerTransport = "stdio" | "sse" | "streamable-http";

export type McpServerConfig = {
  transport: McpServerTransport;
  command?: string;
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
};

export type PluginConfigUiHint = import("../../shared/extension-config").ExtensionConfigHint;

export type PluginConfigState = import("../../shared/extension-config").ExtensionConfigState;

export type SkillItem = {
  ownerExtensionId?: string;
  id: string;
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

export type CapabilityItem = {
  extensionKind?: "app" | "plugin";
  id: string;
  kind: "skill" | "plugin" | "app" | "tool-set";
  label: string;
  description: string;
  skillName?: string;
  pluginId?: string;
  pluginEnabled?: boolean;
  manualOnly: boolean;
  toolSets: string[];
  availability: "available" | "plugin-disabled" | "metadata-pending" | "unavailable";
};

export type PreparedCapability = CapabilityItem & {
  toolNames: string[];
};

export type ResourceImportKind = "app" | "plugin" | "skill";

export type ResourceImportScope = "global" | "project";


export type ResourceImportPreview = {
  kind: ResourceImportKind;
  scope: ResourceImportScope;
  sourcePath: string;
  sourceType: "directory" | "file";
  name: string;
  id: string;
  manifestFormat: "app" | "plugin" | "openclaw" | "none";
  targetPath: string;
  detailPath: string;
  targetLabel: string;
  exists: boolean;
  openClawMigration: boolean;
  actions: string[];
  warnings: string[];
  skills: string[];
};

export type ToolEntry = {
  name: string;
  label?: string;
  description: string;
  active: boolean;
  schemaTokens?: number;
};

export type ConfigSummary = {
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

export type Model = {
  id: string;
  label: string;
  provider: string;
  providerLabel: string;
  modelId: string;
  api: string;
  note: string;
  reasoning: boolean;
  thinkingLevelMap: ThinkingLevelMap;
  input: string[];
};

export type ThinkingCompatFormat = "" | "openai" | "openrouter" | "deepseek" | "together" | "zai" | "qwen" | "chat-template" | "qwen-chat-template" | "string-thinking" | "ant-ling";

export type ThinkingLevelId = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ThinkingLevelMap = Partial<Record<ThinkingLevelId, string | null>>;

export type ModelDeveloperRoleMode = "inherit" | "supported" | "unsupported";

export type MaxTokensFieldMode = "" | "max_completion_tokens" | "max_tokens";

export type SessionAffinityFormat = "" | "openai" | "openai-nosession" | "openrouter";

export type ModelTokenCost = {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
};

export type ModelConfigModel = {
  id: string;
  name: string;
  api: string;
  baseUrl: string;
  reasoning: boolean;
  reasoningMode?: import('../../shared/chat-model-capabilities').CapabilityMode;
  visionMode?: import('../../shared/chat-model-capabilities').CapabilityMode;
  catalog?: import('../../shared/chat-model-capabilities').ChatModelMetadata;
  thinkingCompat: ThinkingCompatFormat;
  thinkingLevelMap: ThinkingLevelMap;
  developerRoleMode: ModelDeveloperRoleMode;
  maxTokensField: MaxTokensFieldMode;
  sessionAffinityFormat: SessionAffinityFormat;
  strictTools: boolean;
  input: string[];
  cost: ModelTokenCost;
  contextWindow: number | null;
  inputTokenLimit?: number | null;
  maxTokens: number | null;
};

export type ModelConfigProvider = {
  source?: "system" | "global" | "project" | "account";
  credentialSource?: "global";
  connectionUnavailable?: boolean;
  profile?: string;
  name: string;
  displayName: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  authHeader: boolean;
  supportsDeveloperRole: boolean;
  developerRoleMode?: ModelDeveloperRoleMode;
  auth?: ModelProviderAuth;
  models: ModelConfigModel[];
};

export type AppDefinition = import("../../shared/apps.ts").AppDefinition;
export type AppConnection = import("../../shared/apps.ts").AppConnection;


export type ModelProviderAuth = {
  inherited?: boolean;
  oauthSupported: boolean;
  oauthConfigured: boolean;
  oauthName?: string;
  oauthLoginLabel?: string;
  oauthSubscription?: boolean;
  authType: "api_key" | "oauth" | null;
  configured: boolean;
  source?: string;
};

export type ModelAuthPrompt =
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
  | { type: "select"; message: string; options: Array<{ id: string; label: string; description?: string }> };

export type ModelAuthEvent =
  | { type: "info"; message: string; links?: Array<{ url: string; label?: string }> }
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number }
  | { type: "progress"; message: string };

export type ModelAuthOperation = {
  operationId: string;
  providerId: string;
  status: "running" | "waiting_for_prompt" | "succeeded" | "failed";
  events: ModelAuthEvent[];
  prompt?: ModelAuthPrompt;
  error?: string;
};

export type ModelCapabilityKind = "embedding" | "imageGeneration" | "videoGeneration" | "textToSpeech" | "speechToText";

export type CapabilityModelConfig = import("../../shared/media-capabilities").CapabilityModelDetails & {
  id: string;
  name: string;
  provider: string;
  api: string;
  baseUrl: string;
  apiKey: string;
  credentialSource?: "global";
  authHeader: boolean;
  input: string[];
  output: string[];
  dimensions: number | null;
  timeoutMs: number | null;
};

export type CapabilityModelGroup = {
  defaultModel: string;
  models: CapabilityModelConfig[];
};

export type ModelCapabilityGroups = Record<ModelCapabilityKind, CapabilityModelGroup>;

export type ModelsConfigResponse = {
  scopeMode?: "personal" | "managed";
  activeScope?: 'global' | 'project';
  canEditGlobalModels?: boolean;
  hasProjectModels?: boolean;
  inputCounting?: Record<string, { source: "sdk" | "estimate"; note: string }>;
  defaultChatModel?: { provider: string; modelId: string } | null;
  path: string;
  scope: "global" | "project";
  exists: boolean;
  globalPath: string;
  systemPath: string;
  projectPath?: string;
  providers: ModelConfigProvider[];
  capabilityModels: ModelCapabilityGroups;
  projectDisabledCapabilityTools: string[];
};

export type AgentState = {
  routedModel?: { model: { id?: string; provider?: string; name?: string }; thinkingLevel?: string } | null;
  contextPruning?: import("../../shared/context-pruning").ContextPruningStats | null;
  model?: {
    id?: string;
    provider?: string;
    name?: string;
  };
  thinkingLevel: string;
  isStreaming: boolean;
  isCompacting: boolean;
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  sessionFile?: string;
  sessionId: string;
  leafId?: string | null;
  sessionName?: string;
  systemPrompt?: string | null;
  autoCompactionEnabled: boolean;
  compaction?: {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
    physicalTriggerTokens?: number | null;
    inputTokenLimit?: number | null;
    contextWindow?: number | null;
    consecutiveFailures: number;
    consecutiveInvalid: number;
    autoPaused: boolean;
    lastAttemptAt?: number | null;
    lastSuccessAt?: number | null;
    lastFailureAt?: number | null;
    lastReason?: string | null;
  };
  messageCount: number;
  internalMessageCount?: number;
  pendingMessageCount: number;
  sessionStats?: SessionStats;
  contextUsage?: {
    percent?: number;
    percentage?: number;
    contextWindow?: number;
    tokens?: number | null;
  } | null;
};

export type SessionStats = {
  cacheCoverage?: import("../../shared/cache-usage").CacheCoverage;
  cacheStatus?: import("../../shared/cache-usage").CacheStatus;
  sessionFile?: string;
  sessionId: string;
  totalMessages: number;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: {
    percentage?: number;
    usedTokens?: number;
    maxTokens?: number;
  };
};

export type AgentHealth = {
  ok: boolean;
  status: "starting" | "ready" | "stopped" | "error";
  piVersion?: string;
  agentDir: string;
  error?: string;
};

export type ChatMessage = {
  compaction?: { tokensBefore?: number };
  originalToolChars?: number;
  id: string;
  entryId?: string;
  seq?: number;
  role: "user" | "assistant" | "tool" | "system";
  content?: ChatMessageContent;
  text: string;
  blocks?: ChatMessageBlock[];
  displayBlocks?: ChatMessageBlock[];
  time?: string;
  timestamp?: string;
  provider?: string;
  model?: string;
  api?: string;
  stopReason?: string;
  errorMessage?: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  usage?: ChatMessageUsage;
  mediaTask?: MediaTaskSummary;
  status?: "pending" | "failed";
  error?: string;
  pendingAnchorKey?: string;
  clientTurnId?: string;
  clientMessageId?: string;
};

export type ChatMessageContent = string | ChatMessageContentBlock[];

export type ChatMessageContentBlock =
  | ChatTextContent
  | ChatImageContent
  | ChatVideoContent
  | ChatAttachmentContent
  | ChatCodeContent
  | ChatThinkingContent
  | ChatToolCallContent;

export type ChatTextPhase = "commentary" | "final_answer";

export type ChatTextContent = { type: "text"; text: string; phase?: ChatTextPhase };

export type ChatImageContent = {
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

export type ChatVideoContent = {
  type: "video";
  source?: {
    type: "base64" | "url";
    media_type?: string;
    data?: string;
    url?: string;
  };
  data?: string;
  mimeType?: string;
};

export type ChatAttachmentContent = { type: "attachment"; name: string; path?: string };

export type ChatCodeContent = { type: "code"; code: string; language?: string };

export type ChatThinkingContent = { type: "thinking"; thinking: string };

export type ChatToolCallContent = { type: "toolCall"; toolCallId: string; toolName: string; input: Record<string, unknown> };

export type ChatMessageBlock =
  | ChatTextContent
  | ChatImageContent
  | ChatVideoContent
  | ChatAttachmentContent
  | ChatCodeContent
  | ChatThinkingContent
  | ChatToolCallContent;

export type ChatMessageUsage = {
  cacheCoverage?: import("../../shared/cache-usage").CacheCoverage;
  cacheStatus?: import("../../shared/cache-usage").CacheStatus;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost?: {
    total: number;
  };
};

export type MessagePage = {
  messages: ChatMessage[];
  total: number;
  limit: number;
  hasMoreBefore: boolean;
  nextCursor?: string;
};

export type ForkMessage = {
  entryId: string;
  text: string;
};

export type Attachment = {
  id: string;
  name: string;
  path: string;
  mimeType: string;
  contentBase64?: string;
  textContent?: string;
  textTruncated?: boolean;
};

export type BootstrapData = {
  agents: ProjectAgent[];
  agentId: string;
  shellPolicy: WorkspaceShellPolicy;
  health: AgentHealth;
  projects: Project[];
  projectId: string;
  sessions: Session[];
  presentation?: import("../../shared/workspace-presentation.ts").WorkspaceBoot | null;
  interfacePreference?: import("../../shared/interface-locales.ts").InterfacePreferenceState;
  messages: ChatMessage[];
  messagePage: MessagePage;
};

export type SessionTreeEntry = {
  id: string;
  type: string;
  timestamp?: string;
  message?: {
    role?: string;
    content?: unknown;
    errorMessage?: string;
    toolName?: string;
  };
  summary?: string;
  tokensBefore?: number;
  modelId?: string;
  thinkingLevel?: string;
  customType?: string;
};

export type SessionTreeNode = {
  entry: SessionTreeEntry;
  children: SessionTreeNode[];
  skipped?: number;
};
