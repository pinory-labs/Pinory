import ExtensionConfigForm from "./components/ExtensionConfigForm.vue";
import { flattenConfigFields as flattenPluginSchemaFields, configFieldText as pluginConfigFieldTextValue, readConfigFieldInput as readPluginFieldInputValue, splitModelPatterns as splitPluginModelPatterns, type ExtensionConfigField as PluginSchemaField } from "./app/extension-config";
import type { ExtensionConfigDeclaration } from "../shared/extension-config";
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { thinkingLevels } from "./app/constants";
import {
  activeMediaTasks,
  appendRuntimeMessageToList,
  applyMessagePageToList,
  createClientTurnIds as createMessageFlowClientTurnIds,
  filterResolvedPendingMessages,
  hasMatchingPendingMessage as hasMatchingPendingMessageInQueue,
  hasMatchingRealMessageFrom as hasMatchingRealMessageFromList,
  mergeDisplayAndPendingMessages,
  mergeToolResultMediaBlocks,
  mediaTaskCustomType,
  messageKey,
  normalizeRuntimeMessageRole,
  shouldParseMessageTextMedia,
  upsertMessageById
} from "./app/message-flow";
import { isImageMediaPath, isVideoMediaPath, mediaBlockDedupeKey, normalizeMarkdownMediaUrl, splitMarkdownMediaBlocks } from "./app/markdown-media";
import { providerProfiles, providerProfile, recommendedCapabilityApi, capabilityConnectionBaseUrl } from "../shared/provider-profiles";
import { capabilityApiOptions, capabilityKindDescriptions, capabilityKindLabels, capabilityManagerTabs, defaultCapabilityInput, defaultCapabilityOutput } from "./app/model-capabilities";
import type { MediaModelCapabilities } from "../shared/media-capabilities";
import { mergeFetchedModelDrafts, modelConfigFingerprint, nextProviderId } from "./app/model-manager-state";
import { chatProtocolDefaults } from "../shared/chat-protocol-defaults";
import { resolveModelConnection } from '../shared/model-connections';
import { resolveCapability, type ChatModelMetadata, type CapabilityMode } from '../shared/chat-model-capabilities';
import { attachPromptModelSelection, reconcileRuntimeModelSelection, snapshotPromptModelSelection, type PromptModelSelection } from "./app/model-selection";
import { stripPromptMetadataBlocks } from "./app/prompt-metadata";
import { splitExplicitThinkingBlocks } from "./app/thinking-blocks";
import { messageCanProvideRecentMedia, recentMediaReferenceMaxItems, recentMediaReferenceMaxTurns } from "./app/recent-media";
import { applyDocumentTheme, persistThemePreference, readThemePreference } from "./app/theme-preference";
import { readBrandStorage } from "./app/brand-storage";
import { activeRightPanelTab, buildPluginPanelUrl, collectRightPluginPanels, type RightPanelTab, type RightPluginPanel } from "./app/right-panel";
import { buildAssistantTurnProcessLayout, displayToolActivityName, groupAssistantDisplayBlocks, shouldShowAssistantReplyDivider as shouldShowAssistantReplyDividerForItems, toolActivityStatus, type AssistantDisplayItem, type AssistantProcessViewEntry, type AssistantTurnProcessLayout, type ToolActivityItem, type ToolActivityState } from "./app/tool-activity";
import {
  buildAssistantRenderProjection,
  buildConversationTurnProjection,
  formatTurnDuration,
  isSettledMessagePageReady,
  persistedUserEntryId,
  unpersistedUserClientMessageIds,
  type ConversationTurnMeta
} from "./app/conversation-turn";
import { useConversationScroll } from "./app/conversation-scroll";
import {
  conversationPartPageSize,
  fullyRenderedRecentTurnCount,
  fullConversationPartBudget,
  idsOutsideRecentTurns,
  selectRecentConversationTurns
} from "./app/conversation-window";
import { shouldExpandComposer } from "./app/composer-layout";
import { estimateTokenBreakdown } from "./app/token-breakdown";
import {
  cloneComposerDraft,
  hasComposerDraft,
  mergeRejectedComposerDraft,
  type ComposerDraftSnapshot
} from "./app/composer-draft";
import AssistantProcessGroup from "./components/AssistantProcessGroup.vue";
import BrowserPanel from "./components/BrowserPanel.vue";
import ReviewPanel from "./components/ReviewPanel.vue";
import ToolActivityGroup from "./components/ToolActivityGroup.vue";
import WorkspaceAppView from "./components/WorkspaceAppView.vue";
import WorkspaceIcon from "./components/WorkspaceIcon.vue";
import AppIcon from "./components/AppIcon.vue";
import type { AppWorkspaceTab } from "../shared/apps";
import ProjectExplorer from "./components/ProjectExplorer.vue";
import SecretApprovalDialog from "./components/SecretApprovalDialog.vue";
import SecurityApprovalPanel from "./components/SecurityApprovalPanel.vue";
import SecurityRunnerSettings from "./components/SecurityRunnerSettings.vue";
import { securityApprovalsKey, useSecurityApprovals } from "./app/security-approvals";
import CapabilityParameterSettings from "./components/CapabilityParameterSettings.vue";
import RightPanelTabs from "./components/RightPanelTabs.vue";
import type { PendingSecretRequest, SecretApprovalStatus } from "./app/secret-approval";
import { isAbortMessage } from "../shared/abort-message";
import { parseMediaTaskSummary } from "../shared/media-task-summary";
import { parseTurnPlanResult, turnPlanToolName, type TurnPlanState } from "../shared/turn-plan";
import { compactSkillInvocationContent } from "../shared/skill-invocation";
import { redactMcpValue } from "../core/mcp-security";
import {
  estimateBase64DecodedBytes,
  inlineAttachmentMaxChars,
  mediaInputDefaultMaxDecodeBytes,
  uploadImageCompressThresholdBytes,
  uploadImageJpegQuality,
  uploadImageMaxOutputPixels,
  uploadImageMaxOutputSide,
  uploadImageWebpQuality
} from "../shared/media-policy";
import type { ClientTurnIds } from "./app/message-flow";
import type { AgentHealth, AgentState, AppConnection, AppDefinition, AppSnapshot, Attachment, BootstrapData, CapabilityItem, CapabilityModelConfig, ChatMessage, ChatMessageBlock, ChatMessageContent, ChatMessageContentBlock, ChatMessageUsage, ConfigSummary, DialogKey, DirectoryRestrictionMode, FilePreview, ForkMessage, GitReviewSummary, LoopControlAction, LoopEvent, McpServerConfig, MessagePage, Model, ModelAuthOperation, ModelAuthPrompt, ModelCapabilityGroups, ModelCapabilityKind, ModelConfigModel, ModelConfigProvider, ModelProviderAuth, ModelsConfigResponse, PreparedCapability, Project, ProjectFile, PromptFile, ResourceImportKind, ResourceImportPreview, ResourceImportScope, ResourceItem, Session, SessionStats, SessionTreeEntry, SessionTreeNode, SkillItem, TaskDelivery, TaskDraft, TaskItem, TaskRun, TaskScheduleKind, TasksConfig, ThinkingLevelId, ThinkingLevelMap, ToolEntry, TopPanelKey } from "./app/types";

const maxComposerCapabilities = 8;

type BranchTreeRow = {
  id: string;
  label: string;
  role: string | null;
  skipped: number;
  isLast: boolean;
  parentLines: boolean[];
  isActive: boolean;
  isOnPath: boolean;
};

type ToolPresetId = "none" | "default" | "full";
type ProjectDeleteMode = "keepData" | "deleteData";
type AuthMode = "none" | "token" | "password";
type AuthStatus = {
  required: boolean;
  authenticated: boolean;
  mode: AuthMode;
  localBypass: boolean;
};
type SendThinkingLevelId = "auto" | ThinkingLevelId;
type ModelManagerTab = "chat" | ModelCapabilityKind;
type ExecutableCapabilityKind = Exclude<ModelCapabilityKind, "embedding">;
type CapabilityQuickModelOption = {
  key: string;
  label: string;
};
type ImageViewerState = {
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

type PluginTransactionSummary = {
  phases?: Array<{
    name: string;
    status: "completed" | "failed" | "skipped";
    error?: string;
  }>;
};
type CapabilityQuickItem = {
  kind: ExecutableCapabilityKind;
  label: string;
  enabled: boolean;
  configured: boolean;
  defaultModel: string;
  statusLabel: string;
  modelOptions: CapabilityQuickModelOption[];
};
type SendThinkingLevelOption = {
  id: SendThinkingLevelId;
  label: string;
  description: string;
};
type AgentPhase =
  | { kind: "waiting_model" }
  | { kind: "running_tools"; tools: Array<{
      id: string;
      name: string;
      startedAt: number;
      status: "running" | "cancelling";
      message?: string;
      progress?: number;
      total?: number;
    }> }
  | null;
type TurnPlanView = TurnPlanState & { finished: boolean };
type RuntimeEventPayload = {
  type?: string;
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
  source?: unknown;
  agentLifecycleVersion?: unknown;
  eventSeq?: unknown;
};
type SessionModelContext = {
  provider?: string;
  id?: string;
  modelId?: string;
};
type StreamingState = {
  isStreaming: boolean;
  streamingMessage: ChatMessage | null;
};
type StreamAction =
  | { type: "start" }
  | { type: "update"; message: ChatMessage }
  | { type: "end" }
  | { type: "reset" };
type NormalizeEventMessageOptions = {
  cacheDisplayBlocks?: boolean;
};
type PlanTaskId = "heartbeat" | "dream";
type UserTaskPanelId = "custom" | "open" | "completed" | "recurring";
type PlanPanelId = PlanTaskId | UserTaskPanelId;
type TaskDraftMode = TaskDraft["mode"];
type ExtensionDraft = {
  globalEnabled: boolean;
  projectEnabled: boolean | null;
  globalConfig: Record<string, unknown>;
  projectConfig: Record<string, unknown>;
};
type PluginConfigScope = "global" | "project";
type PluginConfigGroup = {
  id: string;
  label: string;
};
type TaskChannelOption = {
  id: string;
  label: string;
};
type ModelPatternOption = {
  value: string;
  label: string;
  provider: string;
  providerLabel: string;
  kind?: ModelManagerTab;
};
type PreparedPromptImage = {
  type: "image";
  data: string;
  mimeType: string;
};
type PreparedPromptMessage = {
  message: string;
  images: PreparedPromptImage[];
  optimizedCount: number;
  skippedCount: number;
  recentMediaCount: number;
};
type RecentMediaReference = {
  kind: "image" | "video";
  path: string;
  name: string;
};
type PromptImageReferenceMatch = {
  path: string;
  start: number;
  end: number;
  escapeXml: boolean;
};
type PreparedPromptImageReference = {
  path: string;
  replacement: string;
  image: PreparedPromptImage | null;
  optimized: boolean;
  skipped: boolean;
};
const preparedPromptImageMaxBytes = 10 * 1024 * 1024;
const executableCapabilityKinds: ExecutableCapabilityKind[] = ["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"];
const defaultDisabledCapabilityTools: ExecutableCapabilityKind[] = [...executableCapabilityKinds];
type ChatProviderTreeItem = {
  key: string;
  label: string;
  provider: ModelConfigProvider | null;
  models: ModelConfigModel[];
};
type PlanForm = {
  tickIntervalMs: number;
  maxDuePerTick: number;
  displayTriggeredMessages: boolean;
  dryRun: boolean;
  heartbeat: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    prompt: string;
  };
  dream: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    govern: boolean;
    discover: boolean;
    prompt: string;
  };
};
type PlanSavePayload = Omit<PlanForm, "dream"> & {
  dream: Omit<PlanForm["dream"], "prompt"> & { prompt?: string };
};

const messagePageSize = 200;
const maxToolPanelTextLength = 64 * 1024;
const activeProjectStorageKey = "pinory.activeProjectId";
const tasksPluginId = "pi-tasks";
const tasksApiId = "tasks";

function apiUrl(path: string): string {
  return path;
}

function eventStreamUrl(sessionId: string, afterSeq = 0): string {
  const params = afterSeq > 0 ? `?after=${encodeURIComponent(String(afterSeq))}` : "?replay=active";
  const path = `/api/agent/${encodeURIComponent(sessionId)}/events${params}`;
  const { hostname, port, protocol } = window.location;
  if ((hostname === "127.0.0.1" || hostname === "localhost") && port && port !== "30143") {
    return `${protocol}//127.0.0.1:30143${path}`;
  }
  return apiUrl(path);
}

async function sendAgentCommand<T = unknown>(sessionId: string, command: Record<string, unknown>): Promise<T> {
  const response = await fetch(apiUrl(`/api/agent/${encodeURIComponent(sessionId)}`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command)
  });
  const body = (await response.json().catch(() => ({}))) as { success?: boolean; data?: T; error?: string };
  if (!response.ok || body.error) {
    throw new Error(body.error ?? `HTTP ${response.status}`);
  }
  return body.data as T;
}

const toolPresetOptions: Array<{ id: ToolPresetId; label: string; description: string; tools: string[] }> = [
  { id: "none", label: "关闭", description: "不启用工具，纯聊天", tools: [] },
  { id: "default", label: "默认", description: "read、bash、edit、write", tools: ["read", "bash", "edit", "write"] },
  { id: "full", label: "完整", description: "read、bash、powershell、edit、write、grep、find、ls", tools: ["bash", "powershell", "read", "edit", "write", "grep", "find", "ls"] }
];
const builtInToolNames = new Set(toolPresetOptions.flatMap((preset) => preset.tools));
const directoryRestrictionOptions: Array<{ id: DirectoryRestrictionMode; label: string; description: string }> = [
  { id: "unrestricted", label: "项目外可访问", description: "不额外收窄项目的文件访问范围" },
  { id: "project", label: "仅当前项目", description: "限制在当前项目目录及其子目录内" }
];

const thinkingLevelDescriptions: Record<string, string> = {
  off: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高"
};

const taskSchedulePresetOptions = [
  { id: "every-morning", label: "每天早上", cron: "0 8 * * *" },
  { id: "every-evening", label: "每天晚上", cron: "0 18 * * *" },
  { id: "hourly", label: "每小时", cron: "0 * * * *" },
  { id: "weekdays", label: "工作日", cron: "0 9 * * 1-5" },
  { id: "weekly", label: "每周一", cron: "0 9 * * 1" },
  { id: "monthly", label: "每月1号", cron: "0 9 1 * *" }
] as const;

type SettingsPanelId = "runtime" | "model" | "resources" | "about";

export default defineComponent({
  name: "App",
  components: { ExtensionConfigForm, AssistantProcessGroup, AppIcon, WorkspaceAppView, WorkspaceIcon, RightPanelTabs, ProjectExplorer, ReviewPanel, BrowserPanel, ToolActivityGroup, SecretApprovalDialog, SecurityApprovalPanel, SecurityRunnerSettings, CapabilityParameterSettings },
  setup() {
    const projects = ref<Project[]>([]);
    const sessions = ref<Session[]>([]);
    const apps = ref<AppDefinition[]>([]);
    const extensionTab = ref<"apps" | "plugins" | "skills">("apps");
    const selectedAppKey = ref("");
    const appAvailabilityBusy = ref(false);
    const appDrafts = ref<Record<string, ExtensionDraft>>({});
    const appConfigScope = ref<PluginConfigScope>("project");
    const appAdvancedOpen = ref(false);
    const appPanelNeedsReload = ref(false);
    const appSaveStatus = ref("");

    const appTabs = ref<AppWorkspaceTab[]>([]);
    const appConnections = computed(() => appTabs.value.flatMap(tab => tab.connection ? [tab.connection] : []));
    const activeAppKey = ref("");
    const appError = ref("");
    const isAppsExpanded = ref(true);
    const isAllAppsOpen = ref(false);
    const appListView = ref<"list" | "icons">((() => {
      try { return window.localStorage.getItem("pinory.apps.view") === "icons" ? "icons" : "list"; }
      catch { return "list"; }
    })());
    function toggleAppListView() {
      appListView.value = appListView.value === "list" ? "icons" : "list";
      try { window.localStorage.setItem("pinory.apps.view", appListView.value); } catch { /* Storage may be unavailable. */ }
    }
    const isChatDrawerOpen = ref(false);
    const workspaceWidth = ref(window.innerWidth);
    const appDirty = ref<Record<string, boolean>>({});
    const closeConfirmAppKey = ref("");
    const pinnedAppsRevision = ref(0);
    const openingApps = new Map<string, Promise<void>>();
    let appProjectRevision = 0;
    let appCatalogRequest = 0;
    const projectFiles = ref<ProjectFile[]>([]);
    const gitReviewSummary = ref<GitReviewSummary | null>(null);
    const isGitReviewLoading = ref(false);
    const gitReviewError = ref("");
    const messages = ref<ChatMessage[]>([]);
    const pendingMessages = ref<ChatMessage[]>([]);
    const models = ref<Model[]>([]);
    const attachments = ref<Attachment[]>([]);
    const forkMessages = ref<ForkMessage[]>([]);
    const resources = ref<ResourceItem[]>([]);
    const skills = ref<SkillItem[]>([]);
    const selectedSkillPath = ref("");
    const isLoadingSkills = ref(false);
    const skillTogglePath = ref("");
    const skillError = ref("");
    const skillAddMode = ref(false);
    const skillPluginMode = ref(false);
    const skillInstallScope = ref<"global" | "project">("global");
    const skillSearchQuery = ref("");
    const skillSearchResults = ref<Array<{ package: string; installs: string; url: string }>>([]);
    const isSearchingSkills = ref(false);
    const skillSearchError = ref("");
    const installingSkillPackage = ref("");
    const resourceImportKind = ref<ResourceImportKind>("skill");
    const resourceImportScope = ref<ResourceImportScope>("project");
    const resourceImportPath = ref("");
    const resourceImportPreview = ref<ResourceImportPreview | null>(null);
    const resourceImportOverwrite = ref(false);
    const resourceImportError = ref("");
    const isPreviewingResourceImport = ref(false);
    const isApplyingResourceImport = ref(false);
    const extensionTogglePath = ref("");
    const extensionError = ref("");
    const extensionDrafts = ref<Record<string, ExtensionDraft>>({});
    const isSavingExtensions = ref(false);
    const extensionSaveStatus = ref("");
    const extensionPanelNeedsReload = ref(false);
    const selectedExtensionPath = ref("");
    const extensionConfigScope = ref<PluginConfigScope>("project");
    const extensionConfigGroupId = ref("");
    const extensionAdvancedOpen = ref(false);
    const visibleSecretFields = ref<Record<string, boolean>>({});
    let secretConfirmationTimer: number | null = null;
    let secretConfirmationPollBusy = false;
    let secretApprovalRevision = 0;
    const secretApprovalRequest = ref<PendingSecretRequest | null>(null);
    const secretApprovalStatus = ref<SecretApprovalStatus>({ requiresUnlock: false });
    const secretApprovalBusy = ref(false);
    const secretApprovalError = ref("");
    const secretApprovalPluginLabel = computed(() => resources.value.find((resource) => resource.pluginId === secretApprovalRequest.value?.pluginId)?.manifest?.name ?? secretApprovalRequest.value?.pluginId ?? "插件");
    const promptFiles = ref<PromptFile[]>([]);
    const configSummary = ref<ConfigSummary | null>(null);
    const tasksConfig = ref<TasksConfig | null>(null);
    const selectedPlanTaskId = ref<PlanPanelId>("custom");
    const newTaskText = ref("");
    const taskDraft = ref<TaskDraft | null>(null);
    const taskDraftTargetId = ref("");
    const taskMutationId = ref("");
    const loopRunMutationId = ref("");
    const expandedLoopRunId = ref("");
    const tasksPollTimer = ref<number | null>(null);
    const editingTaskId = ref("");
    const taskTitleDraft = ref("");
    const deletingTaskId = ref("");
    const planForm = ref<PlanForm>(createDefaultPlanForm());
    const isLoadingPlan = ref(false);
    const isSavingPlan = ref(false);
    const planError = ref("");
    const planSaveStatus = ref("");
    const isDreamPromptEditorOpen = ref(false);
    const modelsConfig = ref<ModelsConfigResponse | null>(null);
    const tools = ref<ToolEntry[]>([]);
    const agentState = ref<AgentState | null>(null);
    const sessionStats = ref<SessionStats | null>(null);
    const sessionTree = ref<SessionTreeNode[]>([]);
    const authStatus = ref<AuthStatus | null>(null);
    const isAuthChecking = ref(true);
    const isLoggingIn = ref(false);
    const authToken = ref("");
    const authUsername = ref("");
    const authPassword = ref("");
    const authError = ref("");
    const activeLeafId = ref<string | null>(null);
    const pendingEditTargetId = ref<string | null>(null);
    const systemPrompt = ref<string | null>(null);
    const activeProjectId = ref("");
    const activeSessionId = ref("");
    const isBlankSession = ref(false);
    const blankSessionId = ref("");
    const collapsedSessionIds = ref<Record<string, boolean>>({});
    const activeModelId = ref("");
    const sendModelId = ref("");
    const activeThinkingLevel = ref<ThinkingLevelId>("off");
    const sendThinkingLevel = ref<SendThinkingLevelId>("auto");
    const directoryRestriction = ref<DirectoryRestrictionMode>("unrestricted");
    const executionProfile = ref<ConfigSummary["executionProfile"]>("trusted-local");
    const approvalMode = ref<ConfigSummary["approvalMode"]>("smart");
    const isSavingExecutionPolicy = ref(false);
    const executionPolicyDirty = ref(false);
    let executionPolicyRevision = 0;
    watch(activeProjectId, (projectId, previousProjectId) => {
      executionPolicyDirty.value = false;
      executionPolicyRevision++;
      if (projectId !== previousProjectId) {
        appProjectRevision++;
        for (const tab of [...appTabs.value]) void closeApp(tab.definition.key, true);
        closeConfirmAppKey.value = "";
        isChatDrawerOpen.value = false;
        apps.value = [];
        void loadApps(projectId);
      }
    }, { flush: "sync" });
    const activeDialog = ref<DialogKey>(null);
    const settingsCategory = ref<"tasks" | "permissions">("tasks");
    const settingsNav = ref<HTMLDetailsElement | null>(null);
    const settingsPanel = ref<SettingsPanelId>("runtime");
    const isProjectMenuOpen = ref(false);
    const isCustomProjectOpen = ref(false);
    const editingProjectId = ref<string | null>(null);
    const deletingProjectId = ref<string | null>(null);
    const projectNameDraft = ref("");
    const renamingSessionId = ref<string | null>(null);
    const deletingSessionId = ref<string | null>(null);
    const sessionNameDraft = ref("");
    const expandedProjectFilePaths = ref<Record<string, boolean>>({});
    const providerNameOriginal = ref("newapi");
    const providerNameDraft = ref("newapi");
    const providerDisplayNameDraft = ref("New API");
    const providerBaseUrl = ref("http://127.0.0.1:3000/v1");
    const providerApiKey = ref("");
    const providerApiType = ref("openai-completions");
    const providerProfileDraft = ref("custom");
    const providerAuthHeader = ref(false);
    const providerDeveloperRoleMode = ref<ModelConfigModel["developerRoleMode"]>("inherit");
    const modelDrafts = ref<ModelConfigModel[]>([createModelDraft()]);
    const selectedModelIndex = ref<number | null>(0);
    const activeModelManagerTab = ref<ModelManagerTab>("chat");
    const showModelDefaults = ref(false);
    const modelManagerFilter = ref<'all' | ModelManagerTab>('all');
    const modelManagerSearch = ref('');
    const defaultChatModelDraft = ref('');
    const capabilityModelDrafts = ref<ModelCapabilityGroups>(createEmptyCapabilityGroups());
    const selectedCapabilityModelIndex = ref<number | null>(null);
    const disabledCapabilityTools = ref<ModelCapabilityKind[]>([...defaultDisabledCapabilityTools]);
    const selectedProviderName = ref("");
    const fetchedProviderModelIds = ref<string[]>([]);
    const fetchedChatMetadata = ref<Record<string, ChatModelMetadata>>({});
    const providerCatalogStatus = ref<{ catalogSource: 'live' | 'builtin' | 'cache'; fetchedAt: string; warning?: string } | null>(null);
    const providerCatalogConnectionKey = ref('');
    const providerModelSearch = ref('');
    const capabilityCatalogStatus = ref<Record<string, { catalogSource: 'live' | 'builtin' | 'cache'; fetchedAt: string; warning?: string }>>({});
    const capabilityModelSearch = ref('');
    const modelTestKind = ref<'generation' | 'tools'>('generation');
    const modelAvailability = ref<Record<string, { ok: boolean; message: string; checkedAt: string; testKind: string }>>({});
    const selectedFetchedModelIds = ref<Record<string, boolean>>({});
    const hasFetchedProviderModels = ref(false);
    const isFetchingProviderModels = ref(false);
    const capabilityFetchedModelIds = ref<Record<string, string[]>>({});
    const capabilityFetchedCatalogs = ref<Record<string, { api: string; baseUrl: string; apiKey: string; modelCapabilities: Record<string, MediaModelCapabilities> }>>({});
    const capabilityFetchingKey = ref("");
    const activeCapabilityPickerKey = ref("");
    const testingModelKey = ref("");
    const modelTestResult = ref<{ ok: boolean; message: string; latencyMs?: number; status?: number } | null>(null);
    const modelSaveStatus = ref("");
    const modelAuthOperation = ref<ModelAuthOperation | null>(null);
    const modelAuthPromptValue = ref("");
    const modelAuthBusy = ref(false);
    const modelAuthError = ref("");
    const modelAuthHandledEvents = ref(0);
    const modelAuthConfiguredProvider = ref("");
    let modelAuthPopup: Window | null = null;
    const isSavingModelProvider = ref(false);
    const isDeletingModelProvider = ref(false);
    const providerDraftBaseline = ref("");
    const capabilityDraftBaseline = ref("");
    let modelTestRequestSeq = 0;
    const showApiKey = ref(false);
    const isExplorerOpen = ref(true);
    const fileTreeRefreshKey = ref(0);
    const isRefreshingAll = ref(false);
    const isRefreshingFiles = ref(false);
    const refreshAllDone = ref(false);
    const refreshFilesDone = ref(false);
    const mobileLayoutMediaQuery = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 980px)") : null;
    const isMobileLayout = ref(mobileLayoutMediaQuery?.matches ?? window.innerWidth <= 980);
    const isSidebarVisible = ref(true);
    const isSidebarDrawerOpen = ref(false);
    const isRightPanelVisible = ref(false);
    const rightPanelTab = ref<RightPanelTab>("review");
    const sidebarWidth = ref(readStoredNumber("pinory.sidebarWidth", 260));
    const rightPanelWidth = ref(readStoredNumber("pinory.rightPanelWidth", 320));
    const activeColumnResize = ref<"sidebar" | "right" | null>(null);
    const isDarkMode = ref(readThemePreference() === "dark");
    const activeTopPanel = ref<TopPanelKey | null>(null);
    const isModelDropdownOpen = ref(false);
    const isThinkingDropdownOpen = ref(false);
    const isCapabilityQuickOpen = ref(false);
    const isCapabilityPickerOpen = ref(false);
    const isCapabilitiesLoading = ref(false);
    const capabilityCatalogProjectId = ref("");
    const capabilitySearch = ref("");
    const capabilities = ref<CapabilityItem[]>([]);
    const selectedCapabilities = ref<CapabilityItem[]>([]);
    let capabilityCatalogRevision = 0;
    const isSavingCapabilityModels = ref(false);
    const isToolPresetOpen = ref(false);
    const selectedToolPreset = ref<ToolPresetId>("default");
    const isStreaming = ref(false);
    const isStoppingGeneration = ref(false);
    const expandedCompletedProcessTurns = ref<Record<string, boolean>>({});
    const completedTurnDurations = ref<Record<string, number>>({});
    const streamState = ref<StreamingState>({ isStreaming: false, streamingMessage: null });
    const streamStartedAt = ref<number | null>(null);
    const streamStatsUpdatedAt = ref(Date.now());
    const streamStatsTimer = ref<number | null>(null);
    const streamUpdateFrame = ref<number | null>(null);
    const pendingStreamingMessage = ref<ChatMessage | null>(null);
    const streamCurrentChars = ref(0);
    const streamLastSampleAt = ref(Date.now());
    const streamLastSampleChars = ref(0);
    const streamSpeedTps = ref<number | null>(null);
    const streamingPlainText = ref("");
    const agentPhase = ref<AgentPhase>(null);
    const turnPlan = ref<TurnPlanView | null>(null);
    const isTurnPlanExpanded = ref(false);
    let turnPlanClearTimer: number | null = null;
    const isCompacting = ref(false);
    const compactError = ref("");
    const compactErrorTimer = ref<number | null>(null);
    const compactStatus = ref("");
    const compactStatusKind = ref<"working" | "success" | "error">("working");
    const compactStatusTimer = ref<number | null>(null);
    const messageWindowTotal = ref(0);
    const messageWindowCursor = ref<string | null>(null);
    const messageWindowHasMoreBefore = ref(false);
    const isLoadingMessages = ref(false);
    const isLoadingEarlierMessages = ref(false);
    let backgroundMessageLoadToken = 0;
    let composerModelSelectionRevision = 0;
    let contextLoadRevision = 0;
    let modelsConfigLoadSeq = 0;
    let gitReviewRequestSeq = 0;
    const imageViewer = ref<ImageViewerState | null>(null);
    const imageViewerViewport = ref<HTMLElement | null>(null);
    const imageViewerImage = ref<HTMLImageElement | null>(null);
    const expandedToolMessageId = ref<string | null>(null);
    const expandedUserMessageId = ref<string | null>(null);
    const copiedMessageId = ref("");
    const copiedCodeBlockId = ref("");
    const copyFeedbackTimer = ref<number | null>(null);
    const codeCopyFeedbackTimer = ref<number | null>(null);
    const refreshFeedbackTimer = ref<number | null>(null);
    const eventSource = ref<EventSource | null>(null);
    const lastEventSeqBySession = new Map<string, number>();
    const settledLifecycleSessions = new Set<string>();
    const lifecycleKeyBySession = new Map<string, string>();
    const finalizedLifecycleKeyBySession = new Map<string, string>();
    let runtimeViewRevision = 0;
    const refreshTimer = ref<number | null>(null);
    let stopGenerationTimer: number | null = null;
    let stopGenerationRevision = 0;
    const messageList = ref<HTMLElement | null>(null);
    const messageContent = ref<HTMLElement | null>(null);
    const initialMessageScrollDone = ref(false);
    const isPreservingMessageScroll = ref(false);
    const {
      pauseFollowing: pauseMessageFollowing,
      requestFollow: requestMessageFollow,
      settleToBottom: settleConversationToBottom,
      scrollToBottom: scrollConversationToBottom,
      showJumpToBottom
    } = useConversationScroll(messageList, messageContent);
    const draftInput = ref<HTMLTextAreaElement | null>(null);
    const composerForm = ref<HTMLFormElement | null>(null);
    const composerStatusStack = ref<HTMLElement | null>(null);
    const composerStatusHeight = ref(0);
    const composerStatusClearance = computed(() => `${composerStatusHeight.value}px`);
    const isComposerExpanded = ref(false);
    const conversationPartBudget = ref(fullConversationPartBudget);
    let composerResizeObserver: ResizeObserver | null = null;
    let composerStatusResizeObserver: ResizeObserver | null = null;
    const apiKeyInput = ref<HTMLInputElement | null>(null);
    const fileInput = ref<HTMLInputElement | null>(null);
    const isAttachmentDragActive = ref(false);
    const pendingAttachmentUploadCount = ref(0);
    const isUploadingAttachments = computed(() => pendingAttachmentUploadCount.value > 0);
    let attachmentUploadQueue: Promise<void> = Promise.resolve();
    const customProjectInput = ref<HTMLInputElement | null>(null);
    const projectPicker = ref<HTMLElement | null>(null);
    const topPanelTriggerGroup = ref<HTMLElement | null>(null);
    const topPanelPopover = ref<HTMLElement | null>(null);
    const newProjectName = ref("");
    const customProjectPath = ref("");
    const customProjectError = ref("");
    const customProjectMode = ref<"default" | "custom" | null>(null);
    const isCreatingDefaultProject = ref(false);
    const draft = ref("");
    const deferredComposerDrafts = new Map<string, ComposerDraftSnapshot>();
    const isDraftComposing = ref(false);
    const lastDraftCompositionEndAt = ref(0);
    const notice = ref("正在连接 PiAgent...");
    const agentHealth = ref<AgentHealth | null>(null);
    const fallbackProject: Project = { id: "", name: "未选择项目", path: "", summary: "" };
    const fallbackSession: Session = { id: "", projectId: "", title: "新会话", time: "", branch: "主线", depth: 0 };
    const fallbackModel: Model = { id: "", label: "未配置模型", provider: "", providerLabel: "", modelId: "", api: "", note: "", reasoning: false, thinkingLevelMap: {}, input: ["text"] };
    const apiOptions = [
      { id: "openai-completions", label: "OpenAI Chat Completions" },
      { id: "openai-responses", label: "OpenAI Responses" },
      { id: "anthropic-messages", label: "Anthropic Messages" },
      { id: "google-generative-ai", label: "Google Generative AI" }
    ];
    const thinkingCompatOptions = [
      { id: "", label: "自动（按接口和模型）" },
      { id: "openai", label: "OpenAI" },
      { id: "deepseek", label: "DeepSeek" },
      { id: "openrouter", label: "OpenRouter" },
      { id: "qwen", label: "Qwen" },
      { id: "qwen-chat-template", label: "Qwen Chat Template" },
      { id: "together", label: "Together" },
      { id: "zai", label: "Z.AI" },
      { id: "chat-template", label: "Chat Template" },
      { id: "string-thinking", label: "String Thinking" },
      { id: "ant-ling", label: "Ant Ling" }
    ];
    const sessionAffinityOptions = [
      { id: "", label: "自动（按接口和模型）" },
      { id: "openai", label: "OpenAI" },
      { id: "openai-nosession", label: "OpenAI（无 session_id）" },
      { id: "openrouter", label: "OpenRouter" }
    ];

    const activeProject = computed(() => projects.value.find((project) => project.id === activeProjectId.value) ?? projects.value[0] ?? fallbackProject);
    const activeProjectFiles = computed(() => visibleProjectFiles(projectFiles.value, expandedProjectFilePaths.value));
    const skillResources = computed(() => resources.value.filter((resource) => resource.type === "skill"));
    const selectedSkill = computed(() => skills.value.find((skill) => skill.filePath === selectedSkillPath.value) ?? skills.value[0] ?? null);
    const promptResources = computed(() => resources.value.filter((resource) => resource.type === "prompt"));
    const extensionResources = computed(() => resources.value.filter((resource) => resource.type === "extension"));
    const enabledExtensionCount = computed(() => extensionResources.value.filter((resource) => resource.enabled).length);
    const hasExtensionDraftChanges = computed(() =>
      extensionPanelNeedsReload.value || extensionResources.value.some((resource) => extensionDraftChanged(resource))
    );
    const selectedExtension = computed(() => extensionResources.value.find((resource) => resource.path === selectedExtensionPath.value) ?? extensionResources.value[0] ?? null);
    const selectedExtensionDraft = computed(() => selectedExtension.value ? extensionDraft(selectedExtension.value) : null);
    const selectedExtensionConfig = computed(() => {
      const draft = selectedExtensionDraft.value;
      const resource = selectedExtension.value;
      if (!draft || !resource) return {};
      return extensionConfigScopeFor(resource) === "global" ? draft.globalConfig : draft.projectConfig;
    });
    const selectedExtensionFields = computed(() => selectedExtension.value ? pluginSchemaFields(selectedExtension.value, selectedExtensionConfig.value) : []);
    const extensionConfigGroups = computed(() => selectedExtension.value ? pluginConfigGroups(selectedExtension.value, selectedExtensionFields.value) : []);
    const activeExtensionConfigGroupId = computed(() => {
      if (extensionConfigGroups.value.length < 2) return "";
      return extensionConfigGroups.value.some((group) => group.id === extensionConfigGroupId.value)
        ? extensionConfigGroupId.value
        : extensionConfigGroups.value[0]?.id ?? "";
    });
    const groupedExtensionFields = computed(() => {
      const activeGroup = activeExtensionConfigGroupId.value;
      if (!activeGroup) return selectedExtensionFields.value;
      return selectedExtensionFields.value.filter((field) => pluginFieldRoot(field.path) === activeGroup);
    });
    const visibleExtensionFields = computed(() => groupedExtensionFields.value.filter((field) => extensionAdvancedOpen.value || !field.advanced));
    const hiddenExtensionFieldCount = computed(() => groupedExtensionFields.value.filter((field) => field.advanced).length);
    const selectedExtensionHasConfig = computed(() => selectedExtensionFields.value.length > 0);
    const tasksPluginResource = computed(() => extensionResources.value.find((resource) => resource.pluginId === tasksPluginId || resource.manifest?.id === tasksPluginId) ?? null);
    const isTasksPluginEnabled = computed(() => tasksPluginResource.value?.enabled === true);
    const tasksDisabledMessage = computed(() =>
      tasksPluginResource.value
        ? "\u5f53\u524d\u9879\u76ee\u672a\u542f\u7528\u4efb\u52a1\u63d2\u4ef6\u3002\u8bf7\u5728 Skill/\u63d2\u4ef6 \u4e2d\u542f\u7528\u4efb\u52a1\u63d2\u4ef6\u5e76\u4fdd\u5b58\u91cd\u8f7d\u540e\u518d\u4f7f\u7528\u3002"
        : "\u6ca1\u6709\u626b\u63cf\u5230\u4efb\u52a1\u63d2\u4ef6\u3002"
    );
    const taskChannelOptions = computed(() => createTaskChannelOptions(extensionResources.value));
    const authRequired = computed(() => authStatus.value?.required === true);
    const authAuthenticated = computed(() => authStatus.value?.authenticated === true);
    const authMode = computed<AuthMode>(() => authStatus.value?.mode ?? "token");
    const authModeLabel = computed(() => {
      if (authMode.value === "password") return "账号密码登录";
      if (authMode.value === "none") return "无限制";
      return "Token 登录";
    });
    const settingsResourceCount = computed(() => resources.value.length);
    const existingPromptFiles = computed(() => promptFiles.value.filter((file) => file.exists));
    const heartbeatTask = computed(() => tasksConfig.value?.tasks.find((task) => task.id === "heartbeat") ?? null);
    const dreamTask = computed(() => tasksConfig.value?.tasks.find((task) => task.id === "dream") ?? null);
    const customPlanTasks = computed(() => tasksConfig.value?.tasks.filter((task) => !task.builtIn) ?? []);
    const unfinishedUserTasks = computed(() => customPlanTasks.value.filter((task) => !task.completed));
    const openUserTasks = computed(() => unfinishedUserTasks.value);
    const completedUserTasks = computed(() => customPlanTasks.value.filter((task) => task.completed));
    const openTaskItems = computed(() => unfinishedUserTasks.value.filter((task) => isExecutableTask(task)));
    const recurringUserTasks = computed(() => openTaskItems.value.filter((task) => isRecurringTask(task)));
    const planRuns = computed(() => tasksConfig.value?.runs ?? []);
    const activeLoopRunByTaskId = computed(() => {
      const result = new Map<string, TaskRun>();
      for (const run of planRuns.value) {
        if (!isActiveLoopRun(run)) continue;
        const existing = result.get(run.taskId);
        if (!existing || runSortTime(run) > runSortTime(existing)) result.set(run.taskId, run);
      }
      return result;
    });
    const visibleUserTasks = computed(() => {
      if (selectedPlanTaskId.value === "open") return sortUserTasksByRunState(openTaskItems.value);
      if (selectedPlanTaskId.value === "completed") return sortUserTasksByRunState(completedUserTasks.value);
      if (selectedPlanTaskId.value === "recurring") return sortUserTasksByRunState(recurringUserTasks.value);
      return sortUserTasksByRunState(openUserTasks.value);
    });
    const isTaskDraftVisible = computed(() => Boolean(
      taskDraft.value &&
      (!taskDraftTargetId.value || visibleUserTasks.value.some((task) => task.id === taskDraftTargetId.value))
    ));
    const selectedUserTaskPanelTitle = computed(() => {
      if (selectedPlanTaskId.value === "open") return "未完成任务";
      if (selectedPlanTaskId.value === "completed") return "已完成事项";
      if (selectedPlanTaskId.value === "recurring") return "周期任务";
      return "待办事项";
    });
    const selectedUserTaskPanelCount = computed(() => visibleUserTasks.value.length);
    const isUserTaskPanel = computed(() => selectedPlanTaskId.value === "custom" || selectedPlanTaskId.value === "open" || selectedPlanTaskId.value === "completed" || selectedPlanTaskId.value === "recurring");
    const planRunStats = computed(() => ({
      total: planRuns.value.length,
      errors: planRuns.value.filter((run) => run.status === "error").length,
      success: planRuns.value.filter((run) => run.status === "success").length,
      skipped: planRuns.value.filter((run) => run.status === "skipped").length
    }));
    const hasActiveLoopRun = computed(() => activeLoopRunByTaskId.value.size > 0);
    const activeBranchPathIds = computed(() => buildActivePath(sessionTree.value, activeLeafId.value));
    const branchRootNode = computed(() => {
      if (sessionTree.value.length === 0) return null;
      return compressSessionTreeNode(sessionTree.value[0]).node;
    });
    const branchRows = computed(() => {
      const rootNode = branchRootNode.value;
      if (!rootNode || !sessionTreeHasBranch(sessionTree.value)) return [];
      return flattenBranchRows(rootNode.children, activeBranchPathIds.value);
    });
    const branchEmptyText = computed(() => {
      if (isBlankSession.value || !activeSessionId.value) return "没有活动会话";
      if (!sessionTreeHasBranch(sessionTree.value) || branchRows.value.length === 0) return "当前会话没有分支";
      return "";
    });
    const visibleSessions = computed(() => {
      const projectSessions = sessions.value.filter((session) => session.projectId === activeProjectId.value);
      const result: Session[] = [];
      const collapsedDepths: number[] = [];

      for (const session of projectSessions) {
        while (collapsedDepths.length > 0 && collapsedDepths[collapsedDepths.length - 1] >= session.depth) {
          collapsedDepths.pop();
        }
        if (collapsedDepths.length > 0) continue;
        result.push(session);
        if (collapsedSessionIds.value[session.id]) {
          collapsedDepths.push(session.depth);
        }
      }

      return result;
    });
    const activeSession = computed(() => {
      if (isBlankSession.value) {
        return { id: blankSessionId.value, projectId: activeProjectId.value, title: "空白会话", time: "", branch: "草稿", depth: 0 };
      }
      return sessions.value.find((session) => session.id === activeSessionId.value) ?? visibleSessions.value[0] ?? sessions.value[0] ?? fallbackSession;
    });
    const activeModel = computed(() => models.value.find((model) => model.id === activeModelId.value) ?? models.value[0] ?? fallbackModel);
    const sendModel = computed(() => models.value.find((model) => model.id === sendModelId.value) ?? models.value[0] ?? fallbackModel);
    const pluginModelOptions = computed(() => createModelPatternOptions(models.value));
    const pluginCapabilityModelOptions = computed(() => createCapabilityModelPatternOptions(capabilityModelDrafts.value));
    const activeCapabilityKind = computed<ModelCapabilityKind | null>(() => showModelDefaults.value || activeModelManagerTab.value === "chat" ? null : activeModelManagerTab.value);
    const activeCapabilityGroup = computed(() => activeCapabilityKind.value ? capabilityModelDrafts.value[activeCapabilityKind.value] : null);
    const activeCapabilityLabel = computed(() => activeCapabilityKind.value ? capabilityKindLabels[activeCapabilityKind.value] : "");
    const activeCapabilityDescription = computed(() => activeCapabilityKind.value ? capabilityKindDescriptions[activeCapabilityKind.value] : "");
    const selectedCapabilityModel = computed(() => {
      const group = activeCapabilityGroup.value;
      const index = selectedCapabilityModelIndex.value;
      return group && index !== null ? group.models[index] ?? null : null;
    });
    const capabilityProviderOptions = computed(() => modelsConfig.value?.providers ?? []);
    const providerSupportsChat = computed(() => providerProfiles.find(item => item.id === providerProfileDraft.value)?.supportsChat !== false);
    function capabilitySelectableProviders(kind: ModelCapabilityKind, model: CapabilityModelConfig) {
      return capabilityProviderOptions.value;
    }
    watch(capabilityProviderOptions, () => {
      for (const kind of Object.keys(capabilityModelDrafts.value) as ModelCapabilityKind[]) {
        for (const model of capabilityModelDrafts.value[kind].models) if (model.protocolMode === "auto") {
          const next = recommendedCapabilityApi(kind, capabilityProviderOptions.value.find(provider => provider.name === model.provider));
          if (next !== model.api) { model.api = next; model.catalog = undefined; }
        }
      }
    });
    const visibleMessages = computed(() => {
      const pairedToolCallIds = collectToolCallIds(messages.value);
      const displayMessages = messages.value.filter((message) => shouldShowMessage(message, pairedToolCallIds));
      return mergeDisplayAndPendingMessages(
        displayMessages,
        pendingMessages.value.filter((pending) => !hasMatchingRealMessage(pending))
      );
    });
    const activeBackgroundMediaTasks = computed(() => activeMediaTasks(messages.value));
    const activeBackgroundMediaTask = computed(() => activeBackgroundMediaTasks.value.at(-1) ?? null);
    const activeBackgroundMediaTaskIds = computed(() => new Set(
      activeBackgroundMediaTasks.value.map((task) => task.taskId)
    ));
    const activeBackgroundMediaTaskLabel = computed(() => (
      activeBackgroundMediaTask.value?.kind === "video" ? "视频后台生成中" : "图片后台生成中"
    ));
    const toolResultsByCallId = computed(() => {
      const results = new Map<string, ChatMessage>();
      for (const message of messages.value) {
        if (message.role === "tool" && message.toolCallId) results.set(message.toolCallId, message);
      }
      return results;
    });
    const latestVisibleUserMessageId = computed(() => {
      for (let index = visibleMessages.value.length - 1; index >= 0; index -= 1) {
        const message = visibleMessages.value[index];
        if (message?.role === "user") return message.id;
      }
      return "";
    });
    const currentSessionStats = computed<SessionStats>(() => {
      const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
      let cost = 0;
      let assistantMessages = 0;
      let toolCalls = 0;
      let toolResults = 0;
      for (const message of messages.value) {
        if (message.role === "assistant") {
          assistantMessages += 1;
          for (const block of assistantOrderedBlocks(message)) {
            if (block.type === "toolCall") toolCalls += 1;
          }
          const usage = message.usage;
          if (usage) {
            tokens.input += usage.input ?? 0;
            tokens.output += usage.output ?? 0;
            tokens.cacheRead += usage.cacheRead ?? 0;
            tokens.cacheWrite += usage.cacheWrite ?? 0;
            cost += usage.cost?.total ?? 0;
          }
        } else if (message.role === "tool") {
          toolResults += 1;
        }
      }
      tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
      return {
        sessionFile: agentState.value?.sessionFile,
        sessionId: activeSessionId.value,
        totalMessages: messageWindowTotal.value || messages.value.length,
        userMessages: messages.value.filter((message) => message.role === "user").length,
        assistantMessages,
        toolCalls,
        toolResults,
        tokens,
        cost,
        contextUsage: agentState.value?.contextUsage
          ? {
              percentage: agentState.value.contextUsage.percentage ?? agentState.value.contextUsage.percent,
              usedTokens: agentState.value.contextUsage.tokens ?? undefined,
              maxTokens: agentState.value.contextUsage.contextWindow
            }
          : undefined
      };
    });
    const reportedSessionStats = computed(() => sessionStats.value ?? currentSessionStats.value);
    const currentSessionContextPercent = computed(() =>
      reportedSessionStats.value.contextUsage?.percentage ?? agentState.value?.contextUsage?.percentage ?? agentState.value?.contextUsage?.percent
    );
    const hasEarlierMessages = computed(() => messageWindowHasMoreBefore.value && Boolean(messageWindowCursor.value));
    const messageWindowSummary = computed(() => (
      messageWindowTotal.value > messages.value.length
        ? `已显示 ${messages.value.length} / ${messageWindowTotal.value} 条`
        : ""
    ));
    const visibleStreamingMessage = computed(() => {
      const message = streamState.value.streamingMessage;
      if (!message) return null;
      if (!shouldShowMessage(message, collectToolCallIds(messages.value))) return null;
      return streamingMessageToDisplay(message);
    });
    const unprojectedConversationMessages = computed(() => {
      const streaming = visibleStreamingMessage.value;
      if (!streaming) return visibleMessages.value;
      const existingIndex = visibleMessages.value.length - 1;
      if (visibleMessages.value[existingIndex]?.id !== streaming.id) return [...visibleMessages.value, streaming];
      const result = visibleMessages.value.slice();
      result[existingIndex] = streaming;
      return result;
    });
    const assistantRenderProjection = computed(() =>
      buildAssistantRenderProjection(visibleMessages.value, assistantOrderedBlocks)
    );
    const conversationTurnProjection = computed(() =>
      buildConversationTurnProjection(
        visibleMessages.value,
        activeModel.value.label,
        assistantRenderProjection.value.renderAnchorByAssistantId
      )
    );
    const activeSettledTurnMeta = computed(() => {
      const last = visibleMessages.value.at(-1);
      return last ? conversationTurnProjection.value.get(last.id) ?? null : null;
    });
    const displayedConversationMessages = computed(() =>
      unprojectedConversationMessages.value.filter((message) => (
        (message.role !== "tool" || message.toolName !== turnPlanToolName)
        && (
          message.role !== "assistant"
          || message.id === visibleStreamingMessage.value?.id
          || !assistantRenderProjection.value.hiddenAssistantIds.has(message.id)
        )
      ))
    );
    const assistantTurnProcessLayouts = computed(() => {
      const entriesByTurn = new Map<string, Array<{ messageId: string; items: AssistantDisplayItem[] }>>();
      for (const message of displayedConversationMessages.value) {
        if (message.role !== "assistant") continue;
        const turnKey = conversationTurnMeta(message)?.key ?? message.id;
        const entries = entriesByTurn.get(turnKey) ?? [];
        entries.push({ messageId: message.id, items: assistantDisplayItems(message) });
        entriesByTurn.set(turnKey, entries);
      }
      return new Map([...entriesByTurn].map(([turnKey, entries]) => (
        [turnKey, buildAssistantTurnProcessLayout(entries)]
      )));
    });
    const conversationWindow = computed(() => selectRecentConversationTurns(
      displayedConversationMessages.value,
      conversationPartBudget.value,
      (message) => message.role === "user",
      (message) => {
        if (message.role !== "assistant") return Math.max(messageDisplayBlocks(message).length, 1);
        return Math.max(assistantRenderProjection.value.blocksByAssistantId.get(message.id)?.length ?? 0, 1);
      }
    ));
    const renderedConversationMessages = computed(() => conversationWindow.value.items);
    const hasBudgetedEarlierMessages = computed(() => conversationWindow.value.hiddenItemCount > 0);
    const hasEarlierConversationMessages = computed(() => hasBudgetedEarlierMessages.value || hasEarlierMessages.value);
    const virtualizedMessageIds = computed(() => idsOutsideRecentTurns(
      renderedConversationMessages.value.filter((message) => message.status !== "pending"),
      fullyRenderedRecentTurnCount,
      (message) => message.role === "user",
      (message) => message.id
    ));
    const isBlankSessionStart = computed(() =>
      isBlankSession.value && visibleMessages.value.length === 0 && !visibleStreamingMessage.value && !isStreaming.value
    );
    const streamingTokenStats = computed(() => {
      const message = visibleStreamingMessage.value;
      if (!message) return { estimatedTokens: 0, tokensPerSecond: null as number | null };
      const estimatedTokens = Math.round(messageApproxChars(message) / 4);
      return { estimatedTokens, tokensPerSecond: streamSpeedTps.value };
    });
    const streamElapsedSeconds = computed(() => {
      streamStatsUpdatedAt.value;
      if (!isStreaming.value || streamStartedAt.value === null) return 0;
      return Math.max(0, Math.floor((Date.now() - streamStartedAt.value) / 1000));
    });
    const liveStreamStatusLabel = computed(() => {
      streamStatsUpdatedAt.value;
      if (agentPhase.value?.kind === "running_tools") return phaseLabel(agentPhase.value).replace(/\.\.\.$/, "");
      const blocks = visibleStreamingMessage.value ? messageDisplayBlocks(visibleStreamingMessage.value) : [];
      const lastBlock = blocks.at(-1);
      if (lastBlock?.type === "thinking") return "思考中";
      if (blocks.some((block) => block.type === "text" && block.text.trim())) return "正在生成";
      return phaseLabel(agentPhase.value).replace(/\.\.\.$/, "");
    });
    const turnPlanCompletedCount = computed(() => turnPlan.value?.items.filter((item) => (
      item.status === "completed" || item.status === "cancelled"
    )).length ?? 0);
    const turnPlanProgressLabel = computed(() => {
      const plan = turnPlan.value;
      return plan ? `${turnPlanCompletedCount.value}/${plan.items.length}` : "0/0";
    });
    const turnPlanCurrentLabel = computed(() => {
      const plan = turnPlan.value;
      if (!plan) return "";
      if (plan.finished) return plan.items.every((item) => item.status === "completed") ? "已完成" : "本轮已结束";
      return plan.items.find((item) => item.status === "in_progress")?.title
        ?? plan.items.find((item) => item.status === "pending")?.title
        ?? "正在收尾";
    });
    const availableThinkingLevels = computed(() => {
      if (!sendModel.value.reasoning) return thinkingLevels.filter((level) => level.id === "off");
      return thinkingLevels.filter((level) => isThinkingLevelAvailable(sendModel.value.thinkingLevelMap, level.id));
    });
    const availableSendThinkingLevels = computed<SendThinkingLevelOption[]>(() => [
      { id: "auto", label: "自动", description: "沿用默认设置" },
      ...availableThinkingLevels.value.map((level) => ({
        id: level.id,
        label: availableThinkingLevels.value.filter(item => item.id !== "off").length === 1 && level.id !== "off" ? "开启" : level.label,
        description: availableThinkingLevels.value.filter(item => item.id !== "off").length === 1 && level.id !== "off" ? "启用模型思考" : thinkingLevelDescriptions[level.id] ?? level.label
      }))
    ]);
    const selectedModelDraft = computed(() =>
      selectedModelIndex.value === null ? null : modelDrafts.value[selectedModelIndex.value] ?? null
    );
    const selectedModelEffectiveApi = computed(() => selectedModelDraft.value?.api || providerApiType.value);
    const selectedModelConnection = computed(() => resolveModelConnection(currentProviderConnection(), selectedModelDraft.value ?? {}));
    const selectedModelCapabilityState = computed(() => ({
      reasoning: resolveCapability(selectedModelDraft.value?.reasoningMode, selectedModelDraft.value?.catalog?.reasoning),
      vision: resolveCapability(selectedModelDraft.value?.visionMode, selectedModelDraft.value?.catalog?.vision)
    }));
    function currentProviderConnection() {
      return { name: providerNameDraft.value, profile: providerProfileDraft.value, baseUrl: providerBaseUrl.value, api: providerApiType.value, apiKey: providerApiKey.value, authHeader: providerAuthHeader.value };
    }
    function capabilityConnection(model: CapabilityModelConfig, kind: ModelCapabilityKind) {
      const provider = capabilityProviderOptions.value.find(item => item.name === model.provider);
      return resolveModelConnection(provider, model, kind);
    }
    function capabilityStateLabel(state: boolean | null) { return state === true ? '支持' : state === false ? '不支持' : '未知'; }
    function resetChatConnection(model: ModelConfigModel) { model.api = ''; model.baseUrl = ''; }
    const capabilityCatalogConnections = new WeakMap<CapabilityModelConfig, string>();
    watch(() => capabilityManagerTabs.flatMap(tab => capabilityModelDrafts.value[tab.id].models.map((model, index) => ({
      model, index, kind: tab.id, key: JSON.stringify([capabilityConnection(model, tab.id), model.id])
    }))), entries => {
      for (const { model, kind, index, key } of entries) {
        const previous = capabilityCatalogConnections.get(model);
        capabilityCatalogConnections.set(model, key);
        if (previous !== undefined && previous !== key) {
          model.catalog = undefined;
          const fetchKey = capabilityFetchKey(kind, index);
          delete capabilityCatalogStatus.value[fetchKey];
          delete capabilityFetchedModelIds.value[fetchKey];
          if (activeCapabilityPickerKey.value === fetchKey) activeCapabilityPickerKey.value = '';
        }
      }
    }, { flush: 'sync' });
    function resetCapabilityConnection(model: CapabilityModelConfig, kind: ModelCapabilityKind) {
      model.baseUrl = ''; model.apiKey = ''; model.protocolMode = 'auto';
      model.api = capabilityProtocolRecommendation(kind, model);
      resetCapabilityModelDetails(model);
    }
    const selectedModelUsesOpenAICompat = computed(() =>
      selectedModelEffectiveApi.value === "openai-completions" || selectedModelEffectiveApi.value === "openai-responses"
    );
    const selectedModelUsesOpenAICompletions = computed(() => selectedModelEffectiveApi.value === "openai-completions");
    const selectedModelThinkingSummary = computed(() => {
      const model = selectedModelDraft.value;
      if (!model) return "";
      const { thinkingLevelMap } = chatProtocolDefaults({
        profile: providerProfileDraft.value,
        baseUrl: model.baseUrl || providerBaseUrl.value,
        api: selectedModelEffectiveApi.value
      }, model);
      const available = thinkingLevels.filter(level => typeof thinkingLevelMap[level.id] === "string");
      return available.map(level => available.filter(item => item.id !== "off").length === 1 && level.id !== "off" ? "开启" : level.label).join(" / ") || "未声明可用等级";
    });
    const providerUsesOpenAICompat = computed(() =>
      providerApiType.value === "openai-completions" || providerApiType.value === "openai-responses"
    );
    const isChatModelConfigDirty = computed(() => providerDraftFingerprint() !== providerDraftBaseline.value);
    const isCapabilityModelConfigDirty = computed(() => capabilityDraftFingerprint() !== capabilityDraftBaseline.value);
    const selectedProviderDisplayName = computed(() => providerDisplayNameDraft.value || providerNameDraft.value || "新供应商");
    const oauthProfileProviderIds: Record<string, string> = {
      openai: "openai",
      anthropic: "anthropic",
      openrouter: "openrouter",
      xai: "xai"
    };
    const draftOAuthProviderId = computed(() => oauthProfileProviderIds[providerProfileDraft.value] ?? "");
    const selectedProviderAuth = computed<ModelProviderAuth | null>(() => {
      const saved = selectedProviderName.value
        ? modelsConfig.value?.providers.find((provider) => provider.name === selectedProviderName.value)?.auth
        : undefined;
      if (saved?.oauthSupported) return saved;
      if (!draftOAuthProviderId.value) return saved ?? null;
      return {
        oauthSupported: true,
        oauthConfigured: modelAuthConfiguredProvider.value === draftOAuthProviderId.value,
        oauthName: providerProfiles.find((profile) => profile.id === providerProfileDraft.value)?.label,
        authType: modelAuthConfiguredProvider.value === draftOAuthProviderId.value ? "oauth" : null,
        configured: modelAuthConfiguredProvider.value === draftOAuthProviderId.value
      };
    });
    const modelAuthProviderId = computed(() => {
      if (selectedProviderAuth.value?.oauthSupported && selectedProviderName.value) return selectedProviderName.value;
      return draftOAuthProviderId.value || selectedProviderName.value;
    });
    const modelAuthEvents = computed(() => modelAuthOperation.value?.events ?? []);
    const activeChatProviderKey = computed(() => selectedProviderName.value || "__draft__");
    const chatProviderTreeItems = computed<ChatProviderTreeItem[]>(() => {
      const providers = modelsConfig.value?.providers ?? [];
      const items: ChatProviderTreeItem[] = [];
      let hasActiveProvider = false;
      for (const provider of providers) {
        if (provider.name === selectedProviderName.value) {
          hasActiveProvider = true;
          items.push({
            key: provider.name,
            label: selectedProviderDisplayName.value,
            provider: null,
            models: modelDrafts.value
          });
          continue;
        }
        items.push({
          key: provider.name,
          label: provider.displayName || provider.name,
          provider,
          models: provider.models
        });
      }
      if (!hasActiveProvider) {
        items.push({
          key: "__draft__",
          label: selectedProviderDisplayName.value,
          provider: null,
          models: modelDrafts.value
        });
      }
      return items;
    });
    function providerCapabilityNodes(name: string) {
      if (name === '__draft__') return [];
      return capabilityManagerTabs.flatMap(tab => capabilityModelDrafts.value[tab.id].models.map((model, index) => ({ kind: tab.id, label: tab.label, model, index }))
        .filter(node => node.model.provider === (name === '__draft__' ? '' : name)));
    }
    function matchesModelFilter(kind: ModelManagerTab, id: string, name = '', providerLabel = '') {
      const query = modelManagerSearch.value.trim().toLowerCase();
      return (modelManagerFilter.value === 'all' || modelManagerFilter.value === kind) && (!query || (providerLabel + ' ' + id + ' ' + name).toLowerCase().includes(query));
    }
    const visibleProviderTreeItems = computed(() => chatProviderTreeItems.value.filter(item => {
      const query = modelManagerSearch.value.trim().toLowerCase();
      const nameMatches = !query || item.label.toLowerCase().includes(query);
      const childrenMatch = item.models.some(model => matchesModelFilter('chat', model.id, model.name)) || providerCapabilityNodes(item.key).some(node => matchesModelFilter(node.kind, node.model.id, node.model.name));
      const kind = modelManagerFilter.value;
      return childrenMatch || nameMatches && (kind === 'all' || (kind === 'chat' ? item.models.length > 0 : providerCapabilityNodes(item.key).some(node => node.kind === kind)));
    }));
    const standaloneCapabilityNodes = computed(() => capabilityManagerTabs.flatMap(tab => capabilityModelDrafts.value[tab.id].models.map((model, index) => ({ kind: tab.id, label: tab.label, model, index }))
      .filter(node => !capabilityProviderOptions.value.some(provider => provider.name === node.model.provider) && matchesModelFilter(node.kind, node.model.id, node.model.name))));
    const defaultChatModelOptions = computed(() => (modelsConfig.value?.providers ?? []).flatMap(provider => provider.models.map(model => ({
      key: provider.name + ':' + model.id, label: (provider.displayName || provider.name) + ' / ' + (model.name || model.id)
    }))));
    const filteredFetchedProviderModels = computed(() => fetchedProviderModelIds.value.filter(id => id.toLowerCase().includes(providerModelSearch.value.trim().toLowerCase())));
    function selectFilteredFetchedModels(selected: boolean) {
      selectedFetchedModelIds.value = { ...selectedFetchedModelIds.value, ...Object.fromEntries(filteredFetchedProviderModels.value.map(id => [id, selected || modelDrafts.value.some(model => model.id === id)])) };
    }
    function applyFetchedModelSelection() {
      modelDrafts.value = buildModelsForSave();
      for (const model of modelDrafts.value) updateAutomaticModelCapabilities(model);
      modelSaveStatus.value = '所选模型已加入草稿，请保存设置。';
    }
    function catalogStatusLabel(status?: { catalogSource: string; fetchedAt: string }) {
      if (!status) return '';
      return ({ live: '服务器目录', builtin: '内置推荐', cache: '缓存目录' }[status.catalogSource] ?? '模型目录')
        + ' · ' + new Date(status.fetchedAt).toLocaleString();
    }
    function modelTestFingerprint(model: ModelConfigModel) {
      return JSON.stringify([currentProviderConnection(), model.id, model.api, model.baseUrl, model.strictTools, model.developerRoleMode, model.maxTokensField, model.sessionAffinityFormat, modelTestKind.value]);
    }
    const selectedModelAvailability = computed(() => selectedModelDraft.value ? modelAvailability.value[modelTestFingerprint(selectedModelDraft.value)] : undefined);
    watch(() => selectedModelDraft.value ? modelTestFingerprint(selectedModelDraft.value) : '', () => { modelTestResult.value = null; });
    function updateAutomaticModelCapabilities(model: ModelConfigModel) {
      model.reasoning = resolveCapability(model.reasoningMode, model.catalog?.reasoning) === true;
      const next = resolveCapability(model.visionMode, model.catalog?.vision) === true ? ['text', 'image'] : ['text'];
      if (model.input.join(',') !== next.join(',')) model.input = next;
    }
    const chatCatalogConnections = new WeakMap<ModelConfigModel, string>();
    const chatMetadataByConnection = new Map<string, ChatModelMetadata>();
    watch(() => modelDrafts.value.map(model => ({ model, key: JSON.stringify([resolveModelConnection(currentProviderConnection(), model), model.id]) })), entries => {
      for (const { model, key } of entries) {
        const previous = chatCatalogConnections.get(model);
        chatCatalogConnections.set(model, key);
        if (previous !== undefined && previous !== key) {
          if (model.catalog) chatMetadataByConnection.set(previous, structuredClone(JSON.parse(JSON.stringify(model.catalog))));
          const metadata = chatMetadataByConnection.get(key) ?? (!model.api && !model.baseUrl && providerCatalogConnectionKey.value === JSON.stringify(currentProviderConnection())
            ? fetchedChatMetadata.value[model.id] : undefined);
          model.catalog = metadata ? structuredClone(metadata) : undefined;
          updateAutomaticModelCapabilities(model);
        }
      }
    }, { flush: 'sync' });
    watch(() => modelDrafts.value.map(model => [model.id, model.api, model.baseUrl, model.reasoningMode, model.visionMode, model.catalog]), () => {
      for (const model of modelDrafts.value) updateAutomaticModelCapabilities(model);
    }, { deep: true });
    function openModelDefaults() { showModelDefaults.value = true; modelSaveStatus.value = ''; }
    function selectProviderCapability(item: ChatProviderTreeItem, kind: ModelCapabilityKind, index: number) {
      if (item.key !== activeChatProviderKey.value && isChatModelConfigDirty.value) { modelSaveStatus.value = '当前供应商有未保存改动，请先保存再切换。'; return; }
      selectChatProviderTreeItem(item);
      selectCapabilityModel(kind, index);
    }
    function addProviderCapability(kind: ModelCapabilityKind) {
      if (!selectedProviderName.value || isChatModelConfigDirty.value) { modelSaveStatus.value = '先保存供应商连接，再添加功能模型。'; return; }
      addCapabilityModel(kind, selectedProviderName.value);
    }
    function handleAddProviderCapability(event: Event) {
      const target = event.target as HTMLSelectElement;
      const tab = capabilityManagerTabs.find(item => item.id === target.value);
      if (tab) addProviderCapability(tab.id);
      target.value = '';
    }
    const selectedFetchedModelCount = computed(() =>
      fetchedProviderModelIds.value.filter((modelId) => selectedFetchedModelIds.value[modelId]).length
    );
    const selectedDirectoryRestrictionOption = computed(() =>
      directoryRestrictionOptions.find((option) => option.id === directoryRestriction.value) ?? directoryRestrictionOptions[0]
    );
    const directoryRestrictionLabel = computed(() => selectedDirectoryRestrictionOption.value.label);
    const currentToolPreset = computed<ToolPresetId>(() => selectedToolPreset.value);
    const currentToolPresetLabel = computed(() => {
      return toolPresetOptions.find((preset) => preset.id === currentToolPreset.value)?.label ?? "默认";
    });
    const activeToolSummary = computed(() => {
      const presetTools = toolPresetOptions.find((preset) => preset.id === selectedToolPreset.value)?.tools ?? [];
      if (isBlankSession.value) {
        return presetTools.length === 0 ? "新会话将不启用工具。" : `新会话将启用：${presetTools.join("、")}`;
      }
      const activeNames = tools.value.length > 0
        ? tools.value.filter((tool) => tool.active).map((tool) => tool.name)
        : presetTools;
      if (activeNames.length === 0) return "当前没有启用工具。";
      return `当前启用：${activeNames.join("、")}`;
    });
    const capabilityQuickItems = computed<CapabilityQuickItem[]>(() =>
      executableCapabilityKinds.map((kind) => {
        const group = capabilityModelDrafts.value[kind];
        const modelOptions = group.models
          .filter((model) => model.id.trim())
          .map((model) => ({
            key: capabilityModelKey(model),
            label: capabilityModelTitle(model)
          }));
        const defaultModel = group.defaultModel && modelOptions.some((model) => model.key === group.defaultModel)
          ? group.defaultModel
          : modelOptions[0]?.key ?? "";
        const defaultLabel = modelOptions.find((model) => model.key === defaultModel)?.label ?? "";
        const enabled = isCapabilityToolEnabled(kind);
        const configured = modelOptions.length > 0;
        return {
          kind,
          label: capabilityKindLabels[kind],
          enabled,
          configured,
          defaultModel,
          statusLabel: !configured ? "未配置模型" : enabled ? defaultLabel : "已关闭",
          modelOptions
        };
      })
    );
    const visibleCapabilities = computed(() => {
      const skillPlugins = new Set(capabilities.value.filter((item) => item.kind === "skill" && item.pluginId).map((item) => item.pluginId));
      const skillToolSets = new Set(capabilities.value.filter((item) => item.kind === "skill").flatMap((item) => item.toolSets));
      const setPlugins = new Set(capabilities.value.filter((item) => item.kind === "tool-set").map((item) => item.pluginId).filter(Boolean));
      const query = capabilitySearch.value.trim().toLocaleLowerCase();
      return capabilities.value.filter((item) => {
        if (item.kind === "plugin" && (skillPlugins.has(item.pluginId) || setPlugins.has(item.pluginId))) return false;
        if (item.kind === "tool-set" && item.toolSets.some((set) => skillToolSets.has(set))) return false;
        if (!query) return true;
        return `${item.label} ${item.description} ${item.pluginId ?? ""}`.toLocaleLowerCase().includes(query);
      });
    });
    const selectedCapabilityIds = computed(() => new Set(selectedCapabilities.value.map((item) => item.id)));
    const selectedCapabilityButtonLabel = computed(() => {
      if (selectedCapabilities.value.length === 0) return "Skill";
      if (selectedCapabilities.value.length === 1) return selectedCapabilities.value[0]?.label ?? "Skill";
      return `${selectedCapabilities.value.length} 个能力`;
    });
    function activeToolNamesForNewSession() {
      const presetTools = toolPresetOptions.find((preset) => preset.id === selectedToolPreset.value)?.tools;
      return presetTools ? [...presetTools] : [];
    }
    const rightPluginPanels = computed(() => {
      return collectRightPluginPanels(resources.value);
    });
    const activeRightPluginPanel = computed<RightPluginPanel | null>(() => {
      const tab = activeRightPanelTab(rightPanelTab.value, rightPluginPanels.value);
      if (tab === "chat" || tab === "review" || tab === "browser") return null;
      return rightPluginPanels.value.find((panel) => panel.key === tab) ?? null;
    });
    const gitReviewChangeCount = computed(() => {
      const turnCount = gitReviewSummary.value?.turn?.files.length ?? 0;
      if (turnCount > 0) return turnCount;
      return gitReviewSummary.value?.repository ? gitReviewSummary.value.files.length : 0;
    });
    const gitReviewAdditions = computed(() => {
      const turn = gitReviewSummary.value?.turn;
      return turn && turn.files.length > 0 ? turn.additions : gitReviewSummary.value?.additions ?? 0;
    });
    const gitReviewDeletions = computed(() => {
      const turn = gitReviewSummary.value?.turn;
      return turn && turn.files.length > 0 ? turn.deletions : gitReviewSummary.value?.deletions ?? 0;
    });
    const pluginPanelSourceUrl = computed(() => {
      const panel = activeRightPluginPanel.value;
      if (!panel || !activeProjectId.value || !activeSessionId.value || isBlankSession.value) return "";
      return buildPluginPanelUrl({
        projectId: activeProjectId.value,
        sessionId: activeSessionId.value,
        panel,
        darkMode: isDarkMode.value
      });
    });
    const imageViewerStyle = computed(() => {
      const viewer = imageViewer.value;
      if (!viewer?.naturalWidth || !viewer.naturalHeight) return undefined;
      return {
        width: `${Math.max(1, Math.round(viewer.naturalWidth * viewer.zoom))}px`,
        height: `${Math.max(1, Math.round(viewer.naturalHeight * viewer.zoom))}px`
      };
    });
    const imageViewerZoomLabel = computed(() => `${Math.round((imageViewer.value?.zoom ?? 1) * 100)}%`);
    const imageViewerMeta = computed(() => {
      const viewer = imageViewer.value;
      if (!viewer) return "";
      const parts: string[] = [];
      if (viewer.naturalWidth && viewer.naturalHeight) parts.push(`${viewer.naturalWidth} x ${viewer.naturalHeight}`);
      if (viewer.mimeType) parts.push(viewer.mimeType);
      if (viewer.size !== null) parts.push(formatBytes(viewer.size));
      return parts.join(" · ");
    });
    const isSidebarOpen = computed(() => isMobileLayout.value ? isSidebarDrawerOpen.value : isSidebarVisible.value);
    const isSidebarBackdropVisible = computed(() => isMobileLayout.value && isSidebarDrawerOpen.value);
    const isRightPanelBackdropVisible = computed(() => (isMobileLayout.value || (activeAppTab.value && isAppDrawerMode.value)) && isRightPanelVisible.value);
    const isMobileComposerPopoverOpen = computed(() =>
      isMobileLayout.value && (
        isModelDropdownOpen.value ||
        isThinkingDropdownOpen.value ||
        isCapabilityQuickOpen.value ||
        isCapabilityPickerOpen.value ||
        isToolPresetOpen.value
      )
    );
    const workspaceStyle = computed(() => {
      if (isMobileLayout.value) {
        return {
          gridTemplateColumns: "minmax(0, 1fr)"
        };
      }
      if (activeAppTab.value) {
        if (isAppDrawerMode.value || (!isChatDrawerOpen.value && !isRightPanelVisible.value)) return { gridTemplateColumns: isSidebarVisible.value ? `${sidebarWidth.value}px 6px minmax(0, 1fr)` : "minmax(0, 1fr)" };
        if (isSidebarVisible.value) {
          return {
            gridTemplateColumns: `${sidebarWidth.value}px 6px minmax(0, 1fr) 6px ${rightPanelWidth.value}px`
          };
        }
        return {
          gridTemplateColumns: `minmax(0, 1fr) 6px ${rightPanelWidth.value}px`
        };
      }
      if (isSidebarVisible.value && isRightPanelVisible.value) {
        return {
          gridTemplateColumns: `${sidebarWidth.value}px 6px minmax(0, 1fr) 6px ${rightPanelWidth.value}px`
        };
      }
      if (isSidebarVisible.value) {
        return {
          gridTemplateColumns: `${sidebarWidth.value}px 6px minmax(0, 1fr)`
        };
      }
      if (isRightPanelVisible.value) {
        return {
          gridTemplateColumns: `minmax(0, 1fr) 6px ${rightPanelWidth.value}px`
        };
      }
      return {
        gridTemplateColumns: "minmax(0, 1fr)"
      };
    });
    const thinkingLabel = computed(
      () => sendThinkingLevel.value === "auto"
        ? "自动"
        : availableSendThinkingLevels.value.find((level) => level.id === sendThinkingLevel.value)?.label ?? "中"
    );
    const sidebarToggleTitle = computed(() => (isSidebarOpen.value ? "隐藏侧边栏" : "显示侧边栏"));
    const rightPanelToggleTitle = computed(() => ((isRightPanelVisible.value || (activeAppTab.value && isChatDrawerOpen.value)) ? "隐藏右侧栏" : "显示右侧栏"));
    const themeToggleTitle = computed(() => (isDarkMode.value ? "切换浅色模式" : "切换深色模式"));
    const activeAppTab = computed(() => appTabs.value.find((item) => item.definition.key === activeAppKey.value) ?? null);
    const isAppDrawerMode = computed(() => isMobileLayout.value
      || workspaceWidth.value - (isSidebarVisible.value ? sidebarWidth.value + 6 : 0) - rightPanelWidth.value - 6 < 400);
    const selectedApp = computed(() => apps.value.find(item => item.key === selectedAppKey.value) ?? apps.value[0] ?? null);

    const selectedAppConfig = computed(() => {
      const app = selectedApp.value;
      if (!app) return {};
      const draft = appDraft(app);
      return appConfigScope.value === "global" && app.installationScope !== "project" ? draft.globalConfig : draft.projectConfig;
    });
    const selectedAppFields = computed(() => selectedApp.value ? pluginSchemaFields({ manifest: selectedApp.value }, selectedAppConfig.value) : []);
    const visibleAppFields = computed(() => selectedAppFields.value.filter(field => appAdvancedOpen.value || !field.advanced));
    const hiddenAppFieldCount = computed(() => selectedAppFields.value.filter(field => field.advanced).length);
    const hasAppDraftChanges = computed(() => appPanelNeedsReload.value || apps.value.some(app => appDraftChanged(app)));
    function appDraft(app: AppDefinition): ExtensionDraft {
      return appDrafts.value[app.packageId] ?? { globalEnabled: app.globalEnabled, projectEnabled: app.projectConfigured ? app.projectEnabled : null,
        globalConfig: cloneConfig(app.config.globalEffective), projectConfig: cloneConfig(app.config.effective) };
    }
    function resetAppDrafts() {
      appDrafts.value = {};
      for (const app of apps.value) appDrafts.value[app.packageId] = appDraft(app);
      appPanelNeedsReload.value = false; appSaveStatus.value = "";
    }
    function appDraftChanged(app: AppDefinition) {
      const draft = appDrafts.value[app.packageId];
      return Boolean(draft && (draft.globalEnabled !== app.globalEnabled || draft.projectEnabled !== (app.projectConfigured ? app.projectEnabled : null)
        || !sameJsonObject(draft.globalConfig, app.config.globalEffective) || !sameJsonObject(draft.projectConfig, app.config.effective)));
    }
    function appProjectEnabled(app: AppDefinition) { const draft = appDraft(app); return draft.projectEnabled ?? draft.globalEnabled; }
    function toggleAppEnabled(app: AppDefinition, scope: PluginConfigScope) {
      const draft = appDraft(app);
      appDrafts.value = { ...appDrafts.value, [app.packageId]: { ...draft, [scope === "global" ? "globalEnabled" : "projectEnabled"]:
        scope === "global" ? !draft.globalEnabled : !appProjectEnabled(app) } };
      appSaveStatus.value = "待保存并重载";
    }
    function updateAppConfigFieldValue(field: PluginSchemaField, value: unknown) {
      const app = selectedApp.value;
      if (!app) return;
      const draft = appDraft(app), key = appConfigScope.value === "global" && app.installationScope !== "project" ? "globalConfig" : "projectConfig";
      appDrafts.value = { ...appDrafts.value, [app.packageId]: { ...draft, [key]: setNestedConfigValue(draft[key], field.path, value) } };
      appSaveStatus.value = "待保存并重载";
    }
    async function uninstallApp(app: AppDefinition) {
      const projectId = activeProjectId.value;
      if (!projectId || appAvailabilityBusy.value || app.installationScope === "system") return;
      if (!window.confirm(`卸载应用“${app.packageName}”？`)) return;
      appAvailabilityBusy.value = true;
      try {
        const response = await fetch("/api/apps/uninstall", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, packageId: app.packageId }) });
        const data = await response.json() as { error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (projectId === activeProjectId.value) { await loadApps(projectId); await loadSkills(); }
      } catch (error) { if (projectId === activeProjectId.value) appError.value = error instanceof Error ? error.message : String(error); }
      finally { appAvailabilityBusy.value = false; }
    }
    function appConfigPanelUrl(app: AppDefinition) {
      return `/api/apps/config-panel?${new URLSearchParams({ projectId: activeProjectId.value, packageId: app.packageId, scope: appConfigScope.value })}`;
    }
    async function saveAppChanges() {
      const projectId = activeProjectId.value;
      if (!projectId || appAvailabilityBusy.value) return;
      const patches: { packageId: string; scope: PluginConfigScope; enabled?: boolean; config?: Record<string, unknown> }[] = [];
      for (const app of [...new Map(apps.value.map(app => [app.packageId, app])).values()]) {
        const draft = appDraft(app);
        for (const scope of ["global", "project"] as const) {
          if (scope === "global" && app.installationScope === "project") continue;
          const enabled = scope === "global" ? draft.globalEnabled : draft.projectEnabled;
          const currentEnabled = scope === "global" ? app.globalEnabled : app.projectConfigured ? app.projectEnabled : null;
          const config = scope === "global" ? draft.globalConfig : draft.projectConfig;
          const currentConfig = scope === "global" ? app.config.globalEffective : app.config.effective;
          if (enabled !== currentEnabled || !sameJsonObject(config, currentConfig)) patches.push({ packageId: app.packageId, scope,
            ...(enabled !== null && enabled !== currentEnabled ? { enabled } : {}), ...(!sameJsonObject(config, currentConfig) ? { config } : {}) });
        }
      }
      appAvailabilityBusy.value = true;
      try {
        const response = await fetch("/api/apps/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, patches }) });
        const data = await response.json() as { error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (projectId !== activeProjectId.value) return;
        await loadApps(projectId); await loadSkills();
        appSaveStatus.value = "已保存并重载";
      } catch (error) { if (projectId === activeProjectId.value) appSaveStatus.value = `保存失败：${error instanceof Error ? error.message : String(error)}`; }
      finally { appAvailabilityBusy.value = false; }
    }
    function selectExtensionTab(tab: "apps" | "plugins" | "skills") {
      extensionTab.value = tab;
      skillAddMode.value = false;
      skillPluginMode.value = tab === "plugins";
    }
    function selectApp(app: AppDefinition) {
      selectedAppKey.value = app.key;
      appAdvancedOpen.value = false;
      if (app.installationScope === "project") appConfigScope.value = "project";
      skillAddMode.value = false;
    }
    async function setAppAvailability(app: AppDefinition, enabled: boolean, scope: "project" | "global") {
      const projectId = activeProjectId.value;
      if (appAvailabilityBusy.value || !projectId) return;
      appAvailabilityBusy.value = true;
      try {
        const response = await fetch("/api/apps/availability", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, key: app.key, enabled, scope }) });
        const result = await response.json() as { error?: string };
        if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
        if (projectId === activeProjectId.value) await loadApps(projectId);
      } catch (error) { if (projectId === activeProjectId.value) appError.value = error instanceof Error ? error.message : String(error); }
      finally { appAvailabilityBusy.value = false; }
    }
    const availableApps = computed(() => apps.value.filter((item) => item.available && item.enabled));
    const pinnedAppKeys = computed(() => {
      void pinnedAppsRevision.value;
      if (!activeProjectId.value || typeof window === "undefined") return new Set<string>();
      try {
        const stored = window.localStorage.getItem(`pinory.pinnedApps.${activeProjectId.value}`);
        const raw = stored === null ? apps.value.filter(app => app.renderer === "files").map(app => app.key) : JSON.parse(stored);
        return new Set(Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : []);
      } catch { return new Set<string>(); }
    });
    const pinnedApps = computed(() => availableApps.value.filter((item) => pinnedAppKeys.value.has(item.key)));
    function savePinnedAppKeys(keys: Set<string>) {
      if (!activeProjectId.value || typeof window === "undefined") return;
      window.localStorage.setItem(`pinory.pinnedApps.${activeProjectId.value}`, JSON.stringify([...keys]));
      pinnedAppsRevision.value++;
    }
    function togglePinnedApp(app: AppDefinition) {
      const keys = new Set(pinnedAppKeys.value);
      if (keys.has(app.key)) keys.delete(app.key); else keys.add(app.key);
      savePinnedAppKeys(keys);
    }
    function appIsPinned(app: AppDefinition) { return pinnedAppKeys.value.has(app.key); }
    async function loadApps(projectId = activeProjectId.value) {
      const request = ++appCatalogRequest;
      if (!projectId) { apps.value = []; return; }
      try {
        const response = await fetch(`/api/apps/catalog?projectId=${encodeURIComponent(projectId)}`);
        const data = await response.json() as { apps?: AppDefinition[]; error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (projectId !== activeProjectId.value || request !== appCatalogRequest) return;
        apps.value = data.apps ?? [];
        resetAppDrafts();
        appError.value = "";
        for (const tab of appTabs.value) {
          const current = apps.value.find((item) => item.key === tab.definition.key);
          if (current?.renderer === "files" && tab.definition.renderer === "files" && current.enabled && current.available) {
            tab.definition = current;
          } else if (!current || !current.enabled || !current.available || JSON.stringify(current) !== JSON.stringify(tab.definition)) {
            void closeApp(tab.definition.key, true);
          }
        }
      } catch (error) {
        if (projectId !== activeProjectId.value || request !== appCatalogRequest) return;
        apps.value = [];
        appError.value = error instanceof Error ? error.message : String(error);
      }
    }
    async function openApp(app: AppDefinition) {
      if (!app.available || !app.enabled || !activeProjectId.value) return;
      appError.value = "";
      const existing = appTabs.value.find((item) => item.definition.key === app.key);
      if (existing) {
        activeAppKey.value = app.key; isChatDrawerOpen.value = !isAppDrawerMode.value;
        rightPanelTab.value = "chat"; isRightPanelVisible.value = false;
        if (isMobileLayout.value) closeSidebarDrawer();
        return;
      }
      const projectId = activeProjectId.value;
      const revision = appProjectRevision;
      const pendingKey = `${revision}:${app.key}`;
      const pending = openingApps.get(pendingKey);
      if (pending) return pending;
      const opening = (async () => { try {
        const response = await fetch("/api/apps/open", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, key: app.key }) });
        const data = await response.json() as AppConnection & { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (projectId !== activeProjectId.value || revision !== appProjectRevision) {
          await releaseAppConnection(data); return;
        }
        appTabs.value = [...appTabs.value, { id: data.token, definition: data.definition, connection: data }];
        activeAppKey.value = app.key;
        isChatDrawerOpen.value = !isAppDrawerMode.value;
        rightPanelTab.value = "chat";
        isRightPanelVisible.value = false;
        if (isMobileLayout.value) closeSidebarDrawer();
      } catch (error) {
        if (projectId !== activeProjectId.value || revision !== appProjectRevision) return;
        appError.value = error instanceof Error ? error.message : String(error);
      } finally { openingApps.delete(pendingKey); } })();
      openingApps.set(pendingKey, opening);
      return opening;
    }
    async function releaseAppConnection(connection: AppConnection) {
      await fetch("/api/apps/close", { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": connection.token }, body: "{}", keepalive: true }).catch(() => {});
    }
    async function closeApp(key: string, discard = false) {
      const tab = appTabs.value.find((item) => item.definition.key === key);
      if (!tab) return;
      if (appDirty.value[tab.id] && !discard) { closeConfirmAppKey.value = key; return; }
      if (closeConfirmAppKey.value === key) closeConfirmAppKey.value = "";
      delete appDirty.value[tab.id];
      const index = appTabs.value.findIndex((item) => item.definition.key === key);
      if (index < 0) return;
      const next = appTabs.value.filter((item) => item.definition.key !== key);
      appTabs.value = next;
      if (activeAppKey.value === key) activeAppKey.value = next[Math.min(index, next.length - 1)]?.definition.key ?? "";
      if (!next.length) { isChatDrawerOpen.value = false; if (rightPanelTab.value === "chat") isRightPanelVisible.value = false; }
      if (tab.connection) await releaseAppConnection(tab.connection);
    }
    function handleAppChanged(connection: AppConnection, snapshot: AppSnapshot) {
      appTabs.value = appTabs.value.map(tab => tab.connection?.token === connection.token && snapshot.revision >= tab.connection.snapshot.revision
        ? { ...tab, connection: { ...tab.connection, snapshot } } : tab);
    }
    function handleAppInvalidated(connection: AppConnection, message: string) {
      if (!appConnections.value.some(item => item.token === connection.token)) return;
      appError.value = message;
      void closeApp(connection.definition.key, true);
    }
    function openChatDrawer() {
      rightPanelTab.value = "chat";
      isRightPanelVisible.value = false;
      isChatDrawerOpen.value = true;
      closeSidebarDrawer();
    }
    function closeChatDrawer() {
      isChatDrawerOpen.value = false;
    }
    const topbarStats = computed(() => [
      { label: "消息", value: formatStat(reportedSessionStats.value.totalMessages) },
      { label: "输入", value: formatStat(reportedSessionStats.value.tokens.input) },
      { label: "输出", value: formatStat(reportedSessionStats.value.tokens.output) },
      {
        label: "缓存命中率",
        value: formatCacheHitRate(reportedSessionStats.value.tokens.input, reportedSessionStats.value.tokens.cacheRead)
      },
      { label: "上下文", value: formatContextPercent(currentSessionContextPercent.value) }
    ]);
    const tokenBreakdown = computed(() => estimateTokenBreakdown({
      systemPrompt: systemPrompt.value,
      messages: messages.value,
      tools: tools.value
    }));
    const tokenBreakdownRows = computed(() => {
      const breakdown = tokenBreakdown.value;
      return [
        { label: "系统提示词", value: formatStat(breakdown.systemPrompt) },
        { label: "Skill", value: formatStat(breakdown.skills) },
        { label: "工具 Schema", value: formatStat(breakdown.toolSchemas) },
        { label: "最近历史", value: formatStat(breakdown.recentHistory) },
        { label: "工具结果", value: formatStat(breakdown.toolResults) },
        { label: "思考内容", value: formatStat(breakdown.thinking) },
        { label: "附件", value: formatStat(breakdown.attachments) },
        { label: "合计", value: formatStat(breakdown.total) }
      ];
    });
    const modelSetupHint = computed(() => {
      if (models.value.length > 0) return "";
      const providers = modelsConfig.value?.providers ?? [];
      if (providers.length === 0) return "还没有配置模型供应商。先添加 provider、API 地址、API Key 和模型 ID。";
      const unresolvedEnvKeys = providers
        .map((provider) => provider.apiKey.trim())
        .filter((apiKey) => apiKey.startsWith("$"));
      if (unresolvedEnvKeys.length > 0) {
        return `models.json 已配置供应商，但环境变量 ${Array.from(new Set(unresolvedEnvKeys)).join("、")} 当前没有解析到真实值。可以设置环境变量，或直接在这里保存真实 API Key。`;
      }
      return "models.json 已配置供应商，但 PiAgent 仍判断没有可用授权。检查 API Key、authHeader 和 provider 名称后保存并重载。";
    });

    function createDefaultPlanForm(): PlanForm {
      return {
        tickIntervalMs: 60000,
        maxDuePerTick: 1,
        displayTriggeredMessages: true,
        dryRun: false,
        heartbeat: {
          enabled: false,
          intervalMs: 15 * 60000,
          firstDelayMs: 15 * 60000,
          maxFailures: 3,
          prompt: ""
        },
        dream: {
          enabled: false,
          intervalMs: 24 * 60 * 60000,
          firstDelayMs: 24 * 60 * 60000,
          maxFailures: 3,
          govern: true,
          discover: false,
          prompt: ""
        }
      };
    }

    function createPlanForm(config: TasksConfig): PlanForm {
      const heartbeat = config.tasks.find((task) => task.id === "heartbeat");
      const dream = config.tasks.find((task) => task.id === "dream");
      const fallback = createDefaultPlanForm();
      return {
        tickIntervalMs: config.tickIntervalMs,
        maxDuePerTick: config.maxDuePerTick,
        displayTriggeredMessages: true,
        dryRun: config.dryRun,
        heartbeat: {
          enabled: heartbeat?.enabled ?? fallback.heartbeat.enabled,
          intervalMs: heartbeat?.intervalMs ?? fallback.heartbeat.intervalMs,
          firstDelayMs: heartbeat?.firstDelayMs ?? fallback.heartbeat.firstDelayMs,
          maxFailures: heartbeat?.maxFailures ?? fallback.heartbeat.maxFailures,
          prompt: heartbeat?.prompt ?? fallback.heartbeat.prompt
        },
        dream: {
          enabled: dream?.enabled ?? fallback.dream.enabled,
          intervalMs: dream?.intervalMs ?? fallback.dream.intervalMs,
          firstDelayMs: dream?.firstDelayMs ?? fallback.dream.firstDelayMs,
          maxFailures: dream?.maxFailures ?? fallback.dream.maxFailures,
          govern: dream?.govern ?? fallback.dream.govern,
          discover: dream?.discover ?? fallback.dream.discover,
          prompt: dream?.prompt ?? fallback.dream.prompt
        }
      };
    }

    function normalizePlanForm(form: PlanForm): PlanForm {
      const minute = 60000;
      return {
        tickIntervalMs: clampDurationMs(form.tickIntervalMs, 5000, 24 * 60 * minute),
        maxDuePerTick: clampIntegerInput(form.maxDuePerTick, 1, 20),
        displayTriggeredMessages: true,
        dryRun: form.dryRun,
        heartbeat: {
          enabled: form.heartbeat.enabled,
          intervalMs: clampDurationMs(form.heartbeat.intervalMs, 5000, 365 * 24 * 60 * minute),
          firstDelayMs: clampDurationMs(form.heartbeat.firstDelayMs, 0, 365 * 24 * 60 * minute),
          maxFailures: clampIntegerInput(form.heartbeat.maxFailures, 0, 100),
          prompt: form.heartbeat.prompt.trim()
        },
        dream: {
          enabled: form.dream.enabled,
          intervalMs: clampDurationMs(form.dream.intervalMs, 5000, 365 * 24 * 60 * minute),
          firstDelayMs: clampDurationMs(form.dream.firstDelayMs, 0, 365 * 24 * 60 * minute),
          maxFailures: clampIntegerInput(form.dream.maxFailures, 0, 100),
          govern: form.dream.govern,
          discover: form.dream.discover,
          prompt: form.dream.prompt.trim()
        }
      };
    }

    function planMinutes(taskId: PlanTaskId, field: "intervalMs" | "firstDelayMs"): number {
      const source = taskId === "heartbeat" ? planForm.value.heartbeat : planForm.value.dream;
      return Math.round(source[field] / 60000);
    }

    function planTickMinutes(): number {
      return Math.round(planForm.value.tickIntervalMs / 60000);
    }

    function setPlanTickMinutes(event: Event) {
      const input = event.target as HTMLInputElement | null;
      const minutes = input ? Number(input.value) : NaN;
      planForm.value.tickIntervalMs = (Number.isFinite(minutes) ? Math.max(1, Math.floor(minutes)) : 1) * 60000;
    }

    function setPlanMinutes(taskId: PlanTaskId, field: "intervalMs" | "firstDelayMs", event: Event) {
      const input = event.target as HTMLInputElement | null;
      const minutes = input ? Number(input.value) : NaN;
      const value = Number.isFinite(minutes) ? Math.max(0, Math.floor(minutes)) * 60000 : 0;
      if (taskId === "heartbeat") {
        planForm.value.heartbeat[field] = value;
      } else {
        planForm.value.dream[field] = value;
      }
    }

    function taskStatusLabel(task: TaskItem | null) {
      if (!task) return "未加载";
      if (task.completed) return "已完成";
      if (task.kind === "reminder" && task.onceAt && Date.parse(task.onceAt) <= Date.now()) return "到期";
      if (task.kind === "todo") return "待办";
      if (!task.enabled) return "已停用";
      if (task.lastStatus) return task.lastStatus;
      if (task.nextRunAt) return `下次 ${formatPlanTime(task.nextRunAt)}`;
      return "等待调度";
    }

    function taskScheduleLabel(task: TaskItem | null) {
      if (!task) return "";
      if (task.kind === "todo") return "待办";
      if (task.onceAt) return `一次性：${formatPlanTime(task.onceAt)}`;
      if (task.scheduleKind === "preset") return taskPresetLabel(task.schedulePreset);
      if (task.scheduleKind === "cron") return `cron：${task.scheduleCronExpr || "-"}`;
      const interval = task.intervalMs ? formatDurationLabel(task.intervalMs) : "-";
      const firstDelay = task.firstDelayMs ? formatDurationLabel(task.firstDelayMs) : "立即";
      return `每 ${interval}，首次 ${firstDelay}`;
    }

    function taskTimelineLabel(task: TaskItem) {
      if (!task.completed) return taskScheduleLabel(task);
      const started = task.createdAt ? `开始 ${formatPlanTime(task.createdAt)}` : "";
      const completed = task.completedAt ? `完成 ${formatPlanTime(task.completedAt)}` : "已完成";
      return [started, completed].filter(Boolean).join(" · ");
    }

    function taskDraftModeLabel(draft: TaskDraft | null) {
      if (!draft) return "";
      if (draft.mode === "agent") return "自动任务";
      if (draft.mode === "reminder") return "到点提醒";
      return "普通待办";
    }

    function taskDraftScheduleLabel(draft: TaskDraft | null) {
      if (!draft || draft.scheduleKind === "none") return "无时间";
      if (draft.scheduleKind === "once") return draft.onceAt ? formatPlanTime(draft.onceAt) : "一次性时间未识别";
      if (draft.scheduleKind === "preset") return taskPresetLabel(draft.schedulePreset);
      if (draft.scheduleKind === "cron") return `cron：${draft.cronExpr || "-"}`;
      const interval = draft.everyMs ? formatDurationLabel(draft.everyMs) : "-";
      const firstDelay = draft.firstDelayMs ? formatDurationLabel(draft.firstDelayMs) : "立即";
      return `每 ${interval}，首次 ${firstDelay}`;
    }

    function taskDraftSourceLabel(draft: TaskDraft | null) {
      if (!draft) return "";
      const source = draft.source === "ai" ? "AI 草案" : "规则兜底";
      const confidence = draft.confidence === "high" ? "高置信" : draft.confidence === "medium" ? "中置信" : "低置信";
      return `${source} · ${confidence}`;
    }

    function taskDraftEveryMinutes() {
      const everyMs = taskDraft.value?.everyMs ?? 60 * 60000;
      return Math.max(1, Math.round(everyMs / 60000));
    }

    function setTaskDraftEveryMinutes(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLInputElement | null;
      const minutes = input ? Number(input.value) : NaN;
      const value = (Number.isFinite(minutes) ? Math.max(1, Math.floor(minutes)) : 1) * 60000;
      taskDraft.value.everyMs = value;
      if (taskDraft.value.firstDelayMs === null || taskDraft.value.firstDelayMs === undefined) {
        taskDraft.value.firstDelayMs = value;
      }
    }

    function taskDraftOnceLocalValue() {
      return toDateTimeLocalValue(taskDraft.value?.onceAt ?? "");
    }

    function setTaskDraftOnceAt(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLInputElement | null;
      taskDraft.value.onceAt = fromDateTimeLocalValue(input?.value ?? "");
    }

    function setTaskDraftScheduleKind(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLSelectElement | null;
      taskDraft.value.scheduleKind = normalizeTaskScheduleKind(input?.value);
      normalizeTaskDraftSchedule();
    }

    function setTaskDraftPreset(value: TaskDraft["schedulePreset"]) {
      if (!taskDraft.value) return;
      taskDraft.value.schedulePreset = value;
      taskDraft.value.scheduleKind = "preset";
    }

    function setTaskDraftCronExpr(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLInputElement | null;
      taskDraft.value.cronExpr = input?.value ?? "";
    }

    function setTaskDraftCronTz(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLInputElement | null;
      taskDraft.value.cronTz = input?.value ?? "";
    }

    function normalizeTaskDraftSchedule() {
      const draft = taskDraft.value;
      if (!draft) return;
      if (draft.scheduleKind === "once" && !draft.onceAt) {
        draft.onceAt = new Date(Date.now() + 60 * 60000).toISOString();
      }
      if (draft.scheduleKind === "interval" && !draft.everyMs) {
        draft.everyMs = 60 * 60000;
        draft.firstDelayMs = 60 * 60000;
      }
      if (draft.scheduleKind === "preset" && !draft.schedulePreset) {
        draft.schedulePreset = "every-morning";
      }
      if (draft.scheduleKind === "cron" && !draft.cronExpr) {
        draft.cronExpr = "0 9 * * *";
        draft.cronTz = draft.cronTz || "Asia/Shanghai";
      }
      draft.executionMode = normalizeTaskExecutionMode(draft.executionMode, draft.mode);
      draft.channelTarget = normalizeTaskChannelTarget(draft.channelTarget, draft.mode);
      draft.loopMaxSteps = normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20);
      draft.loopMaxMinutes = normalizeLoopBudget(draft.loopMaxMinutes, 15, 1, 180);
    }

    function normalizeTaskScheduleKind(value: unknown): TaskScheduleKind {
      if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
      return "none";
    }

    function toDateTimeLocalValue(value: string) {
      const date = value ? new Date(value) : null;
      if (!date || !Number.isFinite(date.getTime())) return "";
      const offsetMs = date.getTimezoneOffset() * 60000;
      return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
    }

    function fromDateTimeLocalValue(value: string) {
      if (!value) return "";
      const date = new Date(value);
      return Number.isFinite(date.getTime()) ? date.toISOString() : "";
    }

    function taskBadgeLabels(task: TaskItem) {
      const labels: string[] = [];
      if (task.kind === "agent") labels.push("自动任务");
      if (task.executionMode === "loop") labels.push("长任务");
      if (task.kind === "reminder") labels.push(taskChannelTargetLabel(task.channelTarget, task.channelTargetLabel));
      if (isRecurringTask(task)) labels.push("周期");
      if (!task.enabled && task.kind !== "todo" && !task.completed) labels.push("未启用");
      if (hasActiveTaskRun(task) || task.lastStatus === "running" || task.lastStatus === "queued") labels.push("运行中");
      if (task.lastStatus === "error" || task.lastError) labels.push("执行失败");
      return Array.from(new Set(labels));
    }

    function taskBadgeClass(label: string) {
      if (label === "执行失败") return "error";
      if (label === "运行中" || label === "执行中") return "running";
      if (label === "已完成") return "done";
      if (label === "周期") return "cycle";
      if (label === "自动任务") return "agent";
      if (label === "长任务") return "agent";
      return "";
    }

    function sortUserTasksByRunState(tasks: TaskItem[]) {
      return [...tasks].sort((a, b) => {
        const aRun = activeLoopRunByTaskId.value.get(a.id);
        const bRun = activeLoopRunByTaskId.value.get(b.id);
        if (aRun && bRun) return runSortTime(bRun) - runSortTime(aRun);
        if (aRun) return -1;
        if (bRun) return 1;
        return 0;
      });
    }

    function hasActiveTaskRun(task: TaskItem) {
      return activeLoopRunByTaskId.value.has(task.id);
    }

    function isExecutableTask(task: TaskItem) {
      return task.kind === "agent" || task.kind === "reminder";
    }

    function isRecurringTask(task: TaskItem) {
      return task.scheduleKind === "interval" || task.scheduleKind === "preset" || task.scheduleKind === "cron";
    }

    function taskPresetLabel(value: TaskDraft["schedulePreset"]) {
      return taskSchedulePresetOptions.find((item) => item.id === value)?.label ?? "预设";
    }

    function planRunsForTask(taskId: string) {
      return planRuns.value.filter((run) => run.taskId === taskId);
    }

    function runStatusLabel(run: TaskRun) {
      if (run.status === "success") return "成功";
      if (run.status === "error") return "失败";
      if (run.status === "skipped") return "跳过";
      if (run.status === "dry-run") return "演练";
      if (isActiveLoopRun(run)) {
        if (run.loopControl === "pause") return "暂停中";
        if (run.loopControl === "cancel") return "取消中";
        return "运行中";
      }
      return "已投递";
    }

    function runTriggerLabel(run: TaskRun) {
      return run.trigger === "manual" ? "手动" : "自动";
    }

    function runDeliveryLabel(run: TaskRun) {
      if (run.delivery === "headless") return "后台";
      if (run.delivery === "new-session") return "新会话";
      if (run.delivery === "channel") return "通道";
      if (run.delivery === "current-session") return run.displayed === false ? "当前会话-隐藏" : "当前会话";
      return "不投递";
    }

    function runStatusClass(run: TaskRun) {
      return {
        success: run.status === "success",
        error: run.status === "error",
        skipped: run.status === "skipped",
        queued: run.status === "queued",
        dry: run.status === "dry-run"
      };
    }

    function runTimeLabel(run: TaskRun) {
      return run.finishedAt ? formatPlanTime(run.finishedAt) : formatPlanTime(run.startedAt || run.createdAt);
    }

    function runDurationLabel(run: TaskRun) {
      return typeof run.durationMs === "number" ? formatDurationLabel(run.durationMs) : "-";
    }

    function runMessagePreview(run: TaskRun) {
      const text = run.message.trim().replace(/\s+/g, " ");
      return text.length > 180 ? `${text.slice(0, 180)}...` : text;
    }

    function isActiveLoopRun(run: TaskRun) {
      return run.executionMode === "loop" && run.status === "queued" && !run.finishedAt;
    }

    function runSortTime(run: TaskRun) {
      const time = Date.parse(run.startedAt || run.createdAt);
      return Number.isFinite(time) ? time : 0;
    }

    function loopRunSummary(run: TaskRun) {
      const stepCount = run.loopStepCount ?? run.loopEvents.filter((event) => event.status !== "running").length;
      const outcome = loopOutcomeLabel(run.loopOutcome);
      const control = run.loopControl === "pause" ? " · 已请求暂停" : run.loopControl === "cancel" ? " · 已请求取消" : "";
      return [`长任务`, stepCount > 0 ? `${stepCount} 轮` : "等待开始", outcome].filter(Boolean).join(" · ") + control;
    }

    function loopOutcomeLabel(outcome: string) {
      if (outcome === "done") return "已完成";
      if (outcome === "waiting") return "等待确认";
      if (outcome === "paused") return "已暂停";
      if (outcome === "cancelled") return "已取消";
      if (outcome === "budget-exhausted") return "达到预算";
      if (outcome === "error") return "执行失败";
      return "";
    }

    function loopEventStatusLabel(event: LoopEvent) {
      if (event.status === "running") return "执行中";
      if (event.status === "success") return "完成";
      if (event.status === "error") return "失败";
      if (event.status === "waiting") return "等待";
      if (event.status === "paused") return "暂停";
      if (event.status === "cancelled") return "取消";
      return "预算";
    }

    function loopEventPreview(event: LoopEvent) {
      const text = event.message.trim().replace(/\s+/g, " ");
      return text.length > 220 ? `${text.slice(0, 220)}...` : text;
    }

    function isLoopRunExpanded(run: TaskRun) {
      return expandedLoopRunId.value === run.runId;
    }

    function toggleLoopRunExpanded(run: TaskRun) {
      expandedLoopRunId.value = isLoopRunExpanded(run) ? "" : run.runId;
    }

    function canPauseLoopRun(run: TaskRun) {
      return isActiveLoopRun(run) && run.loopControl !== "pause" && run.loopControl !== "cancel";
    }

    function canResumeLoopRun(run: TaskRun) {
      return isActiveLoopRun(run) && run.loopControl === "pause";
    }

    function canCancelLoopRun(run: TaskRun) {
      return isActiveLoopRun(run) && run.loopControl !== "cancel";
    }

    function createModelDraft(model: Partial<ModelConfigModel> = {}): ModelConfigModel {
      return {
        id: model.id ?? "",
        name: model.name ?? "",
        api: model.api ?? "",
        baseUrl: model.baseUrl ?? "",
        reasoning: model.reasoning ?? false,
        reasoningMode: model.reasoningMode ?? (model.reasoning === undefined ? 'auto' : model.reasoning ? 'supported' : 'unsupported'),
        visionMode: model.visionMode ?? (model.input === undefined ? 'auto' : model.input.includes('image') ? 'supported' : 'unsupported'),
        catalog: model.catalog ? structuredClone(JSON.parse(JSON.stringify(model.catalog))) : undefined,
        thinkingCompat: model.thinkingCompat ?? "",
        thinkingLevelMap: { ...(model.thinkingLevelMap ?? {}) },
        developerRoleMode: model.developerRoleMode ?? "inherit",
        maxTokensField: model.maxTokensField ?? "",
        sessionAffinityFormat: model.sessionAffinityFormat ?? "",
        strictTools: model.strictTools ?? false,
        input: model.input && model.input.length > 0 ? [...model.input] : ["text"],
        cost: {
          input: model.cost?.input ?? null,
          output: model.cost?.output ?? null,
          cacheRead: model.cost?.cacheRead ?? null,
          cacheWrite: model.cost?.cacheWrite ?? null
        },
        contextWindow: model.contextWindow ?? null,
        maxTokens: model.maxTokens ?? null
      };
    }

    function createEmptyCapabilityGroups(): ModelCapabilityGroups {
      return {
        embedding: createCapabilityGroup(),
        imageGeneration: createCapabilityGroup(),
        videoGeneration: createCapabilityGroup(),
        textToSpeech: createCapabilityGroup(),
        speechToText: createCapabilityGroup()
      };
    }

    function createCapabilityGroup() {
      return {
        defaultModel: "",
        models: []
      };
    }

    function createCapabilityModelDraft(kind: ModelCapabilityKind, model: Partial<CapabilityModelConfig> = {}): CapabilityModelConfig {
      return {
        id: model.id ?? "",
        name: model.name ?? "",
        protocolMode: model.protocolMode ?? "manual",
        provider: model.provider ?? "",
        api: model.api ?? capabilityApiOptions[kind][0]?.id ?? "",
        baseUrl: model.baseUrl ?? "",
        apiKey: model.apiKey ?? "",
        authHeader: model.authHeader ?? false,
        input: model.input && model.input.length > 0 ? [...model.input] : defaultCapabilityInput(kind),
        output: model.output && model.output.length > 0 ? [...model.output] : defaultCapabilityOutput(kind),
        dimensions: model.dimensions ?? null,
        timeoutMs: model.timeoutMs ?? null,
        capabilities: model.capabilities ? JSON.parse(JSON.stringify(model.capabilities)) : undefined,
        catalog: model.catalog ? JSON.parse(JSON.stringify(model.catalog)) : undefined,
        transport: model.transport ? JSON.parse(JSON.stringify(model.transport)) : undefined,
        limits: model.limits ? JSON.parse(JSON.stringify(model.limits)) : undefined,
        defaults: model.defaults ? structuredClone(JSON.parse(JSON.stringify(model.defaults))) : undefined
      };
    }

    function syncCapabilityModelDrafts(config: ModelsConfigResponse) {
      defaultChatModelDraft.value = config.defaultChatModel ? config.defaultChatModel.provider + ':' + config.defaultChatModel.modelId : '';
      disabledCapabilityTools.value = normalizeDisabledCapabilityTools(config.projectDisabledCapabilityTools ?? []);
      capabilityModelDrafts.value = {
        embedding: createCapabilityGroupDraft("embedding", config.capabilityModels?.embedding),
        imageGeneration: createCapabilityGroupDraft("imageGeneration", config.capabilityModels?.imageGeneration),
        videoGeneration: createCapabilityGroupDraft("videoGeneration", config.capabilityModels?.videoGeneration),
        textToSpeech: createCapabilityGroupDraft("textToSpeech", config.capabilityModels?.textToSpeech),
        speechToText: createCapabilityGroupDraft("speechToText", config.capabilityModels?.speechToText)
      };
      syncSelectedCapabilityModelIndex();
      capabilityDraftBaseline.value = capabilityDraftFingerprint();
    }

    function createCapabilityGroupDraft(kind: ModelCapabilityKind, group: ModelsConfigResponse["capabilityModels"][ModelCapabilityKind] | undefined) {
      const models = (group?.models ?? []).map((model) => createCapabilityModelDraft(kind, model));
      const modelKeys = new Set(models.map((model) => capabilityModelKey(model)));
      return {
        defaultModel: group?.defaultModel && modelKeys.has(group.defaultModel) ? group.defaultModel : models[0] ? capabilityModelKey(models[0]) : "",
        models
      };
    }

    function capabilityModelKey(model: Pick<CapabilityModelConfig, "provider" | "id">): string {
      return `${model.provider.trim() || "custom"}/${model.id.trim()}`.replace(/^\/+/, "");
    }

    function capabilityModelTitle(model: CapabilityModelConfig): string {
      return model.name || model.id || "新模型";
    }

    function isExecutableCapabilityKind(kind: ModelCapabilityKind | null): kind is Exclude<ModelCapabilityKind, "embedding"> {
      return kind === "imageGeneration" || kind === "videoGeneration" || kind === "textToSpeech" || kind === "speechToText";
    }

    function normalizeDisabledCapabilityTools(values: string[]): ModelCapabilityKind[] {
      const allowed = new Set<ModelCapabilityKind>(["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"]);
      const result: ModelCapabilityKind[] = [];
      const seen = new Set<string>();
      for (const value of values) {
        if (!allowed.has(value as ModelCapabilityKind) || seen.has(value)) continue;
        seen.add(value);
        result.push(value as ModelCapabilityKind);
      }
      return result;
    }

    function isCapabilityToolEnabled(kind: ModelCapabilityKind | null): boolean {
      return !isExecutableCapabilityKind(kind) || !disabledCapabilityTools.value.includes(kind);
    }

    function setCapabilityToolEnabled(kind: ModelCapabilityKind, enabled: boolean) {
      if (!isExecutableCapabilityKind(kind)) return;
      disabledCapabilityTools.value = enabled
        ? disabledCapabilityTools.value.filter((item) => item !== kind)
        : [...disabledCapabilityTools.value.filter((item) => item !== kind), kind];
    }

    function handleCapabilityToolEnabledChange(kind: ModelCapabilityKind, event: Event) {
      const input = event.target;
      setCapabilityToolEnabled(kind, input instanceof HTMLInputElement ? input.checked : true);
    }

    function openChatModelManager() {
      showModelDefaults.value = false;
      activeModelManagerTab.value = "chat";
      selectedCapabilityModelIndex.value = null;
    }

    function selectChatProviderTreeItem(item: ChatProviderTreeItem) {
      openChatModelManager();
      if (item.provider) {
        if (isChatModelConfigDirty.value && item.provider.name !== selectedProviderName.value) {
          modelSaveStatus.value = "当前供应商有未保存改动，请先保存再切换。";
          return;
        }
        selectProviderConfig(item.provider);
      } else {
        selectProviderSettings();
      }
    }

    function startNewProviderDraft() {
      openChatModelManager();
      if (isChatModelConfigDirty.value) {
        modelSaveStatus.value = "当前供应商有未保存改动，请先保存再新建。";
        return;
      }
      resetProviderDraft();
    }

    function openCapabilityModelManager(kind: ModelCapabilityKind = activeCapabilityKind.value ?? "imageGeneration") {
      showModelDefaults.value = false;
      activeModelManagerTab.value = kind;
      syncSelectedCapabilityModelIndex();
    }

    function selectCapabilityModel(kind: ModelCapabilityKind, index: number) {
      const target = capabilityProviderOptions.value.find(provider => provider.name === capabilityModelDrafts.value[kind].models[index]?.provider);
      if (target && target.name !== selectedProviderName.value) {
        if (isChatModelConfigDirty.value) { modelSaveStatus.value = '当前供应商有未保存改动，请先保存再切换。'; return; }
        selectProviderConfig(target);
      }
      showModelDefaults.value = false;
      activeModelManagerTab.value = kind;
      selectedCapabilityModelIndex.value = index;
    }

    function syncSelectedCapabilityModelIndex() {
      const kind = activeCapabilityKind.value;
      if (!kind) {
        selectedCapabilityModelIndex.value = null;
        return;
      }
      const models = capabilityModelDrafts.value[kind]?.models ?? [];
      if (models.length === 0) {
        selectedCapabilityModelIndex.value = null;
        return;
      }
      const index = selectedCapabilityModelIndex.value;
      selectedCapabilityModelIndex.value = index === null || index < 0 || index >= models.length ? 0 : index;
    }

    function addCapabilityModel(kind: ModelCapabilityKind, providerName?: string) {
      const group = capabilityModelDrafts.value[kind];
      const provider = capabilityProviderOptions.value.find(item => item.name === providerName)
        ?? capabilityProviderOptions.value.find(item => providerProfile(item).capabilities[kind]) ?? capabilityProviderOptions.value[0];
      const model = createCapabilityModelDraft(kind, provider ? {
        provider: provider.name,
        api: recommendedCapabilityApi(kind, provider),
        protocolMode: "auto",
        baseUrl: "",
        apiKey: "",
        authHeader: provider.authHeader
      } : {});
      model.catalog = provider ? structuredClone(providerProfile(provider).capabilities[kind]?.modelCapabilities) : undefined;
      const models = [...group.models, model];
      capabilityModelDrafts.value = {
        ...capabilityModelDrafts.value,
        [kind]: {
          ...group,
          defaultModel: group.defaultModel || (model.id ? capabilityModelKey(model) : ""),
          models
        }
      };
      selectCapabilityModel(kind, models.length - 1);
    }

    function removeCapabilityModel(kind: ModelCapabilityKind, index: number) {
      const group = capabilityModelDrafts.value[kind];
      const models = group.models.filter((_, itemIndex) => itemIndex !== index);
      const modelKeys = new Set(models.map((model) => capabilityModelKey(model)));
      const prefix = `${kind}:`;
      capabilityFetchedModelIds.value = Object.fromEntries(
        Object.entries(capabilityFetchedModelIds.value).filter(([key]) => !key.startsWith(prefix))
      );
      capabilityModelDrafts.value = {
        ...capabilityModelDrafts.value,
        [kind]: {
          ...group,
          defaultModel: group.defaultModel && modelKeys.has(group.defaultModel) ? group.defaultModel : models[0] ? capabilityModelKey(models[0]) : "",
          models
        }
      };
      if (activeCapabilityKind.value === kind) {
        selectedCapabilityModelIndex.value = models.length === 0 ? null : Math.min(index, models.length - 1);
      }
    }

    function setCapabilityDefaultModel(kind: ModelCapabilityKind, value: string) {
      const group = capabilityModelDrafts.value[kind];
      capabilityModelDrafts.value = {
        ...capabilityModelDrafts.value,
        [kind]: {
          ...group,
          defaultModel: value
        }
      };
    }

    const capabilityTimeoutSeconds = computed({
      get: () => selectedCapabilityModel.value?.timeoutMs ? selectedCapabilityModel.value.timeoutMs / 1000 : null,
      set: (value: number | string | null) => {
        if (selectedCapabilityModel.value) selectedCapabilityModel.value.timeoutMs = value === "" || value === null ? null : Number(value) * 1000;
      }
    });

    function applyProviderProfile() {
      const profile = providerProfiles.find(item => item.id === providerProfileDraft.value);
      if (!profile) return;
      if (!selectedProviderName.value) providerNameDraft.value = nextProviderId(profile.id, (modelsConfig.value?.providers ?? []).map(item => item.name));
      providerDisplayNameDraft.value = profile.label;
      providerBaseUrl.value = profile.baseUrl;
      providerApiType.value = profile.chatApi;
      resetFetchedProviderModels();
    }
    function capabilityProvider(model: CapabilityModelConfig) {
      return capabilityProviderOptions.value.find(item => item.name === model.provider);
    }
    function capabilityProtocolRecommendation(kind: ModelCapabilityKind, model: CapabilityModelConfig) {
      return recommendedCapabilityApi(kind, capabilityProvider(model));
    }
    function capabilityVisibleProtocolOptions(kind: ModelCapabilityKind, model: CapabilityModelConfig) {
      return capabilityApiOptions[kind].filter(item => item.id !== capabilityProtocolRecommendation(kind, model) && (item.id !== "openai-images-text" || model.api === item.id));
    }
    function capabilityProtocolTitle(api: string, kind: ModelCapabilityKind) {
      return capabilityApiOptions[kind].find(item => item.id === api)?.label ?? api;
    }
    function changeCapabilityProtocol(kind: ModelCapabilityKind, model: CapabilityModelConfig, event: Event) {
      model.protocolMode = (event.target as HTMLSelectElement).value ? "manual" : "auto";
      model.api = (event.target as HTMLSelectElement).value || capabilityProtocolRecommendation(kind, model);
      resetCapabilityModelDetails(model);
    }
    function applyCapabilityProvider(kind: ModelCapabilityKind, model: CapabilityModelConfig, providerName: string) {
      if (model.provider !== providerName) resetCapabilityModelDetails(model);
      const provider = capabilityProviderOptions.value.find((item) => item.name === providerName);
      model.provider = providerName;
      if (!provider) return;
      model.baseUrl = "";
      model.apiKey = "";
      model.authHeader = provider.authHeader;
      model.api = recommendedCapabilityApi(kind, provider);
      model.protocolMode = "auto";
      resetCapabilityModelDetails(model);
      refreshCapabilityDefaultModel(kind);
    }

    function resetCapabilityModelDetails(model: CapabilityModelConfig) {
      model.capabilities = undefined;
      const provider = capabilityProviderOptions.value.find(item => item.name === model.provider);
      const kind = activeCapabilityKind.value ?? "imageGeneration";
      const { baseUrl, apiKey } = capabilityConnection(model, kind);
      const catalog = Object.values(capabilityFetchedCatalogs.value).find(item => item.api === model.api && item.baseUrl === baseUrl && item.apiKey === apiKey && item.modelCapabilities[model.id]);
      model.catalog = catalog ? JSON.parse(JSON.stringify(catalog.modelCapabilities[model.id])) : model.protocolMode === "auto" && provider ? structuredClone(providerProfile(provider).capabilities[kind]?.modelCapabilities) : undefined;
      model.transport = undefined;
      model.limits = undefined;
    }

    function handleCapabilityProviderChange(kind: ModelCapabilityKind, model: CapabilityModelConfig, event: Event) {
      const target = event.target;
      applyCapabilityProvider(kind, model, target instanceof HTMLSelectElement ? target.value : "");
    }

    function capabilityFetchKey(kind: ModelCapabilityKind, index: number): string {
      return `${kind}:${index}`;
    }

    function capabilityFetchedModels(kind: ModelCapabilityKind, index: number): string[] {
      return (capabilityFetchedModelIds.value[capabilityFetchKey(kind, index)] ?? []).filter(id => id.toLowerCase().includes(capabilityModelSearch.value.toLowerCase().trim()));
    }

    function showCapabilityModelPicker(kind: ModelCapabilityKind, index: number) {
      if ((capabilityFetchedModelIds.value[capabilityFetchKey(kind, index)] ?? []).length > 0) {
        activeCapabilityPickerKey.value = capabilityFetchKey(kind, index);
      }
    }

    function hideCapabilityModelPickerSoon(kind: ModelCapabilityKind, index: number, event: FocusEvent) {
      if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return;
      const key = capabilityFetchKey(kind, index);
      window.setTimeout(() => {
        if (activeCapabilityPickerKey.value === key) activeCapabilityPickerKey.value = "";
      }, 120);
    }

    function handleCapabilityPickerPointerDown(event: PointerEvent) {
      if (!activeCapabilityPickerKey.value) return;
      const target = event.target;
      if (target instanceof Element && target.closest(".capability-model-id-field")) return;
      activeCapabilityPickerKey.value = "";
    }

    onMounted(() => {
      document.addEventListener("pointerdown", handleCapabilityPickerPointerDown, true);
    });

    watch(rightPluginPanels, (panels) => {
      rightPanelTab.value = activeRightPanelTab(rightPanelTab.value, panels);
    });
    onBeforeUnmount(() => {
      document.removeEventListener("pointerdown", handleCapabilityPickerPointerDown, true);
    });

    async function fetchCapabilityModels(kind: ModelCapabilityKind, model: CapabilityModelConfig, index: number) {
      const key = capabilityFetchKey(kind, index);
      const provider = capabilityProviderOptions.value.find((item) => item.name === model.provider);
      const connection = resolveModelConnection(provider, model, kind);
      const baseUrl = connection.baseUrl;
      const apiKey = connection.apiKey;
      const signature = JSON.stringify(connection);
      if (!baseUrl) {
        notice.value = "先选择供应商或填写 API 地址。";
        return;
      }
      capabilityFetchingKey.value = key;
      notice.value = `正在拉取 ${capabilityKindLabels[kind]} 模型...`;
      try {
        const response = await fetch("/api/models-config/fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseUrl, apiKey, api: model.api || provider?.api })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { models?: string[]; modelCapabilities?: Record<string, MediaModelCapabilities>; catalogSource: 'live' | 'builtin' | 'cache'; fetchedAt: string; warning?: string };
        if (capabilityModelDrafts.value[kind].models[index] !== model || JSON.stringify(capabilityConnection(model, kind)) !== signature) return;
        capabilityCatalogStatus.value[key] = data;
        if (data.modelCapabilities) {
          capabilityFetchedCatalogs.value[key] = { api: model.api, baseUrl, apiKey, modelCapabilities: data.modelCapabilities };
          if (data.modelCapabilities[model.id]) model.catalog = JSON.parse(JSON.stringify(data.modelCapabilities[model.id]));
        }
        capabilityFetchedModelIds.value = {
          ...capabilityFetchedModelIds.value,
          [key]: data.models ?? []
        };
        if ((data.models ?? []).length > 0) activeCapabilityPickerKey.value = key;
        notice.value = `已拉取 ${data.models?.length ?? 0} 个模型${data.catalogSource === "builtin" ? "（内置目录）" : ""}。`;
      } catch (error) {
        notice.value = `拉取模型失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        if (capabilityFetchingKey.value === key) capabilityFetchingKey.value = "";
      }
    }

    function refreshCapabilityDefaultModel(kind: ModelCapabilityKind) {
      const group = capabilityModelDrafts.value[kind];
      const modelKeys = new Set(group.models.map((model) => capabilityModelKey(model)));
      if (group.defaultModel && modelKeys.has(group.defaultModel)) return;
      capabilityModelDrafts.value = {
        ...capabilityModelDrafts.value,
        [kind]: {
          ...group,
          defaultModel: group.models[0] ? capabilityModelKey(group.models[0]) : ""
        }
      };
    }

    function resetFetchedProviderModels() {
      fetchedProviderModelIds.value = [];
      selectedFetchedModelIds.value = {};
      hasFetchedProviderModels.value = false;
      isFetchingProviderModels.value = false;
      providerCatalogStatus.value = null;
      providerCatalogConnectionKey.value = '';
      providerModelSearch.value = '';
      fetchedChatMetadata.value = {};
    }

    function createFetchedModelSelection(modelIds: string[]) {
      const existingModelIds = new Set(modelDrafts.value.map((model) => model.id.trim()).filter(Boolean));
      const previousSelection = selectedFetchedModelIds.value;
      const selection: Record<string, boolean> = {};
      for (const modelId of modelIds) {
        selection[modelId] = previousSelection[modelId] ?? existingModelIds.has(modelId);
      }
      return selection;
    }

    function setFetchedModelSelected(modelId: string, event: Event) {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      selectedFetchedModelIds.value = {
        ...selectedFetchedModelIds.value,
        [modelId]: target.checked
      };
    }

    function buildModelsForSave() {
      const currentModels = modelDrafts.value.filter((model) => model.id.trim());
      if (!hasFetchedProviderModels.value) return currentModels;

      return mergeFetchedModelDrafts(
        currentModels,
        fetchedProviderModelIds.value,
        selectedFetchedModelIds.value,
        (modelId) => createModelDraft({ id: modelId, catalog: fetchedChatMetadata.value[modelId] })
      );
    }

    function buildProviderSavePayload() {
      return {
        originalName: providerNameOriginal.value || undefined,
        name: providerNameDraft.value,
        displayName: providerDisplayNameDraft.value,
        baseUrl: providerBaseUrl.value,
        api: providerApiType.value,
        profile: providerProfileDraft.value,
        apiKey: providerApiKey.value,
        authHeader: providerAuthHeader.value,
        developerRoleMode: providerDeveloperRoleMode.value,
        supportsDeveloperRole: providerDeveloperRoleMode.value !== "unsupported",
        models: buildModelsForSave()
      };
    }

    function providerDraftFingerprint() {
      const payload = buildProviderSavePayload();
      return modelConfigFingerprint({ ...payload, originalName: undefined });
    }

    function capabilityDraftFingerprint() {
      return modelConfigFingerprint({
        defaultChatModel: defaultChatModelDraft.value,
        capabilityModels: capabilityModelDrafts.value,
        disabledCapabilityTools: [...disabledCapabilityTools.value].sort()
      });
    }

    function isThinkingLevelAvailable(map: ThinkingLevelMap, level: ThinkingLevelId) {
      if (level === "xhigh" || level === "max") return map[level] !== undefined && map[level] !== null;
      return map[level] !== null;
    }

    function thinkingLevelMode(model: ModelConfigModel, level: ThinkingLevelId) {
      if (!(level in model.thinkingLevelMap)) return "inherit";
      return model.thinkingLevelMap[level] === null ? "disabled" : "mapped";
    }

    function setThinkingLevelMode(model: ModelConfigModel, level: ThinkingLevelId, mode: string) {
      if (mode === "inherit") {
        const next = { ...model.thinkingLevelMap };
        delete next[level];
        model.thinkingLevelMap = next;
        return;
      }
      model.thinkingLevelMap = {
        ...model.thinkingLevelMap,
        [level]: mode === "disabled" ? null : defaultThinkingLevelValue(level)
      };
    }

    function setThinkingLevelValue(model: ModelConfigModel, level: ThinkingLevelId, value: string) {
      model.thinkingLevelMap = {
        ...model.thinkingLevelMap,
        [level]: value.trim()
      };
    }

    function handleThinkingLevelModeChange(model: ModelConfigModel, level: ThinkingLevelId, event: Event) {
      setThinkingLevelMode(model, level, event.target instanceof HTMLSelectElement ? event.target.value : "inherit");
    }

    function handleThinkingLevelValueInput(model: ModelConfigModel, level: ThinkingLevelId, event: Event) {
      setThinkingLevelValue(model, level, event.target instanceof HTMLInputElement ? event.target.value : "");
    }

    function thinkingLevelValue(model: ModelConfigModel, level: ThinkingLevelId) {
      const value = model.thinkingLevelMap[level];
      return typeof value === "string" ? value : defaultThinkingLevelValue(level);
    }

    function defaultThinkingLevelValue(level: ThinkingLevelId) {
      return level;
    }

    function isThinkingLevelMap(value: unknown): value is ThinkingLevelMap {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
      return Object.entries(value).every(([key, item]) =>
        ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(key) &&
        (item === null || typeof item === "string")
      );
    }

    function thinkingLevelMapFromLevels(levels: string[]): ThinkingLevelMap {
      const available = new Set(levels);
      return Object.fromEntries(
        thinkingLevels.map((level) => [level.id, available.has(level.id) ? level.id : null])
      ) as ThinkingLevelMap;
    }

    function compactModelLabel(provider: string, name: string, modelId: string): string {
      const displayName = name || modelId;
      const prefix = `${provider}/`;
      return provider && displayName.startsWith(prefix) ? displayName.slice(prefix.length) : displayName;
    }

    function clampActiveThinkingLevel() {
      if (availableThinkingLevels.value.some((level) => level.id === activeThinkingLevel.value)) return;
      activeThinkingLevel.value = availableThinkingLevels.value[0]?.id ?? "off";
    }

    function clampSendThinkingLevel() {
      if (sendThinkingLevel.value === "auto") return;
      if (availableThinkingLevels.value.some((level) => level.id === sendThinkingLevel.value)) return;
      sendThinkingLevel.value = "auto";
    }

    async function initializeApp() {
      const authenticated = await loadAuthStatus();
      if (authenticated) {
        await loadBootstrap();
      }
    }

    async function loadAuthStatus() {
      isAuthChecking.value = true;
      authError.value = "";
      try {
        const response = await fetch("/api/auth/status");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as AuthStatus;
        authStatus.value = data;
        return data.authenticated;
      } catch (error) {
        authError.value = `认证状态读取失败：${error instanceof Error ? error.message : String(error)}`;
        return false;
      } finally {
        isAuthChecking.value = false;
      }
    }

    async function submitLogin() {
      if (isLoggingIn.value) return;
      isLoggingIn.value = true;
      authError.value = "";
      try {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(authMode.value === "password"
            ? { username: authUsername.value.trim(), password: authPassword.value }
            : { token: authToken.value.trim() })
        });
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        const authenticated = await loadAuthStatus();
        if (authenticated) {
          authToken.value = "";
          authPassword.value = "";
          await loadBootstrap();
        }
      } catch (error) {
        authError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isLoggingIn.value = false;
      }
    }

    async function refreshHealth() {
      try {
        const response = await fetch("/api/health");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as AgentHealth;
        agentHealth.value = data;
        notice.value = data.ok
          ? `已连接 PiAgent ${data.piVersion ?? ""}，数据目录：${data.agentDir}`
          : `PiAgent 状态：${data.status}`;
      } catch (error) {
        notice.value = `PiAgent 后端未连接：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function refreshAll() {
      if (isRefreshingAll.value) return;
      clearRefreshFeedback();
      isRefreshingAll.value = true;
      notice.value = "正在刷新...";
      try {
        const previousProjectId = activeProjectId.value;
        const projectsResponse = await fetch("/api/projects");
        if (projectsResponse.ok) {
          const data = (await projectsResponse.json()) as { projects: Project[] };
          projects.value = data.projects;
          activeProjectId.value = projects.value.some((project) => project.id === previousProjectId)
            ? previousProjectId
            : projects.value[0]?.id ?? "";
          storeActiveProjectId(activeProjectId.value);
        }
        if (activeProjectId.value) {
          await fetch("/api/active-project", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: activeProjectId.value })
          });
        }
        // Project IDs can remain unchanged during a manual refresh, so the
        // project watcher is not guaranteed to reload the App catalog.
        await loadApps(activeProjectId.value);
        await refreshHealth();
        await loadProjectDetails(activeProjectId.value);
        await Promise.all([
          loadModels(),
          loadModelsConfig(),
          loadResources(),
          loadSkills(),
          loadTools(),
          loadConfigSummary(),
          loadPromptFiles(),
          loadRuntimeState(),
          loadSessionTree()
        ]);
        await loadTasksConfig();
        notice.value = "已刷新。";
        markRefreshDone("all");
      } catch (error) {
        notice.value = `刷新失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        isRefreshingAll.value = false;
      }
    }

    async function loadBootstrap() {
      try {
        const response = await fetch("/api/bootstrap");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as BootstrapData;
        agentHealth.value = data.health;
        projects.value = data.projects;
        const initialProjectId = resolveInitialProjectId(data.projects);
        activeProjectId.value = initialProjectId;
        storeActiveProjectId(initialProjectId);
        const bootstrapMatchesProject = Boolean(initialProjectId && initialProjectId === data.projects[0]?.id);
        sessions.value = bootstrapMatchesProject ? data.sessions : [];
        projectFiles.value = bootstrapMatchesProject ? data.files : [];
        activeSessionId.value = bootstrapMatchesProject ? data.sessions[0]?.id ?? "" : "";
        await loadApps(initialProjectId);
        applyMessagePage({ messages: [], total: 0, limit: 0, hasMoreBefore: false });
        if (bootstrapMatchesProject) void refreshGitReview(initialProjectId);
        await loadInitialProjectDetails(initialProjectId, bootstrapMatchesProject);
        enterBlankSessionIfEmptyProject();
        notice.value = data.health.ok
          ? `已连接 PiAgent ${data.health.piVersion ?? ""}，数据目录：${data.health.agentDir}`
          : `PiAgent 状态：${data.health.status}`;
        await Promise.all([loadModels(), loadModelsConfig()]);
        await Promise.all([
          loadRuntimeState(),
          loadResources(),
          loadSkills(),
          loadConfigSummary(),
          loadPromptFiles()
        ]);
        await loadTools();
        await loadTasksConfig();
      } catch (error) {
        notice.value = `初始化失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function loadInitialProjectDetails(projectId: string, bootstrapMatchesProject: boolean) {
      if (!projectId) return;
      if (!bootstrapMatchesProject) {
        await loadProjectDetails(projectId);
        return;
      }
      if (!isBlankSession.value) {
        const targetSession = sessions.value.find((session) => session.id === activeSessionId.value) ?? sessions.value[0];
        loadMessagesInBackground(targetSession);
      }
      if (activeSessionId.value && !isBlankSession.value) {
        connectEvents(activeSessionId.value);
      }
    }

    async function loadProjectDetails(projectId: string) {
      if (!projectId) return;
      const requestViewRevision = runtimeViewRevision;
      void refreshGitReview(projectId);
      const filesPromise = loadProjectFiles(projectId);
      const targetSession = await loadProjectSessions(projectId, false);
      if (runtimeViewRevision !== requestViewRevision || activeProjectId.value !== projectId) return;
      if (!targetSession) {
        enterBlankSession();
      }
      if (!isBlankSession.value) {
        await loadMessages(targetSession, { viewRevision: requestViewRevision });
      }
      await filesPromise;
    }

    async function refreshGitReview(projectId = activeProjectId.value, sessionId = activeSessionId.value) {
      const request = ++gitReviewRequestSeq;
      if (!projectId) {
        gitReviewSummary.value = null;
        gitReviewError.value = "";
        return;
      }
      isGitReviewLoading.value = true;
      gitReviewError.value = "";
      try {
        const params = new URLSearchParams({ projectId });
        if (sessionId) params.set("sessionId", sessionId);
        const response = await fetch(`/api/review?${params.toString()}`);
        const data = await response.json() as GitReviewSummary & { error?: string };
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
        if (request === gitReviewRequestSeq && projectId === activeProjectId.value && sessionId === activeSessionId.value) {
          gitReviewSummary.value = data;
        }
      } catch (error) {
        if (request === gitReviewRequestSeq && projectId === activeProjectId.value && sessionId === activeSessionId.value) {
          gitReviewSummary.value = null;
          gitReviewError.value = error instanceof Error ? error.message : String(error);
        }
      } finally {
        if (request === gitReviewRequestSeq) isGitReviewLoading.value = false;
      }
    }

    function updateGitReviewSummary(summary: GitReviewSummary) {
      gitReviewSummary.value = {
        ...summary,
        turn: summary.turn ?? gitReviewSummary.value?.turn ?? {
          sessionId: activeSessionId.value,
          files: [],
          additions: 0,
          deletions: 0,
          truncated: false
        }
      };
      gitReviewError.value = "";
    }

    async function loadProjectFiles(projectId: string, announce = false) {
      if (!projectId) return;
      isRefreshingFiles.value = true;
      try {
        const response = await fetch(`/api/project-files?projectId=${encodeURIComponent(projectId)}`);
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { files: ProjectFile[] };
        if (activeProjectId.value === projectId) {
          projectFiles.value = data.files;
          if (announce) {
            notice.value = "工作目录已刷新。";
            markRefreshDone("files");
          }
        }
      } catch (error) {
        if (activeProjectId.value === projectId) {
          notice.value = `刷新工作目录失败：${error instanceof Error ? error.message : String(error)}`;
        }
      } finally {
        if (activeProjectId.value === projectId) {
          isRefreshingFiles.value = false;
        }
      }
    }

    function markRefreshDone(kind: "all" | "files") {
      if (kind === "all") {
        refreshAllDone.value = true;
      } else {
        refreshFilesDone.value = true;
      }
      if (refreshFeedbackTimer.value !== null) {
        window.clearTimeout(refreshFeedbackTimer.value);
      }
      refreshFeedbackTimer.value = window.setTimeout(() => {
        refreshAllDone.value = false;
        refreshFilesDone.value = false;
        refreshFeedbackTimer.value = null;
      }, 1500);
    }

    function clearRefreshFeedback() {
      refreshAllDone.value = false;
      refreshFilesDone.value = false;
      if (refreshFeedbackTimer.value !== null) {
        window.clearTimeout(refreshFeedbackTimer.value);
        refreshFeedbackTimer.value = null;
      }
    }

    async function loadProjectSessions(projectId: string, loadMessagesAfter = true): Promise<Session | undefined> {
      if (!projectId) return undefined;
      const requestViewRevision = runtimeViewRevision;
      const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return undefined;
      const data = (await response.json()) as { sessions: Session[] };
      if (runtimeViewRevision !== requestViewRevision || activeProjectId.value !== projectId) return undefined;
      const mergedSessions = mergeSessionLists(sessions.value, data.sessions, projectId);
      sessions.value = mergedSessions;
      if (isBlankSession.value) {
        messages.value = [];
        resetMessageWindow();
        return undefined;
      }
      if (!mergedSessions.some((session) => session.id === activeSessionId.value)) {
        activeSessionId.value = mergedSessions[0]?.id ?? "";
      }
      const targetSession = mergedSessions.find((session) => session.id === activeSessionId.value) ?? mergedSessions[0];
      if (loadMessagesAfter) {
        await loadMessages(targetSession);
      }
      if (runtimeViewRevision !== requestViewRevision || activeProjectId.value !== projectId) return undefined;
      if (activeSessionId.value && !isBlankSession.value) {
        connectEvents(activeSessionId.value);
      }
      return targetSession;
    }

    async function loadMessages(session?: Session, options: {
      guard?: () => boolean;
      preserveDisplayIds?: boolean;
      deferApply?: boolean;
      viewRevision?: number;
    } = {}) {
      const requestViewRevision = options.viewRevision ?? runtimeViewRevision;
      const sessionId = session?.id ?? activeSessionId.value;
      if (!sessionId) {
        if (runtimeViewRevision === requestViewRevision) {
          applyMessagePage({ messages: [], total: 0, limit: 0, hasMoreBefore: false });
        }
        return null;
      }
      const requestProjectId = session?.projectId ?? activeProjectId.value;
      const requestModelSelectionRevision = composerModelSelectionRevision;
      const url = apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}`);
      const response = await fetch(url);
      if (!response.ok) return null;
      const data = (await response.json()) as {
        leafId?: string | null;
        tree?: SessionTreeNode[];
        context?: { model?: SessionModelContext | null };
        messagePage?: MessagePage;
      };
      if (options.guard && !options.guard()) return null;
      if (
        runtimeViewRevision !== requestViewRevision
        || activeSessionId.value !== sessionId
        || activeProjectId.value !== requestProjectId
      ) return null;
      if (data.leafId !== undefined) activeLeafId.value = data.leafId;
      if (data.tree) sessionTree.value = data.tree;
      if (composerModelSelectionRevision === requestModelSelectionRevision) {
        syncModelSelectionFromSessionContext(data.context?.model);
      }
      const page = data.messagePage ?? { messages: [], total: 0, limit: 0, hasMoreBefore: false };
      if (!options.deferApply) {
        applyMessagePage(page, "replace", options.preserveDisplayIds === true);
        clearResolvedPendingMessages();
      }
      return page;
    }

    function syncModelSelectionFromSessionContext(modelContext: SessionModelContext | null | undefined) {
      const provider = typeof modelContext?.provider === "string" ? modelContext.provider : "";
      const modelId = typeof modelContext?.id === "string"
        ? modelContext.id
        : typeof modelContext?.modelId === "string"
          ? modelContext.modelId
          : "";
      if (!provider || !modelId) return;
      const model = models.value.find((item) => item.provider === provider && item.modelId === modelId);
      if (!model) return;
      activeModelId.value = model.id;
      sendModelId.value = model.id;
    }

    function loadMessagesInBackground(session?: Session) {
      const sessionId = session?.id ?? activeSessionId.value;
      if (!sessionId) return;
      const loadToken = ++backgroundMessageLoadToken;
      isLoadingMessages.value = true;
      void loadMessages(session, {
        guard: () =>
          backgroundMessageLoadToken === loadToken &&
          messages.value.length === 0 &&
          pendingMessages.value.length === 0 &&
          !isStreaming.value &&
          !streamState.value.streamingMessage
      })
        .catch((error: unknown) => {
          if (backgroundMessageLoadToken === loadToken && activeSessionId.value === sessionId) {
            notice.value = `加载消息失败：${error instanceof Error ? error.message : String(error)}`;
          }
        })
        .finally(() => {
          if (backgroundMessageLoadToken === loadToken) {
            isLoadingMessages.value = false;
          }
        });
    }

    function cancelBackgroundMessageLoad() {
      backgroundMessageLoadToken += 1;
      isLoadingMessages.value = false;
    }

    async function loadContext(sessionId: string, leafId: string | null, options: { syncModelSelection?: boolean } = {}) {
      const requestRevision = ++contextLoadRevision;
      const requestViewRevision = runtimeViewRevision;
      const requestModelSelectionRevision = composerModelSelectionRevision;
      const response = await fetch(buildContextUrl(sessionId, leafId, undefined, messagePageSize));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { context?: { model?: SessionModelContext | null }; messagePage?: MessagePage };
      if (
        runtimeViewRevision !== requestViewRevision
        || activeSessionId.value !== sessionId
        || contextLoadRevision !== requestRevision
      ) return;
      activeLeafId.value = leafId;
      if (options.syncModelSelection !== false && composerModelSelectionRevision === requestModelSelectionRevision) {
        syncModelSelectionFromSessionContext(data.context?.model);
      }
      applyMessagePage(data.messagePage ?? { messages: [], total: 0, limit: 0, hasMoreBefore: false });
      clearResolvedPendingMessages();
    }

    async function loadEarlierMessages() {
      if (isLoadingEarlierMessages.value || !hasEarlierMessages.value) return;
      const requestSessionId = activeSessionId.value;
      const requestViewRevision = runtimeViewRevision;
      isLoadingEarlierMessages.value = true;
      try {
        const cursor = messageWindowCursor.value;
        if (!cursor) return;
        const response = await fetch(buildContextUrl(requestSessionId, activeLeafId.value, cursor, messagePageSize));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as { messagePage?: MessagePage };
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return;
        const container = messageList.value;
        const previousScrollHeight = container?.scrollHeight ?? 0;
        const previousScrollTop = container?.scrollTop ?? 0;
        pauseMessageFollowing();
        isPreservingMessageScroll.value = true;
        conversationPartBudget.value += conversationPartPageSize;
        applyMessagePage(data.messagePage ?? { messages: [], total: 0, limit: 0, hasMoreBefore: false }, "prepend");
        scrollAfterRender(() => {
          const currentContainer = messageList.value;
          if (container && currentContainer === container) {
            const heightDelta = currentContainer.scrollHeight - previousScrollHeight;
            currentContainer.scrollTo({ top: Math.max(previousScrollTop + heightDelta, 0), behavior: "instant" });
          }
          isPreservingMessageScroll.value = false;
        });
      } catch (error) {
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return;
        isPreservingMessageScroll.value = false;
        notice.value = `加载更早消息失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        if (runtimeViewRevision === requestViewRevision) isLoadingEarlierMessages.value = false;
      }
    }

    function mergeSessionLists(localSessions: Session[], remoteSessions: Session[], projectId: string): Session[] {
      const localById = new Map(localSessions.map((session) => [session.id, session] as const));
      const merged: Session[] = [];
      const seen = new Set<string>();

      for (const session of remoteSessions) {
        if (session.projectId !== projectId || seen.has(session.id)) continue;
        merged.push(localById.get(session.id) ?? session);
        seen.add(session.id);
      }

      for (const session of localSessions) {
        if (session.projectId !== projectId || seen.has(session.id)) continue;
        merged.push(session);
        seen.add(session.id);
      }

      return merged;
    }

    function showEarlierConversationMessages() {
      if (!hasBudgetedEarlierMessages.value) {
        void loadEarlierMessages();
        return;
      }
      const container = messageList.value;
      const previousScrollHeight = container?.scrollHeight ?? 0;
      const previousScrollTop = container?.scrollTop ?? 0;
      pauseMessageFollowing();
      isPreservingMessageScroll.value = true;
      conversationPartBudget.value += conversationPartPageSize;
      scrollAfterRender(() => {
        const currentContainer = messageList.value;
        if (container && currentContainer === container) {
          const heightDelta = currentContainer.scrollHeight - previousScrollHeight;
          currentContainer.scrollTo({ top: Math.max(previousScrollTop + heightDelta, 0), behavior: "instant" });
        }
        isPreservingMessageScroll.value = false;
      });
    }

    function buildContextUrl(sessionId: string | undefined, leafId: string | null | undefined, cursor: string | undefined, limit: number) {
      if (!sessionId) return apiUrl("/api/sessions//context");
      const params = new URLSearchParams({ limit: String(limit) });
      if (leafId) params.set("leafId", leafId);
      if (cursor !== undefined) params.set("cursor", cursor);
      return apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/context?${params.toString()}`);
    }

    function applyMessagePage(page: MessagePage, mode: "replace" | "prepend" = "replace", preserveDisplayIds = false) {
      messages.value = applyMessagePageToList(messages.value, page, mode, preserveDisplayIds);
      messageWindowTotal.value = page.total;
      messageWindowCursor.value = page.nextCursor ?? null;
      messageWindowHasMoreBefore.value = page.hasMoreBefore;
      if (mode === "replace") conversationPartBudget.value = fullConversationPartBudget;
    }

    function resetMessageWindow() {
      messageWindowTotal.value = 0;
      messageWindowCursor.value = null;
      messageWindowHasMoreBefore.value = false;
    }

    function upsertRuntimeMessage(message: ChatMessage) {
      const nextMessages = upsertMessageById(messages.value, message);
      if (nextMessages.length > messages.value.length) {
        messageWindowTotal.value = Math.max(messageWindowTotal.value + 1, nextMessages.length);
      }
      messages.value = nextMessages;
      clearResolvedPendingMessages();
    }

    function appendRuntimeMessage(message: ChatMessage) {
      const nextMessages = appendRuntimeMessageToList(messages.value, message);
      if (nextMessages.length > messages.value.length) {
        messageWindowTotal.value = Math.max(messageWindowTotal.value + 1, nextMessages.length);
      }
      messages.value = nextMessages;
      clearResolvedPendingMessages();
    }

    function hasMatchingRealMessage(pending: ChatMessage) {
      return hasMatchingRealMessageFrom(messages.value, pending);
    }

    function hasMatchingRealMessageFrom(sourceMessages: ChatMessage[], pending: ChatMessage) {
      return hasMatchingRealMessageFromList(sourceMessages, pending);
    }

    function hasMatchingPendingMessage(message: ChatMessage) {
      return hasMatchingPendingMessageInQueue(pendingMessages.value, message);
    }

    function clearResolvedPendingMessages() {
      if (pendingMessages.value.length === 0) return;
      pendingMessages.value = filterResolvedPendingMessages(pendingMessages.value, messages.value);
    }

    function createPendingMessage(text: string, imageAttachments: Attachment[] = [], anchorKey?: string, clientIds?: ClientTurnIds): ChatMessage {
      const displayText = displayPromptFileBlocks(text);
      const displayBlocks = createDisplayBlocks(displayText, imageAttachments);
      const timestamp = new Date().toISOString();
      return {
        id: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        timestamp,
        role: "user",
        text: displayText,
        blocks: displayBlocks,
        displayBlocks,
        time: "发送中",
        status: "pending",
        pendingAnchorKey: anchorKey,
        ...clientIds
      };
    }

    function pendingAnchorKeyForCurrentTurn() {
      const pairedToolCallIds = collectToolCallIds(messages.value);
      const displayMessages = messages.value.filter((message) => shouldShowMessage(message, pairedToolCallIds));
      const lastMessage = displayMessages[displayMessages.length - 1];
      return lastMessage ? messageKey(lastMessage) : undefined;
    }

    function markPendingMessageSent(id: string, time: string) {
      pendingMessages.value = pendingMessages.value.map((message) => (
        message.id === id ? { ...message, time } : message
      ));
    }

    function createLocalUserMessage(text: string, imageAttachments: Attachment[] = [], clientIds?: ClientTurnIds): ChatMessage {
      const displayText = displayPromptFileBlocks(text);
      const displayBlocks = createDisplayBlocks(displayText, imageAttachments);
      const timestamp = new Date().toISOString();
      return {
        id: `local-user-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        role: "user",
        text: displayText,
        blocks: displayBlocks,
        displayBlocks,
        timestamp,
        time: formatEventTime(Date.now()),
        ...clientIds
      };
    }

    function createClientSessionId() {
      if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
      return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    }

    function createClientTurnIds(): ClientTurnIds {
      return createMessageFlowClientTurnIds(createClientSessionId);
    }

    function enterBlankSessionIfEmptyProject() {
      if (!activeProjectId.value || sessions.value.length > 0 || activeSessionId.value) return;
      enterBlankSession();
    }

    function enterBlankSession() {
      resetRuntimeView();
      isBlankSession.value = true;
      blankSessionId.value = createClientSessionId();
      activeSessionId.value = blankSessionId.value;
      messages.value = [];
      resetMessageWindow();
      pendingMessages.value = [];
      clearStreamingMessage();
      sessionTree.value = [];
      activeLeafId.value = null;
    }

    function failPendingMessage(id: string, error: string) {
      pendingMessages.value = pendingMessages.value.map((message) => (
        message.id === id
          ? { ...message, time: "发送失败", status: "failed", error }
          : message
      ));
    }

    function failLocalMessage(id: string, error: string) {
      messages.value = messages.value.map((message) => (
        message.id === id
          ? { ...message, time: "发送失败", status: "failed", error }
          : message
      ));
    }

    function normalizeMessageText(text: string) {
      return text.trim().replace(/\r\n/g, "\n");
    }

    function trimSessionTitle(text: string) {
      const normalized = normalizeMessageText(text).replace(/\s+/g, " ");
      return normalized.length > 50 ? `${normalized.slice(0, 50)}...` : normalized;
    }

    function collectToolCallIds(items: ChatMessage[]) {
      const ids = new Set<string>();
      for (const message of items) {
        if (message.role !== "assistant") continue;
        for (const block of assistantOrderedBlocks(message)) {
          if (block.type === "toolCall" && block.toolCallId) ids.add(block.toolCallId);
        }
      }
      return ids;
    }

    function shouldShowMessage(message: ChatMessage, pairedToolCallIds = new Set<string>()) {
      if (message.role === "tool" && message.toolCallId && pairedToolCallIds.has(message.toolCallId)) return false;
      if (message.role !== "assistant") return true;
      if (!isAssistantAbortMessage(message) && (message.errorMessage || message.stopReason === "error")) return true;
      if (assistantOrderedBlocks(message).some((block) => block.type === "thinking" || block.type === "toolCall" || block.type === "image" || block.type === "video")) return true;
      return message.text.trim().length > 0;
    }

    function assistantOrderedBlocks(message: ChatMessage) {
      return mergeToolResultMediaBlocks(messageDisplayBlocks(message), (toolCallId) => {
        const result = toolResultForCall(toolCallId);
        return result ? messageDisplayBlocks(result) : undefined;
      });
    }

    function startStreamingDisplay() {
      isStreaming.value = true;
      expandedUserMessageId.value = null;
      resetStreamMetrics();
      streamingPlainText.value = "";
      streamDispatch({ type: "start" });
      streamStartedAt.value = Date.now();
      streamStatsUpdatedAt.value = Date.now();
      scheduleStreamStatsRefresh();
    }

    function updateStreamingMessage(message: ChatMessage, assistantEvent?: unknown) {
      if (streamStartedAt.value === null) {
        streamStartedAt.value = Date.now();
      }
      const hasStructuredBlocks = hasStructuredStreamingBlocks(message);
      const delta = readAssistantMessageDelta(assistantEvent);
      if (!hasStructuredBlocks && delta !== null) {
        streamingPlainText.value += delta;
      } else if (!hasStructuredBlocks && streamingPlainText.value.length === 0 && message.text.trim().length > 0 && message.id === "streaming-message") {
        streamingPlainText.value = message.text;
      }
      const text = hasStructuredBlocks ? message.text : streamingPlainText.value || message.text;
      const nextMessage = {
        ...message,
        id: "streaming-message",
        content: hasStructuredBlocks ? message.content : text,
        blocks: hasStructuredBlocks ? message.blocks : undefined,
        displayBlocks: undefined,
        text
      };
      recordStreamMessageSample(nextMessage);
      pendingStreamingMessage.value = nextMessage;
      scheduleStreamingMessageFlush();
      scheduleStreamStatsRefresh();
      return hasVisibleStreamingContent(nextMessage);
    }

    function finishStreamingMessage(message?: ChatMessage | null) {
      if (message && message.role !== "user") {
        appendRuntimeMessage(message);
      }
      clearStreamingMessage();
    }

    function endStreamingDisplay() {
      const startedAt = streamStartedAt.value;
      const turnKey = activeSettledTurnMeta.value?.key;
      if (startedAt !== null && turnKey) {
        completedTurnDurations.value = {
          ...completedTurnDurations.value,
          [turnKey]: Math.max(0, Date.now() - startedAt)
        };
      }
      clearStreamingMessage();
      isStreaming.value = false;
      streamDispatch({ type: "end" });
      stopStreamStatsRefresh();
      cancelStreamingMessageFlush();
      streamStartedAt.value = null;
      streamStatsUpdatedAt.value = Date.now();
    }

    function clearStreamingMessage() {
      cancelStreamingMessageFlush();
      pendingStreamingMessage.value = null;
      streamDispatch({ type: "reset" });
    }

    function scheduleStreamingMessageFlush() {
      if (streamUpdateFrame.value !== null) return;
      streamUpdateFrame.value = window.requestAnimationFrame(() => {
        streamUpdateFrame.value = null;
        flushPendingStreamingMessage();
      });
    }

    function flushPendingStreamingMessage() {
      const message = pendingStreamingMessage.value;
      if (!message) return;
      pendingStreamingMessage.value = null;
      streamDispatch({ type: "update", message: ensureDisplayBlocks(message) });
      clearResolvedPendingMessages();
    }

    function cancelStreamingMessageFlush() {
      if (streamUpdateFrame.value === null) return;
      window.cancelAnimationFrame(streamUpdateFrame.value);
      streamUpdateFrame.value = null;
    }

    function streamDispatch(action: StreamAction) {
      streamState.value = streamReducer(streamState.value, action);
    }

    function streamReducer(state: StreamingState, action: StreamAction): StreamingState {
      switch (action.type) {
        case "start":
          return { isStreaming: true, streamingMessage: null };
        case "update":
          return { isStreaming: true, streamingMessage: action.message };
        case "end":
        case "reset":
          return { isStreaming: false, streamingMessage: null };
      }
    }

    function hasVisibleStreamingContent(message: ChatMessage) {
      if (message.text.trim().length > 0) return true;
      if (message.errorMessage && message.errorMessage.trim().length > 0) return true;
      if (message.stopReason && message.stopReason.trim().length > 0) return true;
      if (message.displayBlocks && message.displayBlocks.length > 0) return true;
      if (message.blocks && message.blocks.length > 0) return true;
      return Array.isArray(message.content) && contentToMessageBlocks(message.content).length > 0;
    }

    function readAssistantMessageDelta(value: unknown): string | null {
      if (!isRecord(value)) return null;
      if (value.type === "text_delta" && typeof value.delta === "string") {
        return value.delta;
      }
      return null;
    }

    function hasStructuredStreamingBlocks(message: ChatMessage): boolean {
      if (message.blocks && message.blocks.some((block) => block.type !== "text")) return true;
      if (!Array.isArray(message.content)) return false;
      return message.content.some((item) => typeof item !== "string" && item.type !== "text");
    }

    function ensureDisplayBlocks(message: ChatMessage): ChatMessage {
      if (message.displayBlocks && message.displayBlocks.length > 0) return message;
      const displayBlocks = messageDisplayBlocks(message);
      return displayBlocks.length > 0 ? { ...message, displayBlocks } : message;
    }

    function streamingMessageToDisplay(message: ChatMessage): ChatMessage {
      if (message.id !== "streaming-message") return message;
      if (hasStructuredStreamingBlocks(message)) return message;
      const text = streamingPlainText.value || message.text;
      return { ...message, content: text, blocks: undefined, displayBlocks: undefined, text };
    }

    function hasActiveStructuredStreamingMessage() {
      const message = pendingStreamingMessage.value ?? streamState.value.streamingMessage;
      return message ? hasStructuredStreamingBlocks(message) : false;
    }

    function normalizeStreamingTextDeltaMessage(value: Record<string, unknown> | null): ChatMessage {
      const timestamp = value ? normalizeEventTimestamp(value.timestamp) : null;
      return {
        id: value ? readMessageId(value, "streaming-message") : "streaming-message",
        role: "assistant",
        content: streamingPlainText.value,
        text: streamingPlainText.value,
        time: timestamp ? formatEventTime(timestamp.getTime()) : undefined,
        timestamp: timestamp?.toISOString(),
        provider: value ? readOptionalString(value.provider) : undefined,
        model: value ? readOptionalString(value.model) : undefined,
        api: value ? readOptionalString(value.api) : undefined,
        stopReason: value ? readOptionalString(value.stopReason) : undefined,
        errorMessage: value ? readOptionalString(value.errorMessage) : undefined,
        usage: value ? readMessageUsage(value.usage) : undefined
      };
    }

    function messageApproxChars(message: ChatMessage) {
      if (message.content !== undefined) return contentApproxChars(message.content);
      if (message.blocks && message.blocks.length > 0) return blocksApproxChars(message.blocks);
      return message.text.length;
    }

    function contentApproxChars(content: ChatMessageContent): number {
      if (typeof content === "string") return content.length;
      let chars = 0;
      for (const item of content) {
        if (item.type === "text") {
          chars += item.text.length;
        } else if (item.type === "thinking") {
          chars += item.thinking.length;
        } else if (item.type === "code") {
          chars += item.code.length;
        } else if (item.type === "toolCall") {
          chars += JSON.stringify(item.input ?? {}).length;
        } else if (item.type === "attachment") {
          chars += item.name.length;
        }
      }
      return chars;
    }

    function blocksApproxChars(blocks: ChatMessageBlock[]): number {
      let chars = 0;
      for (const block of blocks) {
        if (block.type === "text") {
          chars += block.text.length;
        } else if (block.type === "thinking") {
          chars += block.thinking.length;
        } else if (block.type === "code") {
          chars += block.code.length;
        } else if (block.type === "toolCall") {
          chars += JSON.stringify(block.input ?? {}).length;
        } else if (block.type === "attachment") {
          chars += block.name.length;
        }
      }
      return chars;
    }

    function resetStreamMetrics() {
      const now = Date.now();
      streamCurrentChars.value = 0;
      streamLastSampleAt.value = now;
      streamLastSampleChars.value = 0;
      streamSpeedTps.value = null;
    }

    function recordStreamMessageSample(message: ChatMessage) {
      const now = Date.now();
      const chars = messageApproxChars(message);
      streamCurrentChars.value = chars;
      const deltaChars = Math.max(0, chars - streamLastSampleChars.value);
      const deltaSeconds = Math.max(0, (now - streamLastSampleAt.value) / 1000);
      if (deltaChars > 0 && deltaSeconds >= 0.15) {
        const latestTps = deltaChars / 4 / deltaSeconds;
        streamSpeedTps.value = streamSpeedTps.value === null
          ? latestTps
          : streamSpeedTps.value * 0.65 + latestTps * 0.35;
        streamLastSampleAt.value = now;
        streamLastSampleChars.value = chars;
      } else if (chars < streamLastSampleChars.value) {
        streamLastSampleAt.value = now;
        streamLastSampleChars.value = chars;
        streamSpeedTps.value = null;
      }
    }

    function scheduleStreamStatsRefresh() {
      if (streamStatsTimer.value !== null) return;
      streamStatsTimer.value = window.setTimeout(() => {
        streamStatsTimer.value = null;
        streamStatsUpdatedAt.value = Date.now();
        if (streamCurrentChars.value === streamLastSampleChars.value && Date.now() - streamLastSampleAt.value > 1600) {
          streamSpeedTps.value = null;
        }
        if (isStreaming.value) scheduleStreamStatsRefresh();
      }, 300);
    }

    function stopStreamStatsRefresh() {
      if (streamStatsTimer.value === null) return;
      window.clearTimeout(streamStatsTimer.value);
      streamStatsTimer.value = null;
      streamSpeedTps.value = null;
    }

    function formatStreamingSpeed(value: number | null) {
      return value === null ? "" : `${value.toFixed(1)} t/s`;
    }

    function applyTurnPlanResult(value: unknown) {
      const update = parseTurnPlanResult(value);
      if (!update) return;
      cancelTurnPlanClear();
      if (update.items.length === 0) {
        turnPlan.value = null;
        isTurnPlanExpanded.value = false;
        return;
      }
      turnPlan.value = { ...update, finished: false };
    }

    function resetTurnPlanDisplay() {
      cancelTurnPlanClear();
      turnPlan.value = null;
      isTurnPlanExpanded.value = false;
    }

    function finishTurnPlanDisplay() {
      if (!turnPlan.value) return;
      turnPlan.value = { ...turnPlan.value, finished: true };
      cancelTurnPlanClear();
      turnPlanClearTimer = window.setTimeout(() => {
        turnPlanClearTimer = null;
        turnPlan.value = null;
        isTurnPlanExpanded.value = false;
      }, 5000);
    }

    function cancelTurnPlanClear() {
      if (turnPlanClearTimer === null) return;
      window.clearTimeout(turnPlanClearTimer);
      turnPlanClearTimer = null;
    }

    function toggleTurnPlanExpanded() {
      isTurnPlanExpanded.value = !isTurnPlanExpanded.value;
    }

    function turnPlanItemStateLabel(status: string) {
      if (status === "completed") return "已完成";
      if (status === "cancelled") return "已取消";
      if (status === "in_progress") return "进行中";
      return "待处理";
    }

    function phaseLabel(phase: AgentPhase) {
      if (phase?.kind === "running_tools") {
        streamStatsUpdatedAt.value;
        const active = phase.tools[phase.tools.length - 1];
        if (active) {
          const elapsed = Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000));
          const progress = typeof active.progress === "number"
            ? ` · ${formatMcpProgress(active.progress, active.total)}`
            : "";
          const message = active.message && active.message !== "Running" && active.message !== "Cancelling"
            ? ` · ${active.message}`
            : "";
          const status = active.status === "cancelling" ? "正在取消" : "正在运行";
          return `${status} ${displayToolName(active.name)} · ${elapsed}s${progress}${message}`;
        }
        const names = phase.tools.map((tool) => displayToolName(tool.name));
        if (names.length === 0) return "正在运行工具...";
        if (names.length === 1) return `正在运行 ${names[0]}...`;
        if (names.length <= 3) return `正在运行 ${names.join("、")}...`;
        return `正在运行 ${names.slice(0, 2).join("、")} 等 ${names.length} 个工具...`;
      }
      if (phase?.kind === "waiting_model") return "等待模型回答...";
      return "思考中...";
    }

    function formatMcpProgress(progress: number, total?: number) {
      if (typeof total === "number" && total > 0) return `${progress}/${total}`;
      return String(progress);
    }

    function displayToolName(name: string) {
      return displayToolActivityName(name);
    }

    function toolResultForCall(toolCallId: string) {
      if (!toolCallId) return null;
      return toolResultsByCallId.value.get(toolCallId) ?? null;
    }

    function toolCallPanelId(_message: ChatMessage, block: ToolCallMessageBlock) {
      return `tool:${block.toolCallId || block.toolName}`;
    }

    function isToolCallBlockExpanded(message: ChatMessage, block: ToolCallMessageBlock) {
      return expandedToolMessageId.value === toolCallPanelId(message, block);
    }

    function toolCallTitle(block: ToolCallMessageBlock) {
      return displayToolActivityName(block.toolName);
    }

    function toolCallPreview(block: ToolCallMessageBlock) {
      const result = toolResultForCall(block.toolCallId);
      if (isActiveMediaTaskResult(result)) return "完成后自动继续";
      const input = redactMcpValue(block.input) as Record<string, unknown>;
      const preview = pickToolPreviewValue(input);
      return preview ? trimToolPreview(preview, 120) : "";
    }

    function toolCallStatus(block: ToolCallMessageBlock) {
      const result = toolResultForCall(block.toolCallId);
      if (isActiveMediaTaskResult(result)) return "后台生成中";
      if (!result) {
        streamStatsUpdatedAt.value;
        const active = agentPhase.value?.kind === "running_tools"
          ? agentPhase.value.tools.find((tool) => tool.id === block.toolCallId)
          : null;
        if (active) {
          const elapsed = Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000));
          return `${active.status === "cancelling" ? "正在取消" : "运行中"} · ${elapsed}s`;
        }
        return isStreaming.value ? "运行中" : "等待结果";
      }
      return toolActivityStatus(toolResultText(result), isToolMessageError(result));
    }

    function assistantDisplayItems(message: ChatMessage): AssistantDisplayItem[] {
      const blocks = isStreamingConversationMessage(message)
        ? assistantOrderedBlocks(message)
        : assistantRenderProjection.value.blocksByAssistantId.get(message.id) ?? assistantOrderedBlocks(message);
      return groupAssistantDisplayBlocks(blocks.filter((block) => (
        block.type !== "toolCall" || block.toolName !== turnPlanToolName
      )));
    }

    function shouldShowAssistantReplyDivider(message: ChatMessage, index: number) {
      if (message.role !== "assistant") return false;
      if (hasCompletedAssistantProcess(message)) return false;
      return shouldShowAssistantReplyDividerForItems(assistantDisplayItems(message), index);
    }

    function assistantTurnProcessLayout(message: ChatMessage): AssistantTurnProcessLayout | null {
      if (message.role !== "assistant") return null;
      return assistantTurnProcessLayouts.value.get(completedAssistantProcessKey(message)) ?? null;
    }

    function hasCompletedAssistantProcess(message: ChatMessage): boolean {
      return (assistantTurnProcessLayout(message)?.finalIndex ?? -1) > 0;
    }

    function shouldShowCompletedAssistantProcess(message: ChatMessage): boolean {
      const layout = assistantTurnProcessLayout(message);
      return Boolean(layout && layout.finalIndex > 0 && layout.firstMessageId === message.id);
    }

    function completedAssistantProcessKey(message: ChatMessage): string {
      return conversationTurnMeta(message)?.key ?? message.id;
    }

    function isCompletedAssistantProcessExpanded(message: ChatMessage): boolean {
      return expandedCompletedProcessTurns.value[completedAssistantProcessKey(message)] === true;
    }

    function toggleCompletedAssistantProcess(message: ChatMessage): void {
      const key = completedAssistantProcessKey(message);
      expandedCompletedProcessTurns.value = {
        ...expandedCompletedProcessTurns.value,
        [key]: !isCompletedAssistantProcessExpanded(message)
      };
    }

    function shouldShowAssistantDisplayItem(message: ChatMessage, index: number): boolean {
      const layout = assistantTurnProcessLayout(message);
      if (!layout || layout.finalIndex < 0 || isCompletedAssistantProcessExpanded(message)) return true;
      const turnItemIndex = layout.itemIndexesByMessageId.get(message.id)?.[index];
      return turnItemIndex === undefined || turnItemIndex >= layout.finalIndex;
    }

    function shouldHideAssistantProcessMessage(message: ChatMessage): boolean {
      const layout = assistantTurnProcessLayout(message);
      if (
        !layout
        || layout.finalIndex <= 0
        || layout.firstMessageId === message.id
        || isCompletedAssistantProcessExpanded(message)
        || isAssistantMessageError(message)
      ) return false;
      const indexes = layout.itemIndexesByMessageId.get(message.id) ?? [];
      return indexes.length > 0 && indexes.every((index) => index < layout.finalIndex);
    }

    function completedAssistantProcessLabel(message: ChatMessage): string {
      const turnKey = completedAssistantProcessKey(message);
      const turnIsStreaming = isStreaming.value && activeSettledTurnMeta.value?.key === turnKey;
      const durationMs = turnIsStreaming
        ? streamElapsedSeconds.value * 1000
        : conversationTurnMeta(message)?.durationMs ?? completedTurnDurations.value[turnKey];
      const duration = formatTurnDuration(durationMs);
      return duration ? `已处理 ${duration}` : "已处理";
    }

    function isAssistantProcessActive(message: ChatMessage, item: AssistantDisplayItem) {
      if (item.kind !== "processGroup" || message.id !== visibleStreamingMessage.value?.id) return false;
      const items = assistantDisplayItems(message);
      return items.at(-1)?.key === item.key;
    }

    function assistantProcessEntries(message: ChatMessage, item: AssistantDisplayItem): AssistantProcessViewEntry[] {
      if (item.kind !== "processGroup") return [];
      const processActive = isAssistantProcessActive(message, item);
      const latestEntryKey = item.entries.at(-1)?.key;
      return item.entries.map((entry) => entry.kind === "toolGroup"
        ? { kind: "toolGroup", key: entry.key, items: toolActivityItems(message, entry.blocks) }
        : {
            kind: "thinkingGroup",
            key: entry.key,
            thoughts: entry.blocks.map((block) => block.thinking),
            active: processActive && entry.key === latestEntryKey
          });
    }

    function toolCallActivityState(block: ToolCallMessageBlock): ToolActivityState {
      const result = toolResultForCall(block.toolCallId);
      if (isActiveMediaTaskResult(result)) return "running";
      if (!result) return isStreaming.value ? "running" : "waiting";
      if (!isToolMessageError(result)) return "completed";
      const text = toolResultText(result);
      if (/MCP client timed out/i.test(text)) return "timedOut";
      if (/MCP tool cancelled/i.test(text)) return "cancelled";
      return "failed";
    }

    function toolActivityItems(message: ChatMessage, blocks: ToolCallMessageBlock[]): ToolActivityItem[] {
      return blocks.map((block) => {
        const result = toolResultForCall(block.toolCallId);
        const error = result ? isToolMessageError(result) : false;
        return {
          id: toolCallPanelId(message, block),
          title: toolCallTitle(block),
          preview: error && result ? toolMessagePreview(result) : toolCallPreview(block),
          status: toolCallStatus(block),
          state: toolCallActivityState(block),
          input: toolCallInputText(block),
          result: result ? limitToolPanelText(toolResultText(result)) : "",
          hasResult: result !== null,
          resultEmpty: result ? isToolResultEmpty(result) : false,
          expanded: isToolCallBlockExpanded(message, block)
        };
      });
    }

    function isActiveMediaTaskResult(message: ChatMessage | null): boolean {
      const taskId = message?.mediaTask?.taskId;
      return Boolean(taskId && activeBackgroundMediaTaskIds.value.has(taskId));
    }

    function toolMessageActivityItems(message: ChatMessage): ToolActivityItem[] {
      const status = toolMessageStatus(message);
      const state: ToolActivityState = !isToolMessageError(message)
        ? "completed"
        : status === "超时"
          ? "timedOut"
          : status === "已取消"
            ? "cancelled"
            : "failed";
      const item: ToolActivityItem = {
        id: message.id,
        title: message.toolName ? displayToolActivityName(message.toolName) : "工具执行",
        preview: toolMessagePreview(message),
        status,
        state,
        input: "该工具结果没有对应的调用参数。",
        result: toolMessageOutput(message),
        hasResult: true,
        resultEmpty: isToolResultEmpty(message),
        expanded: expandedToolMessageId.value === message.id
      };
      return [item];
    }

    function toggleToolActivity(id: string) {
      expandedToolMessageId.value = expandedToolMessageId.value === id ? null : id;
    }

    function isActiveUserMessage(message: ChatMessage) {
      return isStreaming.value && message.role === "user" && message.id === latestVisibleUserMessageId.value;
    }

    function shouldVirtualizeMessage(message: ChatMessage) {
      return virtualizedMessageIds.value.has(message.id);
    }

    function isCollapsibleUserMessage(message: ChatMessage) {
      if (!isActiveUserMessage(message) || message.text.trim().length <= 180) return false;
      return !messageDisplayBlocks(message).some((block) => block.type === "image" || block.type === "video");
    }

    function isUserMessageExpanded(message: ChatMessage) {
      return expandedUserMessageId.value === message.id;
    }

    function toggleUserMessageExpansion(message: ChatMessage) {
      expandedUserMessageId.value = expandedUserMessageId.value === message.id ? null : message.id;
      requestMessageFollow();
    }

    function toolCallInputText(block: ToolCallMessageBlock) {
      return limitToolPanelText(formatToolCallInput(block));
    }

    function toolResultText(message: ChatMessage) {
      const blocks = contentToMessageBlocks(message.content).filter(isTextMessageBlock);
      const text = blocks.length > 0
        ? blocks.map((block) => block.text).join("\n")
        : message.text;
      return text.trim().length > 0 ? text : "(no output)";
    }

    function isToolResultEmpty(message: ChatMessage) {
      const text = toolResultText(message).trim();
      return text === "" || text === "(no output)";
    }

    function formatToolCallInput(block: ToolCallMessageBlock) {
      try {
        return JSON.stringify(redactMcpValue(block.input), null, 2);
      } catch {
        return "{}";
      }
    }

    function pickToolPreviewValue(input: Record<string, unknown>) {
      for (const key of ["command", "path", "file_path", "pattern", "query", "prompt", "text"]) {
        if (key in input) return String(input[key]);
      }
      const firstKey = Object.keys(input)[0];
      return firstKey ? String(input[firstKey]) : "";
    }

    function trimToolPreview(value: string, maxLength: number) {
      const normalized = value.replace(/\s+/g, " ").trim();
      return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}...` : normalized;
    }

    function limitToolPanelText(value: string) {
      if (value.length <= maxToolPanelTextLength) return value;
      return `${value.slice(0, maxToolPanelTextLength)}\n\n... 界面展示已截断，原始结果仍保存在会话记录中（共 ${value.length.toLocaleString()} 字符）。`;
    }

    async function loadModels() {
      const response = await fetch("/api/models");
      if (!response.ok) return;
      const data = (await response.json()) as {
        modelList?: Array<{
          id: string;
          name: string;
          provider: string;
          providerDisplayName?: string;
          input?: string[];
        }>;
        defaultModel?: { provider: string; modelId: string } | null;
        thinkingLevels?: Record<string, string[]>;
        thinkingLevelMaps?: Record<string, unknown>;
      };
      const nextModels = (data.modelList ?? []).map((model) => {
        const key = `${model.provider}:${model.id}`;
        const rawMap = data.thinkingLevelMaps?.[key];
        const explicitMap = isThinkingLevelMap(rawMap) ? rawMap : null;
        const supportedLevels = data.thinkingLevels?.[key] ?? [];
        const thinkingLevelMap = explicitMap ?? thinkingLevelMapFromLevels(supportedLevels);
        const reasoning = thinkingLevels.some((level) => level.id !== "off" && isThinkingLevelAvailable(thinkingLevelMap, level.id));
        return {
          id: key,
          provider: model.provider,
          providerLabel: model.providerDisplayName || model.provider,
          modelId: model.id,
          label: compactModelLabel(model.provider, model.name, model.id),
          api: "",
          note: model.provider,
          reasoning,
          thinkingLevelMap,
          input: normalizeModelInput(model.input)
        };
      });
      models.value = nextModels;
      const defaultModelId = data.defaultModel
        ? `${data.defaultModel.provider}:${data.defaultModel.modelId}`
        : "";
      if (!nextModels.some((model) => model.id === activeModelId.value)) {
        activeModelId.value = nextModels.some((model) => model.id === defaultModelId)
          ? defaultModelId
          : nextModels[0]?.id ?? "";
      }
      if (!nextModels.some((model) => model.id === sendModelId.value)) {
        sendModelId.value = activeModelId.value || defaultModelId || nextModels[0]?.id || "";
      }
      clampActiveThinkingLevel();
      clampSendThinkingLevel();
    }

    async function loadResources() {
      if (!activeProjectId.value) return;
      const projectId = activeProjectId.value;
      const response = await fetch(`/api/resources?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { resources?: ResourceItem[] };
      if (projectId !== activeProjectId.value) return;
      void loadApps(projectId);
      invalidateCapabilityCatalogCache();
      resources.value = data.resources ?? [];
      resetExtensionDrafts();
      if (extensionResources.value.length === 0) {
        selectedExtensionPath.value = "";
      } else if (!extensionResources.value.some((resource) => resource.path === selectedExtensionPath.value)) {
        selectedExtensionPath.value = extensionResources.value[0].path;
      }
    }

    async function loadSkills() {
      if (!activeProjectId.value) return;
      isLoadingSkills.value = true;
      skillError.value = "";
      try {
        const response = await fetch(`/api/skills?projectId=${encodeURIComponent(activeProjectId.value)}`);
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { skills?: SkillItem[] };
        invalidateCapabilityCatalogCache();
        skills.value = data.skills ?? [];
        if (!skills.value.some((skill) => skill.filePath === selectedSkillPath.value)) {
          selectedSkillPath.value = skills.value[0]?.filePath ?? "";
        }
      } catch (error) {
        skills.value = [];
        selectedSkillPath.value = "";
        skillError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isLoadingSkills.value = false;
      }
    }

    async function loadTools() {
      const sid = activeSessionId.value;
      if (!sid || isBlankSession.value) {
        return;
      }
      try {
        const data = await sendAgentCommand<ToolEntry[] | { tools?: ToolEntry[] }>(sid, { type: "get_tools" });
        const loadedTools = normalizeToolEntries(data);
        tools.value = loadedTools;
        selectedToolPreset.value = inferToolPreset(loadedTools);
      } catch {
        tools.value = [];
      }
    }

    async function loadConfigSummary() {
      if (!activeProjectId.value) return;
      const projectId = activeProjectId.value, policyRevision = executionPolicyRevision;
      const response = await fetch(`/api/config-summary?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as ConfigSummary;
      if (projectId !== activeProjectId.value) return;
      const preservePolicy = executionPolicyDirty.value || policyRevision !== executionPolicyRevision;
      const previousPolicy = configSummary.value;
      configSummary.value = data;
      if (preservePolicy && previousPolicy) configSummary.value = { ...data, directoryRestriction: previousPolicy.directoryRestriction, executionProfile: previousPolicy.executionProfile, approvalMode: previousPolicy.approvalMode };
      if (preservePolicy && previousPolicy) {
        directoryRestriction.value = previousPolicy.directoryRestriction;
      } else {
        directoryRestriction.value = data.directoryRestriction;
      }
      if (!preservePolicy) {
        executionProfile.value = data.executionProfile;
        approvalMode.value = data.approvalMode;
      }
    }

    async function loadPromptFiles() {
      if (!activeProjectId.value) return;
      const response = await fetch(`/api/prompt-files?projectId=${encodeURIComponent(activeProjectId.value)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { files?: PromptFile[] };
      promptFiles.value = data.files ?? [];
    }

    async function callPluginApi<T>(pluginId: string, apiId: string, body: Record<string, unknown>): Promise<T> {
      if (!activeProjectId.value) throw new Error("Project not found");
      const response = await fetch("/api/plugin-api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: activeProjectId.value,
          pluginId,
          apiId,
          ...body
        })
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok || data.error) {
        throw new Error(data.error ?? `HTTP ${response.status}`);
      }
      return data as T;
    }

    async function loadTasksConfig(options: { silent?: boolean } = {}) {
      if (!activeProjectId.value) return;
      if (!isTasksPluginEnabled.value) {
        tasksConfig.value = null;
        planError.value = "";
        stopTasksPolling();
        if (!options.silent) isLoadingPlan.value = false;
        return;
      }
      if (!options.silent) {
        isLoadingPlan.value = true;
        planError.value = "";
      }
      try {
        const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, { action: "read-config" });
        tasksConfig.value = data;
        planForm.value = createPlanForm(data);
        if (
          (selectedPlanTaskId.value === "heartbeat" || selectedPlanTaskId.value === "dream") &&
          !data.tasks.some((task) => task.id === selectedPlanTaskId.value)
        ) {
          selectedPlanTaskId.value = "heartbeat";
        }
      } catch (error) {
        if (!options.silent) tasksConfig.value = null;
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        if (!options.silent) isLoadingPlan.value = false;
        scheduleTasksPolling();
      }
    }

    function scheduleTasksPolling() {
      if (tasksPollTimer.value !== null) return;
      if (!isTasksPluginEnabled.value) return;
      if (activeDialog.value !== "settings" || settingsCategory.value !== "tasks" || !hasActiveLoopRun.value) return;
      tasksPollTimer.value = window.setTimeout(() => {
        tasksPollTimer.value = null;
        if (activeDialog.value !== "settings" || settingsCategory.value !== "tasks") return;
        void loadTasksConfig({ silent: true });
      }, 3000);
    }

    function stopTasksPolling() {
      if (tasksPollTimer.value === null) return;
      window.clearTimeout(tasksPollTimer.value);
      tasksPollTimer.value = null;
    }

    function ensureTasksPluginEnabled() {
      if (isTasksPluginEnabled.value) return true;
      planError.value = tasksDisabledMessage.value;
      return false;
    }

    async function controlLoopRun(run: TaskRun, action: LoopControlAction) {
      if (!ensureTasksPluginEnabled()) return;
      if (!activeProjectId.value || !isActiveLoopRun(run)) return;
      loopRunMutationId.value = `${run.runId}:${action}`;
      planError.value = "";
      try {
        tasksConfig.value = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
          action: "run-control",
          runId: run.runId,
          actionValue: action
        });
        scheduleTasksPolling();
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        loopRunMutationId.value = "";
      }
    }

    async function saveTasksConfig() {
      if (!ensureTasksPluginEnabled()) return;
      if (!activeProjectId.value) return;
      isSavingPlan.value = true;
      planError.value = "";
      planSaveStatus.value = "";
      try {
        const normalized = normalizePlanForm(planForm.value);
        const payload: PlanSavePayload = { ...normalized, dream: { ...normalized.dream } };
        if (!isDreamPromptEditorOpen.value) delete payload.dream.prompt;
        const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
          action: "write-config",
          ...payload
        });
        tasksConfig.value = data;
        planForm.value = createPlanForm(data);
        await Promise.all([loadResources(), loadTools(), loadRuntimeState()]);
        planSaveStatus.value = "已保存并重载";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
        planSaveStatus.value = "保存失败";
      } finally {
        isSavingPlan.value = false;
      }
    }

    async function resetDreamPrompt() {
      if (!ensureTasksPluginEnabled()) return;
      if (!activeProjectId.value) return;
      isSavingPlan.value = true;
      planError.value = "";
      planSaveStatus.value = "";
      try {
        const data = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
          action: "write-config",
          dream: { resetPrompt: true }
        });
        tasksConfig.value = data;
        planForm.value = createPlanForm(data);
        isDreamPromptEditorOpen.value = false;
        await Promise.all([loadResources(), loadTools(), loadRuntimeState()]);
        planSaveStatus.value = "梦境提示词已恢复默认";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
        planSaveStatus.value = "恢复失败";
      } finally {
        isSavingPlan.value = false;
      }
    }

    function taskToDraft(task: TaskItem): TaskDraft {
      const mode: TaskDraftMode = task.kind === "reminder" ? "reminder" : task.kind === "agent" ? "agent" : "todo";
      return {
        source: "rules",
        originalText: task.title || task.id,
        title: task.title || task.id,
        mode,
        scheduleKind: task.scheduleKind,
        onceAt: task.onceAt,
        everyMs: task.intervalMs,
        firstDelayMs: task.firstDelayMs,
        schedulePreset: task.schedulePreset,
        cronExpr: task.scheduleCronExpr,
        cronTz: task.scheduleCronTz,
        delivery: task.delivery,
        channelTarget: task.channelTarget,
        executionMode: task.executionMode,
        loopMaxSteps: task.loopMaxSteps,
        loopMaxMinutes: task.loopMaxMinutes,
        prompt: task.prompt || task.title || task.id,
        confidence: "high",
        notes: []
      };
    }

    function normalizeTaskDraftForForm(draft: TaskDraft, fallbackTitle: string): TaskDraft {
      const title = draft.title.trim() || fallbackTitle.trim();
      const mode: TaskDraftMode = draft.mode === "reminder" ? "reminder" : "agent";
      const executionMode = normalizeTaskExecutionMode(draft.executionMode, mode);
      return {
        ...draft,
        title,
        mode,
        scheduleKind: normalizeTaskScheduleKind(draft.scheduleKind),
        onceAt: draft.onceAt || "",
        everyMs: draft.everyMs,
        firstDelayMs: draft.firstDelayMs,
        schedulePreset: draft.schedulePreset,
        cronExpr: draft.cronExpr,
        cronTz: draft.cronTz,
        delivery: normalizeTaskDeliveryForExecution(draft.delivery, mode, executionMode),
        channelTarget: normalizeTaskChannelTarget(draft.channelTarget, mode),
        executionMode,
        loopMaxSteps: normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20),
        loopMaxMinutes: normalizeLoopBudget(draft.loopMaxMinutes, 15, 1, 180),
        prompt: title,
        notes: draft.notes
      };
    }

    function prepareTaskDraftForSave(draft: TaskDraft): TaskDraft {
      const title = draft.title.trim();
      const mode = draft.mode;
      const executionMode = normalizeTaskExecutionMode(draft.executionMode, mode);
      return {
        ...draft,
        title,
        originalText: draft.originalText || title,
        scheduleKind: mode === "todo" ? "none" : normalizeTaskScheduleKind(draft.scheduleKind),
        onceAt: draft.scheduleKind === "once" ? draft.onceAt : "",
        everyMs: draft.scheduleKind === "interval" ? draft.everyMs : null,
        firstDelayMs: draft.scheduleKind === "interval" ? draft.firstDelayMs : null,
        schedulePreset: draft.scheduleKind === "preset" ? draft.schedulePreset : "",
        cronExpr: draft.scheduleKind === "cron" ? draft.cronExpr.trim() : "",
        cronTz: draft.scheduleKind === "cron" ? draft.cronTz.trim() : "",
        delivery: normalizeTaskDeliveryForExecution(draft.delivery, mode, executionMode),
        channelTarget: normalizeTaskChannelTarget(draft.channelTarget, mode),
        executionMode,
        loopMaxSteps: normalizeLoopBudget(draft.loopMaxSteps, 5, 1, 20),
        loopMaxMinutes: normalizeLoopBudget(draft.loopMaxMinutes, 15, 1, 180),
        prompt: mode === "agent" ? title : ""
      };
    }

    function normalizeTaskDelivery(value: unknown, mode: TaskDraftMode): TaskDelivery {
      if (mode === "todo") return "none";
      if (mode === "reminder") return "channel";
      if (value === "current-session" || value === "new-session") return value;
      return "headless";
    }

    function normalizeTaskExecutionMode(value: unknown, mode: TaskDraftMode): TaskDraft["executionMode"] {
      return mode === "agent" && value === "loop" ? "loop" : "single";
    }

    function normalizeTaskChannelTarget(value: unknown, mode: TaskDraftMode): TaskDraft["channelTarget"] {
      if (mode !== "reminder") return "";
      const options = taskChannelOptions.value;
      const stringValue = typeof value === "string" ? value : "";
      if (options.some((option) => option.id === stringValue)) return stringValue;
      return options[0]?.id ?? "";
    }

    function taskChannelTargetLabel(value: TaskDraft["channelTarget"], targetLabel = "") {
      const suffix = targetLabel ? `：${targetLabel}` : "";
      const channelLabel = taskChannelOptions.value.find((option) => option.id === value)?.label || value;
      return channelLabel ? `${channelLabel}提醒${suffix}` : "未指定提醒";
    }

    function normalizeTaskDeliveryForExecution(value: unknown, mode: TaskDraftMode, executionMode: TaskDraft["executionMode"]): TaskDelivery {
      const delivery = normalizeTaskDelivery(value, mode);
      return executionMode === "loop" && delivery === "current-session" ? "headless" : delivery;
    }

    function normalizeLoopBudget(value: unknown, fallback: number, min: number, max: number) {
      const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
      if (!Number.isFinite(number)) return fallback;
      return Math.min(max, Math.max(min, Math.floor(number)));
    }

    async function createUserTask() {
      const text = newTaskText.value.trim();
      if (!ensureTasksPluginEnabled()) return;
      if (!activeProjectId.value || !text) return;
      taskMutationId.value = "create";
      planError.value = "";
      try {
        tasksConfig.value = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
          action: "create-todo",
          text
        });
        newTaskText.value = "";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        taskMutationId.value = "";
      }
    }

    async function createTaskDraftFromTask(task: TaskItem) {
      if (!ensureTasksPluginEnabled()) return;
      if (!activeProjectId.value || task.builtIn) return;
      if (isExecutableTask(task)) {
        taskDraftTargetId.value = task.id;
        taskDraft.value = taskToDraft(task);
        normalizeTaskDraftSchedule();
        return;
      }
      taskMutationId.value = task.id;
      taskDraftTargetId.value = task.id;
      planError.value = "";
      try {
        const data = await callPluginApi<{ draft: TaskDraft }>(tasksPluginId, tasksApiId, {
          action: "create-draft",
          text: task.title || task.id
        });
        taskDraft.value = normalizeTaskDraftForForm(data.draft, task.title || task.id);
        normalizeTaskDraftSchedule();
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
        taskDraftTargetId.value = "";
      } finally {
        taskMutationId.value = "";
      }
    }

    async function confirmTaskDraft() {
      if (!ensureTasksPluginEnabled()) return;
      if (!activeProjectId.value || !taskDraft.value) return;
      if (taskDraft.value.mode === "reminder" && taskChannelOptions.value.length === 0) {
        planError.value = "没有可用提醒通道。请先启用通道插件并完成通道配置。";
        return;
      }
      taskMutationId.value = "confirm";
      planError.value = "";
      try {
        const hasTarget = Boolean(taskDraftTargetId.value);
        const draft = prepareTaskDraftForSave(taskDraft.value);
        tasksConfig.value = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
          action: hasTarget ? "update-task" : "create-task",
          taskId: taskDraftTargetId.value,
          draft
        });
        newTaskText.value = "";
        taskDraft.value = null;
        taskDraftTargetId.value = "";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        taskMutationId.value = "";
      }
    }

    function cancelTaskDraft() {
      taskDraft.value = null;
      taskDraftTargetId.value = "";
    }

    async function setUserTaskCompleted(task: TaskItem, completed: boolean) {
      if (!ensureTasksPluginEnabled()) return;
      await patchUserTask(task, { completed });
    }

    function setUserTaskCompletedFromEvent(task: TaskItem, event: Event) {
      const input = event.target as HTMLInputElement | null;
      void setUserTaskCompleted(task, Boolean(input?.checked));
    }

    function startTaskTitleEdit(task: TaskItem) {
      if (!ensureTasksPluginEnabled()) return;
      if (task.builtIn) return;
      editingTaskId.value = task.id;
      taskTitleDraft.value = task.title || task.id;
    }

    function cancelTaskTitleEdit() {
      editingTaskId.value = "";
      taskTitleDraft.value = "";
    }

    async function saveTaskTitleEdit(task: TaskItem) {
      const title = taskTitleDraft.value.trim();
      if (!ensureTasksPluginEnabled()) return;
      if (!title) return;
      await patchUserTask(task, { title });
      cancelTaskTitleEdit();
    }

    function startDeleteUserTask(task: TaskItem) {
      if (!ensureTasksPluginEnabled()) return;
      if (task.builtIn) return;
      deletingTaskId.value = task.id;
    }

    function cancelDeleteUserTask() {
      deletingTaskId.value = "";
    }

    async function confirmDeleteUserTask(task: TaskItem) {
      if (!ensureTasksPluginEnabled()) return;
      if (!activeProjectId.value || task.builtIn) return;
      taskMutationId.value = task.id;
      planError.value = "";
      try {
        tasksConfig.value = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
          action: "delete-task",
          taskId: task.id
        });
        if (deletingTaskId.value === task.id) deletingTaskId.value = "";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        taskMutationId.value = "";
      }
    }

    async function patchUserTask(task: TaskItem, patch: Record<string, unknown>) {
      if (!ensureTasksPluginEnabled()) return;
      if (!activeProjectId.value || task.builtIn) return;
      taskMutationId.value = task.id;
      planError.value = "";
      try {
        tasksConfig.value = await callPluginApi<TasksConfig>(tasksPluginId, tasksApiId, {
          action: "update-task",
          taskId: task.id,
          ...patch
        });
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        taskMutationId.value = "";
      }
    }

    async function loadModelsConfig() {
      const projectId = activeProjectId.value;
      const requestId = ++modelsConfigLoadSeq;
      const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
      const response = await fetch(`/api/models-config${query}`);
      if (!response.ok) return;
      const data = (await response.json()) as ModelsConfigResponse;
      if (requestId !== modelsConfigLoadSeq || projectId !== activeProjectId.value) return;
      const preserveCapabilityDrafts = activeDialog.value === 'modelManager' && capabilityDraftBaseline.value && isCapabilityModelConfigDirty.value;
      modelsConfig.value = data;
      if (!preserveCapabilityDrafts) syncCapabilityModelDrafts(data);
      const provider = data.providers.find((item) => item.name === selectedProviderName.value) ?? data.providers[0];
      if (provider) {
        if (activeDialog.value === "modelManager" && providerDraftBaseline.value && isChatModelConfigDirty.value) return;
        const selectedId = provider.name === selectedProviderName.value ? selectedModelDraft.value?.id : undefined;
        selectProviderConfig(provider);
        if (selectedId) {
          const index = modelDrafts.value.findIndex(model => model.id === selectedId);
          if (index >= 0) selectedModelIndex.value = index;
        }
        return;
      }
      resetProviderDraft();
    }

    async function pollModelAuthOperation(operationId: string): Promise<void> {
      try {
        const response = await fetch(`/api/models-auth/login/${encodeURIComponent(operationId)}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const operation = (await response.json()) as ModelAuthOperation;
        if (modelAuthOperation.value?.operationId !== operationId) return;
        const previousEvents = modelAuthHandledEvents.value;
        modelAuthOperation.value = operation;
        for (const event of operation.events.slice(previousEvents)) {
          if (event.type === "auth_url") {
            if (modelAuthPopup && !modelAuthPopup.closed) modelAuthPopup.location.href = event.url;
            else window.open(event.url, "pinory-pi-oauth");
          }
        }
        modelAuthHandledEvents.value = operation.events.length;
        if (operation.status === "succeeded") {
          modelAuthBusy.value = false;
          modelAuthError.value = "";
          modelAuthConfiguredProvider.value = operation.providerId;
          notice.value = "Pi OAuth 登录成功，模型凭据已写入 Pi。";
          return;
        }
        if (operation.status === "failed") {
          modelAuthBusy.value = false;
          modelAuthError.value = operation.error ?? "Pi OAuth 登录失败";
          if (modelAuthPopup && !modelAuthPopup.closed) modelAuthPopup.close();
          modelAuthPopup = null;
          return;
        }
        window.setTimeout(() => void pollModelAuthOperation(operationId), 700);
      } catch (error) {
        if (modelAuthOperation.value?.operationId !== operationId) return;
        modelAuthBusy.value = false;
        modelAuthError.value = error instanceof Error ? error.message : String(error);
        if (modelAuthPopup && !modelAuthPopup.closed) modelAuthPopup.close();
        modelAuthPopup = null;
      }
    }

    async function startModelOAuthLogin() {
      const providerId = modelAuthProviderId.value;
      if (!providerId || !selectedProviderAuth.value?.oauthSupported || modelAuthBusy.value) return;
      modelAuthBusy.value = true;
      modelAuthError.value = "";
      modelAuthPromptValue.value = "";
      modelAuthHandledEvents.value = 0;
      modelAuthPopup = window.open("about:blank", "pinory-pi-oauth", "popup,width=640,height=760");
      try {
        const response = await fetch("/api/models-auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerId })
        });
        const operation = (await response.json().catch(() => ({}))) as ModelAuthOperation & { error?: string };
        if (!response.ok || !operation.operationId) throw new Error(operation.error ?? `HTTP ${response.status}`);
        modelAuthOperation.value = operation;
        void pollModelAuthOperation(operation.operationId);
      } catch (error) {
        modelAuthBusy.value = false;
        modelAuthError.value = error instanceof Error ? error.message : String(error);
        if (modelAuthPopup && !modelAuthPopup.closed) modelAuthPopup.close();
        modelAuthPopup = null;
      }
    }

    async function submitModelAuthPrompt() {
      const operation = modelAuthOperation.value;
      if (!operation || operation.status !== "waiting_for_prompt" || !modelAuthPromptValue.value.trim()) return;
      try {
        const response = await fetch(`/api/models-auth/login/${encodeURIComponent(operation.operationId)}/prompt`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value: modelAuthPromptValue.value })
        });
        const data = (await response.json().catch(() => ({}))) as ModelAuthOperation & { error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        modelAuthPromptValue.value = "";
        modelAuthOperation.value = data;
        void pollModelAuthOperation(operation.operationId);
      } catch (error) {
        modelAuthError.value = error instanceof Error ? error.message : String(error);
      }
    }

    async function logoutModelOAuth() {
      const providerId = modelAuthProviderId.value;
      if (!providerId || modelAuthBusy.value) return;
      modelAuthBusy.value = true;
      modelAuthError.value = "";
      try {
        const response = await fetch("/api/models-auth/logout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerId })
        });
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (modelAuthConfiguredProvider.value === providerId) modelAuthConfiguredProvider.value = "";
        notice.value = "已退出 Pi OAuth。";
      } catch (error) {
        modelAuthError.value = error instanceof Error ? error.message : String(error);
      } finally {
        modelAuthBusy.value = false;
      }
    }

    function resetProviderDraft() {
      modelTestRequestSeq += 1;
      testingModelKey.value = "";
      selectedProviderName.value = "";
      providerNameOriginal.value = "";
      providerNameDraft.value = nextProviderId("custom", (modelsConfig.value?.providers ?? []).map(item => item.name));
      providerDisplayNameDraft.value = "";
      providerBaseUrl.value = "";
      providerApiKey.value = "";
      providerApiType.value = "openai-completions";
      providerProfileDraft.value = "custom";
      providerAuthHeader.value = false;
      providerDeveloperRoleMode.value = "inherit";
      modelDrafts.value = [createModelDraft()];
      selectedModelIndex.value = null;
      resetFetchedProviderModels();
      modelTestResult.value = null;
      modelSaveStatus.value = "";
      modelAuthOperation.value = null;
      modelAuthError.value = "";
      providerDraftBaseline.value = providerDraftFingerprint();
    }

    function selectProviderConfig(provider: ModelConfigProvider) {
      modelTestRequestSeq += 1;
      testingModelKey.value = "";
      selectedProviderName.value = provider.name;
      providerNameOriginal.value = provider.name;
      providerNameDraft.value = provider.name;
      providerDisplayNameDraft.value = provider.displayName;
      providerBaseUrl.value = provider.baseUrl;
      providerApiKey.value = provider.apiKey;
      providerApiType.value = provider.api || "openai-completions";
      providerProfileDraft.value = providerProfile(provider).id;
      providerAuthHeader.value = provider.authHeader;
      providerDeveloperRoleMode.value = provider.developerRoleMode ?? (provider.supportsDeveloperRole ? "inherit" : "unsupported");
      modelDrafts.value = provider.models.length > 0
        ? provider.models.map((model) => createModelDraft(model))
        : [createModelDraft()];
      selectedModelIndex.value = null;
      resetFetchedProviderModels();
      modelTestResult.value = null;
      modelSaveStatus.value = "";
      modelAuthOperation.value = null;
      modelAuthError.value = "";
      providerDraftBaseline.value = providerDraftFingerprint();
    }

    async function loadRuntimeState(options: {
      updateSystemPrompt?: boolean;
      preserveTransientState?: boolean;
      sessionId?: string;
      viewRevision?: number;
    } = {}): Promise<AgentState | null> {
      const requestSessionId = options.sessionId ?? activeSessionId.value;
      const requestViewRevision = options.viewRevision ?? runtimeViewRevision;
      if (!requestSessionId || isBlankSession.value) {
        if (runtimeViewRevision === requestViewRevision && !options.preserveTransientState) {
          agentState.value = null;
          sessionStats.value = null;
          if (options.updateSystemPrompt) systemPrompt.value = null;
          endStreamingDisplay();
          isCompacting.value = false;
        }
        return null;
      }
      const requestModelSelectionRevision = composerModelSelectionRevision;
      const stateResponse = await fetch(apiUrl(`/api/agent/${encodeURIComponent(requestSessionId)}`));
      if (!stateResponse.ok) return null;
      const agent = (await stateResponse.json()) as { running?: boolean; state?: AgentState; error?: string };
      if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      if (!agent.running || !agent.state) {
        if (!options.preserveTransientState) {
          agentState.value = null;
          sessionStats.value = null;
          if (options.updateSystemPrompt) systemPrompt.value = null;
          endStreamingDisplay();
          isCompacting.value = false;
        }
        return null;
      }
      const data = agent.state;
      agentState.value = data;
      sessionStats.value = data.sessionStats ?? null;
      if (options.updateSystemPrompt) {
        systemPrompt.value = typeof data.systemPrompt === "string" ? data.systemPrompt : null;
      }
      const preserveSendModel = isStreaming.value || data.isStreaming;
      isStreaming.value = data.isStreaming;
      isCompacting.value = data.isCompacting;
      if (isThinkingLevelId(data.thinkingLevel)) {
        activeThinkingLevel.value = data.thinkingLevel;
      }
      if (data.model?.id) {
        const model = models.value.find((item) => item.provider === data.model?.provider && item.modelId === data.model?.id);
        if (model && composerModelSelectionRevision === requestModelSelectionRevision) {
          const selection = reconcileRuntimeModelSelection({
            activeModelId: activeModelId.value,
            sendModelId: sendModelId.value
          }, model.id, preserveSendModel);
          activeModelId.value = selection.activeModelId;
          sendModelId.value = selection.sendModelId;
        }
      }
      clampActiveThinkingLevel();
      clampSendThinkingLevel();
      return data;
    }

    function resetRuntimeView(): void {
      runtimeViewRevision += 1;
      stopGenerationRevision += 1;
      contextLoadRevision += 1;
      cancelBackgroundMessageLoad();
      eventSource.value?.close();
      eventSource.value = null;
      if (refreshTimer.value !== null) {
        window.clearTimeout(refreshTimer.value);
        refreshTimer.value = null;
      }
      agentState.value = null;
      sessionStats.value = null;
      sessionTree.value = [];
      activeLeafId.value = null;
      pendingEditTargetId.value = null;
      systemPrompt.value = null;
      agentPhase.value = null;
      endStreamingDisplay();
      settleGenerationStop();
      isStreaming.value = false;
      isCompacting.value = false;
      isLoadingEarlierMessages.value = false;
      isPreservingMessageScroll.value = false;
      expandedCompletedProcessTurns.value = {};
      completedTurnDurations.value = {};
      resetTurnPlanDisplay();
    }

    function isCurrentConversationView(sessionId: string, viewRevision: number): boolean {
      return runtimeViewRevision === viewRevision && activeSessionId.value === sessionId;
    }

    function isCurrentRuntimeView(sessionId: string, viewRevision: number): boolean {
      return runtimeViewRevision === viewRevision
        && activeSessionId.value === sessionId
        && !isBlankSession.value;
    }

    function isCurrentProjectView(projectId: string, viewRevision: number): boolean {
      return runtimeViewRevision === viewRevision && activeProjectId.value === projectId;
    }

    async function loadSessionTree(sessionId = activeSessionId.value, viewRevision = runtimeViewRevision) {
      if (isBlankSession.value) {
        sessionTree.value = [];
        activeLeafId.value = null;
        systemPrompt.value = null;
        return;
      }

      const sid = sessionId;
      if (!sid) {
        sessionTree.value = [];
        activeLeafId.value = null;
        systemPrompt.value = null;
        return;
      }

      try {
        const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(sid)}`));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as { tree?: SessionTreeNode[]; leafId?: string | null };
        if (!isCurrentRuntimeView(sid, viewRevision)) return;
        sessionTree.value = data.tree ?? [];
        activeLeafId.value = typeof data.leafId === "string" ? data.leafId : null;
      } catch {
        if (!isCurrentRuntimeView(sid, viewRevision)) return;
        sessionTree.value = [];
        activeLeafId.value = null;
      }
    }

    function connectEvents(sessionId = activeSessionId.value) {
      if (!sessionId || sessionId !== activeSessionId.value || isBlankSession.value) return;
      const viewRevision = runtimeViewRevision;
      eventSource.value?.close();
      const source = new EventSource(eventStreamUrl(sessionId, lastEventSeqBySession.get(sessionId) ?? 0));
      eventSource.value = source;
      source.onopen = () => {
        if (eventSource.value !== source) return;
        if (activeSessionId.value !== sessionId) return;
        if (isStreaming.value || isLoadingMessages.value) return;
        void refreshActiveRuntime({ mergeMessages: true, sessionId, viewRevision });
      };
      source.onmessage = (event) => {
        if (eventSource.value !== source || activeSessionId.value !== sessionId) return;
        handlePiAgentEvent(event, sessionId, viewRevision);
      };
      source.addEventListener("error", () => {
        if (eventSource.value !== source || activeSessionId.value !== sessionId) return;
        if (isStreaming.value) {
          source.close();
          eventSource.value = null;
          window.setTimeout(() => {
            if (runtimeViewRevision === viewRevision && isStreaming.value && activeSessionId.value === sessionId) connectEvents(sessionId);
          }, 1000);
        } else {
          notice.value = "PiAgent 事件通道已断开。";
        }
      });
    }

    function handlePiAgentEvent(event: Event, sessionId = activeSessionId.value, viewRevision = runtimeViewRevision) {
      if (!sessionId || !isCurrentConversationView(sessionId, viewRevision)) return;
      const messageEvent = event as MessageEvent<string>;
      let data: RuntimeEventPayload = {};
      try {
        data = JSON.parse(messageEvent.data) as RuntimeEventPayload;
      } catch {
        return;
      }
      if (typeof data.sessionId === "string" && data.sessionId !== sessionId) return;
      if (!shouldProcessSessionEvent(sessionId, data)) return;

      switch (data.type) {
        case "session_file_changed":
          if (data.sessionId !== activeSessionId.value) break;
          if (isStreaming.value) {
            break;
          } else {
            void refreshActiveRuntime({ mergeMessages: true });
          }
          break;
        case "agent_start":
          lifecycleKeyBySession.set(sessionId, `${sessionId}:${typeof data.eventSeq === "number" ? data.eventSeq : Date.now()}`);
          settleGenerationStop();
          resetTurnPlanDisplay();
          startStreamingDisplay();
          agentPhase.value = { kind: "waiting_model" };
          break;
        case "agent_end": {
          appendLatestAgentEndMessage(data.messages);
          if (settledLifecycleSessions.has(sessionId)) break;
          const lifecycleKey = lifecycleKeyBySession.get(sessionId) ?? `${sessionId}:terminal`;
          if (finalizedLifecycleKeyBySession.get(sessionId) === lifecycleKey) break;
          finalizedLifecycleKeyBySession.set(sessionId, lifecycleKey);
          const minimumMessageCount = Math.max(messageWindowTotal.value, messages.value.length);
          const fallbackMessages = [...messages.value];
          agentPhase.value = null;
          finishTurnPlanDisplay();
          endStreamingDisplay();
          settleGenerationStop();
          void refreshRuntimeAfterAgentEnd(minimumMessageCount, fallbackMessages, sessionId, runtimeViewRevision);
          void refreshGitReview();
          break;
        }
        case "agent_settled": {
          if (!settledLifecycleSessions.has(sessionId)) break;
          const lifecycleKey = lifecycleKeyBySession.get(sessionId) ?? `${sessionId}:terminal`;
          if (finalizedLifecycleKeyBySession.get(sessionId) === lifecycleKey) break;
          finalizedLifecycleKeyBySession.set(sessionId, lifecycleKey);
          const minimumMessageCount = Math.max(messageWindowTotal.value, messages.value.length);
          const fallbackMessages = [...messages.value];
          agentPhase.value = null;
          finishTurnPlanDisplay();
          endStreamingDisplay();
          settleGenerationStop();
          void refreshRuntimeAfterAgentEnd(minimumMessageCount, fallbackMessages, sessionId, runtimeViewRevision);
          void refreshGitReview();
          break;
        }
        case "message_start":
          if (isMediaTaskCustomMessage(data.message)) break;
          if (isRecord(data.message) && data.message.role === "system") break;
          if (isRecord(data.message) && data.message.role !== "user") {
            agentPhase.value = { kind: "waiting_model" };
          }
          break;
        case "message_update": {
          const assistantEvent = data.assistantMessageEvent;
          const partial = isRecord(assistantEvent) && isRecord(assistantEvent.partial)
            ? assistantEvent.partial
            : null;
          const msg = partial ?? data.message;
          if (!isRecord(msg) || msg.role === "user" || msg.role === "system") break;
          if (readAssistantMessageDelta(assistantEvent) !== null && !hasActiveStructuredStreamingMessage()) {
            const hasVisibleText = updateStreamingMessage(normalizeStreamingTextDeltaMessage(msg), assistantEvent);
            if (hasVisibleText) {
              agentPhase.value = null;
            }
            break;
          }
          const normalized = normalizeEventMessage(msg, "streaming-message", { cacheDisplayBlocks: false });
          if (normalized && normalized.role !== "user") {
            const hasVisibleText = updateStreamingMessage(normalized, assistantEvent);
            if (hasVisibleText) {
              agentPhase.value = null;
            }
          }
          break;
        }
        case "message_end": {
          if (isRecord(data.message) && data.message.role === "system") break;
          const mediaTaskMessage = isMediaTaskCustomMessage(data.message);
          const completed = normalizeEventMessage(data.message, `stream-${Date.now()}`);
          clearStreamingMessage();
          if (completed && (completed.role !== "user" || data.sessionSource === "channel" || hasMatchingPendingMessage(completed))) {
            appendRuntimeMessage(completed);
          }
          if (!mediaTaskMessage) agentPhase.value = { kind: "waiting_model" };
          break;
        }
        case "tool_execution_start": {
          if (data.toolName === turnPlanToolName) break;
          const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : `tool-${Date.now()}`;
          const toolName = typeof data.toolName === "string" ? data.toolName : "工具";
          const currentTools = agentPhase.value?.kind === "running_tools" ? [...agentPhase.value.tools] : [];
          if (!currentTools.some((tool) => tool.id === toolCallId)) {
            currentTools.push({ id: toolCallId, name: toolName, startedAt: Date.now(), status: "running" });
          }
          agentPhase.value = { kind: "running_tools", tools: currentTools };
          break;
        }
        case "tool_execution_update": {
          if (data.toolName === turnPlanToolName) break;
          const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
          if (agentPhase.value?.kind !== "running_tools" || !toolCallId) break;
          const partialResult = isRecord(data.partialResult) ? data.partialResult : null;
          const details = partialResult && isRecord(partialResult.details) && partialResult.details.mcp === true
            ? partialResult.details
            : null;
          if (!details) break;
          agentPhase.value = {
            kind: "running_tools",
            tools: agentPhase.value.tools.map((tool) => tool.id === toolCallId ? {
              ...tool,
              name: typeof details.tool === "string" ? details.tool : tool.name,
              status: details.status === "cancelling" ? "cancelling" : "running",
              message: typeof details.message === "string" ? details.message : tool.message,
              progress: typeof details.progress === "number" ? details.progress : tool.progress,
              total: typeof details.total === "number" ? details.total : tool.total
            } : tool)
          };
          break;
        }
        case "tool_execution_end": {
          if (data.toolName === turnPlanToolName) {
            applyTurnPlanResult(data.result);
            break;
          }
          const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
          if (agentPhase.value?.kind !== "running_tools") break;
          const currentTools = agentPhase.value.tools.filter((tool) => tool.id !== toolCallId);
          agentPhase.value = currentTools.length > 0 ? { kind: "running_tools", tools: currentTools } : { kind: "waiting_model" };
          break;
        }
        case "auto_retry_start":
          break;
        case "auto_retry_end":
          break;
        case "compaction_start":
        case "auto_compaction_start":
          isCompacting.value = true;
          clearCompactError();
          setCompactStatus("正在总结...", "working");
          notice.value = "正在总结会话...";
          break;
        case "summarization_retry_scheduled": {
          if (!isCompacting.value) break;
          const attempt = typeof data.attempt === "number" ? data.attempt : undefined;
          const maxAttempts = typeof data.maxAttempts === "number" ? data.maxAttempts : undefined;
          const progress = attempt !== undefined && maxAttempts !== undefined ? `（${attempt}/${maxAttempts}）` : "";
          setCompactStatus(`总结请求暂时失败，等待重试${progress}`, "working");
          notice.value = `总结请求暂时失败，正在等待重试${progress}。`;
          break;
        }
        case "summarization_retry_attempt_start":
          if (data.source !== "compaction" || !isCompacting.value) break;
          setCompactStatus("正在重试总结...", "working");
          notice.value = "正在重试总结会话...";
          break;
        case "summarization_retry_finished":
          break;
        case "compaction_end":
        case "auto_compaction_end":
          isCompacting.value = false;
          if (typeof data.errorMessage === "string" && data.errorMessage.trim()) {
            showCompactError(data.errorMessage);
            setCompactStatus("总结失败", "error");
            notice.value = `总结失败：${data.errorMessage}`;
          } else if (data.aborted) {
            setCompactStatus("已停止总结", "success", true);
            notice.value = "已停止总结。";
          } else {
            clearCompactError();
            setCompactStatus("已总结", "success", true);
            notice.value = "已总结会话。";
            void refreshActiveRuntime({
              mergeMessages: true,
              forceReloadMessages: pendingMessages.value.length > 0
            });
          }
          break;
      }
    }

    function isMediaTaskCustomMessage(value: unknown): boolean {
      return isRecord(value)
        && value.role === "custom"
        && value.customType === mediaTaskCustomType
        && value.display !== false;
    }

    function shouldProcessSessionEvent(sessionId: string, data: RuntimeEventPayload): boolean {
      if (!sessionId) return true;
      if (data.type === "connected") {
        if (!lastEventSeqBySession.has(sessionId)) lastEventSeqBySession.set(sessionId, 0);
        if (data.agentLifecycleVersion === 2) {
          settledLifecycleSessions.add(sessionId);
        } else {
          settledLifecycleSessions.delete(sessionId);
        }
        return false;
      }
      const seq = typeof data.eventSeq === "number" ? data.eventSeq : undefined;
      if (seq === undefined) return true;
      const lastSeq = lastEventSeqBySession.get(sessionId) ?? 0;
      if (seq <= lastSeq) return false;
      lastEventSeqBySession.set(sessionId, seq);
      return true;
    }

    function appendLatestAgentEndMessage(value: unknown): boolean {
      if (!Array.isArray(value)) return false;
      for (let index = value.length - 1; index >= 0; index -= 1) {
        const message = normalizeEventMessage(value[index], `agent-end-${Date.now()}-${index}`);
        if (!message || message.role === "user") continue;
        if (hasMatchingRealMessageFrom(messages.value, message)) return false;
        appendRuntimeMessage(message);
        return true;
      }
      return false;
    }

    async function refreshRuntimeAfterAgentEnd(
      minimumMessageCount: number,
      fallbackMessages: ChatMessage[],
      sessionId: string,
      viewRevision: number
    ) {
      const expectedPersistedUserClientIds = unpersistedUserClientMessageIds(fallbackMessages);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const page = await refreshActiveRuntime({
          mergeMessages: true,
          forceReloadMessages: true,
          deferMessageApply: true,
          sessionId,
          viewRevision
        });
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        if (isSettledMessagePageReady(page, minimumMessageCount, expectedPersistedUserClientIds)) {
          applyMessagePage(page, "replace", true);
          clearResolvedPendingMessages();
          return;
        }
        await wait(180 + attempt * 120);
      }
    }

    function scheduleRuntimeRefresh() {
      if (isStreaming.value) return;
      if (refreshTimer.value !== null) return;
      refreshTimer.value = window.setTimeout(() => {
        refreshTimer.value = null;
        void refreshActiveRuntime({ mergeMessages: true });
      }, 350);
    }

    async function refreshActiveRuntime(options: {
      mergeMessages?: boolean;
      forceReloadMessages?: boolean;
      deferMessageApply?: boolean;
      sessionId?: string;
      viewRevision?: number;
    } = {}) {
      const requestSessionId = options.sessionId ?? activeSessionId.value;
      const requestViewRevision = options.viewRevision ?? runtimeViewRevision;
      if (!requestSessionId || !isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      const preserveTransientState =
        options.mergeMessages === true &&
        (messages.value.length > 0 || pendingMessages.value.length > 0 || isStreaming.value || streamState.value.streamingMessage !== null);
      const state = await loadRuntimeState({
        updateSystemPrompt: true,
        preserveTransientState,
        sessionId: requestSessionId,
        viewRevision: requestViewRevision
      });
      if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      const runtimeMessageCount = typeof state?.messageCount === "number"
        ? Math.max(0, state.messageCount - (state.internalMessageCount ?? 0))
        : null;
      const shouldReloadMessages =
        options.forceReloadMessages === true ||
        !options.mergeMessages ||
        (messages.value.length === 0 &&
          pendingMessages.value.length === 0 &&
          !isStreaming.value &&
          !streamState.value.streamingMessage);
      if (isBlankSession.value) {
        messages.value = [];
        resetMessageWindow();
      } else if (shouldReloadMessages) {
        const targetSession = sessions.value.find((session) => session.id === requestSessionId);
        const page = await loadMessages(targetSession, {
          preserveDisplayIds: options.mergeMessages === true,
          deferApply: options.deferMessageApply === true,
          viewRevision: requestViewRevision,
          guard: () => isCurrentRuntimeView(requestSessionId, requestViewRevision)
        });
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
        if (options.deferMessageApply === true) {
          await loadSessionTree(requestSessionId, requestViewRevision);
          return page;
        }
      } else if (
        !isStreaming.value &&
        runtimeMessageCount !== null &&
        runtimeMessageCount > messages.value.length
      ) {
        endStreamingDisplay();
        agentPhase.value = null;
        await loadMessages(sessions.value.find((session) => session.id === requestSessionId), {
          viewRevision: requestViewRevision,
          guard: () => isCurrentRuntimeView(requestSessionId, requestViewRevision)
        });
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      }
      await loadSessionTree(requestSessionId, requestViewRevision);
      if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      if (activeProjectId.value) {
        const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(activeProjectId.value)}`);
        if (response.ok && isCurrentRuntimeView(requestSessionId, requestViewRevision)) {
          const data = (await response.json()) as { sessions: Session[] };
          if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
          sessions.value = mergeSessionLists(sessions.value, data.sessions, activeProjectId.value);
        }
      }
      return null;
    }

    async function syncSessionListToRuntime() {
      const requestSessionId = activeSessionId.value;
      const requestViewRevision = runtimeViewRevision;
      if (!requestSessionId || isBlankSession.value) return;
      const state = await loadRuntimeState({ sessionId: requestSessionId, viewRevision: requestViewRevision });
      if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return;
      if (state?.sessionId) {
        activeSessionId.value = state.sessionId;
      }
      await loadProjectDetails(activeProjectId.value);
      if (runtimeViewRevision !== requestViewRevision || isBlankSession.value) return;
      if (state?.sessionId) {
        activeSessionId.value = state.sessionId;
        await loadMessages(sessions.value.find((session) => session.id === state.sessionId), {
          viewRevision: requestViewRevision
        });
      }
      await loadSessionTree(activeSessionId.value, requestViewRevision);
    }

    async function selectRuntimeSession(sessionId: string, sessionFile?: string) {
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      systemPrompt.value = null;
      isBlankSession.value = false;
      blankSessionId.value = "";
      activeSessionId.value = sessionId;
      pendingEditTargetId.value = null;
      messages.value = [];
      resetMessageWindow();
      pendingMessages.value = [];
      const viewRevision = runtimeViewRevision;
      await loadRuntimeState({ sessionId, viewRevision });
      if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
      const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(activeProjectId.value)}`);
      if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
      if (response.ok) {
        const data = (await response.json()) as { sessions: Session[] };
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        sessions.value = mergeSessionLists(sessions.value, data.sessions, activeProjectId.value);
      }

      const targetSession =
        sessions.value.find((session) => session.id === sessionId) ??
        (sessionFile ? sessions.value.find((session) => session.path?.toLowerCase() === sessionFile.toLowerCase()) : undefined);
      activeSessionId.value = targetSession?.id ?? sessionId;
      const resolvedSessionId = activeSessionId.value;
      await loadMessages(targetSession, { viewRevision });
      if (!isCurrentRuntimeView(resolvedSessionId, viewRevision)) return;
      await loadSessionTree(resolvedSessionId, viewRevision);
      if (!isCurrentRuntimeView(resolvedSessionId, viewRevision)) return;
      connectEvents(activeSessionId.value);
    }

    async function selectProject(projectId: string) {
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      activeProjectId.value = projectId;
      selectedCapabilities.value = [];
      capabilities.value = [];
      capabilityCatalogProjectId.value = "";
      capabilityCatalogRevision += 1;
      capabilitySearch.value = "";
      fileTreeRefreshKey.value += 1;
      storeActiveProjectId(projectId);
      gitReviewSummary.value = null;
      gitReviewError.value = "";
      void refreshGitReview(projectId);
      isBlankSession.value = false;
      blankSessionId.value = "";
      activeSessionId.value = "";
      pendingMessages.value = [];
      projectFiles.value = [];
      sessions.value = [];
      messages.value = [];
      resetMessageWindow();
      expandedProjectFilePaths.value = {};
      isProjectMenuOpen.value = false;
      isCustomProjectOpen.value = false;
      editingProjectId.value = null;
      notice.value = "正在切换项目...";
      const viewRevision = runtimeViewRevision;
      try {
        const response = await fetch("/api/active-project", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        if (!isCurrentProjectView(projectId, viewRevision)) return;
        const filesPromise = loadProjectFiles(projectId);
        const targetSession = await loadProjectSessions(projectId, false);
        if (!isCurrentProjectView(projectId, viewRevision)) return;
        if (!targetSession) {
          enterBlankSession();
        }
        await Promise.all([
          refreshHealth(),
          loadModelsConfig(),
          loadResources(),
          loadSkills(),
          loadTools(),
          loadConfigSummary(),
          loadPromptFiles(),
          loadRuntimeState(),
          loadSessionTree(),
          filesPromise,
          targetSession && !isBlankSession.value ? loadMessages(targetSession) : Promise.resolve()
        ]);
        if (activeProjectId.value !== projectId) return;
        await loadTasksConfig();
        if (activeProjectId.value !== projectId) return;
        notice.value = "已切换项目。";
      } catch (error) {
        notice.value = `切换项目失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function toggleProjectMenu() {
      isProjectMenuOpen.value = !isProjectMenuOpen.value;
      if (!isProjectMenuOpen.value) {
        closeProjectMenu();
      }
    }

    function closeProjectMenu() {
      isProjectMenuOpen.value = false;
      isCustomProjectOpen.value = false;
      deletingProjectId.value = null;
      editingProjectId.value = null;
      customProjectMode.value = null;
      customProjectError.value = "";
    }

    async function openDefaultProject() {
      isCustomProjectOpen.value = true;
      customProjectMode.value = "default";
      editingProjectId.value = null;
      deletingProjectId.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      customProjectError.value = "";
      isCreatingDefaultProject.value = true;
      notice.value = "正在生成默认工作目录...";
      try {
        const response = await fetch("/api/default-cwd", { method: "POST" });
        const data = (await response.json()) as { cwd?: string; error?: string };
        if (!response.ok || !data.cwd) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        customProjectPath.value = data.cwd;
        notice.value = "已生成默认工作目录，填写助手名称后添加。";
      } catch (error) {
        customProjectError.value = `生成默认目录失败：${error instanceof Error ? error.message : String(error)}`;
        notice.value = customProjectError.value;
      } finally {
        isCreatingDefaultProject.value = false;
        void nextTick(() => {
          customProjectInput.value?.focus();
          customProjectInput.value?.select();
        });
      }
    }

    async function refreshProjectFiles() {
      if (!activeProjectId.value) return;
      if (isRefreshingFiles.value) return;
      await loadProjectFiles(activeProjectId.value, true);
      fileTreeRefreshKey.value += 1;
    }

    function openFileWorkspace(entry?: ProjectFile) {
      const app = apps.value.find(item => item.renderer === "files");
      if (!app) { appError.value = "文件尚未加载"; return; }
      if (!app.available || !app.enabled) { appError.value = "文件应用已停用，请在应用管理中启用"; return; }
      const revision = appProjectRevision;
      void openApp(app).then(() => {
        if (revision !== appProjectRevision) return;
        const tab = appTabs.value.find(item => item.definition.key === app.key);
        if (tab && entry) tab.navigation = { path: entry.path, type: entry.type === "folder" ? "folder" : "file", revision: (tab.navigation?.revision ?? 0) + 1 };
      });
    }

    function closeFileWorkspace() {
      const tab = appTabs.value.find(item => item.definition.renderer === "files");
      if (tab) void closeApp(tab.definition.key);
    }

    function toggleFileWorkspace() {
      if (activeAppTab.value?.definition.renderer === "files") closeFileWorkspace();
      else openFileWorkspace();
    }

    function handleFileWorkspaceChanged(reloaded = false) {
      fileTreeRefreshKey.value += 1;
      if (reloaded) void refreshRuntimeAfterFileReload();
    }

    function openCustomProject() {
      isCustomProjectOpen.value = true;
      customProjectMode.value = "custom";
      editingProjectId.value = null;
      deletingProjectId.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      customProjectError.value = "";
      void nextTick(() => {
        customProjectInput.value?.focus();
      });
    }

    function cancelCustomProject() {
      isCustomProjectOpen.value = false;
      customProjectMode.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      customProjectError.value = "";
    }

    async function applyCustomProject() {
      const name = newProjectName.value.trim();
      const path = customProjectPath.value.trim();
      customProjectError.value = "";
      if (!name) {
        customProjectError.value = "先填写助手名称。";
        notice.value = customProjectError.value;
        return;
      }
      if (!path) {
        customProjectError.value = "先填写工作目录。";
        notice.value = customProjectError.value;
        return;
      }

      const validateResponse = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path })
      });
      const validateData = (await validateResponse.json()) as { cwd?: string; error?: string };
      if (!validateResponse.ok || !validateData.cwd) {
        customProjectError.value = validateData.error ?? "目录校验失败。";
        notice.value = customProjectError.value;
        return;
      }

      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: validateData.cwd, name })
      });
      if (!response.ok) {
        customProjectError.value = "添加助手失败。";
        notice.value = customProjectError.value;
        return;
      }
      const data = (await response.json()) as { project: Project };
      projects.value = [data.project, ...projects.value.filter((project) => project.id !== data.project.id)];
      isProjectMenuOpen.value = false;
      isCustomProjectOpen.value = false;
      customProjectMode.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      await selectProject(data.project.id);
      notice.value = "已添加并切换助手。";
    }

    function startRenameProject(project: Project) {
      editingProjectId.value = project.id;
      deletingProjectId.value = null;
      isCustomProjectOpen.value = false;
      projectNameDraft.value = project.name;
      void nextTick(() => {
        const input = document.querySelector<HTMLInputElement>(".project-rename-input");
        input?.focus();
        input?.select();
      });
    }

    function cancelRenameProject() {
      editingProjectId.value = null;
      projectNameDraft.value = "";
    }

    function startDeleteProject(project: Project) {
      deletingProjectId.value = project.id;
      editingProjectId.value = null;
      isCustomProjectOpen.value = false;
    }

    function cancelDeleteProject() {
      deletingProjectId.value = null;
    }

    async function confirmDeleteProject(projectId: string, mode: ProjectDeleteMode) {
      const wasActiveProject = projectId === activeProjectId.value;
      deletingProjectId.value = null;
      try {
        const response = await fetch("/api/project-delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, mode })
        });
        const data = (await response.json().catch(() => ({}))) as { projects?: Project[]; error?: string };
        if (!response.ok || !data.projects) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        projects.value = data.projects;
        isProjectMenuOpen.value = false;

        const activeProjectStillExists = projects.value.some((project) => project.id === activeProjectId.value);
        if (wasActiveProject || !activeProjectStillExists) {
          const nextProjectId = projects.value[0]?.id ?? "";
          if (nextProjectId) {
            await selectProject(nextProjectId);
          } else {
            activeProjectId.value = "";
            storeActiveProjectId("");
            resetRuntimeView();
            activeSessionId.value = "";
            sessions.value = [];
            projectFiles.value = [];
            messages.value = [];
            resetMessageWindow();
          }
        }

        notice.value = mode === "deleteData" ? "已完全删除项目。" : "已删除项目，数据已保留。";
      } catch (error) {
        notice.value = `删除项目失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const clickedProjectPicker = Boolean(projectPicker.value?.contains(target));

      if (editingProjectId.value && !target.closest(".project-rename-input")) {
        void applyRenameProject();
      }

      if (renamingSessionId.value && !target.closest(".session-rename-input")) {
        void applyRenameSession();
      }

      if (
        deletingProjectId.value &&
        !target.closest(".project-delete-confirm") &&
        !target.closest(".project-delete-trigger")
      ) {
        deletingProjectId.value = null;
      }

      if (isProjectMenuOpen.value && !clickedProjectPicker) {
        closeProjectMenu();
      }

      if (!target.closest(".composer-popover-anchor") && !target.closest(".composer-mobile-popover-layer")) {
        isModelDropdownOpen.value = false;
        isThinkingDropdownOpen.value = false;
        isCapabilityPickerOpen.value = false;
        isToolPresetOpen.value = false;
      }
    }

    function startColumnResize(kind: "sidebar" | "right", event: PointerEvent) {
      event.preventDefault();
      activeColumnResize.value = kind;
      window.addEventListener("pointermove", handleColumnResize);
      window.addEventListener("pointerup", stopColumnResize, { once: true });
      document.body.classList.add("is-resizing-columns");
    }

    function handleColumnResize(event: PointerEvent) {
      const workspace = document.querySelector<HTMLElement>(".workspace");
      if (!workspace || activeColumnResize.value === null) return;

      const rect = workspace.getBoundingClientRect();
      if (activeColumnResize.value === "sidebar") {
        sidebarWidth.value = clampNumber(event.clientX - rect.left, 220, 420);
        window.localStorage.setItem("pinory.sidebarWidth", String(sidebarWidth.value));
        return;
      }

      rightPanelWidth.value = clampNumber(rect.right - event.clientX, 240, 520);
      window.localStorage.setItem("pinory.rightPanelWidth", String(rightPanelWidth.value));
    }

    function stopColumnResize() {
      activeColumnResize.value = null;
      window.removeEventListener("pointermove", handleColumnResize);
      document.body.classList.remove("is-resizing-columns");
    }

    async function applyRenameProject() {
      const projectId = editingProjectId.value;
      const name = projectNameDraft.value.trim();
      if (!projectId || !name) {
        cancelRenameProject();
        return;
      }

      editingProjectId.value = null;
      projectNameDraft.value = "";
      const response = await fetch("/api/project-name", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, name })
      });
      if (response.ok) {
        const data = (await response.json()) as { projects: Project[] };
        projects.value = data.projects;
        if (projectId === activeProjectId.value) {
          await loadPromptFiles();
          await loadConfigSummary();
          await loadRuntimeState();
        }
        notice.value = "已改名项目助手。";
        return;
      }
      notice.value = "改名失败。";
    }

    function addManualModel() {
      modelDrafts.value = [...modelDrafts.value, createModelDraft()];
      selectedModelIndex.value = modelDrafts.value.length - 1;
      modelTestResult.value = null;
    }

    function removeManualModel(index: number) {
      modelDrafts.value = modelDrafts.value.filter((_, itemIndex) => itemIndex !== index);
      if (modelDrafts.value.length === 0) addManualModel();
      selectedModelIndex.value = modelDrafts.value.length > 0 ? Math.min(index, modelDrafts.value.length - 1) : null;
      modelTestResult.value = null;
    }

    function selectModelDraft(index: number) {
      modelTestRequestSeq += 1;
      testingModelKey.value = "";
      selectedModelIndex.value = index;
      modelTestResult.value = null;
    }

    function selectProviderSettings() {
      selectedModelIndex.value = null;
      modelTestResult.value = null;
    }

    function toggleModelImageInput(model: ModelConfigModel) {
      model.input = model.input.includes("image") ? model.input.filter((item) => item !== "image") : [...model.input, "image"];
      if (!model.input.includes("text")) model.input = ["text", ...model.input];
    }

    async function fetchProviderModels() {
      notice.value = "正在从供应商拉取模型...";
      isFetchingProviderModels.value = true;
      const signature = JSON.stringify(currentProviderConnection());
      try {
        const response = await fetch("/api/models-config/fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseUrl: providerBaseUrl.value, apiKey: providerApiKey.value, api: providerApiType.value })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { models?: string[]; chatModelMetadata?: Record<string, ChatModelMetadata>; catalogSource: 'live' | 'builtin' | 'cache'; fetchedAt: string; warning?: string };
        if (JSON.stringify(currentProviderConnection()) !== signature) return;
        fetchedChatMetadata.value = data.chatModelMetadata ?? {};
        providerCatalogStatus.value = data;
        providerCatalogConnectionKey.value = signature;
        for (const model of modelDrafts.value) if (!model.api && !model.baseUrl && data.chatModelMetadata?.[model.id]) {
          model.catalog = structuredClone(data.chatModelMetadata[model.id]);
          updateAutomaticModelCapabilities(model);
        }
        const modelIds = data.models ?? [];
        fetchedProviderModelIds.value = modelIds;
        selectedFetchedModelIds.value = createFetchedModelSelection(modelIds);
        hasFetchedProviderModels.value = true;
        selectedModelIndex.value = null;
        notice.value = `已获取 ${modelIds.length} 个模型 · ${catalogStatusLabel(data)}${data.warning ? ' · ' + data.warning : ''}`;
      } catch (error) {
        notice.value = `拉取模型失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        isFetchingProviderModels.value = false;
      }
    }

    async function testSelectedModel() {
      const model = selectedModelDraft.value;
      if (!model?.id.trim()) {
        modelTestResult.value = { ok: false, message: "先选择或填写模型 ID" };
        return;
      }
      const key = `${providerNameDraft.value}:${model.id}`;
      const requestId = ++modelTestRequestSeq;
      const testedModel = model;
      const fingerprint = modelTestFingerprint(model);
      const shouldApplyResult = () => requestId === modelTestRequestSeq
        && selectedModelDraft.value === testedModel
        && modelTestFingerprint(testedModel) === fingerprint
        && `${providerNameDraft.value}:${selectedModelDraft.value?.id ?? ""}` === key;
      testingModelKey.value = key;
      modelTestResult.value = null;
      notice.value = `正在测试模型：${model.id}`;
      try {
        const response = await fetch("/api/models-config/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: providerNameDraft.value,
            profile: providerProfileDraft.value,
            baseUrl: model.baseUrl.trim() || providerBaseUrl.value,
            apiKey: providerApiKey.value,
            modelId: model.id,
            api: model.api || providerApiType.value,
            authHeader: providerAuthHeader.value,
            strictTools: model.strictTools,
            developerRoleMode: model.developerRoleMode === "inherit" ? providerDeveloperRoleMode.value : model.developerRoleMode,
            maxTokensField: model.maxTokensField,
            sessionAffinityFormat: model.sessionAffinityFormat,
            testKind: modelTestKind.value
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { ok: boolean; message: string; latencyMs?: number; status?: number; checkedAt?: string; testKind?: string };
        if (!shouldApplyResult()) return;
        modelTestResult.value = data;
        modelAvailability.value[fingerprint] = { ok: data.ok, message: data.message, checkedAt: data.checkedAt ?? new Date().toISOString(), testKind: data.testKind ?? modelTestKind.value };
        notice.value = data.ok ? `模型测试通过：${model.id}` : `模型测试失败：${data.message}`;
      } catch (error) {
        if (!shouldApplyResult()) return;
        const message = error instanceof Error ? error.message : String(error);
        modelTestResult.value = { ok: false, message };
        notice.value = `模型测试失败：${message}`;
      } finally {
        if (requestId === modelTestRequestSeq && testingModelKey.value === key) testingModelKey.value = "";
      }
    }

    async function saveModelProvider() {
      if (isSavingModelProvider.value || isDeletingModelProvider.value || !isChatModelConfigDirty.value) return;
      isSavingModelProvider.value = true;
      const originalProviderName = selectedProviderName.value;
      const preserveCapabilityDrafts = isCapabilityModelConfigDirty.value;
      notice.value = "正在保存模型配置...";
      modelSaveStatus.value = "正在保存...";
      try {
        const response = await fetch("/api/models-config/provider", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildProviderSavePayload())
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { config?: ModelsConfigResponse; updateScope?: string };
        if (data.config) modelsConfig.value = data.config;
        const normalizedProviderName = providerNameDraft.value.trim().replace(/\s+/g, "-");
        const savedProvider = data.config?.providers.find((provider) => provider.name === normalizedProviderName);
        selectedProviderName.value = savedProvider?.name ?? normalizedProviderName;
        providerNameOriginal.value = selectedProviderName.value;
        if (data.config) {
          if (!preserveCapabilityDrafts) syncCapabilityModelDrafts({ ...data.config, projectDisabledCapabilityTools: disabledCapabilityTools.value });
          else if (originalProviderName && originalProviderName !== selectedProviderName.value) {
            for (const group of Object.values(capabilityModelDrafts.value)) {
              for (const model of group.models) if (model.provider === originalProviderName) model.provider = selectedProviderName.value;
              if (group.defaultModel.startsWith(originalProviderName + '/')) group.defaultModel = selectedProviderName.value + group.defaultModel.slice(originalProviderName.length);
            }
            if (defaultChatModelDraft.value.startsWith(originalProviderName + ':')) defaultChatModelDraft.value = selectedProviderName.value + defaultChatModelDraft.value.slice(originalProviderName.length);
          }
        }
        if (savedProvider) {
          const selectedModelId = selectedModelDraft.value?.id.trim();
          selectProviderConfig(savedProvider);
          if (selectedModelId) {
            const savedIndex = modelDrafts.value.findIndex((model) => model.id === selectedModelId);
            if (savedIndex >= 0) selectedModelIndex.value = savedIndex;
          }
        }
        resetFetchedProviderModels();
        providerDraftBaseline.value = providerDraftFingerprint();
        try {
          await refreshModelStateAfterSave();
          notice.value = data.updateScope === 'affected' ? '已保存，使用该供应商的会话将在空闲时更新。' : '已保存，会话继续运行。';
          modelSaveStatus.value = notice.value;
        } catch (reloadError) {
          const message = reloadError instanceof Error ? reloadError.message : String(reloadError);
          notice.value = `模型配置已保存，但状态刷新失败：${message}。手动刷新即可。`;
          modelSaveStatus.value = `已保存，状态刷新失败：${message}`;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        notice.value = `保存模型失败：${message}`;
        modelSaveStatus.value = `保存失败：${message}`;
      } finally {
        isSavingModelProvider.value = false;
      }
    }

    async function deleteModelProvider() {
      if (isDeletingModelProvider.value || isSavingModelProvider.value || isFetchingProviderModels.value || testingModelKey.value) return;
      const provider = modelsConfig.value?.providers.find((item) => item.name === selectedProviderName.value);
      if (!provider) return;
      const draftWarning = isChatModelConfigDirty.value ? "\n当前供应商的未保存改动也会丢弃。" : "";
      if (!window.confirm(`删除供应商“${provider.displayName || provider.name}”（${provider.name}）？\n将同时删除其下全部 ${provider.models.length} 个聊天模型配置，并重载会话。此操作不可撤销。${draftWarning}`)) return;
      isDeletingModelProvider.value = true;
      notice.value = "正在删除供应商并重载 PiAgent...";
      modelSaveStatus.value = "正在删除并重载...";
      try {
        const response = await fetch("/api/models-config/provider", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: provider.name })
        });
        const data = (await response.json()) as { config?: ModelsConfigResponse; error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (!data.config) throw new Error("删除接口未返回模型配置");
        modelsConfigLoadSeq += 1;
        modelsConfig.value = data.config;
        const nextProvider = data.config.providers[0];
        if (nextProvider) selectProviderConfig(nextProvider);
        else resetProviderDraft();
        try {
          await refreshModelStateAfterSave();
          notice.value = "供应商及其聊天模型配置已删除并重载。";
          modelSaveStatus.value = "已删除并重载。";
        } catch (reloadError) {
          const message = reloadError instanceof Error ? reloadError.message : String(reloadError);
          notice.value = `供应商已删除，但状态刷新失败：${message}。手动刷新即可。`;
          modelSaveStatus.value = `已删除，状态刷新失败：${message}`;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        notice.value = `删除供应商失败：${message}`;
        modelSaveStatus.value = `删除失败：${message}`;
      } finally {
        isDeletingModelProvider.value = false;
      }
    }

    async function saveCapabilityModels() {
      if (isSavingCapabilityModels.value || isDeletingModelProvider.value || !isCapabilityModelConfigDirty.value) return;
      isSavingCapabilityModels.value = true;
      notice.value = "正在保存能力模型配置...";
      modelSaveStatus.value = "正在保存能力模型...";
      try {
        const response = await fetch("/api/models-config/capabilities", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            capabilityModels: capabilityModelDrafts.value,
            disabledCapabilityTools: disabledCapabilityTools.value,
            defaultChatModel: defaultChatModelDraft.value ? {
              provider: defaultChatModelDraft.value.slice(0, defaultChatModelDraft.value.indexOf(':')),
              modelId: defaultChatModelDraft.value.slice(defaultChatModelDraft.value.indexOf(':') + 1)
            } : null
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { config?: ModelsConfigResponse };
        if (data.config) {
          modelsConfig.value = data.config;
          syncCapabilityModelDrafts(data.config);
        }
        notice.value = "能力模型配置已保存。";
        modelSaveStatus.value = "能力模型已保存。";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        notice.value = `保存能力模型失败：${message}`;
        modelSaveStatus.value = `保存失败：${message}`;
      } finally {
        isSavingCapabilityModels.value = false;
      }
    }

    async function refreshModelStateAfterSave() {
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await loadModels();
          await loadRuntimeState();
          await loadConfigSummary();
          return;
        } catch (error) {
          lastError = error;
          await wait(400);
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }

    async function refreshRuntimeAfterFileReload() {
      await Promise.all([
        loadModels(),
        loadResources(),
        loadSkills(),
        loadConfigSummary(),
        loadPromptFiles()
      ]);
      if (activeSessionId.value && !isBlankSession.value) {
        connectEvents(activeSessionId.value);
        let reloaded = false;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const state = await loadRuntimeState();
          if (state) {
            reloaded = true;
            await loadSessionTree();
            break;
          }
          await wait(250);
        }
        if (!reloaded) {
          await loadSessionTree();
        }
      } else {
        await loadRuntimeState();
      }
    }

    function wait(ms: number) {
      return new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms);
      });
    }

    async function selectSession(sessionId: string) {
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      systemPrompt.value = null;
      isBlankSession.value = false;
      blankSessionId.value = "";
      activeSessionId.value = sessionId;
      pendingEditTargetId.value = null;
      pendingMessages.value = [];
      messages.value = [];
      resetMessageWindow();
      renamingSessionId.value = null;
      deletingSessionId.value = null;
      const session = sessions.value.find((item) => item.id === sessionId);
      if (!session) return;
      const viewRevision = runtimeViewRevision;
      await loadMessages(session, { viewRevision });
      if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
      await loadRuntimeState({ sessionId, viewRevision });
      if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
      await loadSessionTree(sessionId, viewRevision);
      if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
      connectEvents(sessionId);
      notice.value = "已切换会话。";
    }

    function startRenameSession(session: Session) {
      renamingSessionId.value = session.id;
      deletingSessionId.value = null;
      sessionNameDraft.value = session.title;
      void nextTick(() => {
        const input = document.querySelector<HTMLInputElement>(".session-rename-input");
        input?.focus();
        input?.select();
      });
    }

    function cancelRenameSession() {
      renamingSessionId.value = null;
      sessionNameDraft.value = "";
    }

    async function applyRenameSession() {
      const sessionId = renamingSessionId.value;
      const name = sessionNameDraft.value.trim();
      if (!sessionId || !name) {
        cancelRenameSession();
        return;
      }

      renamingSessionId.value = null;
      sessionNameDraft.value = "";
      const session = sessions.value.find((item) => item.id === sessionId);
      try {
        if (sessionId !== activeSessionId.value) {
          activeSessionId.value = sessionId;
          await loadMessages(session);
          await loadRuntimeState();
          await loadSessionTree();
        }

        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name })
        });
        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }

        sessions.value = sessions.value.map((item) => (item.id === sessionId ? { ...item, title: name } : item));
        notice.value = "已改名会话。";
      } catch (error) {
        renamingSessionId.value = sessionId;
        sessionNameDraft.value = name;
        notice.value = `会话改名失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function startDeleteSession(sessionId: string) {
      deletingSessionId.value = sessionId;
      renamingSessionId.value = null;
    }

    function cancelDeleteSession() {
      deletingSessionId.value = null;
    }

    async function confirmDeleteSession(sessionId: string) {
      const session = sessions.value.find((item) => item.id === sessionId);
      if (!session) {
        notice.value = "会话不存在。";
        deletingSessionId.value = null;
        return;
      }
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionPath: session.path })
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `删除会话失败：${data.error ?? `HTTP ${response.status}`}`;
        return;
      }
      sessions.value = sessions.value.filter((item) => item.id !== sessionId);
      deletingSessionId.value = null;
      if (activeSessionId.value === sessionId) {
        activeSessionId.value = visibleSessions.value[0]?.id ?? sessions.value[0]?.id ?? "";
        const nextSession = sessions.value.find((item) => item.id === activeSessionId.value);
        if (nextSession) {
          await loadMessages(nextSession);
        } else {
          messages.value = [];
          resetMessageWindow();
        }
      }
      await loadProjectSessions(activeProjectId.value, false);
      notice.value = "会话已删除。";
    }

    function toggleSidebar() {
      if (isMobileLayout.value) {
        const nextOpen = !isSidebarDrawerOpen.value;
        isSidebarDrawerOpen.value = nextOpen;
        if (nextOpen) {
          isRightPanelVisible.value = false;
          isChatDrawerOpen.value = false;
        }
        notice.value = isSidebarDrawerOpen.value ? "已显示侧边栏。" : "已隐藏侧边栏。";
        return;
      }
      isSidebarVisible.value = !isSidebarVisible.value;
      notice.value = isSidebarVisible.value ? "已显示侧边栏。" : "已隐藏侧边栏。";
    }

    function closeSidebarDrawer() {
      if (isSidebarDrawerOpen.value) {
        isSidebarDrawerOpen.value = false;
      }
    }

    function closeRightPanel() {
      closeChatDrawer();
      if (isRightPanelVisible.value) {
        isRightPanelVisible.value = false;
      }
    }

    function closeMobileDrawers() {
      closeSidebarDrawer();
      closeChatDrawer();
      if (isMobileLayout.value) closeRightPanel();
    }

    function handleMobileLayoutChange(event: MediaQueryListEvent) {
      isMobileLayout.value = event.matches;
      if (event.matches) {
        closeMobileDrawers();
      }
    }

    function toggleRightPanel() {
      if (activeAppTab.value) {
        if (isRightPanelVisible.value || isChatDrawerOpen.value) closeRightPanel();
        else selectRightPanelTab(rightPanelTab.value);
        return;
      }
      if (isMobileLayout.value && !isRightPanelVisible.value) {
        closeSidebarDrawer();
        closeChatDrawer();
      }
      isRightPanelVisible.value = !isRightPanelVisible.value;
      if (isRightPanelVisible.value && rightPanelTab.value === "chat") rightPanelTab.value = "review";
      if (isRightPanelVisible.value && rightPanelTab.value === "review") void refreshGitReview();
      notice.value = isRightPanelVisible.value ? "已显示右侧栏。" : "已隐藏右侧栏。";
    }

    function selectRightPanelTab(tab: string) {
      rightPanelTab.value = activeRightPanelTab(tab, rightPluginPanels.value);
      if (rightPanelTab.value === "review") void refreshGitReview();
      if (isMobileLayout.value || (activeAppTab.value && isAppDrawerMode.value)) closeSidebarDrawer();
      isChatDrawerOpen.value = rightPanelTab.value === "chat" && Boolean(activeAppTab.value);
      isRightPanelVisible.value = rightPanelTab.value !== "chat";
    }

    function toggleTheme() {
      isDarkMode.value = !isDarkMode.value;
      const theme = isDarkMode.value ? "dark" : "light";
      persistThemePreference(theme);
      applyDocumentTheme(theme);
      notice.value = isDarkMode.value ? "已切换深色模式。" : "已切换浅色模式。";
    }

    function toggleTopPanel(panel: TopPanelKey) {
      activeTopPanel.value = activeTopPanel.value === panel ? null : panel;
      if (activeTopPanel.value === "branches") {
        void loadSessionTree();
        notice.value = "已打开分支面板。";
      } else if (activeTopPanel.value === "system") {
        void loadSessionTree();
        notice.value = "已打开提示词面板。";
      }
    }

    function closeTopPanelIfOutside(target: EventTarget | null) {
      if (!activeTopPanel.value || !(target instanceof Node)) return;
      if (topPanelTriggerGroup.value?.contains(target) || topPanelPopover.value?.contains(target)) return;
      activeTopPanel.value = null;
    }

    function handleTopPanelPointerDown(event: PointerEvent) {
      closeTopPanelIfOutside(event.target);
      if (event.target instanceof Node && settingsNav.value && !settingsNav.value.contains(event.target)) settingsNav.value.open = false;
    }

    function handleTopPanelFocusIn(event: FocusEvent) {
      closeTopPanelIfOutside(event.target);
      if (event.target instanceof Node && settingsNav.value && !settingsNav.value.contains(event.target)) settingsNav.value.open = false;
    }

    async function exportHtml() {
      activeTopPanel.value = null;
      if (isBlankSession.value) {
        notice.value = "空白草稿还没有可导出的会话。";
        return;
      }
      notice.value = "正在导出 HTML...";
      try {
        const response = await fetch(`/api/sessions/${encodeURIComponent(activeSessionId.value)}/export`);
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const blob = await response.blob();
        downloadBlob(blob, readDownloadFileName(response.headers.get("Content-Disposition")));
        notice.value = "已导出 HTML。";
      } catch (error) {
        notice.value = `导出失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function openSettings(category: "tasks" | "permissions") {
      settingsCategory.value = category;
      if (category === "permissions") { executionPolicyDirty.value = false; executionPolicyRevision++; }
      if (settingsNav.value) settingsNav.value.open = false;
      openDialog("settings");
    }

    function openDialog(dialog: Exclude<DialogKey, null>) {
      closeSidebarDrawer();
      activeDialog.value = dialog;
      if (dialog === "fork") {
        void loadForkMessages();
      } else if (dialog === "skillManager") {
        void loadApps();
        void loadResources();
        void loadSkills();
        void loadConfigSummary();
        resetResourceImportPreview();
      } else if (dialog === "modelManager") {
        void loadConfigSummary();
        void loadModelsConfig();
        void nextTick(() => {
          if (models.value.length === 0 || providerApiKey.value.startsWith("$")) {
            apiKeyInput.value?.focus();
            apiKeyInput.value?.select();
          }
        });
      } else if (dialog === "settings") {
        selectedPlanTaskId.value = "custom";
        if (settingsCategory.value === "permissions") void loadConfigSummary();
        else if (settingsCategory.value === "tasks") void refreshSettingsData();
      }
    }

    function closeDialog() {
      if (activeDialog.value === "skillManager") {
        resetExtensionDrafts();
        resetResourceImportPreview();
      }
      if (activeDialog.value === "settings") {
        stopTasksPolling();
      }
      activeDialog.value = null;
    }

    async function refreshSettingsData() {
      await Promise.all([
        refreshHealth(),
        loadConfigSummary(),
        loadResources(),
        loadPromptFiles(),
        loadRuntimeState()
      ]);
      await loadTasksConfig();
    }

    function createNewSession() {
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      systemPrompt.value = null;
      isBlankSession.value = true;
      blankSessionId.value = createClientSessionId();
      activeSessionId.value = blankSessionId.value;
      messages.value = [];
      resetMessageWindow();
      pendingMessages.value = [];
      sessionTree.value = [];
      activeLeafId.value = null;
      pendingEditTargetId.value = null;
      systemPrompt.value = null;
      selectedToolPreset.value = "default";
      closeDialog();
      notice.value = "已准备空白会话，发送第一条消息后创建。";
      void focusDraftInput();
    }

    async function loadForkMessages() {
      const sid = activeSessionId.value;
      if (!sid || isBlankSession.value) {
        forkMessages.value = [];
        return;
      }
      const data = await sendAgentCommand<{ messages?: ForkMessage[] }>(sid, { type: "get_fork_messages" });
      forkMessages.value = data.messages ?? [];
    }

    async function forkFromMessage(messageOrEntryId: ChatMessage | string) {
      const entryId = typeof messageOrEntryId === "string" ? messageOrEntryId : messageOrEntryId.entryId ?? messageOrEntryId.id;
      if (!entryId) return;
      notice.value = "正在创建子会话...";
      try {
        const sid = activeSessionId.value;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{
          cancelled?: boolean;
          newSessionId?: string;
          sessionId?: string;
          sessionFile?: string;
        }>(sid, { type: "fork", entryId });
        if (data.cancelled) {
          notice.value = "子会话已取消。";
          return;
        }
        const newSessionId = data.newSessionId ?? data.sessionId;
        if (!newSessionId) throw new Error("PiAgent 没有返回子会话 ID");
        closeDialog();
        await selectRuntimeSession(newSessionId, data.sessionFile);
        notice.value = "已从这里创建子会话。";
      } catch (error) {
        notice.value = `创建子会话失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function formatStat(value: number) {
      if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
      if (value >= 10_000) return `${Math.round(value / 1000)}k`;
      if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
      return String(value);
    }

    function formatContextPercent(value: number | undefined) {
      if (value === undefined || Number.isNaN(value)) return "0%";
      return `${Math.round(value)}%`;
    }

    function formatCacheHitRate(input: number, cacheRead: number) {
      const totalInput = input + cacheRead;
      if (totalInput <= 0) return "0%";
      return `${Math.round((cacheRead / totalInput) * 100)}%`;
    }

    async function cloneSession() {
      notice.value = "正在克隆当前会话...";
      try {
        const sid = activeSessionId.value;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string; sessionId?: string; sessionFile?: string }>(sid, { type: "clone" });
        if (data.cancelled) {
          notice.value = "克隆已取消。";
          return;
        }
        const newSessionId = data.newSessionId ?? data.sessionId;
        if (newSessionId) {
          await selectRuntimeSession(newSessionId, data.sessionFile);
        } else {
          await refreshActiveRuntime();
        }
        closeDialog();
        notice.value = "已克隆当前会话。";
      } catch (error) {
        notice.value = `克隆失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function compactSession() {
      if (isCompacting.value) {
        await abortCompaction();
        return;
      }
      isCompacting.value = true;
      clearCompactError();
      setCompactStatus("正在总结...", "working");
      notice.value = "正在总结会话...";
      try {
        const sid = activeSessionId.value;
        if (!sid) throw new Error("No active session");
        await sendAgentCommand(sid, { type: "compact" });
        closeDialog();
        await refreshActiveRuntime();
        setCompactStatus("已总结", "success", true);
        notice.value = "已总结会话。";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showCompactError(message);
        setCompactStatus("总结失败", "error");
        notice.value = `总结失败：${message}`;
      } finally {
        isCompacting.value = false;
      }
    }

    async function abortCompaction() {
      try {
        const sid = activeSessionId.value;
        if (!sid) throw new Error("No active session");
        await sendAgentCommand(sid, { type: "abort_compaction" });
        isCompacting.value = false;
        setCompactStatus("已停止总结", "success", true);
        notice.value = "已停止总结。";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showCompactError(message);
        setCompactStatus("停止总结失败", "error");
        notice.value = `停止总结失败：${message}`;
      }
    }

    function setCompactStatus(text: string, kind: "working" | "success" | "error", autoClear = false) {
      if (compactStatusTimer.value !== null) {
        window.clearTimeout(compactStatusTimer.value);
        compactStatusTimer.value = null;
      }
      compactStatus.value = text;
      compactStatusKind.value = kind;
      if (autoClear) {
        compactStatusTimer.value = window.setTimeout(() => {
          compactStatus.value = "";
          compactStatusTimer.value = null;
        }, 3000);
      }
    }

    function showCompactError(message: string) {
      if (compactErrorTimer.value !== null) {
        window.clearTimeout(compactErrorTimer.value);
        compactErrorTimer.value = null;
      }
      compactError.value = message;
      compactErrorTimer.value = window.setTimeout(() => {
        compactError.value = "";
        compactErrorTimer.value = null;
      }, 3000);
    }

    function clearCompactError() {
      if (compactErrorTimer.value !== null) {
        window.clearTimeout(compactErrorTimer.value);
        compactErrorTimer.value = null;
      }
      compactError.value = "";
    }

    async function applyModelInline() {
      const model = sendModel.value;
      const selectionRevision = ++composerModelSelectionRevision;
      if (!model.provider || !model.modelId) {
        notice.value = "当前没有可切换的模型。";
        return;
      }
      notice.value = `正在切换模型：${model.label}`;
      const sid = activeSessionId.value;
      if (!sid) {
        notice.value = "当前没有活动会话。";
        return;
      }
      try {
        await sendAgentCommand(sid, { type: "set_model", provider: model.provider, modelId: model.modelId });
      } catch (error) {
        if (selectionRevision !== composerModelSelectionRevision || sendModelId.value !== model.id) return;
        notice.value = `模型切换失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      if (selectionRevision !== composerModelSelectionRevision || sendModelId.value !== model.id) return;
      activeModelId.value = model.id;
      notice.value = `模型已切换为 ${model.label}。`;
    }

    async function applyThinkingInline(level: SendThinkingLevelId = sendThinkingLevel.value) {
      sendThinkingLevel.value = level;
      if (level === "auto") {
        isThinkingDropdownOpen.value = false;
        notice.value = "推理等级将沿用 PiAgent 当前设置。";
        return;
      }
      activeThinkingLevel.value = level;
      notice.value = `正在切换思考等级：${thinkingLabel.value}`;
      const sid = activeSessionId.value;
      if (!sid) {
        notice.value = "当前没有活动会话。";
        return;
      }
      try {
        await sendAgentCommand(sid, { type: "set_thinking_level", level });
      } catch (error) {
        notice.value = `思考等级切换失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      isThinkingDropdownOpen.value = false;
      notice.value = `思考等级已切到“${thinkingLabel.value}”。`;
    }

    async function setAutoCompaction(enabled: boolean) {
      const sid = activeSessionId.value;
      if (!sid) return;
      try {
        await sendAgentCommand(sid, { type: "set_auto_compaction", enabled });
      } catch (error) {
        notice.value = `自动总结设置失败：${error instanceof Error ? error.message : String(error)}`;
        await loadRuntimeState();
        return;
      }
      await loadRuntimeState();
      notice.value = enabled ? "已开启自动总结。" : "已关闭自动总结。";
    }

    async function setAutoRetry(enabled: boolean) {
      const sid = activeSessionId.value;
      if (!sid) return;
      try {
        await sendAgentCommand(sid, { type: "set_auto_retry", enabled });
      } catch (error) {
        notice.value = `自动重试设置失败：${error instanceof Error ? error.message : String(error)}`;
        await loadRuntimeState();
        return;
      }
      await loadRuntimeState();
      notice.value = enabled ? "已开启自动重试。" : "已关闭自动重试。";
    }

    async function abortRetry() {
      const sid = activeSessionId.value;
      if (!sid) return;
      try {
        await sendAgentCommand(sid, { type: "abort_retry" });
      } catch (error) {
        notice.value = `取消重试失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      await loadRuntimeState();
      notice.value = "已取消当前自动重试。";
    }

    async function setQueueMode(kind: "steering" | "followUp", mode: "all" | "one-at-a-time") {
      const sid = activeSessionId.value;
      if (!sid) return;
      try {
        await sendAgentCommand(sid, { type: kind === "steering" ? "set_steering_mode" : "set_follow_up_mode", mode });
      } catch (error) {
        notice.value = `队列模式设置失败：${error instanceof Error ? error.message : String(error)}`;
        await loadRuntimeState();
        return;
      }
      await loadRuntimeState();
      notice.value = "队列模式已更新。";
    }

    function handleAutoCompactionChange(event: Event) {
      const target = event.target;
      if (target instanceof HTMLInputElement) {
        void setAutoCompaction(target.checked);
      }
    }

    function handleQueueModeChange(kind: "steering" | "followUp", event: Event) {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement)) return;
      const value = target.value;
      if (value === "all" || value === "one-at-a-time") {
        void setQueueMode(kind, value);
      }
    }

    async function copyMessage(message: ChatMessage) {
      try {
        await writeClipboardText(messageDisplayText(message));
        copiedMessageId.value = message.id;
        if (copyFeedbackTimer.value !== null) {
          window.clearTimeout(copyFeedbackTimer.value);
        }
        copyFeedbackTimer.value = window.setTimeout(() => {
          if (copiedMessageId.value === message.id) copiedMessageId.value = "";
          copyFeedbackTimer.value = null;
        }, 1500);
        notice.value = "已复制消息。";
      } catch (error) {
        notice.value = `复制失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function copyCodeBlock(message: ChatMessage, block: Extract<ChatMessageBlock, { type: "code" }>, index: number) {
      const id = codeBlockId(message, index);
      try {
        await writeClipboardText(block.code);
        copiedCodeBlockId.value = id;
        if (codeCopyFeedbackTimer.value !== null) {
          window.clearTimeout(codeCopyFeedbackTimer.value);
        }
        codeCopyFeedbackTimer.value = window.setTimeout(() => {
          if (copiedCodeBlockId.value === id) copiedCodeBlockId.value = "";
          codeCopyFeedbackTimer.value = null;
        }, 1500);
      } catch (error) {
        notice.value = `复制代码失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function editFromMessage(message: ChatMessage) {
      pauseMessageFollowing();
      const editableText = stripPromptMetadataBlocks(message.text);
      const targetId = persistedUserEntryId(message);
      if (!targetId) {
        draft.value = editableText;
        notice.value = "这条消息尚未写入会话，已放回输入框。";
        await focusDraftInput();
        return;
      }
      notice.value = "正在回到这条消息...";
      try {
        const sid = activeSessionId.value;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{ cancelled?: boolean; editorText?: string; leafId: string | null }>(sid, { type: "navigate_tree", targetId });
        if (data.cancelled) {
          notice.value = "编辑已取消。";
          return;
        }
        activeLeafId.value = data.leafId;
        pendingEditTargetId.value = data.leafId;
        draft.value = stripPromptMetadataBlocks(data.editorText ?? message.text);
        pendingMessages.value = [];
        await loadContext(sid, data.leafId);
        await loadSessionTree();
        await focusDraftInput();
        notice.value = "已回到这条消息之前，内容已放回输入框。";
      } catch (error) {
        draft.value = editableText;
        await focusDraftInput();
        notice.value = `从这里编辑失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function focusDraftInput() {
      await nextTick();
      resizeDraftInput();
      draftInput.value?.focus();
    }

    function canEditFromMessage(message: ChatMessage) {
      return persistedUserEntryId(message) !== null;
    }

    async function selectBranchLeaf(leafId: string) {
      if (leafId === activeLeafId.value) {
        activeTopPanel.value = null;
        return;
      }
      notice.value = "正在切换分支...";
      try {
        const sid = activeSessionId.value;
        if (!sid) throw new Error("No active session");
        activeLeafId.value = leafId;
        const data = await sendAgentCommand<{ cancelled?: boolean }>(sid, { type: "navigate_tree", targetId: leafId });
        if (data.cancelled) {
          notice.value = "分支切换已取消。";
          return;
        }
        activeTopPanel.value = null;
        pendingEditTargetId.value = null;
        pendingMessages.value = [];
        await loadContext(sid, leafId);
        await loadSessionTree();
        notice.value = "已切换分支。";
      } catch (error) {
        notice.value = `切换分支失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function canForkFromMessage(message: ChatMessage) {
      if (isStreaming.value) return false;
      if (message.role !== "user") return false;
      if (!message.entryId || message.entryId.startsWith("pending-")) return false;
      const index = messages.value.findIndex((item) => messageKey(item) === messageKey(message));
      return index > 0;
    }

    function hasSessionChildren(session: Session) {
      return sessions.value.some((item) => item.parentSessionId === session.id);
    }

    function toggleSessionCollapsed(sessionId: string) {
      collapsedSessionIds.value = {
        ...collapsedSessionIds.value,
        [sessionId]: !collapsedSessionIds.value[sessionId]
      };
    }

    function isStreamingConversationMessage(message: ChatMessage) {
      return message.role === "assistant" && message.id === visibleStreamingMessage.value?.id;
    }

    function conversationTurnMeta(message: ChatMessage): ConversationTurnMeta | null {
      if (isStreamingConversationMessage(message)) return activeSettledTurnMeta.value;
      return conversationTurnProjection.value.get(message.id) ?? null;
    }

    function shouldShowAssistantHeader(message: ChatMessage) {
      if (message.role !== "assistant") return false;
      const meta = conversationTurnMeta(message);
      if (isStreamingConversationMessage(message)) return !meta?.firstAssistantId;
      return meta?.firstAssistantId === message.id;
    }

    function assistantTurnMetaLabel(message: ChatMessage) {
      if (message.role !== "assistant") return assistantMetaLabel(message);
      const meta = conversationTurnMeta(message);
      if (!isStreamingConversationMessage(message)) return meta?.modelLabel || assistantMetaLabel(message);

      const currentLabel = assistantMetaLabel(message);
      const settledLabel = meta?.modelLabel.trim() ?? "";
      if (!settledLabel) return currentLabel;
      if (settledLabel.split(" -> ").at(-1) === currentLabel) return settledLabel;
      return `${settledLabel} -> ${currentLabel}`;
    }

    function isAssistantTurnContinuation(message: ChatMessage) {
      return message.role === "assistant" && !shouldShowAssistantHeader(message);
    }

    function isAssistantTurnFinal(message: ChatMessage) {
      if (message.role !== "assistant") return false;
      if (isStreamingConversationMessage(message)) return true;
      const meta = conversationTurnMeta(message);
      if (isStreaming.value && activeSettledTurnMeta.value?.key === meta?.key) return false;
      if (assistantTurnHasActiveMediaTask(meta)) return false;
      return meta?.lastAssistantId === message.id;
    }

    function shouldShowAssistantFooter(message: ChatMessage) {
      if (message.role !== "assistant" || isStreamingConversationMessage(message)) return false;
      const meta = conversationTurnMeta(message);
      if (!meta || meta.lastAssistantId !== message.id) return false;
      if (isStreaming.value && activeSettledTurnMeta.value?.key === meta.key) return false;
      if (assistantTurnHasActiveMediaTask(meta)) return false;
      return Boolean(meta.usage || message.time || message.text.trim() || message.errorMessage);
    }

    function assistantTurnHasActiveMediaTask(meta: ConversationTurnMeta | null): boolean {
      return Boolean(meta?.mediaTaskIds.some((taskId) => activeBackgroundMediaTaskIds.value.has(taskId)));
    }

    function assistantTurnUsageLabel(message: ChatMessage) {
      const usage = conversationTurnMeta(message)?.usage;
      return usage ? `本轮累计 ${formatUsage(usage)}` : "";
    }

    function isToolMessageError(message: ChatMessage) {
      if (message.status === "failed") return true;
      if (typeof message.isError === "boolean") return message.isError;
      const text = message.text.toLowerCase();
      return (
        /exit code[:：]\s*[1-9]/i.test(message.text) ||
        text.includes("traceback") ||
        text.includes("exception") ||
        text.includes("failed") ||
        text.includes("failure") ||
        text.includes("error:") ||
        text.includes("错误") ||
        text.includes("失败") ||
        text.includes("异常") ||
        text.includes("报错")
      );
    }

    function toolMessagePreview(message: ChatMessage) {
      const firstLine = message.text.split(/\r?\n/).find((line) => line.trim());
      if (!firstLine) return "无输出";
      return firstLine.length > 180 ? `${firstLine.slice(0, 180)}...` : firstLine;
    }

    function toolMessageOutput(message: ChatMessage) {
      return limitToolPanelText(message.text || "无输出");
    }

    function toolMessageStatus(message: ChatMessage) {
      return toolActivityStatus(message.text, isToolMessageError(message));
    }

    function isAssistantMessageError(message: ChatMessage) {
      return message.role === "assistant" && !isAssistantAbortMessage(message) && (message.stopReason === "error" || !!message.errorMessage);
    }

    function assistantMetaLabel(message: ChatMessage) {
      if (message.provider && message.model) return `${message.provider} / ${message.model}`;
      if (message.model) return message.model;
      return activeModel.value.label;
    }

    function systemMetaLabel(message: ChatMessage) {
      if (isCompactMarker(message)) return "总结";
      return "提示词";
    }

    function isCompactMarker(message: ChatMessage) {
      return message.role === "system" && message.id.startsWith("compaction-");
    }

    function compactMarkerText(message: ChatMessage) {
      const text = message.text
        .replace(/^已在这里(?:自动)?总结上下文，?/, "")
        .replace(/。$/, "")
        .trim();
      return text || "上下文已压缩";
    }

    function formatUsage(usage: ChatMessageUsage) {
      const total = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      const parts = [`${formatStat(total)} tokens`];
      if (usage.input > 0) parts.push(`输入 ${formatStat(usage.input)}`);
      if (usage.output > 0) parts.push(`输出 ${formatStat(usage.output)}`);
      if (usage.cacheRead > 0) parts.push(`缓存读 ${formatStat(usage.cacheRead)}`);
      if (usage.cacheWrite > 0) parts.push(`缓存写 ${formatStat(usage.cacheWrite)}`);
      return parts.join(" · ");
    }

    function assistantErrorTitle(message: ChatMessage) {
      if (message.errorMessage?.toLowerCase().includes("upstream")) return "上游错误";
      return "模型错误";
    }

    function messageDisplayText(message: ChatMessage) {
      const text = blocksToMessageText(messageDisplayBlocks(message));
      return displayPromptFileBlocks(text || message.text || message.errorMessage || message.error || "");
    }

    async function writeClipboardText(text: string): Promise<void> {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "true");
      textarea.style.position = "fixed";
      textarea.style.left = "-9999px";
      document.body.appendChild(textarea);
      textarea.select();
      try {
        if (!document.execCommand("copy")) throw new Error("clipboard unavailable");
      } finally {
        textarea.remove();
      }
    }

    function closeComposerPopovers() {
      isModelDropdownOpen.value = false;
      isThinkingDropdownOpen.value = false;
      isCapabilityQuickOpen.value = false;
      isCapabilityPickerOpen.value = false;
      isToolPresetOpen.value = false;
    }

    function toggleModelDropdown() {
      const nextOpen = !isModelDropdownOpen.value;
      closeComposerPopovers();
      isModelDropdownOpen.value = nextOpen;
    }

    function toggleThinkingDropdown() {
      const nextOpen = !isThinkingDropdownOpen.value;
      closeComposerPopovers();
      isThinkingDropdownOpen.value = nextOpen;
    }

    function toggleCapabilityQuickPanel() {
      const nextOpen = !isCapabilityQuickOpen.value;
      closeComposerPopovers();
      isCapabilityQuickOpen.value = nextOpen;
    }

    function toggleCapabilityPicker() {
      const nextOpen = !isCapabilityPickerOpen.value;
      closeComposerPopovers();
      isCapabilityPickerOpen.value = nextOpen;
      if (nextOpen) void loadCapabilityCatalog();
    }

    async function loadCapabilityCatalog(force = false) {
      const projectId = activeProjectId.value;
      if (!projectId || isCapabilitiesLoading.value) return;
      if (!force && capabilityCatalogProjectId.value === projectId) return;
      const revision = capabilityCatalogRevision;
      isCapabilitiesLoading.value = true;
      try {
        const response = await fetch(`/api/capabilities?projectId=${encodeURIComponent(projectId)}`);
        const data = (await response.json().catch(() => ({}))) as { capabilities?: CapabilityItem[]; error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (revision !== capabilityCatalogRevision || projectId !== activeProjectId.value) return;
        capabilities.value = data.capabilities ?? [];
        capabilityCatalogProjectId.value = projectId;
        const catalogById = new Map(capabilities.value.map((item) => [item.id, item]));
        selectedCapabilities.value = selectedCapabilities.value
          .map((item) => catalogById.get(item.id))
          .filter((item): item is CapabilityItem => item !== undefined)
          .map((item) => ({ ...item, toolSets: [...item.toolSets] }));
      } catch (error) {
        if (revision === capabilityCatalogRevision && projectId === activeProjectId.value) {
          notice.value = `能力目录加载失败：${error instanceof Error ? error.message : String(error)}`;
        }
      } finally {
        isCapabilitiesLoading.value = false;
        if (revision !== capabilityCatalogRevision && isCapabilityPickerOpen.value) void loadCapabilityCatalog(true);
      }
    }

    function invalidateCapabilityCatalogCache() {
      capabilityCatalogRevision += 1;
      capabilityCatalogProjectId.value = "";
      if (isCapabilityPickerOpen.value && !isCapabilitiesLoading.value) void loadCapabilityCatalog(true);
    }

    function selectCapability(item: CapabilityItem) {
      if (item.availability === "unavailable") return;
      if (selectedCapabilities.value.some((selected) => selected.id === item.id)) {
        removeSelectedCapability(item.id);
        return;
      }
      if (selectedCapabilities.value.length >= maxComposerCapabilities) {
        notice.value = `每次最多选择 ${maxComposerCapabilities} 个 Skill 或能力。`;
        return;
      }
      selectedCapabilities.value = [...selectedCapabilities.value, { ...item, toolSets: [...item.toolSets] }];
    }

    function removeSelectedCapability(id: string) {
      selectedCapabilities.value = selectedCapabilities.value.filter((item) => item.id !== id);
    }

    function handleCapabilityQuickFocusOut(event: FocusEvent) {
      const current = event.currentTarget;
      const next = event.relatedTarget;
      if (!(current instanceof HTMLElement)) return;
      if (next instanceof Node && current.contains(next)) return;
      isCapabilityQuickOpen.value = false;
    }

    function openCapabilityQuickManager(kind: ExecutableCapabilityKind) {
      isCapabilityQuickOpen.value = false;
      openCapabilityModelManager(kind);
      openDialog("modelManager");
    }

    function openCapabilityQuickSettings() {
      const kind = isExecutableCapabilityKind(activeCapabilityKind.value) ? activeCapabilityKind.value : "imageGeneration";
      openCapabilityQuickManager(kind);
    }

    async function applyCapabilityQuickToolEnabled(kind: ExecutableCapabilityKind, event: Event) {
      const target = event.target;
      setCapabilityToolEnabled(kind, target instanceof HTMLInputElement ? target.checked : true);
      await saveCapabilityModels();
    }

    async function applyCapabilityQuickDefaultModel(kind: ExecutableCapabilityKind, event: Event) {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement)) return;
      setCapabilityDefaultModel(kind, target.value);
      await saveCapabilityModels();
    }

    function toggleToolPresetDropdown() {
      const nextOpen = !isToolPresetOpen.value;
      closeComposerPopovers();
      isToolPresetOpen.value = nextOpen;
    }



    function openFilePicker(accept?: string) {
      if (fileInput.value) {
        fileInput.value.accept = accept ?? "";
        fileInput.value.value = "";
      }
      fileInput.value?.click();
    }

    async function handleAttachmentChange(event: Event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.files) return;
      const files = Array.from(input.files);
      input.value = "";
      await enqueueAttachmentFiles(files);
    }

    function enqueueAttachmentFiles(files: File[]): Promise<void> {
      if (files.length === 0) return Promise.resolve();
      const projectId = activeProjectId.value;
      if (!projectId) {
        notice.value = "请先选择项目，再添加附件。";
        return Promise.resolve();
      }
      pendingAttachmentUploadCount.value += files.length;
      attachmentUploadQueue = attachmentUploadQueue
        .catch(() => undefined)
        .then(() => processAttachmentFiles(files, projectId))
        .finally(() => {
          pendingAttachmentUploadCount.value = Math.max(0, pendingAttachmentUploadCount.value - files.length);
        });
      return attachmentUploadQueue;
    }

    async function processAttachmentFiles(files: File[], projectId: string) {
      notice.value = `正在上传 ${files.length} 个附件...`;
      let optimizedCount = 0;
      let uploadedCount = 0;
      const failures: string[] = [];
      for (const file of files) {
        try {
          const prepared = await prepareAttachmentFileForUpload(file);
          if (prepared.content.size > mediaInputDefaultMaxDecodeBytes) {
            throw new Error(`文件为 ${formatBytes(prepared.content.size)}，单文件上限为 ${formatBytes(mediaInputDefaultMaxDecodeBytes)}`);
          }
          const response = await uploadPreparedAttachment("/api/upload", prepared, projectId);
          if (!response.ok) throw new Error(await readAttachmentUploadError(response));
          const data = (await response.json()) as { name?: string; path?: string; mimeType?: string };
          if (!data.name || !data.path || !data.mimeType) throw new Error("上传接口返回的数据不完整");
          if (prepared.optimized) optimizedCount += 1;
          uploadedCount += 1;
          if (activeProjectId.value !== projectId) continue;
          const attachmentPath = projectRelativePathForCurrentProject(data.path);
          const inlineText = await readInlineAttachmentTextSnippet(file, data.name, data.mimeType).catch(() => null);
          attachments.value = [
            ...attachments.value,
            {
              id: `${Date.now()}-${data.path}`,
              name: data.name,
              path: attachmentPath,
              mimeType: data.mimeType,
              ...(inlineText ? { textContent: inlineText.text, textTruncated: inlineText.truncated } : {})
            }
          ];
        } catch (error) {
          failures.push(`${file.name || "未命名文件"}：${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (uploadedCount > 0 && activeProjectId.value === projectId) void refreshProjectFiles();
      if (activeProjectId.value !== projectId) return;
      if (failures.length > 0) {
        const detail = failures.slice(0, 3).join("；");
        const remaining = failures.length > 3 ? `；另有 ${failures.length - 3} 个失败` : "";
        notice.value = uploadedCount > 0
          ? `已添加 ${uploadedCount} 个附件，${failures.length} 个失败：${detail}${remaining}`
          : `附件上传失败：${detail}${remaining}`;
        return;
      }
      notice.value = optimizedCount > 0
        ? `已添加 ${uploadedCount} 个附件，已压缩 ${optimizedCount} 张图片。`
        : `已添加 ${uploadedCount} 个附件。`;
    }

    function handleAttachmentPaste(event: ClipboardEvent) {
      const items = Array.from(event.clipboardData?.items ?? []);
      const files = items
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (files.length === 0) return;
      event.preventDefault();
      void enqueueAttachmentFiles(files);
    }

    function handleAttachmentDragEnter(event: DragEvent) {
      if (!hasDraggedFiles(event)) return;
      isAttachmentDragActive.value = true;
    }

    function handleAttachmentDragOver(event: DragEvent) {
      if (!hasDraggedFiles(event)) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      isAttachmentDragActive.value = true;
    }

    function handleAttachmentDragLeave(event: DragEvent) {
      const currentTarget = event.currentTarget;
      const relatedTarget = event.relatedTarget;
      if (
        currentTarget instanceof HTMLElement
        && relatedTarget instanceof Node
        && currentTarget.contains(relatedTarget)
      ) return;
      isAttachmentDragActive.value = false;
    }

    async function handleAttachmentDrop(event: DragEvent) {
      isAttachmentDragActive.value = false;
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      await enqueueAttachmentFiles(files);
    }

    function removeAttachment(id: string) {
      attachments.value = attachments.value.filter((attachment) => attachment.id !== id);
    }

    function attachmentImageSrc(attachment: Attachment): string {
      if (!attachment.mimeType.startsWith("image/")) return "";
      return resolveMediaUrl(attachment.path, activeProjectId.value, activeProject.value.path);
    }

    function readDraftValue() {
      const inputValue = draftInput.value?.value;
      if (typeof inputValue === "string" && inputValue !== draft.value) {
        draft.value = inputValue;
      }
      return draft.value;
    }

    function captureComposerDraft(): ComposerDraftSnapshot {
      return {
        text: readDraftValue(),
        attachments: attachments.value.map((attachment) => ({ ...attachment })),
        editTargetId: pendingEditTargetId.value,
        capabilities: selectedCapabilities.value.map((capability) => ({ ...capability, toolSets: [...capability.toolSets] }))
      };
    }

    function applyComposerDraft(snapshot: ComposerDraftSnapshot) {
      const next = cloneComposerDraft(snapshot);
      draft.value = next.text;
      attachments.value = next.attachments;
      pendingEditTargetId.value = next.editTargetId;
      selectedCapabilities.value = next.capabilities;
    }

    function restoreRejectedDraft(sessionId: string, rejected: ComposerDraftSnapshot) {
      if (activeSessionId.value !== sessionId) {
        deferredComposerDrafts.set(sessionId, cloneComposerDraft(rejected));
        return;
      }
      applyComposerDraft(mergeRejectedComposerDraft(rejected, captureComposerDraft()));
    }

    function restoreDeferredDraft(nextSessionId: string, previousSessionId: string) {
      const deferred = deferredComposerDrafts.get(nextSessionId);
      if (!deferred) return;
      const current = captureComposerDraft();
      if (previousSessionId && hasComposerDraft(current)) {
        deferredComposerDrafts.set(previousSessionId, cloneComposerDraft(current));
      }
      deferredComposerDrafts.delete(nextSessionId);
      applyComposerDraft(deferred);
    }

    function clearSubmittedComposerDraft(submitted: ComposerDraftSnapshot) {
      const currentText = readDraftValue();
      if (currentText === submitted.text) {
        draft.value = "";
      } else if (submitted.text && currentText.startsWith(submitted.text)) {
        draft.value = currentText.slice(submitted.text.length).replace(/^\r?\n{1,2}/, "");
      }
      const submittedAttachmentIds = new Set(submitted.attachments.map((attachment) => attachment.id));
      attachments.value = attachments.value.filter((attachment) => !submittedAttachmentIds.has(attachment.id));
      const submittedCapabilityIds = new Set(submitted.capabilities.map((item) => item.id));
      selectedCapabilities.value = selectedCapabilities.value.filter((item) => !submittedCapabilityIds.has(item.id));
    }

    function buildPromptMessage() {
      const message = readDraftValue().trim();
      if (!message && attachments.value.length === 0) return "";
      if (attachments.value.length === 0) return message;
      const attachmentLines = attachments.value
        .map(formatAttachmentForPrompt);
      return `${message}${message ? "\n\n" : ""}${attachmentLines.join("\n")}`;
    }

    async function prepareCapabilitiesForSend(snapshot: ComposerDraftSnapshot): Promise<PreparedCapability[]> {
      if (snapshot.capabilities.length === 0) return [];
      const response = await fetch("/api/capabilities/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: activeProjectId.value,
          capabilityIds: snapshot.capabilities.map((item) => item.id),
          ...(!isBlankSession.value && activeSessionId.value ? { sessionId: activeSessionId.value } : {})
        })
      });
      const data = (await response.json().catch(() => ({}))) as { capabilities?: PreparedCapability[]; enabledPluginIds?: string[]; error?: string };
      if (!response.ok || data.error || !data.capabilities) throw new Error(data.error ?? `HTTP ${response.status}`);
      const prepared = data.capabilities;
      const catalogItems = prepared.map<CapabilityItem>((item) => ({
        id: item.id,
        kind: item.kind,
        label: item.label,
        description: item.description,
        skillName: item.skillName,
        pluginId: item.pluginId,
        pluginEnabled: item.pluginEnabled,
        manualOnly: item.manualOnly,
        toolSets: [...item.toolSets],
        availability: item.availability
      }));
      snapshot.capabilities = catalogItems;
      const enabledPluginIds = new Set(data.enabledPluginIds ?? []);
      const preparedById = new Map(catalogItems.map((item) => [item.id, item]));
      capabilities.value = capabilities.value.map((item) => preparedById.get(item.id)
        ?? (item.pluginId && enabledPluginIds.has(item.pluginId)
          ? { ...item, pluginEnabled: true, availability: item.availability === "plugin-disabled" ? "available" : item.availability }
          : item));
      if (enabledPluginIds.size > 0) {
        resources.value = resources.value.map((resource) => resource.pluginId && enabledPluginIds.has(resource.pluginId)
          ? { ...resource, enabled: true, projectEnabled: true, projectConfigured: true }
          : resource);
        void loadSkills();
      }
      selectedCapabilities.value = catalogItems;
      return prepared;
    }

    function attachPreparedCapabilities(command: Record<string, unknown>, capabilities: PreparedCapability[]): Record<string, unknown> {
      if (capabilities.length === 0) return command;
      return {
        ...command,
        capabilities: capabilities.map((capability) => ({
          id: capability.id,
          kind: capability.kind,
          label: capability.label,
          skillName: capability.skillName,
          toolNames: [...capability.toolNames]
        }))
      };
    }

    async function preparePromptMessageForSend(message: string, promptModel: PromptModelSelection): Promise<PreparedPromptMessage> {
      const matches = collectPromptImageReferenceMatches(message);
      const includeChatImages = promptModel.input.includes("image");
      if (matches.length === 0) {
        const recentMedia = collectRecentMediaReferences();
        return {
          message: appendRecentMediaReferences(message, recentMedia),
          images: [],
          optimizedCount: 0,
          skippedCount: 0,
          recentMediaCount: recentMedia.length
        };
      }

      const replacements: Array<{ start: number; end: number; value: string }> = [];
      const cache = new Map<string, PreparedPromptImageReference | null>();
      const images: PreparedPromptImage[] = [];
      const imageKeys = new Set<string>();
      const optimizedPaths = new Set<string>();
      let skippedCount = 0;

      const prepareReferencePath = async (rawPath: string, includeImagePayload: boolean): Promise<PreparedPromptImageReference | null> => {
        const path = projectRelativePathForCurrentProject(rawPath);
        if (!path || !isReadableProjectImageReference(path)) return null;

        let prepared = cache.get(path);
        if (prepared === undefined) {
          try {
            const optimized = shouldOptimizeReferencedProjectImage(path)
              ? await optimizeReferencedProjectImage(path, basenameForDisplay(path), true)
              : null;
            const replacement = optimized?.relativePath ?? path;
            prepared = {
              path,
              replacement,
              image: includeImagePayload ? await preparePromptImagePayload(replacement) : null,
              optimized: Boolean(optimized?.relativePath && optimized.relativePath !== path),
              skipped: false
            };
          } catch {
            skippedCount += 1;
            prepared = { path, replacement: path, image: null, optimized: false, skipped: true };
          }
          cache.set(path, prepared);
        }
        if (!prepared) return null;
        if (prepared.image) {
          const imageKey = `${prepared.image.mimeType}:${prepared.image.data}`;
          if (!imageKeys.has(imageKey)) {
            imageKeys.add(imageKey);
            images.push(prepared.image);
          }
        }
        if (prepared.optimized) optimizedPaths.add(prepared.replacement);

        return prepared;
      };

      for (const match of matches) {
        const prepared = await prepareReferencePath(match.path, includeChatImages);
        if (!prepared || prepared.replacement === prepared.path) continue;
        replacements.push({
          start: match.start,
          end: match.end,
          value: match.escapeXml ? escapeXmlAttribute(prepared.replacement) : prepared.replacement
        });
      }

      let nextMessage = message;
      for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
        nextMessage = `${nextMessage.slice(0, replacement.start)}${replacement.value}${nextMessage.slice(replacement.end)}`;
      }
      return {
        message: nextMessage,
        images,
        optimizedCount: optimizedPaths.size,
        skippedCount,
        recentMediaCount: 0
      };
    }

    function collectRecentMediaReferences(maxItems = recentMediaReferenceMaxItems, maxTurns = recentMediaReferenceMaxTurns): RecentMediaReference[] {
      const refs: RecentMediaReference[] = [];
      const seen = new Set<string>();
      const pushRef = (kind: RecentMediaReference["kind"], path: string) => {
        const normalizedPath = normalizeRecentMediaPath(path);
        if (!normalizedPath) return;
        const key = `${kind}:${normalizedPath.toLowerCase()}`;
        if (seen.has(key)) return;
        seen.add(key);
        refs.push({ kind, path: normalizedPath, name: basenameForDisplay(normalizedPath) });
      };

      let userTurns = 0;
      for (let index = messages.value.length - 1; index >= 0 && refs.length < maxItems && userTurns < maxTurns; index -= 1) {
        const messageItem = messages.value[index];
        if (messageCanProvideRecentMedia(messageItem)) {
          for (const block of messageDisplayBlocks(messageItem)) {
            if (refs.length >= maxItems) break;
            if (block.type === "image") pushRef("image", mediaReferencePathForBlock(block, activeProject.value.path));
            if (block.type === "video") pushRef("video", mediaReferencePathForBlock(block, activeProject.value.path));
          }
          if (refs.length < maxItems) {
            for (const ref of extractRecentMediaReferencesFromText(messageItem.text || "")) {
              if (refs.length >= maxItems) break;
              pushRef(ref.kind, ref.path);
            }
          }
        }
        if (messageItem.role === "user") userTurns += 1;
      }
      return refs;
    }

    function normalizeRecentMediaPath(path: string): string {
      const value = path.trim();
      if (!value || /^(?:data:|blob:)/i.test(value)) return "";
      if (/^https?:\/\//i.test(value)) return isImageMediaPath(value) || isVideoMediaPath(value) ? value : "";
      const relativePath = mediaProjectRelativePath(value, activeProject.value.path);
      return isImageMediaPath(relativePath) || isVideoMediaPath(relativePath) ? relativePath : "";
    }

    function appendRecentMediaReferences(message: string, refs: RecentMediaReference[]): string {
      if (refs.length === 0) return message;
      const lines = refs.map((ref, index) => `${index + 1}. ${ref.kind} ${ref.path}`);
      const manifest = [
        "<recent_media>",
        `最近 ${recentMediaReferenceMaxTurns} 轮内的媒体按新到旧列出，最多 ${recentMediaReferenceMaxItems} 个。用户说“这个图/上一张/刚才的图/它”时优先使用 #1；图生图/图生视频把对应路径放入 inputImagePaths。`,
        ...lines,
        "</recent_media>"
      ].join("\n");
      return `${message}${message.trim() ? "\n\n" : ""}${manifest}`;
    }

    function collectPromptImageReferenceMatches(message: string): PromptImageReferenceMatch[] {
      const refs: PromptImageReferenceMatch[] = [];
      for (const match of message.matchAll(/(^|\n)([^\S\n]*)@([^\r\n]+)/g)) {
        const pathPart = match[3] ?? "";
        const path = pathPart.trim();
        if (!path) continue;
        const pathStartOffset = pathPart.indexOf(path);
        const start = match.index + (match[1]?.length ?? 0) + (match[2]?.length ?? 0) + 1 + Math.max(0, pathStartOffset);
        refs.push({ path, start, end: start + path.length, escapeXml: false });
      }
      for (const match of message.matchAll(/<file\s+name="([^"]+)"/g)) {
        const rawPath = match[1] ?? "";
        const path = unescapeXmlAttribute(rawPath).trim();
        if (!path) continue;
        const rawStart = match.index + match[0].indexOf(rawPath);
        refs.push({ path, start: rawStart, end: rawStart + rawPath.length, escapeXml: true });
      }
      return refs;
    }

    async function preparePromptImagePayload(sourcePath: string): Promise<PreparedPromptImage> {
      const response = await fetch(`/api/file-download?projectId=${encodeURIComponent(activeProjectId.value)}&path=${encodeURIComponent(sourcePath)}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const file = new File([blob], basenameForDisplay(sourcePath), { type: blob.type || "application/octet-stream" });
      const result: PreparedPromptImage = {
        type: "image",
        data: await readFileAsBase64(file),
        mimeType: file.type || "application/octet-stream"
      };
      if (estimateBase64DecodedBytes(result.data) > preparedPromptImageMaxBytes) {
        throw new Error(`image payload exceeds ${Math.round(preparedPromptImageMaxBytes / 1024 / 1024)}MB`);
      }
      return result;
    }

    function formatPreparedPromptNotice(preparedMessage: PreparedPromptMessage, base: string): string {
      const parts: string[] = [];
      if (preparedMessage.optimizedCount > 0) parts.push(`已压缩 ${preparedMessage.optimizedCount} 张引用图`);
      if (preparedMessage.skippedCount > 0) parts.push(`跳过 ${preparedMessage.skippedCount} 张无法读取的引用图`);
      if (preparedMessage.recentMediaCount > 0) parts.push(`已附带最近 ${preparedMessage.recentMediaCount} 个媒体路径`);
      return parts.length > 0 ? `${parts.join("，")}，${base}` : base;
    }

    function attachPreparedImages<T extends Record<string, unknown>>(
      command: T,
      preparedMessage: PreparedPromptMessage
    ): T & { images?: PreparedPromptImage[] } {
      if (preparedMessage.images.length === 0) return command;
      return { ...command, images: preparedMessage.images };
    }

    function isProjectFileExpanded(file: ProjectFile) {
      return expandedProjectFilePaths.value[file.path] ?? shouldProjectFileExpandByDefault(file);
    }

    function toggleProjectFile(file: ProjectFile) {
      if (file.type !== "folder") return;
      expandedProjectFilePaths.value = {
        ...expandedProjectFilePaths.value,
        [file.path]: !isProjectFileExpanded(file)
      };
    }

    function handleProjectFileClick(file: ProjectFile) {
      if (file.type === "folder") {
        toggleProjectFile(file);
        return;
      }
      void previewProjectFile(file);
    }

    async function referenceProjectEntry(file: ProjectFile) {
      const kind = file.type === "folder" ? "文件夹" : "文件";
      await referenceProjectPath(file.path, `${kind} ${file.name}`);
    }

    async function referenceProjectPath(path: string, name: string) {
      appendProjectReference(path, `已引用 ${name}。`);
    }

    function canReferenceMediaBlock(block: ChatMessageBlock): boolean {
      return mediaReferencePathForBlock(block, activeProject.value.path).length > 0;
    }

    function referenceMediaBlock(block: ChatMessageBlock) {
      const path = mediaReferencePathForBlock(block, activeProject.value.path);
      if (!path) return;
      appendProjectReference(path, `已引用 ${basenameForDisplay(path)}。`);
    }

    function appendProjectReference(path: string, message: string) {
      const prefix = draft.value.trimEnd() ? "\n" : "";
      draft.value = `${draft.value.trimEnd()}${prefix}@${path}`;
      notice.value = message;
      void nextTick(() => {
        resizeDraftInput();
        draftInput.value?.focus();
      });
    }

    function shouldOptimizeReferencedProjectImage(path: string): boolean {
      const normalized = path.replace(/\\/g, "/");
      if (/^(?:https?:|data:|blob:)/i.test(normalized)) return false;
      return isImageMediaPath(normalized) && !normalized.startsWith(".pi/tmp/");
    }

    function isReadableProjectImageReference(path: string): boolean {
      const normalized = path.replace(/\\/g, "/");
      if (/^(?:https?:|data:|blob:)/i.test(normalized)) return false;
      return isImageMediaPath(normalized);
    }

    function projectRelativePathForCurrentProject(path: string): string {
      return mediaProjectRelativePath(path, activeProject.value.path) || path;
    }

    async function optimizeReferencedProjectImage(path: string, name: string, force = false): Promise<{ name: string; relativePath: string } | null> {
      const response = await fetch(`/api/file-download?projectId=${encodeURIComponent(activeProjectId.value)}&path=${encodeURIComponent(path)}`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const sourceFile = new File([blob], name, { type: blob.type || "application/octet-stream" });
      const prepared = await prepareAttachmentFileForUpload(sourceFile, force);
      if (!prepared.optimized) return null;
      const uploadResponse = await uploadPreparedAttachment("/api/upload-temp", prepared, activeProjectId.value);
      const data = (await uploadResponse.json().catch(() => ({}))) as { name?: string; relativePath?: string; error?: string };
      if (!uploadResponse.ok || data.error || !data.name || !data.relativePath) {
        throw new Error(data.error ?? `HTTP ${uploadResponse.status}`);
      }
      return { name: data.name, relativePath: data.relativePath };
    }

    async function previewProjectFile(file: ProjectFile) {
      openFileWorkspace(file);
    }


    function openImageViewer(next: Omit<ImageViewerState, "naturalWidth" | "naturalHeight" | "zoom" | "fitMode">) {
      imageViewer.value = {
        ...next,
        naturalWidth: 0,
        naturalHeight: 0,
        zoom: 1,
        fitMode: true
      };
    }

    function openMessageImage(block: ImageMessageBlock, projectId?: string, projectPath?: string) {
      const src = messageImageSrc(block, projectId, projectPath);
      if (!src) return;
      const path = mediaReferencePathForBlock(block, projectPath);
      openImageViewer({
        src,
        downloadUrl: src,
        name: basenameForDisplay(stripMediaUrlSuffix(path)) || "图片附件",
        path,
        mimeType: messageImageMimeType(block, path),
        size: null
      });
    }


    function closeImageViewer() {
      imageViewer.value = null;
    }

    function handleImageViewerLoad(event: Event) {
      const viewer = imageViewer.value;
      const image = event.currentTarget;
      if (!viewer || !(image instanceof HTMLImageElement)) return;
      viewer.naturalWidth = image.naturalWidth;
      viewer.naturalHeight = image.naturalHeight;
      void nextTick(fitImageViewer);
    }

    function fitImageViewer() {
      const viewer = imageViewer.value;
      const viewport = imageViewerViewport.value;
      if (!viewer?.naturalWidth || !viewer.naturalHeight || !viewport) return;
      const availableWidth = Math.max(1, viewport.clientWidth - 48);
      const availableHeight = Math.max(1, viewport.clientHeight - 48);
      viewer.zoom = clampImageViewerZoom(Math.min(1, availableWidth / viewer.naturalWidth, availableHeight / viewer.naturalHeight));
      viewer.fitMode = true;
      viewport.scrollTo({ top: 0, left: 0 });
    }

    function showImageAtActualSize() {
      const viewer = imageViewer.value;
      if (!viewer) return;
      viewer.zoom = 1;
      viewer.fitMode = false;
    }

    function zoomImageViewer(factor: number) {
      const viewer = imageViewer.value;
      if (!viewer) return;
      viewer.zoom = clampImageViewerZoom(viewer.zoom * factor);
      viewer.fitMode = false;
    }

    function handleImageViewerWheel(event: WheelEvent) {
      const viewer = imageViewer.value;
      const viewport = imageViewerViewport.value;
      const image = imageViewerImage.value;
      if (!viewer || !viewport || !image) return;
      const before = image.getBoundingClientRect();
      const imageX = before.width > 0 ? (event.clientX - before.left) / before.width : 0.5;
      const imageY = before.height > 0 ? (event.clientY - before.top) / before.height : 0.5;
      const nextZoom = clampImageViewerZoom(viewer.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
      if (nextZoom === viewer.zoom) return;
      viewer.zoom = nextZoom;
      viewer.fitMode = false;
      void nextTick(() => {
        const after = imageViewerImage.value?.getBoundingClientRect();
        if (!after) return;
        viewport.scrollLeft += after.left + imageX * after.width - event.clientX;
        viewport.scrollTop += after.top + imageY * after.height - event.clientY;
      });
    }

    function handleImageViewerKeydown(event: KeyboardEvent) {
      if (!imageViewer.value) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeImageViewer();
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomImageViewer(1.2);
      } else if (event.key === "-") {
        event.preventDefault();
        zoomImageViewer(1 / 1.2);
      } else if (event.key === "0") {
        event.preventDefault();
        fitImageViewer();
      } else if (event.key === "1") {
        event.preventDefault();
        showImageAtActualSize();
      }
    }

    function handleImageViewerResize() {
      workspaceWidth.value = window.innerWidth;
      if (imageViewer.value?.fitMode) fitImageViewer();
    }


    async function saveExecutionPolicySettings() {
      if (!activeProjectId.value || isSavingExecutionPolicy.value) return;
      const projectId = activeProjectId.value;
      isSavingExecutionPolicy.value = true;
      try {
        const response = await fetch("/api/project-runtime-settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            directoryRestriction: directoryRestriction.value,
            executionProfile: executionProfile.value,
            approvalMode: approvalMode.value
          })
        });
        const data = (await response.json().catch(() => ({}))) as Partial<ConfigSummary> & { error?: string };
        if (!response.ok || data.error || !data.directoryRestriction || !data.executionProfile || !data.approvalMode) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        if (projectId !== activeProjectId.value) return;
        executionPolicyRevision++; executionPolicyDirty.value = false;
        executionProfile.value = data.executionProfile;
        approvalMode.value = data.approvalMode;
        directoryRestriction.value = data.directoryRestriction;
        if (configSummary.value) {
          configSummary.value = { ...configSummary.value, directoryRestriction: data.directoryRestriction, executionProfile: data.executionProfile, approvalMode: data.approvalMode };
        }
        notice.value = "当前项目的访问范围和 AI 操作权限已保存。";
      } catch (error) {
        if (projectId === activeProjectId.value) notice.value = `AI 操作权限保存失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        isSavingExecutionPolicy.value = false;
      }
    }

    function markExecutionPolicyDirty() { executionPolicyDirty.value = true; executionPolicyRevision++; }

    async function applyToolPreset(presetId: ToolPresetId) {
      const preset = toolPresetOptions.find((item) => item.id === presetId);
      if (!preset) return;
      const toolNames = [...preset.tools];
      selectedToolPreset.value = preset.id;
      tools.value = applyToolSelection(tools.value, toolNames);
      await applyToolNames(toolNames, `工具预设已切换为：${preset.label}。`);
    }

    async function applyToolNames(toolNames: string[], successMessage: string) {
      const sid = activeSessionId.value;
      if (!sid || isBlankSession.value) {
        isToolPresetOpen.value = false;
        notice.value = successMessage;
        return;
      }
      try {
        const data = await sendAgentCommand<ToolEntry[] | { tools?: ToolEntry[] }>(sid, { type: "set_tools", toolNames });
        const nextTools = normalizeToolEntries(data);
        tools.value = nextTools.length > 0 ? nextTools : applyToolSelection(tools.value, toolNames);
        selectedToolPreset.value = inferToolPreset(tools.value);
      } catch (error) {
        notice.value = `工具预设设置失败：${error instanceof Error ? error.message : String(error)}`;
        selectedToolPreset.value = inferToolPreset(tools.value);
        return;
      }
      isToolPresetOpen.value = false;
      notice.value = successMessage;
    }

    async function toggleSkillModelInvocation(skill: SkillItem) {
      if (!skillCanToggleModelInvocation(skill)) {
        skillError.value = "系统内置 Skill 不能在这里直接修改；如需调整，请复制到全局或项目 Skill 后再改。";
        return;
      }
      skillTogglePath.value = skill.filePath;
      skillError.value = "";
      const nextDisabled = !skill.disableModelInvocation;
      try {
        const response = await fetch("/api/skills", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filePath: skill.filePath, disableModelInvocation: nextDisabled })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        skills.value = skills.value.map((item) =>
          item.filePath === skill.filePath ? { ...item, disableModelInvocation: nextDisabled } : item
        );
        notice.value = nextDisabled ? "已从模型提示词隐藏该 Skill。" : "已允许模型自动看到该 Skill。";
      } catch (error) {
        skillError.value = error instanceof Error ? error.message : String(error);
      } finally {
        skillTogglePath.value = "";
      }
    }

    async function searchSkills() {
      const query = skillSearchQuery.value.trim();
      if (!query) return;
      isSearchingSkills.value = true;
      skillSearchError.value = "";
      skillSearchResults.value = [];
      try {
        const response = await fetch("/api/skills/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query, limit: 30 })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { results?: Array<{ package: string; installs: string; url: string }> };
        skillSearchResults.value = data.results ?? [];
        if (skillSearchResults.value.length === 0) skillSearchError.value = "没有搜到匹配的 Skill。";
      } catch (error) {
        skillSearchError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isSearchingSkills.value = false;
      }
    }

    async function installSkillPackage(result: { package: string }) {
      installingSkillPackage.value = result.package;
      skillSearchError.value = "";
      try {
        const response = await fetch("/api/skills/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ package: result.package, scope: skillInstallScope.value, projectId: activeProjectId.value })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        skillAddMode.value = false;
        skillPluginMode.value = false;
        await loadSkills();
        notice.value = `已安装 Skill：${result.package}`;
      } catch (error) {
        skillSearchError.value = error instanceof Error ? error.message : String(error);
      } finally {
        installingSkillPackage.value = "";
      }
    }

    function resetResourceImportPreview() {
      resourceImportPreview.value = null;
      resourceImportOverwrite.value = false;
      resourceImportError.value = "";
    }

    function setResourceImportKind(kind: ResourceImportKind) {
      resourceImportKind.value = kind;
      resetResourceImportPreview();
    }

    function setResourceImportScope(scope: ResourceImportScope) {
      resourceImportScope.value = scope;
      resetResourceImportPreview();
    }

    async function previewResourceImport() {
      if (!activeProjectId.value) return;
      const sourcePath = resourceImportPath.value.trim();
      if (!sourcePath) {
        resourceImportError.value = "先填写本地来源路径。";
        return;
      }
      isPreviewingResourceImport.value = true;
      resourceImportError.value = "";
      resourceImportPreview.value = null;
      resourceImportOverwrite.value = false;
      try {
        const response = await fetch("/api/resources/import/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            kind: resourceImportKind.value,
            scope: resourceImportScope.value,
            sourcePath
          })
        });
        const data = (await response.json()) as { preview?: ResourceImportPreview; error?: string };
        if (!response.ok || !data.preview) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        resourceImportPreview.value = data.preview;
        resourceImportOverwrite.value = false;
      } catch (error) {
        resourceImportError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isPreviewingResourceImport.value = false;
      }
    }

    async function applyResourceImport() {
      if (!activeProjectId.value || !resourceImportPreview.value) return;
      if (resourceImportPreview.value.exists && !resourceImportOverwrite.value) {
        resourceImportError.value = "目标已存在，勾选覆盖后再导入。";
        return;
      }
      isApplyingResourceImport.value = true;
      resourceImportError.value = "";
      try {
        const response = await fetch("/api/resources/import/apply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            kind: resourceImportPreview.value.kind,
            scope: resourceImportPreview.value.scope,
            sourcePath: resourceImportPreview.value.sourcePath,
            overwrite: resourceImportOverwrite.value
          })
        });
        const data = (await response.json()) as {
          preview?: ResourceImportPreview;
          resources?: ResourceItem[];
          skills?: SkillItem[];
          error?: string;
          transaction?: PluginTransactionSummary;
        };
        if (!response.ok || !data.preview) {
          throw new Error(formatPluginTransactionError(data.error ?? `HTTP ${response.status}`, data.transaction));
        }
        resources.value = data.resources ?? resources.value;
        skills.value = data.skills ?? skills.value;
        resetExtensionDrafts();
        if (data.preview.kind === "app") {
          extensionTab.value = "apps"; skillPluginMode.value = false; skillAddMode.value = false;
          await loadApps(); selectedAppKey.value = apps.value.find(app => app.packageId === data.preview?.id)?.key ?? "";
        } else if (data.preview.kind === "plugin") {
          extensionTab.value = "plugins";
          skillPluginMode.value = true;
          skillAddMode.value = false;
          selectedSkillPath.value = "";
          selectedExtensionPath.value = data.preview.targetPath;
        } else {
          extensionTab.value = "skills";
          skillPluginMode.value = false;
          skillAddMode.value = false;
          selectedSkillPath.value = data.preview.detailPath;
        }
        resourceImportPreview.value = null;
        resourceImportPath.value = "";
        resourceImportOverwrite.value = false;
        await Promise.all([loadSkills(), loadResources(), loadTools(), loadRuntimeState()]);
        notice.value = `已导入${data.preview.kind === "plugin" ? "插件" : "Skill"}：${data.preview.name}`;
      } catch (error) {
        resourceImportError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isApplyingResourceImport.value = false;
      }
    }

    function resetExtensionDrafts() {
      const next: Record<string, ExtensionDraft> = {};
      for (const resource of extensionResources.value) {
        next[resource.path] = {
          globalEnabled: resource.globalEnabled ?? false,
          projectEnabled: resource.projectConfigured ? resource.projectEnabled ?? false : null,
          globalConfig: cloneConfig(resource.config?.globalEffective ?? resource.config?.global ?? {}),
          projectConfig: cloneConfig(resource.config?.effective ?? resource.config?.project ?? {})
        };
      }
      extensionDrafts.value = next;
      if (!selectedExtensionPath.value && extensionResources.value.length > 0) {
        selectedExtensionPath.value = extensionResources.value[0].path;
      }
      extensionPanelNeedsReload.value = false;
      extensionSaveStatus.value = "";
    }

    function extensionDraft(resource: ResourceItem): ExtensionDraft {
      return extensionDrafts.value[resource.path] ?? {
        globalEnabled: resource.globalEnabled ?? false,
        projectEnabled: resource.projectConfigured ? resource.projectEnabled ?? false : null,
        globalConfig: cloneConfig(resource.config?.globalEffective ?? resource.config?.global ?? {}),
        projectConfig: cloneConfig(resource.config?.effective ?? resource.config?.project ?? {})
      };
    }

    function extensionDraftChanged(resource: ResourceItem) {
      const draft = extensionDraft(resource);
      const originalProjectEnabled = resource.projectConfigured ? resource.projectEnabled ?? false : null;
      return (extensionCanUseGlobalScope(resource) && draft.globalEnabled !== (resource.globalEnabled ?? false)) ||
        draft.projectEnabled !== originalProjectEnabled ||
        (extensionCanUseGlobalScope(resource) && !sameJsonObject(draft.globalConfig, resource.config?.globalEffective ?? resource.config?.global ?? {})) ||
        !sameJsonObject(draft.projectConfig, resource.config?.effective ?? resource.config?.project ?? {});
    }

    function extensionGlobalEnabled(resource: ResourceItem) {
      return extensionDraft(resource).globalEnabled;
    }

    function extensionProjectEnabled(resource: ResourceItem) {
      return extensionEffectiveEnabled(resource);
    }

    function extensionEffectiveEnabled(resource: ResourceItem) {
      const draft = extensionDraft(resource);
      return draft.projectEnabled ?? draft.globalEnabled;
    }

    function toggleExtensionResource(resource: ResourceItem, targetScope: "global" | "project") {
      extensionError.value = "";
      extensionSaveStatus.value = "";
      if (targetScope === "global" && !extensionCanUseGlobalScope(resource)) {
        extensionError.value = "项目插件只能在当前项目启用。";
        return;
      }
      const draft = extensionDraft(resource);
      const nextProjectEnabled = draft.projectEnabled === null ? !draft.globalEnabled : !draft.projectEnabled;
      extensionDrafts.value = {
        ...extensionDrafts.value,
        [resource.path]: {
          ...draft,
          [targetScope === "global" ? "globalEnabled" : "projectEnabled"]:
            targetScope === "global" ? !draft.globalEnabled : nextProjectEnabled
        }
      };
    }

    function selectExtensionResource(resource: ResourceItem) {
      selectedExtensionPath.value = resource.path;
      extensionConfigGroupId.value = "";
      extensionAdvancedOpen.value = false;
      if (!extensionCanUseGlobalScope(resource)) {
        extensionConfigScope.value = "project";
      }
      skillPluginMode.value = true;
      skillAddMode.value = false;
      selectedSkillPath.value = "";
    }

    function extensionConfigPanelUrl(resource: ResourceItem): string {
      if (!activeProjectId.value || !resource.manifest?.configPanel) return "";
      const params = new URLSearchParams({
        projectId: activeProjectId.value,
        path: resource.path,
        theme: isDarkMode.value ? "dark" : "light"
      });
      return `/api/extensions/config-panel?${params.toString()}`;
    }

    function extensionConfigPanelHeight(resource: ResourceItem): string {
      const height = resource.manifest?.configPanel?.height;
      return `${typeof height === "number" && Number.isFinite(height) ? Math.max(180, height) : 260}px`;
    }

    function updateExtensionConfigField(field: PluginSchemaField, event: Event) {
      const input = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      const value = readPluginFieldInputValue(field, input);
      updateExtensionConfigFieldValue(field, value);
    }

    function updateExtensionConfigFieldValue(field: PluginSchemaField, value: unknown) {
      const resource = selectedExtension.value;
      if (!resource) return;
      const draft = extensionDraft(resource);
      const scope = extensionConfigScopeFor(resource);
      const targetConfig = scope === "global" ? draft.globalConfig : draft.projectConfig;
      const nextConfig = setNestedConfigValue(targetConfig, field.path, value);
      extensionDrafts.value = {
        ...extensionDrafts.value,
        [resource.path]: {
          ...draft,
          [scope === "global" ? "globalConfig" : "projectConfig"]: nextConfig
        }
      };
    }

    function updatePluginPrimaryModelField(field: PluginSchemaField, event: Event) {
      const input = event.target as HTMLSelectElement;
      updateExtensionConfigFieldValue(field, input.value);
    }

    function updatePluginFallbackModelField(field: PluginSchemaField, value: string, event: Event) {
      const input = event.target as HTMLInputElement;
      const selected = splitPluginModelPatterns(pluginConfigFieldTextValue(field));
      const next = input.checked
        ? [...selected.filter((item) => item !== value), value]
        : selected.filter((item) => item !== value);
      updateExtensionConfigFieldValue(field, next.join("、"));
    }

    function pluginModelOptionsForSelectedField(field: PluginSchemaField) {
      const kind = field.modelKind ?? "chat";
      const options = kind === "chat"
        ? pluginModelOptions.value
        : pluginCapabilityModelOptions.value.filter((option) => option.kind === kind);
      return pluginModelOptionsForField(field, options);
    }

    function pluginFallbackModelSummary(field: PluginSchemaField) {
      const selected = splitPluginModelPatterns(pluginConfigFieldTextValue(field));
      if (selected.length === 0) return "未选择备用模型";
      const labelByValue = new Map(pluginModelOptionsForSelectedField(field).map((option) => [option.value, option.label]));
      const labels = selected.map((value) => labelByValue.get(value) ?? value);
      return labels.length <= 2 ? labels.join("、") : `已选 ${labels.length} 个：${labels.slice(0, 2).join("、")}...`;
    }

    function pluginEnumLabel(field: PluginSchemaField, value: string) {
      return field.enumLabels[value] ?? value;
    }

    function pluginItemEnumLabel(field: PluginSchemaField, value: string) {
      return field.itemEnumLabels[value] ?? value;
    }

    function pluginArrayEnumSelected(field: PluginSchemaField, value: string) {
      return Array.isArray(field.value) && field.value.includes(value);
    }

    function updatePluginArrayEnumField(field: PluginSchemaField, value: string, event: Event) {
      const input = event.target as HTMLInputElement;
      const selected = Array.isArray(field.value) ? field.value.filter((item): item is string => typeof item === "string") : [];
      const next = input.checked
        ? [...selected.filter((item) => item !== value), value]
        : selected.filter((item) => item !== value);
      updateExtensionConfigFieldValue(field, next);
    }

    function pluginModelOptionLabel(option: ModelPatternOption) {
      return `${option.label} · ${option.providerLabel || option.provider}`;
    }

    function handleExtensionConfigPanelMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const data = event.data as unknown;
      if (!isRecord(data)) return;
      if (data.type === "pinory:app-config-dirty") {
        const app = selectedApp.value;
        if (app && data.packageId === app.packageId) { appPanelNeedsReload.value = true; appSaveStatus.value = "待保存并重载"; }
        return;
      }
      if (data.type === "pinory:extension-config-dirty" || data.type === "piagentui:extension-config-dirty") {
        const resource = selectedExtension.value;
        if (!resource || data.path !== resource.path) return;
        extensionPanelNeedsReload.value = true;
        extensionSaveStatus.value = "待保存并重载";
        return;
      }
      if (data.type !== "pinory:extension-config-group" && data.type !== "piagentui:extension-config-group") return;
      const resource = selectedExtension.value;
      if (!resource || data.path !== resource.path || typeof data.groupId !== "string") return;
      if (!extensionConfigGroups.value.some((group) => group.id === data.groupId)) return;
      extensionConfigGroupId.value = data.groupId;
      extensionAdvancedOpen.value = false;
    }

    function toggleSecretField(path: string) {
      visibleSecretFields.value = {
        ...visibleSecretFields.value,
        [path]: !visibleSecretFields.value[path]
      };
    }

    async function saveExtensionChanges() {
      if (!activeProjectId.value || !hasExtensionDraftChanges.value) return;
      isSavingExtensions.value = true;
      extensionTogglePath.value = "";
      extensionError.value = "";
      extensionSaveStatus.value = "";
      try {
        const changes = extensionResources.value.flatMap((resource) => {
          const draft = extensionDraft(resource);
          const result: Array<{ path: string; enabled: boolean; targetScope: "global" | "project" }> = [];
          if (extensionCanUseGlobalScope(resource) && draft.globalEnabled !== (resource.globalEnabled ?? false)) {
            result.push({ path: resource.path, enabled: draft.globalEnabled, targetScope: "global" });
          }
          const originalProjectEnabled = resource.projectConfigured ? resource.projectEnabled ?? false : null;
          if (draft.projectEnabled !== null && draft.projectEnabled !== originalProjectEnabled) {
            result.push({ path: resource.path, enabled: draft.projectEnabled, targetScope: "project" });
          }
          return result;
        });
        const configPatches = extensionResources.value.flatMap((resource) => {
          const draft = extensionDraft(resource);
          const result: Array<{ path: string; config: Record<string, unknown>; targetScope: "global" | "project" }> = [];
          if (extensionCanUseGlobalScope(resource) && !sameJsonObject(draft.globalConfig, resource.config?.globalEffective ?? resource.config?.global ?? {})) {
            result.push({ path: resource.path, config: draft.globalConfig, targetScope: "global" });
          }
          if (!sameJsonObject(draft.projectConfig, resource.config?.effective ?? resource.config?.project ?? {})) {
            result.push({ path: resource.path, config: draft.projectConfig, targetScope: "project" });
          }
          return result;
        });
        const response = await fetch("/api/extensions", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            changes,
            configPatches,
            reload: extensionPanelNeedsReload.value
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as {
          resources?: ResourceItem[];
          mcpToolCache?: Array<{ pluginId: string; serverName: string; success: boolean; stale?: boolean; error?: string }>;
        };
        resources.value = data.resources ?? [];
        resetExtensionDrafts();
        await Promise.all([loadSkills(), loadTools()]);
        if (activeSessionId.value && !isBlankSession.value) {
          await sendAgentCommand(activeSessionId.value, { type: "get_state" });
          connectEvents(activeSessionId.value);
          await loadRuntimeState();
        } else {
          await loadRuntimeState();
        }
        const failedMcpRefreshes = (data.mcpToolCache ?? []).filter((item) => !item.success);
        if (failedMcpRefreshes.length > 0) {
          const detail = failedMcpRefreshes.map((item) => `${item.pluginId}/${item.serverName}: ${item.error ?? "刷新失败"}${item.stale ? "（仍保留旧缓存）" : ""}`).join("；");
          extensionError.value = `插件设置已保存，但 MCP 工具清单刷新失败：${detail}`;
          extensionSaveStatus.value = "已保存，MCP 刷新失败";
          notice.value = extensionError.value;
        } else {
          extensionSaveStatus.value = "已保存并重载";
          notice.value = "插件设置已保存并重载。";
        }
      } catch (error) {
        extensionError.value = error instanceof Error ? error.message : String(error);
        extensionSaveStatus.value = "保存失败";
      } finally {
        isSavingExtensions.value = false;
      }
    }

    function skillSourceLabel(skill: SkillItem) {
      if (skill.sourceInfo.scope === "project") return "项目";
      if (skill.sourceInfo.scope === "user") return "全局";
      if (skill.sourceInfo.scope === "builtin") return "内置";
      return "路径";
    }

    function skillCanToggleModelInvocation(skill: SkillItem) {
      return skill.sourceInfo.scope !== "builtin";
    }

    function skillToggleTitle(skill: SkillItem) {
      if (!skillCanToggleModelInvocation(skill)) return "系统内置 Skill 只读，不能直接修改";
      return skill.disableModelInvocation ? "允许模型自动看到该 Skill" : "从模型提示词隐藏该 Skill";
    }

    function resourceScopeLabel(scope: ResourceItem["scope"]) {
      if (scope === "project") return "项目";
      if (scope === "global") return "全局";
      return "内置";
    }

    function extensionLevelLabel(resource: ResourceItem) {
      if (resource.extensionLevel === "project") return "项目插件";
      if (resource.extensionLevel === "global") return "全局插件";
      return "系统插件";
    }

    function extensionCanUseGlobalScope(resource: ResourceItem) {
      return resource.canEnableGlobally !== false;
    }

    function extensionConfigScopeFor(resource: ResourceItem): PluginConfigScope {
      return extensionCanUseGlobalScope(resource) ? extensionConfigScope.value : "project";
    }

    function extensionStatusLabel(resource: ResourceItem) {
      const draft = extensionDraft(resource);
      const prefix = extensionDraftChanged(resource) ? "待保存：" : "";
      if (!extensionCanUseGlobalScope(resource)) {
        return prefix + (draft.projectEnabled ? "本项目启用" : "本项目停用");
      }
      if (draft.projectEnabled === true) return prefix + "本项目启用";
      if (draft.projectEnabled === false) return prefix + "本项目停用";
      if (draft.globalEnabled) return prefix + "继承全局启用";
      return prefix + "未启用";
    }

    function shortPath(path: string) {
      const normalized = path.replace(/\\/g, "/");
      const projectPath = activeProject.value.path.replace(/[\\/]+$/, "");
      if (isSameOrChildDisplayPath(normalized, projectPath)) {
        return `.${normalized.slice(projectPath.length).replace(/\\/g, "/")}`;
      }
      const agentPath = configSummary.value?.agentDir.replace(/[\\/]+$/, "");
      if (agentPath && isSameOrChildDisplayPath(normalized, agentPath)) {
        return `~/.pi${normalized.slice(agentPath.length).replace(/\\/g, "/")}`;
      }
      return normalized;
    }

    async function uninstallExtensionResource(resource: ResourceItem) {
      if (!activeProjectId.value || !resource.canUninstall) return;
      if (!window.confirm(`卸载插件“${resource.name}”？`)) return;
      isSavingExtensions.value = true;
      extensionError.value = "";
      try {
        const response = await fetch("/api/resources/uninstall", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: activeProjectId.value, path: resource.path })
        });
        const data = (await response.json()) as { resources?: ResourceItem[]; error?: string; transaction?: PluginTransactionSummary };
        if (!response.ok) throw new Error(formatPluginTransactionError(data.error ?? `HTTP ${response.status}`, data.transaction));
        resources.value = data.resources ?? [];
        resetExtensionDrafts();
        selectedExtensionPath.value = extensionResources.value[0]?.path ?? "";
        await Promise.all([loadSkills(), loadTools(), loadRuntimeState()]);
        notice.value = `已卸载插件：${resource.name}`;
      } catch (error) {
        extensionError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isSavingExtensions.value = false;
      }
    }

    function isSameOrChildDisplayPath(path: string, root: string): boolean {
      const normalizedPath = trimDisplayPath(path).replace(/\\/g, "/");
      const normalizedRoot = trimDisplayPath(root).replace(/\\/g, "/");
      const caseInsensitive = /^[A-Za-z]:\//.test(normalizedRoot) || normalizedRoot.startsWith("//");
      const left = caseInsensitive ? normalizedPath.toLowerCase() : normalizedPath;
      const right = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
      return left === right || left.startsWith(`${right}/`);
    }

    function trimDisplayPath(path: string): string {
      return path.replace(/[\\/]+$/, "");
    }

    function mcpServerSummary(server: McpServerConfig): string {
      if (server.transport === "stdio") {
        return [server.command, ...(server.args ?? [])].filter(Boolean).join(" ");
      }
      return server.url ?? "";
    }

    function mcpServerRuntimeLabel(resource: ResourceItem, serverName: string): string {
      if (!resource.enabled) return "Disabled";
      const worker = resource.mcpWorkers?.find((item) => item.serverName === serverName);
      if (!worker) return "Lazy";
      const label = worker.status.charAt(0).toUpperCase() + worker.status.slice(1);
      return worker.pid ? `${label} · PID ${worker.pid}` : label;
    }

    function mcpServerRuntimeTitle(resource: ResourceItem, serverName: string): string {
      const worker = resource.mcpWorkers?.find((item) => item.serverName === serverName);
      return [worker?.lastError, worker?.recentStderr].filter((value): value is string => Boolean(value)).join("\n");
    }

    function formatPluginTransactionError(message: string, transaction?: PluginTransactionSummary) {
      const failed = transaction?.phases?.find((phase) => phase.status === "failed");
      if (!failed) return message;
      return `${message} [${failed.name}: ${failed.error ?? "failed"}]`;
    }

    function resizeDraftInput() {
      const textarea = draftInput.value;
      if (!textarea) return;

      textarea.style.height = "auto";
      const maxHeight = Math.max(120, Math.round(window.innerHeight * 0.32));
      const nextHeight = Math.min(textarea.scrollHeight, maxHeight);
      textarea.style.height = `${nextHeight}px`;
      textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
    }

    function syncComposerLayout() {
      const textarea = draftInput.value;
      const composer = composerForm.value;
      if (!textarea || !composer) return;
      const next = shouldExpandComposer({
        editorHeight: textarea.getBoundingClientRect().height,
        composerWidth: composer.getBoundingClientRect().width,
        hasAttachments: attachments.value.length > 0
      });
      if (isComposerExpanded.value !== next) isComposerExpanded.value = next;
    }

    function connectComposerLayoutObserver() {
      composerResizeObserver?.disconnect();
      composerResizeObserver = null;
      if (typeof ResizeObserver === "undefined" || !draftInput.value || !composerForm.value) {
        syncComposerLayout();
        return;
      }
      composerResizeObserver = new ResizeObserver(syncComposerLayout);
      composerResizeObserver.observe(draftInput.value);
      composerResizeObserver.observe(composerForm.value);
      syncComposerLayout();
    }

    function connectComposerStatusObserver(statusElement: HTMLElement | null) {
      composerStatusResizeObserver?.disconnect();
      composerStatusResizeObserver = null;
      if (!statusElement) {
        composerStatusHeight.value = 0;
        return;
      }
      const sync = () => {
        composerStatusHeight.value = Math.ceil(statusElement.getBoundingClientRect().height) + 6;
      };
      sync();
      if (typeof ResizeObserver === "undefined") return;
      composerStatusResizeObserver = new ResizeObserver(sync);
      composerStatusResizeObserver.observe(statusElement);
    }

    function handleDraftInput() {
      resizeDraftInput();
    }

    function handleDraftCompositionStart() {
      isDraftComposing.value = true;
    }

    function handleDraftCompositionEnd() {
      isDraftComposing.value = false;
      lastDraftCompositionEndAt.value = Date.now();
    }

    function handleDraftKeydown(event: KeyboardEvent) {
      if (event.key !== "Enter" || event.shiftKey) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.isComposing || isDraftComposing.value || event.keyCode === 229) return;
      if (Date.now() - lastDraftCompositionEndAt.value < 80) return;
      event.preventDefault();
      if (isStreaming.value) {
        void sendSteer();
        return;
      }
      void submitPrompt();
    }

    async function sendSteer() {
      if (selectedCapabilities.value.length > 0) {
        notice.value = "当前回复完成后再使用所选 Skill 或能力。";
        return;
      }
      const rawMessage = buildPromptMessage();
      if (!rawMessage) return;
      const submittedDraft = captureComposerDraft();
      cancelBackgroundMessageLoad();
      closeComposerPopovers();
      const sid = activeSessionId.value;
      if (!sid) return;
      const wasStreaming = isStreaming.value;
      if (!wasStreaming && !ensureModelReady()) return;
      const promptModel = snapshotPromptModelSelection(wasStreaming ? activeModel.value : sendModel.value);
      const preparedMessage = await preparePromptMessageForSend(rawMessage, promptModel);
      const message = preparedMessage.message;
      const clientIds = createClientTurnIds();
      const pendingMessage = createPendingMessage(rawMessage, submittedDraft.attachments, pendingAnchorKeyForCurrentTurn(), clientIds);
      pendingMessage.time = "引导中";
      pendingMessages.value = [...pendingMessages.value, pendingMessage];
      clearSubmittedComposerDraft(submittedDraft);
      notice.value = formatPreparedPromptNotice(preparedMessage, "正在发送引导...");
      try {
        connectEvents(sid);
        await sendAgentCommand(sid, wasStreaming
          ? attachPreparedImages({ type: "steer", message, ...clientIds }, preparedMessage)
          : attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, streamingBehavior: "steer", ...clientIds }, preparedMessage), promptModel));
        markPendingMessageSent(pendingMessage.id, "已发送引导");
        notice.value = formatPreparedPromptNotice(preparedMessage, "已发送引导。");
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        failPendingMessage(pendingMessage.id, errorMessage);
        restoreRejectedDraft(sid, submittedDraft);
        notice.value = `引导失败：${errorMessage}`;
      }
    }

    async function sendFollowUp() {
      if (selectedCapabilities.value.length > 0) {
        notice.value = "当前回复完成后再使用所选 Skill 或能力。";
        return;
      }
      const rawMessage = buildPromptMessage();
      if (!rawMessage) return;
      const submittedDraft = captureComposerDraft();
      cancelBackgroundMessageLoad();
      closeComposerPopovers();
      const sid = activeSessionId.value;
      if (!sid) return;
      const wasStreaming = isStreaming.value;
      if (!wasStreaming && !ensureModelReady()) return;
      const promptModel = snapshotPromptModelSelection(wasStreaming ? activeModel.value : sendModel.value);
      const preparedMessage = await preparePromptMessageForSend(rawMessage, promptModel);
      const message = preparedMessage.message;
      const clientIds = createClientTurnIds();
      const pendingMessage = createPendingMessage(rawMessage, submittedDraft.attachments, pendingAnchorKeyForCurrentTurn(), clientIds);
      pendingMessage.time = "跟进排队";
      pendingMessages.value = [...pendingMessages.value, pendingMessage];
      clearSubmittedComposerDraft(submittedDraft);
      notice.value = formatPreparedPromptNotice(preparedMessage, "正在发送跟进...");
      try {
        connectEvents(sid);
        await sendAgentCommand(sid, wasStreaming
          ? attachPreparedImages({ type: "follow_up", message, ...clientIds }, preparedMessage)
          : attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, streamingBehavior: "followUp", ...clientIds }, preparedMessage), promptModel));
        markPendingMessageSent(pendingMessage.id, "已排队");
        notice.value = formatPreparedPromptNotice(preparedMessage, "已发送跟进。");
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        failPendingMessage(pendingMessage.id, errorMessage);
        restoreRejectedDraft(sid, submittedDraft);
        notice.value = `跟进失败：${errorMessage}`;
      }
    }

    function clearStopGenerationTimer() {
      if (stopGenerationTimer === null) return;
      window.clearTimeout(stopGenerationTimer);
      stopGenerationTimer = null;
    }

    function settleGenerationStop() {
      clearStopGenerationTimer();
      isStoppingGeneration.value = false;
    }

    function scheduleStopGenerationReconciliation(sessionId: string, revision: number, viewRevision: number) {
      clearStopGenerationTimer();
      stopGenerationTimer = window.setTimeout(() => {
        stopGenerationTimer = null;
        if (
          revision !== stopGenerationRevision
          || !isCurrentRuntimeView(sessionId, viewRevision)
          || !isStoppingGeneration.value
        ) return;
        const fallbackMessages = [...messages.value];
        void refreshRuntimeAfterAgentEnd(
          Math.max(messageWindowTotal.value, fallbackMessages.length),
          fallbackMessages,
          sessionId,
          viewRevision
        ).catch(() => undefined).then(() => {
          if (
            revision !== stopGenerationRevision
            || !isCurrentRuntimeView(sessionId, viewRevision)
            || !isStoppingGeneration.value
          ) return;
          endStreamingDisplay();
          agentPhase.value = null;
          settleGenerationStop();
          notice.value = "已停止生成。";
        });
      }, 1500);
    }

    async function stopGeneration() {
      const sid = activeSessionId.value;
      if (!sid || isStoppingGeneration.value) return;
      const revision = ++stopGenerationRevision;
      const viewRevision = runtimeViewRevision;
      isStoppingGeneration.value = true;
      notice.value = "正在停止生成...";
      try {
        await sendAgentCommand(sid, { type: "abort" });
        if (
          revision !== stopGenerationRevision
          || !isCurrentRuntimeView(sid, viewRevision)
          || !isStoppingGeneration.value
        ) return;
        scheduleStopGenerationReconciliation(sid, revision, viewRevision);
      } catch (error) {
        if (revision !== stopGenerationRevision) return;
        settleGenerationStop();
        const message = error instanceof Error ? error.message : String(error);
        notice.value = `停止生成失败：${message}`;
      }
    }

    async function submitPrompt() {
      if (isStreaming.value) {
        await sendSteer();
        return;
      }
      const rawMessage = buildPromptMessage();
      if (!rawMessage && selectedCapabilities.value.length === 0) return;
      const submittedDraft = captureComposerDraft();
      const submissionViewRevision = runtimeViewRevision;
      let submissionSessionId = activeSessionId.value;
      const submissionProjectId = activeProjectId.value;
      const isSubmissionCurrent = () => isCurrentConversationView(submissionSessionId, submissionViewRevision)
        && activeProjectId.value === submissionProjectId;
      cancelBackgroundMessageLoad();
      if (!ensureModelReady()) return;
      const promptModel = snapshotPromptModelSelection(sendModel.value);
      closeComposerPopovers();
      const pendingAttachments = submittedDraft.attachments;
      const preparedMessage: PreparedPromptMessage = rawMessage
        ? await preparePromptMessageForSend(rawMessage, promptModel)
        : { message: "", images: [], optimizedCount: 0, skippedCount: 0, recentMediaCount: 0 };
      if (!isSubmissionCurrent()) return;
      const message = preparedMessage.message;
      let preparedCapabilities: PreparedCapability[];
      try {
        preparedCapabilities = await prepareCapabilitiesForSend(submittedDraft);
      } catch (error) {
        if (isSubmissionCurrent()) notice.value = `能力准备失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      if (!isSubmissionCurrent()) return;
      const clientIds = createClientTurnIds();
      const editTargetId = pendingEditTargetId.value;
      const promptTargetId = !isBlankSession.value ? editTargetId ?? activeLeafId.value : null;
      const existingSessionId = activeSessionId.value;
      let dispatchedSessionId = existingSessionId;
      if (editTargetId && existingSessionId && !isBlankSession.value) {
        await loadContext(existingSessionId, editTargetId, { syncModelSelection: false });
        if (!isSubmissionCurrent()) return;
      }
      const localDisplayMessage = submittedDraft.capabilities.length > 0
        ? `${submittedDraft.capabilities.map((item) => `${capabilityDisplayPrefix(item.kind)} · ${item.label}`).join(" + ")}${rawMessage ? `\n\n${rawMessage}` : ""}`
        : rawMessage;
      const localUserMessage = createLocalUserMessage(localDisplayMessage, pendingAttachments, clientIds);
      appendRuntimeMessage(localUserMessage);
      clearSubmittedComposerDraft(submittedDraft);
      startStreamingDisplay();
      agentPhase.value = { kind: "waiting_model" };
      notice.value = formatPreparedPromptNotice(preparedMessage, `正在发送，模型：${promptModel.label || "未配置"}`);
      scheduleMessagesBottomScroll("instant");
      try {
        if (isBlankSession.value) {
          const clientSessionId = existingSessionId || blankSessionId.value || createClientSessionId();
          const response = await fetch(apiUrl("/api/agent/new"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              cwd: activeProject.value.path,
              createOnly: true,
              sessionId: clientSessionId,
              provider: promptModel.provider,
              modelId: promptModel.modelId,
              toolNames: activeToolNamesForNewSession(),
              ...(sendThinkingLevel.value !== "auto" ? { thinkingLevel: sendThinkingLevel.value } : {})
            })
          });
          const body = (await response.json().catch(() => ({}))) as { sessionId?: string; sessionPath?: string; error?: string };
          if (!response.ok || body.error || !body.sessionId) throw new Error(body.error ?? `HTTP ${response.status}`);
          dispatchedSessionId = body.sessionId;
          const localSession: Session = {
            id: body.sessionId,
            projectId: submissionProjectId,
            title: trimSessionTitle(message),
            time: formatEventTime(Date.now()),
            branch: "主线",
            depth: 0,
            ...(body.sessionPath ? { path: body.sessionPath } : {})
          };
          const existingSession = sessions.value.some((item) => item.id === body.sessionId);
          if (activeProjectId.value === submissionProjectId) {
            sessions.value = existingSession
              ? sessions.value.map((item) => (item.id === body.sessionId ? { ...item, ...localSession } : item))
              : [localSession, ...sessions.value];
          }
          if (isSubmissionCurrent()) {
            isBlankSession.value = false;
            blankSessionId.value = "";
            activeSessionId.value = body.sessionId;
            submissionSessionId = body.sessionId;
            connectEvents(body.sessionId);
          }
          await sendAgentCommand(body.sessionId, attachPreparedCapabilities(attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, ...clientIds }, preparedMessage), promptModel), preparedCapabilities));
        } else {
          const sid = existingSessionId;
          if (!sid) throw new Error("No active session");
          if (isSubmissionCurrent()) connectEvents(sid);
          await sendAgentCommand(sid, attachPreparedCapabilities(attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, targetId: promptTargetId, ...clientIds }, preparedMessage), promptModel), preparedCapabilities));
          if (isSubmissionCurrent()) pendingEditTargetId.value = null;
        }
        if (isSubmissionCurrent()) notice.value = formatPreparedPromptNotice(preparedMessage, `已发送，模型：${promptModel.label || "未配置"}`);
      } catch (error) {
        if (!isSubmissionCurrent()) {
          restoreRejectedDraft(dispatchedSessionId, submittedDraft);
          return;
        }
        endStreamingDisplay();
        agentPhase.value = null;
        finishStreamingMessage(null);
        const errorMessage = error instanceof Error ? error.message : String(error);
        failLocalMessage(localUserMessage.id, errorMessage);
        restoreRejectedDraft(dispatchedSessionId, submittedDraft);
        notice.value = `发送失败：${errorMessage}`;
      }
    }
    function ensureModelReady() {
      if (sendModel.value.provider && sendModel.value.modelId) return true;
      notice.value = modelSetupHint.value || "当前没有可用模型，先在“模型”里保存可用配置。";
      openDialog("modelManager");
      return false;
    }

    watch(draft, () => {
      void nextTick(resizeDraftInput);
    });

    watch(attachments, () => {
      void nextTick(syncComposerLayout);
    }, { deep: false });

    watch([composerForm, draftInput], ([composer, textarea]) => {
      if (!composer || !textarea) return;
      void nextTick(connectComposerLayoutObserver);
    }, { flush: "post" });

    watch(composerStatusStack, (statusElement) => {
      connectComposerStatusObserver(statusElement);
    }, { flush: "post" });

    watch(sendModelId, () => {
      clampActiveThinkingLevel();
      clampSendThinkingLevel();
    });

    watch(activeSessionId, (nextSessionId, previousSessionId) => {
      restoreDeferredDraft(nextSessionId, previousSessionId);
      if (nextSessionId !== previousSessionId && activeProjectId.value) void refreshGitReview();
      initialMessageScrollDone.value = false;
      expandedToolMessageId.value = null;
      expandedUserMessageId.value = null;
      scrollAfterRender(() => {
        initialMessageScrollDone.value = true;
        settleConversationToBottom();
      });
    });

    watch([activeDialog, settingsCategory, hasActiveLoopRun], () => {
      if (activeDialog.value === "settings" && settingsCategory.value === "tasks" && hasActiveLoopRun.value) {
        scheduleTasksPolling();
      } else {
        stopTasksPolling();
      }
    });

    watch(
      () => visibleMessages.value.length,
      () => {
        if (isPreservingMessageScroll.value) return;
        void nextTick(syncMessageScroll);
      }
    );

    function syncMessageScroll() {
      if (visibleMessages.value.length === 0) return;
      if (!initialMessageScrollDone.value) {
        initialMessageScrollDone.value = true;
        scrollMessagesToBottom("instant");
        return;
      }
      requestMessageFollow();
    }

    function scheduleMessagesBottomScroll(behavior: ScrollBehavior = "smooth") {
      scrollAfterRender(() => {
        scrollMessagesToBottom(behavior);
      });
    }

    function scrollAfterRender(action: () => void) {
      const viewRevision = runtimeViewRevision;
      void nextTick(() => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            if (runtimeViewRevision !== viewRevision) return;
            action();
          });
        });
      });
    }


    function scrollMessagesToBottom(behavior: ScrollBehavior = "instant") {
      scrollConversationToBottom(behavior);
    }

    function scheduleSecretConfirmationPolling(delayMs = 2500) {
      if (secretConfirmationTimer !== null) window.clearTimeout(secretConfirmationTimer);
      secretConfirmationTimer = window.setTimeout(() => void pollSecretConfirmations(), delayMs);
    }

    function clearSecretApproval() {
      secretApprovalRevision += 1;
      secretApprovalRequest.value = null;
      secretApprovalStatus.value = { requiresUnlock: false };
      secretApprovalError.value = "";
    }

    watch([activeProjectId, authAuthenticated], clearSecretApproval, { flush: "sync" });

    async function submitSecretApproval(approved: boolean, password = "") {
      const pending = secretApprovalRequest.value;
      if (!pending || pending.projectId !== activeProjectId.value || secretApprovalBusy.value) return;
      secretApprovalBusy.value = true;
      secretApprovalRevision += 1;
      secretApprovalError.value = "";
      try {
        const body = JSON.stringify({ projectId: pending.projectId, ...(approved && password ? { password } : {}) });
        password = "";
        const response = await fetch(apiUrl(`/api/secrets/pending/${encodeURIComponent(pending.id)}/${approved ? "confirm" : "deny"}`), {
          method: "POST", headers: { "Content-Type": "application/json" }, body
        });
        if (secretApprovalRequest.value?.id !== pending.id) return;
        if (response.ok || response.status === 404 || response.status === 410) clearSecretApproval();
        else {
          const payload = await response.json() as { error?: string };
          secretApprovalError.value = payload.error || "授权失败，请重试。";
          if (response.status === 401) clearSecretApproval();
        }
      } catch {
        if (secretApprovalRequest.value?.id === pending.id) secretApprovalError.value = "暂时无法连接服务器，请重试。";
      } finally {
        password = "";
        secretApprovalBusy.value = false;
        scheduleSecretConfirmationPolling(300);
      }
    }

    function approveSecret(password: string) { return submitSecretApproval(true, password); }

    async function pollSecretConfirmations() {
      secretConfirmationTimer = null;
      if (secretApprovalRequest.value && Date.parse(secretApprovalRequest.value.expiresAt) <= Date.now()) clearSecretApproval();
      const projectId = activeProjectId.value;
      const hasConsumer = resources.value.some((resource) =>
        resource.enabled && (resource.manifest?.secrets?.permissions.length ?? 0) > 0
      );
      if (secretConfirmationPollBusy || secretApprovalBusy.value || document.visibilityState !== "visible" || !projectId || !hasConsumer || (authRequired.value && !authAuthenticated.value)) {
        if (!projectId || !hasConsumer || (authRequired.value && !authAuthenticated.value)) clearSecretApproval();
        scheduleSecretConfirmationPolling(hasConsumer ? 3000 : 8000);
        return;
      }
      secretConfirmationPollBusy = true;
      const approvalRevision = secretApprovalRevision;
      try {
        const response = await fetch(apiUrl(`/api/secrets/pending?projectId=${encodeURIComponent(projectId)}`), { cache: "no-store" });
        if (!response.ok) { if (response.status === 401) clearSecretApproval(); return; }
        const payload = await response.json() as { requests?: PendingSecretRequest[] };
        if (projectId !== activeProjectId.value || approvalRevision !== secretApprovalRevision) return;
        const requests = payload.requests ?? [];
        const request = requests.find((item) => item.id === secretApprovalRequest.value?.id) ?? requests[0];
        if (!request) { clearSecretApproval(); return; }
        const detail = await fetch(apiUrl(`/api/secrets/pending/${encodeURIComponent(request.id)}?projectId=${encodeURIComponent(projectId)}`), { cache: "no-store" });
        if (projectId !== activeProjectId.value || approvalRevision !== secretApprovalRevision || secretApprovalBusy.value) return;
        if (!detail.ok) {
          if ([401, 404, 410].includes(detail.status)) clearSecretApproval();
          return;
        }
        const state = await detail.json() as { request: PendingSecretRequest; providerStatus: SecretApprovalStatus };
        if (projectId !== activeProjectId.value || approvalRevision !== secretApprovalRevision || secretApprovalBusy.value) return;
        if (secretApprovalRequest.value?.id !== state.request.id) secretApprovalError.value = "";
        secretApprovalRequest.value = state.request;
        secretApprovalStatus.value = state.providerStatus;
      } catch {
        // Broker confirmation is fail-closed; polling retries without affecting chat.
      } finally {
        secretConfirmationPollBusy = false;
        scheduleSecretConfirmationPolling(isStreaming.value ? 1200 : 4000);
      }
    }

    const securityQueue = useSecurityApprovals(activeProjectId,
      computed(() => !isAuthChecking.value && (!authRequired.value || authAuthenticated.value)),
      computed(() => activeDialog.value === "settings" && settingsCategory.value === "permissions"),
      computed(() => isStreaming.value || hasActiveLoopRun.value));
    provide(securityApprovalsKey, securityQueue);
    const securityPendingCount = computed(() => securityQueue.approvals.value.length);
    const securityPlugins = computed(() => Object.fromEntries(resources.value.flatMap(resource => {
      const id = resource.pluginId || resource.manifest?.id;
      return id ? [[id, resource.manifest?.name || id]] : [];
    })));

    if (mobileLayoutMediaQuery) {
      mobileLayoutMediaQuery.addEventListener("change", handleMobileLayoutChange);
    }
    window.addEventListener("message", handleExtensionConfigPanelMessage);
    window.addEventListener("keydown", handleImageViewerKeydown);
    window.addEventListener("resize", handleImageViewerResize);
    document.addEventListener("pointerdown", handleTopPanelPointerDown);
    document.addEventListener("focusin", handleTopPanelFocusIn);
    void nextTick(() => {
      resizeDraftInput();
      connectComposerLayoutObserver();
    });
    scheduleSecretConfirmationPolling();
    void initializeApp();
    onBeforeUnmount(() => {
      appProjectRevision++;
      for (const tab of [...appTabs.value]) void closeApp(tab.definition.key, true);
      if (mobileLayoutMediaQuery) {
        mobileLayoutMediaQuery.removeEventListener("change", handleMobileLayoutChange);
      }
      window.removeEventListener("message", handleExtensionConfigPanelMessage);
      window.removeEventListener("keydown", handleImageViewerKeydown);
      window.removeEventListener("resize", handleImageViewerResize);
      document.removeEventListener("pointerdown", handleTopPanelPointerDown);
      document.removeEventListener("focusin", handleTopPanelFocusIn);
      eventSource.value?.close();
      composerResizeObserver?.disconnect();
      composerStatusResizeObserver?.disconnect();
      clearStopGenerationTimer();
      if (refreshTimer.value !== null) {
        window.clearTimeout(refreshTimer.value);
      }
      if (compactStatusTimer.value !== null) {
        window.clearTimeout(compactStatusTimer.value);
      }
      if (compactErrorTimer.value !== null) {
        window.clearTimeout(compactErrorTimer.value);
      }
      if (copyFeedbackTimer.value !== null) {
        window.clearTimeout(copyFeedbackTimer.value);
      }
      if (codeCopyFeedbackTimer.value !== null) {
        window.clearTimeout(codeCopyFeedbackTimer.value);
      }
      if (refreshFeedbackTimer.value !== null) {
        window.clearTimeout(refreshFeedbackTimer.value);
      }
      if (secretConfirmationTimer !== null) {
        window.clearTimeout(secretConfirmationTimer);
      }
      stopTasksPolling();
      stopStreamStatsRefresh();
      cancelTurnPlanClear();
      stopColumnResize();
    });

    return {
      uninstallApp, appDraft, appProjectEnabled, toggleAppEnabled, appConfigScope, appAdvancedOpen, visibleAppFields, selectedAppFields, hiddenAppFieldCount, hasAppDraftChanges, appSaveStatus, appConfigPanelUrl, updateAppConfigFieldValue, saveAppChanges,
      extensionTab, selectedAppKey, selectedApp, selectExtensionTab, selectApp, setAppAvailability, appAvailabilityBusy,
      appDirty, closeConfirmAppKey, isAppDrawerMode,
      secretApprovalRequest,
      secretApprovalStatus,
      secretApprovalBusy,
      secretApprovalError,
      secretApprovalPluginLabel,
      submitSecretApproval,
      approveSecret,
      activeDialog,
      authStatus,
      authRequired,
      authAuthenticated,
      authMode,
      authModeLabel,
      isAuthChecking,
      isLoggingIn,
      authToken,
      authUsername,
      authPassword,
      authError,
      agentPhase,
      turnPlan,
      isTurnPlanExpanded,
      turnPlanProgressLabel,
      turnPlanCurrentLabel,
      abortCompaction,
      apiKeyInput,
      topPanelTriggerGroup,
      topPanelPopover,
      agentHealth,
      activeModel,
      activeProject,
      activeProjectFiles,
      activeProjectId,
      apps,
      appConnections,
      appTabs,
      activeAppKey,
      activeAppTab,
      appListView,
      toggleAppListView,
      availableApps,
      pinnedApps,
      appError,
      isAppsExpanded,
      isAllAppsOpen,
      isChatDrawerOpen,
      togglePinnedApp,
      appIsPinned,
      loadApps,
      openApp,
      closeApp,
      handleAppChanged,
      handleAppInvalidated,
      openChatDrawer,
      closeChatDrawer,
      addManualModel,
      abortRetry,
      apiOptions,
      attachmentImageSrc,
      thinkingCompatOptions,
      sessionAffinityOptions,
      activeTopPanel,
      agentState,
      cancelDeleteSession,
      cancelRenameProject,
      cancelRenameSession,
      attachments,
      isAttachmentDragActive,
      isUploadingAttachments,
      pendingAttachmentUploadCount,
      availableThinkingLevels,
      availableSendThinkingLevels,
      collapsedSessionIds,
      configSummary,
      compactError,
      compactStatus,
      compactStatusKind,
      closeComposerPopovers,
      capabilities,
      capabilitySearch,
      visibleCapabilities,
      selectedCapabilities,
      selectedCapabilityIds,
      selectedCapabilityButtonLabel,
      customPlanTasks,
      completedUserTasks,
      customProjectError,
      customProjectMode,
      customProjectPath,
      customProjectInput,
      projectPicker,
      deletingSessionId,
      activeSession,
      activeSessionId,
      activeThinkingLevel,
      draft,
      draftInput,
      composerForm,
      composerStatusStack,
      composerStatusClearance,
      isComposerExpanded,
      fileInput,
      editingProjectId,
      confirmDeleteSession,
      closeSidebarDrawer,
      closeRightPanel,
      fetchedProviderModelIds,
      hasFetchedProviderModels,
      isExplorerOpen,
      fileTreeRefreshKey,
      hasEarlierMessages,
      hasEarlierConversationMessages,
      isBlankSession,
      isBlankSessionStart,
      isCompacting,
      isCustomProjectOpen,
      isDarkMode,
      isCreatingDefaultProject,
      heartbeatTask,
      dreamTask,
      openUserTasks,
      openTaskItems,
      recurringUserTasks,
      visibleUserTasks,
      selectedUserTaskPanelTitle,
      selectedUserTaskPanelCount,
      isUserTaskPanel,
      planRunStats,
      isFetchingProviderModels,
      copiedMessageId,
      loopRunMutationId,
      isProjectMenuOpen,
      isLoadingSkills,
      isLoadingMessages,
      isLoadingPlan,
      isTasksPluginEnabled,
      isModelDropdownOpen,
      isCapabilityQuickOpen,
      isCapabilityPickerOpen,
      isCapabilitiesLoading,
      isSavingModelProvider,
      isDeletingModelProvider,
      isSavingCapabilityModels,
      isChatModelConfigDirty,
      isCapabilityModelConfigDirty,
      isRefreshingAll,
      isRefreshingFiles,
      refreshAllDone,
      refreshFilesDone,
      gitReviewSummary,
      gitReviewChangeCount,
      gitReviewAdditions,
      gitReviewDeletions,
      gitReviewError,
      isGitReviewLoading,
      refreshGitReview,
      updateGitReviewSummary,
      isRightPanelVisible,
      rightPanelTab,
      rightPluginPanels,
      activeRightPluginPanel,
      pluginPanelSourceUrl,
      isRightPanelBackdropVisible,
      isSidebarBackdropVisible,
      isMobileLayout,
      isMobileComposerPopoverOpen,
      isSidebarOpen,
      isSidebarVisible,
      isThinkingDropdownOpen,
      isToolPresetOpen,
      isStreaming,
      isStoppingGeneration,
      isActiveUserMessage,
      isCollapsibleUserMessage,
      isUserMessageExpanded,
      loadProjectDetails,
      loadEarlierMessages,
      showEarlierConversationMessages,
      loadPromptFiles,
      loadResources,
      loadSessionTree,
      refreshProjectFiles,
      openFileWorkspace,
      closeFileWorkspace,
      toggleFileWorkspace,
      handleFileWorkspaceChanged,
      openImageViewer,
      messages,
      messageWindowSummary,
      isLoadingEarlierMessages,
      messageList,
      messageContent,
      showJumpToBottom,
      models,
      modelsConfig,
      activeModelManagerTab,
      showModelDefaults, modelManagerFilter, modelManagerSearch, visibleProviderTreeItems,
      providerCapabilityNodes, standaloneCapabilityNodes, matchesModelFilter, selectProviderCapability, addProviderCapability, handleAddProviderCapability,
      defaultChatModelDraft, defaultChatModelOptions, openModelDefaults,
      providerModelSearch, filteredFetchedProviderModels, selectFilteredFetchedModels, applyFetchedModelSelection, providerCatalogStatus, catalogStatusLabel,
      capabilityModelSearch, capabilityCatalogStatus, capabilityConnection,
      selectedModelConnection, selectedModelCapabilityState, capabilityStateLabel, resetChatConnection, resetCapabilityConnection,
      modelTestKind, selectedModelAvailability,
      activeChatProviderKey,
      chatProviderTreeItems,
      capabilityModelDrafts,
      activeCapabilityGroup,
      activeCapabilityKind,
      activeCapabilityLabel,
      activeCapabilityDescription,
      selectedCapabilityModel,
      capabilityTimeoutSeconds,
      selectedCapabilityModelIndex,
      isExecutableCapabilityKind,
      isCapabilityToolEnabled,
      handleCapabilityToolEnabledChange,
      capabilityManagerTabs,
      capabilityApiOptions,
      providerProfiles, providerProfileDraft, applyProviderProfile, providerSupportsChat, capabilitySelectableProviders,
      capabilityProtocolRecommendation, capabilityProtocolTitle, changeCapabilityProtocol, capabilityProvider, capabilityVisibleProtocolOptions,
      capabilityProviderOptions,
      capabilityFetchedModels,
      capabilityFetchingKey,
      activeCapabilityPickerKey,
      capabilityQuickItems,
      showCapabilityModelPicker,
      hideCapabilityModelPickerSoon,
      openChatModelManager,
      selectChatProviderTreeItem,
      startNewProviderDraft,
      openCapabilityModelManager,
      selectCapabilityModel,
      modelSetupHint,
      modelDrafts,
      modelSaveStatus,
      selectedProviderAuth,
      modelAuthProviderId,
      modelAuthOperation,
      modelAuthPromptValue,
      modelAuthBusy,
      modelAuthError,
      modelAuthEvents,
      startModelOAuthLogin,
      submitModelAuthPrompt,
      logoutModelOAuth,
      modelTestResult,
      notice,
      planError,
      planForm,
      newTaskText,
      taskDraft,
      taskDraftTargetId,
      tasksDisabledMessage,
      taskChannelOptions,
      isTaskDraftVisible,
      editingTaskId,
      taskTitleDraft,
      deletingTaskId,
      planMinutes,
      planSaveStatus,
      planTickMinutes,
      extensionResources,
      enabledExtensionCount,
      existingPromptFiles,
      branchRows,
      branchEmptyText,
      promptFiles,
      promptResources,
      previewProjectFile,
      imageViewer,
      imageViewerViewport,
      imageViewerImage,
      imageViewerStyle,
      imageViewerZoomLabel,
      imageViewerMeta,
      deletingProjectId,
      projectNameDraft,
      providerApiKey,
      providerApiType,
      providerAuthHeader,
      providerBaseUrl,
      providerDeveloperRoleMode,
      providerDisplayNameDraft,
      providerNameDraft,
      providerNameOriginal,
      projects,
      resources,
      renamingSessionId,
      rightPanelToggleTitle,
      sendModel,
      sendModelId,
      sendThinkingLevel,
      settingsPanel,
      settingsResourceCount,
      selectedModelDraft,
      selectedModelUsesOpenAICompat,
      selectedModelEffectiveApi,
      selectedModelUsesOpenAICompletions,
      selectedModelThinkingSummary,
      providerUsesOpenAICompat,
      selectedModelIndex,
      selectedPlanTaskId,
      selectedFetchedModelIds,
      selectedFetchedModelCount,
      selectBranchLeaf,
      selectedProviderDisplayName,
      selectedProviderName,
      sessionNameDraft,
      sidebarToggleTitle,
      showApiKey,
      systemPrompt,
      skillResources,
      skills,
      selectedSkill,
      selectedSkillPath,
      skillPluginMode,
      skillError,
      skillTogglePath,
      skillCanToggleModelInvocation,
      skillToggleTitle,
      taskMutationId,
      taskDraftModeLabel,
      taskDraftScheduleLabel,
      taskDraftSourceLabel,
      taskDraftEveryMinutes,
      setTaskDraftEveryMinutes,
      taskDraftOnceLocalValue,
      setTaskDraftOnceAt,
      setTaskDraftScheduleKind,
      taskSchedulePresetOptions,
      setTaskDraftPreset,
      setTaskDraftCronExpr,
      setTaskDraftCronTz,
      taskBadgeLabels,
      taskBadgeClass,
      hasActiveTaskRun,
      isExecutableTask,
      skillAddMode,
      skillInstallScope,
      skillSearchQuery,
      skillSearchResults,
      skillSearchError,
      resourceImportKind,
      resourceImportScope,
      resourceImportPath,
      resourceImportPreview,
      resourceImportOverwrite,
      resourceImportError,
      isPreviewingResourceImport,
      isApplyingResourceImport,
      isSearchingSkills,
      isSavingPlan,
      isDreamPromptEditorOpen,
      installingSkillPackage,
      thinkingLabel,
      thinkingLevels,
      thinkingLevelDescriptions,
      directoryRestriction,
      executionProfile,
      approvalMode,
      directoryRestrictionOptions,
      directoryRestrictionLabel,
      isSavingExecutionPolicy,
      testingModelKey,
      tools,
      toolPresetOptions,
      currentToolPreset,
      currentToolPresetLabel,
      activeToolSummary,
      phaseLabel,
      topbarStats,
      tokenBreakdownRows,
      displayedConversationMessages,
      renderedConversationMessages,
      visibleStreamingMessage,
      visibleMessages,
      visibleSessions,
      workspaceStyle,
      applyModelInline,
      applyRenameProject,
      applyRenameSession,
      applyThinkingInline,
      applyCustomProject,
      cancelDeleteProject,
      cancelCustomProject,
      closeDialog,
      compactSession,
      createNewSession,
      confirmDeleteProject,
      fetchProviderModels,
      saveModelProvider,
      deleteModelProvider,
      saveCapabilityModels,
      saveTasksConfig,
      saveExecutionPolicySettings,
      resetDreamPrompt,
      createUserTask,
      createTaskDraftFromTask,
      confirmTaskDraft,
      controlLoopRun,
      cancelTaskDraft,
      startTaskTitleEdit,
      cancelTaskTitleEdit,
      saveTaskTitleEdit,
      startDeleteUserTask,
      cancelDeleteUserTask,
      confirmDeleteUserTask,
      selectProviderConfig,
      selectProviderSettings,
      setFetchedModelSelected,
      setPlanMinutes,
      setPlanTickMinutes,
      setUserTaskCompleted,
      setUserTaskCompletedFromEvent,
      startDeleteProject,
      forkFromMessage,
      forkMessages,
      handlePointerDown,
      handleDraftCompositionEnd,
      handleDraftCompositionStart,
      handleDraftInput,
      handleDraftKeydown,
      handleAttachmentPaste,
      handleAttachmentDragEnter,
      handleAttachmentDragOver,
      handleAttachmentDragLeave,
      handleAttachmentDrop,
      handleThinkingLevelModeChange,
      handleThinkingLevelValueInput,
      handleCapabilityQuickFocusOut,
      handleAutoCompactionChange,
      handleQueueModeChange,
      openDefaultProject,
      openCustomProject,
      openDialog,
      openSettings,
      settingsCategory,
      settingsNav,
      securityPendingCount,
      securitySessions: sessions,
      securityPlugins,
      markExecutionPolicyDirty,
      toggleModelDropdown,
      toggleThinkingDropdown,
      toggleCapabilityQuickPanel,
      toggleCapabilityPicker,
      selectCapability,
      removeSelectedCapability,
      toggleToolPresetDropdown,
      cloneSession,
      copyMessage,
      copyCodeBlock,
      copiedCodeBlockId,
      editFromMessage,
      referenceProjectEntry,
      referenceMediaBlock,
      canReferenceMediaBlock,
      handleProjectFileClick,
      handleAttachmentChange,
      searchSkills,
      installSkillPackage,
      setResourceImportKind,
      setResourceImportScope,
      previewResourceImport,
      applyResourceImport,
      toggleExtensionResource,
      saveExtensionChanges,
      resetExtensionDrafts,
      extensionGlobalEnabled,
      extensionProjectEnabled,
      hasExtensionDraftChanges,
      isSavingExtensions,
      extensionTogglePath,
      extensionError,
      extensionSaveStatus,
      selectedExtension,
      selectedExtensionPath,
      extensionConfigScope,
      extensionAdvancedOpen,
      selectedExtensionFields,
      visibleExtensionFields,
      hiddenExtensionFieldCount,
      selectedExtensionHasConfig,
      visibleSecretFields,
      resourceScopeLabel,
      extensionLevelLabel,
      extensionCanUseGlobalScope,
      extensionConfigScopeFor,
      extensionStatusLabel,
      mcpServerSummary,
      mcpServerRuntimeLabel,
      mcpServerRuntimeTitle,
      uninstallExtensionResource,
      selectExtensionResource,
      extensionConfigPanelUrl,
      extensionConfigPanelHeight,
      updateExtensionConfigField, updateExtensionConfigFieldValue,
      updatePluginPrimaryModelField,
      updatePluginFallbackModelField,
      updatePluginArrayEnumField,
      toggleSecretField,
      pluginConfigFieldTextValue,
      pluginModelOptionsForField: pluginModelOptionsForSelectedField,
      pluginEnumLabel,
      pluginItemEnumLabel,
      pluginArrayEnumSelected,
      pluginModelOptionLabel,
      pluginFallbackModelSelected,
      pluginFallbackModelSummary,
      isModelPrimaryPluginField,
      isModelFallbackPluginField,
      applyToolPreset,
      refreshAll,
      refreshSettingsData,
      refreshHealth,
      resizeDraftInput,
      scrollMessagesToBottom,
      selectProject,
      selectSession,
      sendSteer,
      sendFollowUp,
      setAutoRetry,
      selectModelDraft,
      openFilePicker,
      removeAttachment,
      removeManualModel,
      resetProviderDraft,
      startDeleteSession,
      startColumnResize,
      startRenameProject,
      startRenameSession,
      stopGeneration,
      submitLogin,
      initializeApp,
      submitPrompt,
      streamElapsedSeconds,
      liveStreamStatusLabel,
      streamingTokenStats,
      activeBackgroundMediaTask,
      activeBackgroundMediaTaskLabel,
      toggleSkillModelInvocation,
      testSelectedModel,
      addCapabilityModel,
      removeCapabilityModel,
      setCapabilityDefaultModel,
      applyCapabilityQuickToolEnabled,
      applyCapabilityQuickDefaultModel,
      openCapabilityQuickManager,
      openCapabilityQuickSettings,
      applyCapabilityProvider,
      handleCapabilityProviderChange,
      resetCapabilityModelDetails,
      fetchCapabilityModels,
      capabilityFetchKey,
      capabilityModelKey,
      capabilityModelTitle,
      themeToggleTitle,
      toggleProjectMenu,
      isProjectFileExpanded,
      toggleRightPanel,
      selectRightPanelTab,
      toggleSidebar,
      toggleTheme,
      toggleTopPanel,
      toggleModelImageInput,
      openMessageImage,
      closeImageViewer,
      handleImageViewerLoad,
      handleImageViewerWheel,
      zoomImageViewer,
      fitImageViewer,
      showImageAtActualSize,
      isAssistantMessageError,
      isToolMessageError,
      canEditFromMessage,
      canForkFromMessage,
      hasSessionChildren,
      toggleSessionCollapsed,
      assistantOrderedBlocks,
      messageDisplayBlocks,
      codeBlockId,
      codeBlockLanguage,
      messageImageSrc,
      messageVideoSrc,
      assistantMetaLabel,
      assistantTurnMetaLabel,
      assistantTurnUsageLabel,
      formatStreamingSpeed,
      toggleTurnPlanExpanded,
      turnPlanItemStateLabel,
      systemMetaLabel,
      isCompactMarker,
      compactMarkerText,
      assistantErrorTitle,
      assistantDisplayItems,
      shouldShowAssistantReplyDivider,
      hasCompletedAssistantProcess,
      shouldShowCompletedAssistantProcess,
      isCompletedAssistantProcessExpanded,
      toggleCompletedAssistantProcess,
      shouldShowAssistantDisplayItem,
      shouldHideAssistantProcessMessage,
      completedAssistantProcessLabel,
      formatUsage,
      isAssistantTurnContinuation,
      isAssistantTurnFinal,
      isAssistantProcessActive,
      assistantProcessEntries,
      shouldShowAssistantHeader,
      shouldShowAssistantFooter,
      shouldVirtualizeMessage,
      isToolCallBlockExpanded,
      toolCallInputText,
      toolCallPreview,
      toolCallStatus,
      toolCallTitle,
      toolActivityItems,
      toolMessageActivityItems,
      toolMessagePreview,
      toolMessageOutput,
      toolMessageStatus,
      toggleToolActivity,
      toggleUserMessageExpansion,
      taskScheduleLabel,
      taskTimelineLabel,
      taskStatusLabel,
      normalizeTaskDraftSchedule,
      planRunsForTask,
      runDeliveryLabel,
      runDurationLabel,
      loopEventPreview,
      loopEventStatusLabel,
      loopRunSummary,
      isLoopRunExpanded,
      toggleLoopRunExpanded,
      canPauseLoopRun,
      canResumeLoopRun,
      canCancelLoopRun,
      runMessagePreview,
      runStatusClass,
      runStatusLabel,
      runTimeLabel,
      runTriggerLabel,
      tasksConfig,
      setThinkingLevelMode,
      setThinkingLevelValue,
      shortPath,
      skillSourceLabel,
      thinkingLevelMode,
      thinkingLevelValue,
      exportHtml,
      newProjectName
    };
  }
});

type TextMessageBlock = Extract<ChatMessageBlock, { type: "text" }>;
type ImageMessageBlock = Extract<ChatMessageBlock, { type: "image" }>;
type VideoMessageBlock = Extract<ChatMessageBlock, { type: "video" }>;
type ToolCallMessageBlock = Extract<ChatMessageBlock, { type: "toolCall" }>;

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function readDownloadFileName(disposition: string | null): string {
  if (!disposition) return `pi-session-${Date.now()}.html`;

  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }

  const asciiMatch = /filename="([^"]+)"/i.exec(disposition);
  return asciiMatch?.[1] || `pi-session-${Date.now()}.html`;
}

function buildActivePath(nodes: SessionTreeNode[], targetId: string | null): Set<string> {
  if (!targetId) return new Set();

  const parentById = new Map<string, string | null>();
  const pending = nodes.map((node) => ({ node, parentId: null as string | null }));
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    const id = current.node.entry.id;
    parentById.set(id, current.parentId);
    if (id === targetId) {
      const path = new Set<string>();
      let pathId: string | null | undefined = id;
      while (pathId) {
        path.add(pathId);
        pathId = parentById.get(pathId);
      }
      return path;
    }
    for (const child of current.node.children) {
      pending.push({ node: child, parentId: id });
    }
  }
  return new Set();
}

function compressSessionTreeNode(node: SessionTreeNode): { node: SessionTreeNode; skipped: number } {
  let current = node;
  let skipped = current.skipped ?? 0;
  while (current.children.length === 1) {
    current = current.children[0];
    skipped += 1 + (current.skipped ?? 0);
  }
  return { node: current, skipped };
}

function sessionTreeHasBranch(nodes: SessionTreeNode[]): boolean {
  const pending = [...nodes];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node) break;
    if (node.children.length > 1) return true;
    pending.push(...node.children);
  }
  return false;
}

function flattenBranchRows(nodes: SessionTreeNode[], activePathIds: Set<string>): BranchTreeRow[] {
  const rows: BranchTreeRow[] = [];
  const pending = nodes.map((node, index) => ({
    node,
    isLast: index === nodes.length - 1,
    parentLines: [] as boolean[]
  })).reverse();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    const compressed = compressSessionTreeNode(current.node);
    const representative = compressed.node;
    rows.push({
      id: representative.entry.id,
      label: sessionTreeEntryLabel(representative.entry),
      role: sessionTreeEntryRole(representative.entry),
      skipped: compressed.skipped,
      isLast: current.isLast,
      parentLines: current.parentLines,
      isActive: activePathIds.has(representative.entry.id),
      isOnPath: activePathIds.has(current.node.entry.id) || activePathIds.has(representative.entry.id)
    });
    for (let index = representative.children.length - 1; index >= 0; index -= 1) {
      pending.push({
        node: representative.children[index],
        isLast: index === representative.children.length - 1,
        parentLines: [...current.parentLines, !current.isLast]
      });
    }
  }
  return rows;
}

function sessionTreeEntryRole(entry: SessionTreeEntry): string | null {
  const role = entry.message?.role;
  return role === "user" || role === "assistant" ? role : null;
}

function sessionTreeEntryLabel(entry: SessionTreeEntry): string {
  if (entry.label) return trimBranchLabel(entry.label);
  if (entry.summary) return trimBranchLabel(entry.summary);
  if (entry.type === "message" && entry.message) {
    const text = sessionTreeMessageContentText(entry.message.content);
    if (text) return trimBranchLabel(text);
    if (entry.message.role === "assistant") return "[assistant]";
    if (entry.message.role === "user") return "[user]";
  }
  return entry.customType || entry.type;
}

function sessionTreeMessageContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      if (typeof item === "string") return item;
      if (!isRecord(item)) return "";
      if (typeof item.text === "string") return item.text;
      if (typeof item.content === "string") return item.content;
      return "";
    })
    .filter(Boolean)
    .join(" ");
}

function trimBranchLabel(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > 40 ? `${normalized.slice(0, 40)}...` : normalized;
}

function capabilityDisplayPrefix(kind: CapabilityItem["kind"]): string {
  if (kind === "skill") return "Skill";
  return kind === "plugin" ? "插件" : "能力";
}

function normalizeEventMessage(value: unknown, fallbackId: string, options: NormalizeEventMessageOptions = {}): ChatMessage | null {
  if (!isRecord(value)) return null;
  const role = normalizeRuntimeMessageRole(value.role, value.customType, value.display);
  if (!role) return null;

  const mediaTask = parseMediaTaskSummary(value.details);

  const content = normalizeMessageContent(role === "user" ? compactSkillInvocationContent(value.content) : value.content);
  const blocks = contentToMessageBlocks(content);
  const toolName = readOptionalString(value.toolName);
  const displayBlocks = options.cacheDisplayBlocks === false
    ? []
    : displayMessageBlocks(blocks, shouldParseMessageTextMedia({ role, toolName }), role === "assistant");
  const usage = readMessageUsage(value.usage);
  const rawStopReason = readOptionalString(value.stopReason);
  const rawErrorMessage = readOptionalString(value.errorMessage);
  const aborted = isAbortMessage(rawStopReason, rawErrorMessage);
  const timestamp = normalizeEventTimestamp(value.timestamp);
  return {
    id: readMessageId(value, fallbackId),
    role,
    content,
    text: blocksToMessageText(blocks),
    blocks: blocks.length > 0 ? blocks : undefined,
    displayBlocks: displayBlocks.length > 0 ? displayBlocks : undefined,
    time: timestamp ? formatEventTime(timestamp.getTime()) : undefined,
    timestamp: timestamp?.toISOString(),
    provider: readOptionalString(value.provider),
    model: readOptionalString(value.model) ?? mediaTask?.model,
    api: readOptionalString(value.api),
    stopReason: aborted ? "aborted" : rawStopReason,
    errorMessage: aborted ? undefined : rawErrorMessage,
    toolName: toolName ?? (mediaTask?.kind === "image"
      ? "image_generate"
      : mediaTask?.kind === "video"
        ? "video_generate"
        : undefined),
    toolCallId: readOptionalString(value.toolCallId),
    clientTurnId: readOptionalString(value.clientTurnId),
    clientMessageId: readOptionalString(value.clientMessageId),
    isError: aborted ? false : typeof value.isError === "boolean" ? value.isError : undefined,
    usage,
    mediaTask
  };
}

function normalizeEventTimestamp(value: unknown): Date | null {
  const timestamp = typeof value === "number"
    ? new Date(value)
    : typeof value === "string"
      ? new Date(value)
      : null;
  return timestamp && Number.isFinite(timestamp.getTime()) ? timestamp : null;
}

function isAssistantAbortMessage(message: ChatMessage): boolean {
  return message.role === "assistant" && isAbortMessage(message.stopReason, message.errorMessage);
}

function messageDisplayBlocks(message: ChatMessage): ChatMessageBlock[] {
  if (message.displayBlocks && message.displayBlocks.length > 0) {
    return message.role === "assistant" ? splitExplicitThinkingBlocks(message.displayBlocks) : message.displayBlocks;
  }
  const parseTextMedia = shouldParseMessageTextMedia(message);
  if (message.blocks && message.blocks.length > 0) return displayMessageBlocks(message.blocks, parseTextMedia, message.role === "assistant");
  const contentBlocks = contentToMessageBlocks(message.content);
  if (contentBlocks.length > 0) return displayMessageBlocks(contentBlocks, parseTextMedia, message.role === "assistant");
  return message.text ? [{ type: "text", text: message.text }] : [];
}

function displayMessageBlocks(blocks: ChatMessageBlock[], parseTextMedia = true, parseThinking = false): ChatMessageBlock[] {
  const seenMediaKeys = new Set<string>();
  return blocks
    .flatMap((block) => block.type === "text" ? displayTextAsBlocks(block.text, parseTextMedia, parseThinking) : [block])
    .filter((block) => {
      if (block.type === "text") return block.text.length > 0;
      const mediaKey = mediaBlockDedupeKey(block);
      if (!mediaKey) return true;
      if (seenMediaKeys.has(mediaKey)) return false;
      seenMediaKeys.add(mediaKey);
      return true;
    });
}

function contentToMessageBlocks(content: unknown): ChatMessageBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];

  const blocks: ChatMessageBlock[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      if (item) blocks.push({ type: "text", text: item });
      continue;
    }
    if (!isRecord(item)) continue;
    if (item.type === "toolCall") {
      blocks.push({
        type: "toolCall",
        toolCallId: readToolCallId(item),
        toolName: readToolName(item),
        input: readToolInput(item)
      });
      continue;
    }
    if (item.type === "thinking") {
      const thinking = readBlockText(item, "thinking");
      if (thinking) blocks.push({ type: "thinking", thinking });
      continue;
    }
    if (item.type === "code") {
      const code = readBlockText(item, "code");
      if (code) blocks.push({ type: "code", code, language: readOptionalString(item.language) });
      continue;
    }
    if (item.type === "attachment") {
      const attachment = normalizeAttachmentContent(item);
      if (attachment) blocks.push(attachment);
      continue;
    }
    if (item.type === "image") {
      const image = normalizeImageContent(item);
      if (image) blocks.push(image);
      continue;
    }
    if (item.type === "video") {
      const video = normalizeVideoContent(item);
      if (video) blocks.push(video);
      continue;
    }
    const text = readBlockText(item, "text");
    if (text) blocks.push({ type: "text", text });
  }
  return blocks;
}

function normalizeMessageContent(content: unknown): ChatMessageContent | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const blocks = content
    .map((item) => normalizeMessageContentBlock(item))
    .filter((item): item is ChatMessageContentBlock => item !== null);
  return blocks.length > 0 ? blocks : undefined;
}

function normalizeMessageContentBlock(value: unknown): ChatMessageContentBlock | null {
  if (typeof value === "string") return value ? { type: "text", text: value } : null;
  if (!isRecord(value)) return null;

  if (value.type === "text") {
    const text = readBlockText(value, "text");
    return text ? { type: "text", text } : null;
  }
  if (value.type === "thinking") {
    const thinking = readBlockText(value, "thinking");
    return thinking ? { type: "thinking", thinking } : null;
  }
  if (value.type === "code") {
    const code = readBlockText(value, "code");
    return code ? { type: "code", code, language: readOptionalString(value.language) } : null;
  }
  if (value.type === "attachment") {
    return normalizeAttachmentContent(value);
  }
  if (value.type === "toolCall") {
    return {
      type: "toolCall",
      toolCallId: readToolCallId(value),
      toolName: readToolName(value),
      input: readToolInput(value)
    };
  }
  if (value.type === "image") {
    return normalizeImageContent(value);
  }
  if (value.type === "video") {
    return normalizeVideoContent(value);
  }

  const text = readBlockText(value, "text");
  return text ? { type: "text", text } : null;
}

function normalizeImageContent(value: Record<string, unknown>): ChatMessageContentBlock | null {
  if (isRecord(value.source)) {
    const sourceType = value.source.type === "url" ? "url" : value.source.type === "base64" ? "base64" : null;
    if (!sourceType) return null;
    return {
      type: "image",
      source: {
        type: sourceType,
        media_type: typeof value.source.media_type === "string" ? value.source.media_type : undefined,
        data: typeof value.source.data === "string" ? value.source.data : undefined,
        url: typeof value.source.url === "string" ? value.source.url : undefined
      }
    };
  }
  const data = typeof value.data === "string" ? value.data : undefined;
  const mimeType = typeof value.mimeType === "string" ? value.mimeType : undefined;
  return data || mimeType ? { type: "image", data, mimeType } : null;
}

function normalizeVideoContent(value: Record<string, unknown>): ChatMessageContentBlock | null {
  if (isRecord(value.source)) {
    const sourceType = value.source.type === "url" ? "url" : value.source.type === "base64" ? "base64" : null;
    if (!sourceType) return null;
    return {
      type: "video",
      source: {
        type: sourceType,
        media_type: typeof value.source.media_type === "string" ? value.source.media_type : undefined,
        data: typeof value.source.data === "string" ? value.source.data : undefined,
        url: typeof value.source.url === "string" ? value.source.url : undefined
      }
    };
  }
  const data = typeof value.data === "string" ? value.data : undefined;
  const mimeType = typeof value.mimeType === "string" ? value.mimeType : undefined;
  return data || mimeType ? { type: "video", data, mimeType } : null;
}

function normalizeAttachmentContent(value: Record<string, unknown>): ChatMessageContentBlock | null {
  const name = readOptionalString(value.name) || basenameForDisplay(readOptionalString(value.path) || "");
  if (!name) return null;
  return {
    type: "attachment",
    name,
    path: readOptionalString(value.path)
  };
}

function blocksToMessageText(blocks: ChatMessageBlock[]): string {
  const text = blocks
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "code") {
        const language = block.language?.trim();
        return language ? `\`\`\`${language}\n${block.code}\n\`\`\`` : `\`\`\`\n${block.code}\n\`\`\``;
      }
      if (block.type === "attachment") return `附件：${block.name}`;
      if (block.type === "video") return "视频";
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
  return displayPromptFileBlocks(text);
}

function createDisplayBlocks(text: string, imageAttachments: Attachment[]): ChatMessageBlock[] | undefined {
  const blocks: ChatMessageBlock[] = text ? displayTextAsBlocks(text) : [];
  for (const attachment of imageAttachments) {
    if (!attachment.mimeType.startsWith("image/")) continue;
    blocks.push({ type: "image", source: { type: "url", url: attachment.path }, mimeType: attachment.mimeType });
  }
  return blocks.length > 0 ? blocks : undefined;
}

function clampImageViewerZoom(zoom: number): number {
  return Math.min(8, Math.max(0.02, zoom));
}

function messageImageMimeType(block: ImageMessageBlock, path: string): string {
  if (block.source?.type === "base64") return block.source.media_type ?? block.mimeType ?? "image/png";
  if (block.mimeType) return block.mimeType;
  const extension = stripMediaUrlSuffix(path).match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  return extension ? imageMimeTypesByExtension[extension] ?? "" : "";
}

const imageMimeTypesByExtension: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  tif: "image/tiff",
  tiff: "image/tiff",
  webp: "image/webp"
};

function messageImageSrc(block: ImageMessageBlock, projectId?: string, projectPath?: string): string {
  if (block.source?.type === "url") {
    return resolveMediaUrl(block.source.url ?? "", projectId, projectPath);
  }
  if (block.source?.type === "base64") {
    const mimeType = block.source.media_type ?? "image/png";
    return block.source.data ? `data:${mimeType};base64,${block.source.data}` : "";
  }
  const mimeType = block.mimeType ?? "image/png";
  return block.data ? `data:${mimeType};base64,${block.data}` : "";
}

function messageVideoSrc(block: VideoMessageBlock, projectId?: string, projectPath?: string): string {
  if (block.source?.type === "url") {
    return resolveMediaUrl(block.source.url ?? "", projectId, projectPath);
  }
  if (block.source?.type === "base64") {
    const mimeType = block.source.media_type ?? "video/mp4";
    return block.source.data ? `data:${mimeType};base64,${block.source.data}` : "";
  }
  const mimeType = block.mimeType ?? "video/mp4";
  return block.data ? `data:${mimeType};base64,${block.data}` : "";
}

function mediaReferencePathForBlock(block: ChatMessageBlock, projectPath?: string): string {
  if (block.type !== "image" && block.type !== "video") return "";
  if (block.source?.type !== "url") return "";
  return mediaReferencePathFromUrl(block.source.url ?? "", projectPath);
}

function mediaReferencePathFromUrl(url: string, projectPath?: string): string {
  const value = url.trim();
  if (!value || /^(?:data:|blob:)/i.test(value)) return "";
  const apiPath = readFileDownloadPath(value);
  if (apiPath) return normalizeLocalMediaReference(apiPath, projectPath);
  if (/^https?:\/\//i.test(value)) return isImageMediaPath(value) || isVideoMediaPath(value) ? value : "";
  return normalizeLocalMediaReference(value, projectPath);
}

function readFileDownloadPath(value: string): string {
  if (!value.includes("/api/file-download")) return "";
  try {
    const baseUrl = typeof window === "undefined" ? "http://localhost" : window.location.origin;
    const parsed = new URL(value, baseUrl);
    if (parsed.pathname !== "/api/file-download") return "";
    return parsed.searchParams.get("path") ?? "";
  } catch {
    return "";
  }
}

function normalizeLocalMediaReference(value: string, projectPath?: string): string {
  const relativePath = stripMediaUrlSuffix(mediaProjectRelativePath(value, projectPath));
  return isImageMediaPath(relativePath) || isVideoMediaPath(relativePath) ? relativePath : "";
}

function stripMediaUrlSuffix(value: string): string {
  const suffixIndex = value.search(/[?#]/u);
  return suffixIndex === -1 ? value : value.slice(0, suffixIndex);
}

function codeBlockId(message: ChatMessage, index: number): string {
  return `${message.id}-code-${index}`;
}

function codeBlockLanguage(block: Extract<ChatMessageBlock, { type: "code" }>): string {
  return block.language?.trim() || "code";
}

function readBlockText(record: Record<string, unknown>, primaryKey: string): string {
  const primary = record[primaryKey];
  if (typeof primary === "string") return primary;
  if (typeof record.text === "string") return record.text;
  if (typeof record.content === "string") return record.content;
  return "";
}

function readToolCallId(record: Record<string, unknown>): string {
  if (typeof record.toolCallId === "string") return record.toolCallId;
  if (typeof record.id === "string") return record.id;
  return "";
}

function readToolName(record: Record<string, unknown>): string {
  if (typeof record.toolName === "string") return record.toolName;
  if (typeof record.name === "string") return record.name;
  return "";
}

function readToolInput(record: Record<string, unknown>): Record<string, unknown> {
  if (isRecord(record.input)) return record.input;
  if (isRecord(record.arguments)) return record.arguments;
  return {};
}

function readMessageUsage(value: unknown): ChatMessageUsage | undefined {
  if (!isRecord(value)) return undefined;
  const input = readNumber(value.input);
  const output = readNumber(value.output);
  const cacheRead = readNumber(value.cacheRead);
  const cacheWrite = readNumber(value.cacheWrite);
  const costTotal = isRecord(value.cost) ? readNumber(value.cost.total) : 0;
  if (input + output + cacheRead + cacheWrite + costTotal <= 0) return undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(costTotal > 0 ? { cost: { total: costTotal } } : {})
  };
}

function readMessageId(record: Record<string, unknown>, fallbackId: string): string {
  if (typeof record.id === "string") return record.id;
  if (typeof record.entryId === "string") return record.entryId;
  return fallbackId;
}

function formatEventTime(timestamp: number): string {
  return formatDisplayTime(new Date(timestamp));
}

function formatDisplayTime(date: Date): string {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  }
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function visibleProjectFiles(files: ProjectFile[], expandedPaths: Record<string, boolean>): ProjectFile[] {
  const result: ProjectFile[] = [];
  const collapsedDepths: number[] = [];

  for (const file of files) {
    while (collapsedDepths.length > 0 && collapsedDepths[collapsedDepths.length - 1] >= file.depth) {
      collapsedDepths.pop();
    }
    if (collapsedDepths.length > 0) continue;

    result.push(file);
    const isExpanded = expandedPaths[file.path] ?? shouldProjectFileExpandByDefault(file);
    if (file.type === "folder" && !isExpanded) {
      collapsedDepths.push(file.depth);
    }
  }

  return result;
}

function shouldProjectFileExpandByDefault(file: ProjectFile): boolean {
  return file.depth < 1 && file.path.replace(/\\/g, "/").toLowerCase() !== ".pi";
}

function readNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isThinkingLevelId(value: unknown): value is ThinkingLevelId {
  return typeof value === "string" && thinkingLevels.some((level) => level.id === value);
}

function normalizeToolEntries(value: ToolEntry[] | { tools?: ToolEntry[] } | undefined): ToolEntry[] {
  if (Array.isArray(value)) return value;
  return value?.tools ?? [];
}

function createTaskChannelOptions(resources: ResourceItem[]): TaskChannelOption[] {
  const result: TaskChannelOption[] = [];
  const seen = new Set<string>();
  for (const resource of resources) {
    if (!resource.enabled) continue;
    const channels = resource.manifest?.channels ?? {};
    for (const [id, channel] of Object.entries(channels)) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push({ id, label: channel.label || id });
    }
  }
  return result;
}

function pluginSchemaFields(resource: { manifest?: ExtensionConfigDeclaration }, config: Record<string, unknown>): PluginSchemaField[] {
  const schema = resource.manifest?.configSchema;
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  return flattenPluginSchemaFields(schema.properties, resource.manifest?.uiHints ?? {}, config, "");
}

function pluginConfigGroups(resource: ResourceItem, fields: PluginSchemaField[]): PluginConfigGroup[] {
  if (fields.some((field) => !field.path.includes("."))) return [];
  const roots = fields.map((field) => pluginFieldRoot(field.path)).filter(Boolean);
  const uniqueRoots = [...new Set(roots)];
  if (uniqueRoots.length < 2) return [];
  return uniqueRoots.map((id) => ({
    id,
    label: pluginConfigGroupLabel(resource, id)
  }));
}

function pluginConfigGroupLabel(resource: ResourceItem, groupId: string): string {
  const hint = resource.manifest?.uiHints?.[groupId];
  if (hint?.label) return hint.label;
  return groupId;
}

function pluginFieldRoot(path: string): string {
  return path.split(".")[0] ?? "";
}

function createModelPatternOptions(models: Model[]): ModelPatternOption[] {
  return models
    .filter((model) => model.provider && model.modelId)
    .map((model) => ({
      value: `${model.provider}/${model.modelId}`,
      label: model.label || `${model.provider}/${model.modelId}`,
      provider: model.provider,
      providerLabel: model.providerLabel || model.provider,
      kind: "chat" as const
    }));
}

function createCapabilityModelPatternOptions(groups: ModelCapabilityGroups): ModelPatternOption[] {
  return (Object.entries(groups) as Array<[ModelCapabilityKind, ModelCapabilityGroups[ModelCapabilityKind]]>)
    .flatMap(([kind, group]) =>
      group.models
        .filter((model) => model.id.trim())
        .map((model) => {
          const provider = model.provider.trim() || "custom";
          return {
            value: `${provider}/${model.id.trim()}`,
            label: model.name || model.id,
            provider,
            providerLabel: provider,
            kind
          };
        })
    );
}

function pluginModelOptionsForField(field: PluginSchemaField, options: ModelPatternOption[]): ModelPatternOption[] {
  const knownValues = new Set(options.map((option) => option.value));
  const currentValues = isModelFallbackPluginField(field)
    ? splitPluginModelPatterns(pluginConfigFieldTextValue(field))
    : [pluginConfigFieldTextValue(field).trim()].filter(Boolean);
  const missingOptions = currentValues
    .filter((value) => !knownValues.has(value))
    .map((value) => ({
      value,
      label: `当前值：${value}`,
      provider: "手动",
      providerLabel: "手动",
      kind: field.modelKind
    }));
  return [...missingOptions, ...options];
}

function pluginFallbackModelSelected(field: PluginSchemaField, value: string): boolean {
  return splitPluginModelPatterns(pluginConfigFieldTextValue(field)).includes(value);
}

function isModelPrimaryPluginField(field: PluginSchemaField): boolean {
  return field.path.endsWith(".model.primary");
}

function isModelFallbackPluginField(field: PluginSchemaField): boolean {
  return field.path.endsWith(".model.fallbacks");
}

function setNestedConfigValue(config: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path.split(".");
  const result = cloneConfig(config);
  let current: Record<string, unknown> = result;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    const nextObject = isRecord(next) ? { ...next } : {};
    current[part] = nextObject;
    current = nextObject;
  }
  const key = parts[parts.length - 1];
  if (value === undefined || value === "") {
    delete current[key];
  } else {
    current[key] = value;
  }
  return pruneEmptyObjects(result);
}

function cloneConfig(config: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
}

function sameJsonObject(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function pruneEmptyObjects(value: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (isRecord(item)) {
      const pruned = pruneEmptyObjects(item);
      if (Object.keys(pruned).length > 0) result[key] = pruned;
    } else if (item !== undefined) {
      result[key] = item;
    }
  }
  return result;
}

function inferToolPreset(tools: ToolEntry[]): ToolPresetId {
  const activeNames = tools.filter((tool) => tool.active && builtInToolNames.has(tool.name)).map((tool) => tool.name).sort();
  if (activeNames.length === 0) return "none";
  for (const preset of toolPresetOptions) {
    if (activeNames.join(",") === [...preset.tools].sort().join(",")) return preset.id;
  }
  return "default";
}

function applyToolSelection(tools: ToolEntry[], toolNames: string[]): ToolEntry[] {
  const selectedNames = new Set(toolNames);
  return tools.map((tool) => ({
    ...tool,
    active: builtInToolNames.has(tool.name) ? selectedNames.has(tool.name) : tool.active
  }));
}

function isTextMessageBlock(block: ChatMessageBlock): block is TextMessageBlock {
  return block.type === "text";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const inlineTextAttachmentExtensions = new Set([
  ".bat",
  ".c",
  ".cmd",
  ".cpp",
  ".cs",
  ".css",
  ".csv",
  ".go",
  ".h",
  ".hpp",
  ".html",
  ".ini",
  ".java",
  ".js",
  ".json",
  ".jsx",
  ".log",
  ".md",
  ".php",
  ".ps1",
  ".py",
  ".rb",
  ".rs",
  ".sh",
  ".sql",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml"
]);
const inlineTextAttachmentMimeTypes = new Set([
  "application/json",
  "application/javascript",
  "application/typescript",
  "application/xml",
  "application/x-yaml",
  "application/yaml",
  "text/csv",
  "text/html",
  "text/javascript",
  "text/markdown",
  "text/plain",
  "text/xml",
  "text/yaml"
]);

function displayPromptFileBlocks(text: string): string {
  const visibleText = stripPromptMetadataBlocks(text);
  if (!visibleText.includes("<file")) return visibleText;
  return visibleText
    .replace(/<file\s+name="([^"]*)"[^>]*>[\s\S]*?<\/file>/g, (_match, encodedName: string) => {
      const fileName = basenameForDisplay(unescapeXmlAttribute(encodedName));
      return `附件：${fileName || "文件"}`;
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function displayTextAsBlocks(text: string, parseTextMedia = true, parseThinking = false): ChatMessageBlock[] {
  const visibleText = stripPromptMetadataBlocks(text);
  if (!visibleText) return [];
  if (!visibleText.includes("<file")) return splitMarkdownCodeBlocks(visibleText, parseTextMedia, parseThinking);
  const blocks: ChatMessageBlock[] = [];
  const pattern = /<file\s+name="([^"]*)"[^>]*>[\s\S]*?<\/file>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(visibleText)) !== null) {
    blocks.push(...splitMarkdownCodeBlocks(visibleText.slice(lastIndex, match.index), parseTextMedia, parseThinking));
    const path = unescapeXmlAttribute(match[1] ?? "");
    blocks.push({ type: "attachment", name: basenameForDisplay(path) || "文件", path });
    lastIndex = pattern.lastIndex;
  }
  blocks.push(...splitMarkdownCodeBlocks(visibleText.slice(lastIndex), parseTextMedia, parseThinking));
  return blocks.length > 0 ? blocks : [{ type: "text", text: visibleText }];
}

function splitMarkdownCodeBlocks(text: string, parseTextMedia = true, parseThinking = false): ChatMessageBlock[] {
  if (!text) return [];

  const blocks: ChatMessageBlock[] = [];
  const lines = text.split(/\r?\n/);
  const textLines: string[] = [];
  let codeFence: { marker: string; size: number; language: string } | null = null;
  let codeLines: string[] = [];

  const flushText = () => {
      const value = textLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      if (value) {
        const textBlocks = parseTextMedia ? splitMarkdownMediaBlocks(value) : [{ type: "text" as const, text: value }];
        blocks.push(...(parseThinking ? splitExplicitThinkingBlocks(textBlocks) : textBlocks));
      }
      textLines.length = 0;
    };

  const flushCode = () => {
    const code = codeLines.join("\n").replace(/\s+$/u, "");
    blocks.push({ type: "code", code, language: codeFence?.language || undefined });
    codeLines = [];
  };

  for (const line of lines) {
    if (!codeFence) {
      const openMatch = line.match(/^ {0,3}((`{3,})|(~{3,}))\s*(.*)$/);
      if (openMatch) {
        flushText();
        const fence = openMatch[1];
        const info = openMatch[4]?.trim() ?? "";
        codeFence = {
          marker: fence[0] ?? "`",
          size: fence.length,
          language: info.split(/\s+/)[0] ?? ""
        };
        codeLines = [];
        continue;
      }
      textLines.push(line);
      continue;
    }

    const closeMatch = line.match(/^ {0,3}((`{3,})|(~{3,}))\s*$/);
    if (closeMatch && closeMatch[1][0] === codeFence.marker && closeMatch[1].length >= codeFence.size) {
      flushCode();
      codeFence = null;
      continue;
    }
    codeLines.push(line);
  }

  if (codeFence) flushCode();
  flushText();
  return blocks;
}

function extractRecentMediaReferencesFromText(text: string): RecentMediaReference[] {
  if (!text) return [];
  const refs: RecentMediaReference[] = [];
  const mediaPathPattern = /(?:^|[\s"'`(（:：])((?:Attachments\/|\.\/Attachments\/|\/?api\/file-download\?)[^\r\n<>"'`]*?\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|mp4|m4v|mov|ogv|webm)(?:[?#][^\s<>"'`]*)?)/gi;
  for (const match of stripPromptMetadataBlocks(text).replace(/\\/g, "/").matchAll(mediaPathPattern)) {
    const rawPath = normalizeMarkdownMediaUrl(match[1] ?? "");
    if (!rawPath) continue;
    const apiPath = readFileDownloadPath(rawPath);
    const path = apiPath || rawPath;
    if (isImageMediaPath(path)) {
      refs.push({ kind: "image", path, name: basenameForDisplay(path) });
    } else if (isVideoMediaPath(path)) {
      refs.push({ kind: "video", path, name: basenameForDisplay(path) });
    }
  }
  return refs;
}

function resolveMediaUrl(url: string, projectId?: string, projectPath?: string): string {
  const value = url.trim();
  if (!value) return "";
  if (/^(?:https?:|data:|blob:)/i.test(value)) return value;
  if (value.startsWith("/api/")) return value;

  const relativePath = mediaProjectRelativePath(value, projectPath);
  if (!relativePath || !projectId) return value.startsWith("/") ? value : "";
  return `/api/file-download?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(relativePath)}&inline=1`;
}

function mediaProjectRelativePath(url: string, projectPath?: string): string {
  let value = url.trim().replace(/\\/g, "/");
  if (!value || value.startsWith("#") || (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:\//i.test(value))) return "";
  try {
    value = decodeURIComponent(value);
  } catch {
    // Keep the original value when it is not URL-encoded.
  }

  if (/^[a-z]:\//i.test(value) && projectPath) {
    const normalizedProjectPath = projectPath.replace(/\\/g, "/").replace(/\/+$/u, "");
    if (value.toLowerCase().startsWith(`${normalizedProjectPath.toLowerCase()}/`)) {
      value = value.slice(normalizedProjectPath.length + 1);
    } else {
      return "";
    }
  }

  value = value.replace(/^\.\/+/u, "").replace(/^\/+/u, "");
  if (!value || value.split("/").some((part) => part === "..")) return "";
  return value;
}

function basenameForDisplay(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const name = normalized.split("/").filter(Boolean).pop() ?? filePath;
  return name.replace(/^\d{10,}-(.+)$/u, "$1");
}

function unescapeXmlAttribute(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function normalizeModelInput(value: string[] | undefined): string[] {
  const normalized = (value ?? ["text"]).filter((item) => item === "text" || item === "image");
  return normalized.length > 0 ? Array.from(new Set(normalized)) : ["text"];
}

function formatAttachmentForPrompt(attachment: Attachment): string {
  if (attachment.mimeType.toLowerCase().startsWith("image/")) {
    return `<file name="${escapeXmlAttribute(attachment.path)}">[参考图路径。图生图/图生视频时放入 inputImagePaths。]</file>`;
  }
  if (attachment.textContent !== undefined) {
    const normalized = attachment.textContent.replace(/\r\n/g, "\n");
    const truncated = attachment.textTruncated === true || normalized.length > inlineAttachmentMaxChars;
    const content = truncated
      ? `${normalized.slice(0, inlineAttachmentMaxChars)}\n\n[Attachment truncated.]`
      : normalized;
    return `<file name="${escapeXmlAttribute(attachment.path)}">\n${content}\n</file>`;
  }
  return `<file name="${escapeXmlAttribute(attachment.path)}">[附件已上传到此路径，内容未内联。需要查看时请读取这个文件。]</file>`;
}

function isInlineTextAttachmentInfo(name: string, mimeTypeValue: string): boolean {
  const mimeType = mimeTypeValue.toLowerCase();
  if (mimeType.startsWith("text/") || inlineTextAttachmentMimeTypes.has(mimeType)) return true;
  const normalizedName = name.toLowerCase();
  const dotIndex = normalizedName.lastIndexOf(".");
  return dotIndex !== -1 && inlineTextAttachmentExtensions.has(normalizedName.slice(dotIndex));
}

async function readInlineAttachmentTextSnippet(file: File, name: string, mimeType: string): Promise<{ text: string; truncated: boolean } | null> {
  if (!isInlineTextAttachmentInfo(name, mimeType)) return null;
  const maxBytes = inlineAttachmentMaxChars * 4;
  const text = await file.slice(0, maxBytes).text();
  const normalized = text.replace(/\r\n/g, "\n");
  return {
    text: normalized.slice(0, inlineAttachmentMaxChars),
    truncated: file.size > maxBytes || normalized.length > inlineAttachmentMaxChars
  };
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("文件读取失败"));
        return;
      }
      resolve(result.split(",", 2)[1] ?? "");
    });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("文件读取失败")));
    reader.readAsDataURL(file);
  });
}

type PreparedAttachmentUpload = {
  name: string;
  mimeType: string;
  content: Blob;
  optimized: boolean;
};

async function uploadPreparedAttachment(endpoint: "/api/upload" | "/api/upload-temp", prepared: PreparedAttachmentUpload, projectId: string): Promise<Response> {
  const params = new URLSearchParams({
    projectId,
    name: prepared.name,
    mimeType: prepared.mimeType
  });
  return fetch(`${endpoint}?${params.toString()}`, {
    method: "POST",
    headers: { "Content-Type": prepared.mimeType },
    body: prepared.content
  });
}

async function readAttachmentUploadError(response: Response): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: string } | null;
  if (response.status === 413) {
    return `单文件超过 ${formatBytes(mediaInputDefaultMaxDecodeBytes)} 上限`;
  }
  return data?.error?.trim() || `HTTP ${response.status}`;
}

function hasDraggedFiles(event: DragEvent): boolean {
  const transfer = event.dataTransfer;
  if (!transfer) return false;
  return Array.from(transfer.types).some((type) => type.toLowerCase() === "files") || transfer.files.length > 0;
}

async function prepareAttachmentFileForUpload(file: File, forceImageOptimization = false): Promise<PreparedAttachmentUpload> {
  if (!shouldOptimizeUploadImage(file, forceImageOptimization)) {
    return {
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      content: file,
      optimized: false
    };
  }

  try {
    const originalDataUrl = await readFileAsDataUrl(file);
    const image = await loadImageElement(originalDataUrl);
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    const { width, height } = getUploadImageTargetDimensions(sourceWidth, sourceHeight);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      return {
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        content: file,
        optimized: false
      };
    }

    context.drawImage(image, 0, 0, width, height);
    const outputMimeType = getUploadImageOutputMimeType(file.type);
    const quality = outputMimeType === "image/webp" ? uploadImageWebpQuality : uploadImageJpegQuality;
    const optimizedBlob = await canvasToBlob(canvas, outputMimeType, quality);
    if (optimizedBlob.size >= file.size * 0.98) {
      return {
        name: file.name,
        mimeType: file.type || outputMimeType,
        content: file,
        optimized: false
      };
    }

    return {
      name: replaceFileExtension(file.name, extensionForUploadMime(outputMimeType)),
      mimeType: outputMimeType,
      content: optimizedBlob,
      optimized: true
    };
  } catch {
    return {
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      content: file,
      optimized: false
    };
  }
}

function shouldOptimizeUploadImage(file: File, force = false): boolean {
  const mimeType = file.type.toLowerCase();
  return (force || file.size > uploadImageCompressThresholdBytes)
    && mimeType.startsWith("image/")
    && mimeType !== "image/gif"
    && mimeType !== "image/svg+xml";
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("文件读取失败"));
        return;
      }
      resolve(result);
    });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("文件读取失败")));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image), { once: true });
    image.addEventListener("error", () => reject(new Error("图片加载失败")), { once: true });
    image.src = dataUrl;
  });
}

function getUploadImageTargetDimensions(width: number, height: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 1, height: 1 };
  const sideScale = Math.min(1, uploadImageMaxOutputSide / Math.max(width, height));
  const pixelScale = Math.min(1, Math.sqrt(uploadImageMaxOutputPixels / (width * height)));
  const scale = Math.min(sideScale, pixelScale);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

function getUploadImageOutputMimeType(inputMimeType: string): "image/jpeg" | "image/webp" {
  const normalized = inputMimeType.toLowerCase();
  return normalized === "image/png" || normalized === "image/webp" ? "image/webp" : "image/jpeg";
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("图片导出失败"));
        return;
      }
      resolve(blob);
    }, mimeType, quality);
  });
}

function extensionForUploadMime(mimeType: string): string {
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/jpeg") return "jpg";
  return "png";
}

function replaceFileExtension(fileName: string, extension: string): string {
  const dotIndex = fileName.lastIndexOf(".");
  const base = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  return `${base}.${extension}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDurationLabel(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} 小时`;
  return `${Math.round(hours / 24)} 天`;
}

function formatPlanTime(value: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(ms));
}

function clampIntegerInput(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function clampDurationMs(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function readStoredNumber(key: string, fallback: number): number {
  const value = readBrandStorage(key);
  if (value === null) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resolveInitialProjectId(projects: Project[]): string {
  const storedProjectId = readBrandStorage(activeProjectStorageKey);
  if (storedProjectId && projects.some((project) => project.id === storedProjectId)) return storedProjectId;
  return projects[0]?.id ?? "";
}

function storeActiveProjectId(projectId: string): void {
  if (projectId) {
    window.localStorage.setItem(activeProjectStorageKey, projectId);
  } else {
    window.localStorage.removeItem(activeProjectStorageKey);
  }
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}
