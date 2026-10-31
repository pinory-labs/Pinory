import { executionModes, type ExecutionMode } from "../shared/execution-mode.ts";
import { useProjectRequests } from "./app/project-requests";
import { readAuthStatus } from "./app/auth-status";
import { usePromptSettings } from "./app/prompt-settings";
import { writeClipboardText } from "./app/clipboard";
import { createClientId } from "./app/client-id";
import { resolveMediaUrl, mediaProjectRelativePath } from "./app/media-url";
import { resolveSessionComposerContext, type SessionComposerContext } from "./app/session-composer";
import { aggregateCacheStatus, cacheStatus, formatCacheRate } from "../shared/cache-usage";
import PlatformCenter from "./components/PlatformCenter.vue";
import SessionTransferMenu from "./components/SessionTransferMenu.vue";
import CollaborationCenter from "./components/CollaborationCenter.vue";
import WorkspaceAccessPanel from "./components/WorkspaceAccessPanel.vue";
import type { CollaborationSelection } from "../shared/collaboration";
import { currentLaunchId, launchDialog, requestAppBack } from "./app/app-platform";
import { readAppLaunchOptions } from "../shared/app-launch";
import type { AppOpenTarget, AppLaunch, ActivityItem } from "../../resources/extension-runtime/platform-contract";
import { useAppWorkspace } from "./app/app-workspace";
import { refreshExtensionDrafts, type ExtensionDraft } from "./app/extension-drafts";
import { createMobileAppNavigation } from "./app/mobile-app-navigation";
import ExtensionConfigForm from "./components/ExtensionConfigForm.vue";
import HorizontalToolStrip from "./components/HorizontalToolStrip.vue";
import AppsLauncher from "./components/AppsLauncher.vue";
import StandaloneBottomBar from "./components/StandaloneBottomBar.vue";
import DialogFrame from "./components/DialogFrame.vue";
import SettingsPageFrame from "./components/SettingsPageFrame.vue";
import { createSettingsPageNavigation } from "./app/settings-page-navigation";
import HomeScreenGuide from "./components/HomeScreenGuide.vue";
import AppActionsMenu from "./components/AppActionsMenu.vue";
import AppDetailsDialog from "./components/AppDetailsDialog.vue";
import AppShareSheet from "./components/AppShareSheet.vue";
import LinkedText from "./components/LinkedText.vue";
import { resolveFileLink } from "../../resources/extension-runtime/file-links";
import ExtensionUninstallDialog from "./components/ExtensionUninstallDialog.vue";
import type { ExtensionUninstallRequest } from "../shared/extension-uninstall";
import ComposerPopover from "./components/ComposerPopover.vue";
import { flattenConfigFields as flattenPluginSchemaFields, configFieldText as pluginConfigFieldTextValue, splitModelPatterns as splitPluginModelPatterns, type ExtensionConfigField as PluginSchemaField } from "./app/extension-config";
import type { ExtensionConfigDeclaration } from "../shared/extension-config";
import { computed, defineAsyncComponent, defineComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from "vue";
import type { PropType } from "vue";
import type { AppSharePrompt } from "../shared/apps";
import { thinkingLevels } from "./app/constants";
import { AssistantStreamAccumulator } from "../shared/assistant-stream.ts";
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
  shouldParseMessageTextMedia} from "./app/message-flow";
import { isImageMediaPath, isVideoMediaPath, mediaBlockDedupeKey, normalizeMarkdownMediaUrl, splitMarkdownMediaBlocks } from "./app/markdown-media";
import { providerProfiles, providerProfile, recommendedCapabilityApi } from "../shared/provider-profiles";
import { capabilityApiOptions, capabilityKindDescriptions, capabilityKindLabels, capabilityManagerTabs, defaultCapabilityInput, defaultCapabilityOutput } from "./app/model-capabilities";
import type { MediaModelCapabilities } from "../shared/media-capabilities";
import { mergeFetchedModelDrafts, modelConfigFingerprint, nextProviderId } from "./app/model-manager-state";
import { chatProtocolDefaults } from "../shared/chat-protocol-defaults";
import { resolveModelConnection } from '../shared/model-connections';
import { resolveCapability, type ChatModelMetadata } from '../shared/chat-model-capabilities';
import { attachPromptModelSelection, reconcileRuntimeModelSelection, snapshotPromptModelSelection, type PromptModelSelection } from "./app/model-selection";
import { stripPromptMetadataBlocks } from "./app/prompt-metadata";
import { splitExplicitThinkingBlocks } from "./app/thinking-blocks";
import { messageCanProvideRecentMedia, recentMediaReferenceMaxItems, recentMediaReferenceMaxTurns } from "./app/recent-media";
import { applyDocumentTheme, persistThemePreference, readThemePreference } from "./app/theme-preference";
import { readLocalStorage } from "./app/local-storage";
import { contextPruningTitle, readContextPruningStats, readSessionContextPruningPreference, writeSessionContextPruningPreference as persistSessionContextPruningPreference } from "./app/session-context-pruning";
import type { ContextPruningStats } from "../shared/context-pruning";
import { activeRightPanelTab, buildExtensionPanelUrl, collectRightExtensionPanels, type RightPanelTab, type RightExtensionPanel } from "./app/right-panel";
import { assistantConversationPartCount, assistantFinalReplyBlocks, buildAssistantTurnProcessLayout, displayToolActivityName, groupAssistantDisplayBlocks, shouldShowAssistantReplyDivider as shouldShowAssistantReplyDividerForItems, toolActivityPreview, toolActivityStatus, type AssistantDisplayItem, type AssistantProcessViewEntry, type AssistantTurnProcessLayout, type ToolActivityItem, type ToolActivityState } from "./app/tool-activity";
import { uploadPreparedAttachment, type PreparedAttachmentUpload } from "./app/attachment-upload";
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
import { assistantSpeechText as extractAssistantSpeechText } from "./app/speech-text";
import { estimateTokenBreakdown } from "./app/token-breakdown";
import {
  cloneComposerDraft,
  hasComposerDraft,
  mergeRejectedComposerDraft,
  type ComposerDraftSnapshot
} from "./app/composer-draft";
import AssistantProcessGroup from "./components/AssistantProcessGroup.vue";
import ToolActivityGroup from "./components/ToolActivityGroup.vue";
import WorkspaceAppView from "./components/WorkspaceAppView.vue";
import WorkspaceIcon from "./components/WorkspaceIcon.vue";
import AppIcon from "./components/AppIcon.vue";
import SecretApprovalDialog from "./components/SecretApprovalDialog.vue";
import UserInputDialog from "./components/UserInputDialog.vue";
import SecurityApprovalPanel from "./components/SecurityApprovalPanel.vue";
import VoiceControls from "./components/VoiceControls.vue";
import { securityApprovalsKey, useSecurityApprovals } from "./app/security-approvals";
import { notifyPermissionChange } from "./app/permission-changes";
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
import type { AgentHealth, AgentState, AppDefinition, Attachment, BootstrapData, CapabilityItem, CapabilityModelConfig, ChatMessage, ChatMessageBlock, ChatMessageContent, ChatMessageContentBlock, ChatMessageUsage, ConfigSummary, DialogKey, SettingsPageKey, ForkMessage, GitReviewSummary, McpServerConfig, MessagePage, Model, ModelAuthOperation, ModelCapabilityGroups, ModelCapabilityKind, ModelConfigModel, ModelConfigProvider, ModelProviderAuth, ModelsConfigResponse, PreparedCapability, Project, ProjectFile, PromptFile, ResourceImportKind, ResourceImportPreview, ResourceImportScope, ResourceItem, Session, SessionStats, SessionTreeEntry, SessionTreeNode, SkillItem, ThinkingLevelId, ThinkingLevelMap, ToolEntry, TopPanelKey } from "./app/types";

const ReviewPanel = defineAsyncComponent(() => import("./components/ReviewPanel.vue"));
const SecurityRunnerSettings = defineAsyncComponent(() => import("./components/SecurityRunnerSettings.vue"));
const PromptSettings = defineAsyncComponent(() => import("./components/PromptSettings.vue"));
const CapabilityParameterSettings = defineAsyncComponent(() => import("./components/CapabilityParameterSettings.vue"));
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

type VoiceControlsHandle = {
  speak: (text: string, key?: string) => Promise<boolean>;
  stopSpeech: () => void;
  activeSpeechKey: string;
};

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
  | { kind: "waiting_model"; stage?: string }
  | { kind: "retrying"; attempt: number; maxAttempts: number; waitUntil: number }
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
type PluginConfigGroup = {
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
const desktopMessagePageSize = 120;
const mobileMessagePageSize = 60;
const maxToolPanelTextLength = 64 * 1024;
const activeProjectStorageKey = "pinory.activeProjectId";
function apiUrl(path: string, projectId?: string): string {
  if (!path.startsWith("/api/sessions") && !path.startsWith("/api/agent/")) return path;
  try {
    const url = new URL(path, window.location.origin);
    if (projectId) url.searchParams.set("projectId", projectId);
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return path;
  }
}

function eventStreamUrl(sessionId: string, projectId?: string, afterSeq = 0, streamId?: string): string {
  const params = (afterSeq > 0 ? `?after=${encodeURIComponent(String(afterSeq))}` : "?replay=active") +
    (streamId ? `&stream=${encodeURIComponent(streamId)}` : "");
  const path = apiUrl(`/api/agent/${encodeURIComponent(sessionId)}/events${params}`, projectId);
  const { hostname, port, protocol } = window.location;
  if ((hostname === "127.0.0.1" || hostname === "localhost") && port && port !== "30143") {
    return `${protocol}//127.0.0.1:30143${path}`;
  }
    return path;
}

async function postAgentCommand<T = unknown>(sessionId: string, command: Record<string, unknown>, projectId?: string): Promise<T> {
  const response = await fetch(apiUrl(`/api/agent/${encodeURIComponent(sessionId)}`, projectId), {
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


const thinkingLevelDescriptions: Record<string, string> = {
  off: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高"
};


export default defineComponent({
  name: "App",
  components: { PromptSettings, CollaborationCenter, WorkspaceAccessPanel, SessionTransferMenu, PlatformCenter, UserInputDialog, ExtensionConfigForm, HorizontalToolStrip, AppsLauncher, StandaloneBottomBar, DialogFrame, SettingsPageFrame, HomeScreenGuide, AppActionsMenu, AppDetailsDialog, AppShareSheet, LinkedText, ExtensionUninstallDialog, ComposerPopover, AssistantProcessGroup, AppIcon, WorkspaceAppView, WorkspaceIcon, RightPanelTabs, ReviewPanel, ToolActivityGroup, SecretApprovalDialog, SecurityApprovalPanel, SecurityRunnerSettings, CapabilityParameterSettings, VoiceControls },
  props: {
    initialAuthStatus: { type: Object as PropType<AuthStatus>, default: null }
  },
  setup(props) {
    const activeProjectId = ref("");
    const projectRequests = useProjectRequests(activeProjectId);
    const projects = ref<Project[]>([]);
    const sessions = ref<Session[]>([]);
    const extensionTab = ref<"apps" | "plugins" | "skills">("apps");
    const selectedAppKey = ref("");
    const extensionDetailTab = ref<"settings" | "permissions">("settings");
    const appAvailabilityBusy = ref(false);
    const appDrafts = ref<Record<string, ExtensionDraft>>({});
    const appAdvancedOpen = ref(false);
    const appPanelNeedsReload = ref(false);
    const appSaveStatus = ref("");

    const isChatDrawerOpen = ref(false);
    const launchOptions = readAppLaunchOptions(new URL(location.href));
    const isExclusiveApp = launchOptions.exclusive;
    const exclusiveAgentPanel = launchOptions.agentPanel;
    const intendedAppLaunch = ref<AppLaunch>();
    const appLaunchLoading = ref(Boolean(currentLaunchId()));
    const appLaunchError = ref("");
    const clearAppSessionConfirm = ref(false), clearingAppSession = ref(false);
    const workspaceWidth = ref(window.innerWidth);
    const isMobilePlatform = ref((() => {
      const navigatorWithHints = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
      if (typeof navigatorWithHints.userAgentData?.mobile === "boolean") return navigatorWithHints.userAgentData.mobile;
      return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
        || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    })());
    const { apps, appTabs, activeAppKey, activeAppTab, appError, appCatalogError, appPreferencesError, isAppsExpanded, isAllAppsOpen, appListView, toggleAppListView, appDirty, closeConfirmAppKey, appConfirmAction, appBusy, openingAppKey, appDetails, navigateApp: navigateWorkspaceApp, changeAppView, confirmAppAction, showAppDetails, showAppErrorDetails, availableApps, pinnedApps, pinnedAppKeys, reorderApps, togglePinnedApp, appIsPinned, loadApps, openApp: openWorkspaceApp, deliverFile: deliverWorkspaceFile, closeApp, setMobileDisplayMode, handleAppInvalidated, replaceAppConnection } = useAppWorkspace({
      projectId: activeProjectId,
      onCatalogLoaded: previous => {
        appDrafts.value = refreshExtensionDrafts(
          Object.fromEntries(previous.map(app => [app.packageId, initialAppDraft(app)])),
          Object.fromEntries(apps.value.map(app => [app.packageId, initialAppDraft(app)])),
          appDrafts.value
        );
      },
      onOpenStarted: () => {
        if (isMobileLayout.value) cancelBackgroundMessageLoad();
      },
      onOpenFailed: () => {
        if (isMobileLayout.value && !activeAppTab.value && !messages.value.length && activeSessionId.value && !isBlankSession.value) {
          loadMessagesInBackground(sessions.value.find(session => session.id === activeSessionId.value));
        }
      },
      onActivate: () => {
        // An open App owns the main workspace. Keep its chat companion in the
        // right column on desktop, while mobile continues to use the App's
        // own immersive navigation.
        isChatDrawerOpen.value = !isMobileLayout.value && (!isExclusiveApp || exclusiveAgentPanel);
        rightPanelTab.value = "chat";
        isRightPanelVisible.value = false;
        if (isMobileLayout.value) closeSidebarDrawer();
        else {
          isSidebarVisible.value = false;
          isAllAppsOpen.value = true;
          isAppsExpanded.value = true;
        }
      },
      onEmpty: () => {
        isChatDrawerOpen.value = false;
        isRightPanelVisible.value = false;
        if (isMobileLayout.value) {
          isSidebarDrawerOpen.value = false;
          if (!messages.value.length && activeSessionId.value && !isBlankSession.value) {
            loadMessagesInBackground(sessions.value.find(session => session.id === activeSessionId.value));
          }
        } else isSidebarVisible.value = true;
      },
    });
    const appShareRequests = shallowRef<AppSharePrompt[]>([]);
    const fileAssociations = ref<Record<string, string>>({});
    const savedFileAssociations = ref<Record<string, string>>({});
    const fileAssociationsLoaded = ref(false);
    const fileAssociationCandidates = ref<Record<string, string[]>>({});
    const fileAssociationsError = ref("");
    const fileAssociationsDirty = computed(() => JSON.stringify(fileAssociations.value) !== JSON.stringify(savedFileAssociations.value));
    const fileOpenError = ref("");
    const failedDocument = shallowRef<import("../shared/apps").AppDocumentOpen>();
    async function loadFileAssociationSettings() {
      fileAssociationsLoaded.value = false;
      fileAssociationsError.value = "";
      try {
        const response = await fetch("/api/file-associations?" + new URLSearchParams({ projectId: activeProjectId.value }), { signal: AbortSignal.timeout(20_000) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "无法读取默认打开方式");
        fileAssociations.value = { ...data.associations }; savedFileAssociations.value = { ...data.associations }; fileAssociationCandidates.value = data.candidates ?? {}; fileAssociationsLoaded.value = true;
      } catch (error) { fileAssociationsError.value = String(error); }
    }
    function removeFileAssociation(type: string) { delete fileAssociations.value[type]; }
    function associationApps(type: string) {
      return apps.value.filter(app => fileAssociationCandidates.value[type]?.includes(app.key));
    }
    const activeAppSharePrompt = computed(() => appShareRequests.value[0] ?? null);
    watch(activeProjectId, () => {
      for (const request of appShareRequests.value) request.resolve(null);
      appShareRequests.value = [];
    }, { flush: "sync" });
    function settleAppShareRequest(requestId: string, targetKey: string | null) {
      const index = appShareRequests.value.findIndex(request => request.requestId === requestId);
      if (index < 0) return;
      const request = appShareRequests.value[index]!;
      appShareRequests.value = appShareRequests.value.filter((_, itemIndex) => itemIndex !== index);
      request.resolve(targetKey);
    }
    function enqueueAppShare(prompt: AppSharePrompt) {
      if (appShareRequests.value.some(request => request.requestId === prompt.requestId)) {
        prompt.resolve(null);
        return;
      }
      appShareRequests.value = [...appShareRequests.value, prompt];
    }
    function selectAppShareTarget(targetKey: string, remember = false) {
      const prompt = activeAppSharePrompt.value;
      if (prompt?.targets.some(target => target.key === targetKey)) { if (remember) prompt.onRemember?.(targetKey); settleAppShareRequest(prompt.requestId, targetKey); }
    }
    function closeAppShare() {
      const prompt = activeAppSharePrompt.value;
      if (prompt) settleAppShareRequest(prompt.requestId, null);
    }
    function cancelAppShareRequest(requestId: string) { settleAppShareRequest(requestId, null); }
    async function openChatFile(href: string) {
      const project = activeProject.value;
      if (!project) return;
      fileOpenError.value = ""; failedDocument.value = undefined;
      const link = resolveFileLink(href, project.path);
      if (link.kind !== "file") { if (link.kind === "invalid") fileOpenError.value = link.message; return; }
      const projectId = project.id;
      try {
        const response = await fetch("/api/attachments?" + new URLSearchParams({ operation: "inspect", projectId, path: link.path }), { signal: AbortSignal.timeout(20_000) });
        const file = await response.json();
        if (!response.ok) throw new Error(file.error ?? "无法打开文件");
        if (projectId === activeProjectId.value) await openDocument({ ...file, fragment: link.fragment, line: link.line });
      } catch (error) { if (projectId === activeProjectId.value) fileOpenError.value = error instanceof Error ? error.message : String(error); }
    }
    async function openDocument(file: import("../shared/apps").AppDocumentOpen, signal = AbortSignal.timeout(120_000)) {
      const projectId = activeProjectId.value;
      if (!projectId) throw new Error("请先选择项目");
      if (!apps.value.length) await loadApps(projectId);
      signal.throwIfAborted();
      let key = !file.chooseApp && file.targets.some(target => target.key === file.defaultKey) ? file.defaultKey : undefined;
      let remember = false;
      if (!key) {
        const requestId = createClientId();
        const cancel = () => cancelAppShareRequest(requestId);
        signal.addEventListener("abort", cancel, { once: true });
        try {
          key = await new Promise<string | null>(resolve => enqueueAppShare({ requestId, sourceKey: "workspace", title: "打开方式", remember: true,
            file, targets: file.targets, onRemember: () => { remember = true; },
            ...(file.type === "file" ? { downloadUrl: "/api/attachments?" + new URLSearchParams({ operation: "download", projectId, path: file.path }) } : {}), resolve })) ?? undefined;
        } finally { signal.removeEventListener("abort", cancel); }
      }
      signal.throwIfAborted();
      if (!key) return { cancelled: true };
      if (projectId !== activeProjectId.value) throw new Error("项目已切换，打开已取消");
      const target = apps.value.find(app => app.key === key && app.enabled && app.available);
      if (!target) throw new Error("目标应用已不可用，请重新选择打开方式");
      if (isExclusiveApp && target.key !== activeAppTab.value?.definition.key) throw new Error("请在普通工作区中使用其它应用打开文件。");
      try { await deliverFile(target, "document:" + createClientId(), signal, { path: file.path, type: file.type, fragment: file.fragment, line: file.line }); }
      catch (error) { if (projectId === activeProjectId.value) { failedDocument.value = file; fileOpenError.value = error instanceof Error ? error.message : String(error); } throw error; }
      if (remember && projectId === activeProjectId.value) {
        try {
          const response = await fetch("/api/file-associations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ patch: { [file.associationType]: key } }) });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error ?? "保存失败");
        } catch (error) { fileOpenError.value = "文件已打开，但默认打开方式保存失败：" + String(error); }
      }
      return { cancelled: false, targetKey: key };
    }
    async function chooseDocumentApp() {
      const file = failedDocument.value; fileOpenError.value = ""; failedDocument.value = undefined;
      if (file) try { await openDocument({ ...file, chooseApp: true }); } catch { /* Shown by openDocument. */ }
    }
    const activeAppDisplayMode = computed(() => {
      const tab = activeAppTab.value;
      if (!isMobilePlatform.value || !tab) return "inline" as const;
      if (isExclusiveApp) return "fullscreen" as const;
      return tab.mobileDisplayMode ?? (tab.definition.presentation?.mobile === "mobile-immersive" ? "fullscreen" as const : "inline" as const);
    });
    const isMobileAppImmersive = computed(() => isMobilePlatform.value && activeAppDisplayMode.value === "fullscreen"
      && (isExclusiveApp || activeAppTab.value?.definition.presentation?.mobile === "mobile-immersive"));
    const isImmersiveAppMenuOpen = ref(false);
    async function openPlatformApp(target: AppOpenTarget) {
      const locked = intendedAppLaunch.value;
      if (isExclusiveApp && locked && (target.projectId && target.projectId !== locked.projectId || target.packageId !== locked.packageId || target.viewId !== locked.viewId)) throw new Error("请在普通工作区打开其它应用");
      if (!target || typeof target.packageId !== "string" || typeof target.viewId !== "string"
        || target.data !== undefined && (!target.data || typeof target.data !== "object" || Array.isArray(target.data)
        || new TextEncoder().encode(JSON.stringify(target.data)).length > 8192)) throw new Error("应用打开参数不正确");
      const projectId = target.projectId ?? activeProjectId.value;
      if (!projects.value.some(project => project.id === projectId)) throw new Error("目标项目已不存在");
      if (projectId !== activeProjectId.value) {
        if (Object.values(appDirty.value).some(Boolean) && !window.confirm("切换项目会关闭当前应用，确定继续吗？")) throw new Error("已取消切换项目");
        await selectProject(projectId);
        await loadApps(projectId);
      }
      const app = apps.value.find(item => item.packageId === target.packageId && item.id === target.viewId);
      if (!app || app.available === false) throw new Error("此应用已移除、停用或不可用");
      if (!await navigateApp(app, target.data ?? {})) throw new Error("未能打开目标应用");
    }
    async function openPlatformAgent(sessionId?: string) {
      if (isExclusiveApp && !exclusiveAgentPanel) throw new Error("此入口未开启右栏对话，请使用应用内的 Agent 功能");
      if (isExclusiveApp && sessionId && sessionId !== activeSessionId.value) throw new Error("独占模式使用此入口绑定的会话");
      if (sessionId) {
        await loadProjectSessions(activeProjectId.value, false);
        if (!sessions.value.some(session => session.id === sessionId)) throw new Error("目标对话不存在或不属于此项目");
        await selectSession(sessionId);
      }
      openImmersiveAppChat();
    }
    async function openPlatformActivity(item: ActivityItem) {
      try {
        if (item.projectId !== activeProjectId.value) await selectProject(item.projectId);
        if (item.kind === "app") {
          await loadApps(item.projectId);
          const app = apps.value.find(app => app.packageId === item.packageId && (!item.target?.viewId || app.id === item.target.viewId));
          if (!app) throw new Error("来源应用已不可用");
          await openPlatformApp({projectId:item.projectId, packageId:item.packageId, viewId:app.id, data:item.target?.data});
        }
        if (item.target?.sessionId) await openPlatformAgent(item.target.sessionId);
      } catch (error) { notice.value = error instanceof Error ? error.message : String(error); }
    }
    async function platformMenuAction(action: "refresh"|"reload"|"details"|"install") {
      try {
        if (action === "details") { await showAppDetails(); return; }
        if (action === "refresh" || action === "reload") { await changeAppView(action); return; }
        const token = activeAppTab.value?.connection?.token;
        if (!token) throw new Error("请先打开应用");
        const response = await fetch("/api/apps/platform", {method:"POST", headers:{"Content-Type":"application/json", "x-pinory-app-connection":token}, body:JSON.stringify({action:"launch", sessionId:activeSessionId.value || undefined, sessionPending:isBlankSession.value})});
        const launch = await response.json();
        if (!response.ok) throw new Error(launch.error);
        launchDialog.value = {launch, action};
      } catch (error) { notice.value = error instanceof Error ? error.message : String(error); }
    }
    async function handleAppDisplayModeRequest(key: string, mode: "inline" | "fullscreen") {
      if (activeAppTab.value?.definition.key !== key) return "inline" as const;
      if (isExclusiveApp && isMobilePlatform.value) return "fullscreen" as const;
      if (mode === "fullscreen" && (!isMobilePlatform.value || activeAppTab.value.definition.presentation?.mobile !== "mobile-immersive")) return "inline" as const;
      if (mode === "inline" && document.fullscreenElement instanceof HTMLElement
        && document.fullscreenElement.classList.contains("mobile-app-immersive")) {
        try { await document.exitFullscreen(); } catch { /* Keep the current presentation if the browser refuses to exit. */ return "fullscreen" as const; }
      }
      if (mode === "inline") mobileAppNavigation.leaveToWorkspace();
      return setMobileDisplayMode(key, mode);
    }
    function openImmersiveAppChat() { if (!isExclusiveApp || exclusiveAgentPanel) selectRightPanelTab("chat"); }
    async function clearAppSession() {
      if (clearingAppSession.value || isStreaming.value || isSubmittingPrompt.value) return;
      clearingAppSession.value = true;
      try {
        if (!isBlankSession.value && activeSessionId.value) {
          await sendAgentCommand(activeSessionId.value, { type: "clear_session_context" });
          resetRuntimeView();
          messages.value = []; resetMessageWindow(); pendingMessages.value = [];
          sessionTree.value = []; activeLeafId.value = null;
          connectEvents(activeSessionId.value);
        }
        clearAppSessionConfirm.value = false;
        notice.value = "已清空当前会话。";
      } catch (error) { notice.value = error instanceof Error ? error.message : String(error); }
      finally { clearingAppSession.value = false; }
    }
    function setImmersiveAppMenuOpen(open: boolean) { isImmersiveAppMenuOpen.value = open; }
    const isImmersiveAppOverlayOpen = computed(() => Boolean(activeAppTab.value)
      && (isChatDrawerOpen.value || isRightPanelVisible.value || Boolean(appDetails.value) || Boolean(closeConfirmAppKey.value)));
    function handleImmersiveAppBack(): boolean {
      if (!isImmersiveAppOverlayOpen.value) return false;
      if (appDetails.value) { appDetails.value = null; return true; }
      if (closeConfirmAppKey.value) { closeConfirmAppKey.value = ""; return true; }
      closeRightPanel();
      return true;
    }
    const mobileAppNavigation = createMobileAppNavigation({
      history: window.history,
      current: () => ({
        immersive: !isExclusiveApp && isMobileAppImmersive.value,
        appKey: activeAppTab.value?.id,
        menuOpen: isImmersiveAppMenuOpen.value,
        overlayOpen: isImmersiveAppOverlayOpen.value,
        browserFullscreen: document.fullscreenElement instanceof HTMLElement && document.fullscreenElement.classList.contains("mobile-app-immersive"),
      }),
      closeMenu: () => { isImmersiveAppMenuOpen.value = false; },
      closeOverlay: handleImmersiveAppBack,
      appBack: () => requestAppBack(activeAppTab.value?.connection?.token),
      exitBrowserFullscreen: async () => { try { await document.exitFullscreen(); } catch { /* Continue Pinory back navigation if the browser refuses to exit. */ } },
      returnToWorkspace: () => { const key = activeAppTab.value?.definition.key; if (key) void handleAppDisplayModeRequest(key, "inline"); },
    });
    watch([isMobileAppImmersive, activeAppKey], () => mobileAppNavigation.sync(), { flush: "post" });
    function handleWorkspacePopState() {
      if (!settingsNavigation.handlePopState()) mobileAppNavigation.handlePopState();
    }
    onMounted(() => window.addEventListener("popstate", handleWorkspacePopState));
    onBeforeUnmount(() => {
      window.removeEventListener("popstate", handleWorkspacePopState);
      mobileAppNavigation.dispose();
    });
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
    const uninstallRequest = ref<ExtensionUninstallRequest | null>(null);
    const skills = ref<SkillItem[]>([]);
    const selectedSkillPath = ref("");
    const isLoadingSkills = ref(false);
    const skillTogglePath = ref("");
    const skillError = ref("");
    const skillAddMode = ref(false);
    const skillAddSource = ref<"search" | "local">("search");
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
    const extensionPanelReloadPaths = new Set<string>();
    const selectedExtensionPath = ref("");
    const extensionConfigGroupId = ref("");
    const extensionAdvancedOpen = ref(false);
    watch(activeProjectId, () => {
      appDrafts.value = {};
      extensionDrafts.value = {};
      resources.value = [];
      appPanelNeedsReload.value = false;
      extensionPanelNeedsReload.value = false;
      extensionPanelReloadPaths.clear();
      appSaveStatus.value = "";
      extensionSaveStatus.value = "";
    }, { flush: "sync" });
    let secretConfirmationTimer: number | null = null;
    let secretConfirmationPollBusy = false;
    let secretApprovalRevision = 0;
    const secretApprovalRequest = ref<PendingSecretRequest | null>(null);
    const secretApprovalStatus = ref<SecretApprovalStatus>({ requiresUnlock: false });
    const secretApprovalBusy = ref(false);
    const secretApprovalError = ref("");
    const secretApprovalNotice = ref("");
    let secretApprovalNoticeTimer: number | null = null;
    const secretApprovalPluginLabel = computed(() => resources.value.find((resource) => resource.pluginId === secretApprovalRequest.value?.pluginId)?.manifest?.name ?? secretApprovalRequest.value?.pluginId ?? "插件");
    const promptFiles = ref<PromptFile[]>([]);
    const configSummary = ref<ConfigSummary | null>(null);
    const modelsConfig = ref<ModelsConfigResponse | null>(null);
    const modelConfigScope = ref<"global" | "project">("project");
    const canEditGlobalModels = computed(() => configSummary.value?.executionMode === "host-unrestricted");
    const canManageProjects = computed(() => configSummary.value?.executionMode === "host-unrestricted");
    const modelConfigReadOnly = computed(() => modelConfigScope.value === "global" && !canEditGlobalModels.value);
    const tools = ref<ToolEntry[]>([]);
    const agentState = ref<AgentState | null>(null);
    const sessionStats = ref<SessionStats | null>(null);
    const sessionTree = ref<SessionTreeNode[]>([]);
    const carryBranchSummary = ref(false);
    const navigatingBranch = ref(false);
    const authStatus = ref<AuthStatus | null>(props.initialAuthStatus);
    const isAuthChecking = ref(!props.initialAuthStatus);
    const isLoggingIn = ref(false);
    const authToken = ref("");
    const authUsername = ref("");
    const authPassword = ref("");
    const authError = ref("");
    const activeLeafId = ref<string | null>(null);
    const pendingEditTargetId = ref<string | null>(null);
    const systemPrompt = ref<string | null>(null);
    const activeSessionId = ref("");
    const isBlankSession = ref(false);
    const projectIdForSession = (sessionId: string): string | undefined =>
      sessions.value.find((session) => session.id === sessionId)?.projectId
      ?? (sessionId === activeSessionId.value ? activeProjectId.value || undefined : undefined);
    const sendAgentCommand = <T = unknown>(sessionId: string, command: Record<string, unknown>, projectId?: string): Promise<T> =>
      postAgentCommand<T>(sessionId, command, projectId ?? projectIdForSession(sessionId));
    const blankSessionId = ref("");
    const collapsedSessionIds = ref<Record<string, boolean>>({});
    const activeModelId = ref("");
    const sendModelId = ref("");
    const activeThinkingLevel = ref<ThinkingLevelId>("off");
    const sendThinkingLevel = ref<SendThinkingLevelId>("auto");
    let pendingSessionComposerContext: { sessionId: string; context: SessionComposerContext; selectionRevision: number } | null = null;
    const executionMode = ref<ExecutionMode>("project-isolated");
    const approvalMode = ref<ConfigSummary["approvalMode"]>("smart");
    const approvalTimeoutMs = ref<ConfigSummary["approvalTimeoutMs"]>(60_000);
    const compressOldToolResults = ref(false);
    const contextPruningStats = ref<ContextPruningStats | null>(null);
    const contextPruningTooltip = computed(() => contextPruningTitle(compressOldToolResults.value, contextPruningStats.value));
    const isSavingExecutionPolicy = ref(false);
    const executionPolicyDirty = ref(false);
    let executionPolicyRevision = 0;
    watch(activeProjectId, () => {
      executionPolicyDirty.value = false;
      executionPolicyRevision++;
    }, { flush: "sync" });
    const activeDialog = ref<DialogKey>(null);
    const activeSettingsPage = ref<SettingsPageKey | null>(null);
    const hasWorkspacePage = computed(() => Boolean(activeAppTab.value || activeSettingsPage.value));
    const settingsReturnLabel = computed(() => activeAppTab.value ? `返回${activeAppTab.value.definition.label}` : "返回聊天");
    const settingsPageBusy = computed(() => (activeSettingsPage.value === "general" || activeSettingsPage.value === "permissions") ? isSavingExecutionPolicy.value
      : activeSettingsPage.value === "modelManager" ? isSavingModelProvider.value || isSavingCapabilityModels.value || isDeletingModelProvider.value
      : activeSettingsPage.value === "skillManager" && (isSavingExtensions.value || appAvailabilityBusy.value || isApplyingResourceImport.value));
    const settingsPageDirty = computed(() => (activeSettingsPage.value === "general" || activeSettingsPage.value === "permissions") ? executionPolicyDirty.value || promptSettingsDirty.value || fileAssociationsDirty.value
      : activeSettingsPage.value === "modelManager" ? isChatModelConfigDirty.value || isCapabilityModelConfigDirty.value
      : activeSettingsPage.value === "skillManager" && (hasAppDraftChanges.value || hasExtensionDraftChanges.value));
    const pendingSettingsLeave = shallowRef<((discard: boolean) => void) | null>(null);
    const settingsNavigation = createSettingsPageNavigation({
      history: window.history,
      isOpen: () => Boolean(activeSettingsPage.value),
      requestClose: async () => {
        if (pendingSettingsLeave.value) { settleSettingsLeave(false); return; }
        if (pendingModelNavigation.value) { cancelModelProviderNavigation(); return; }
        if (uninstallRequest.value) return;
        if (activeDialog.value) { closeDialog(); return; }
        if (isSidebarDrawerOpen.value) { closeSidebarDrawer(); return; }
        await closeSettingsPage();
      },
    });
    onBeforeUnmount(() => { settleSettingsLeave(false); settingsNavigation.close(); });
    let generalSettingsInitialized = false;
    let permissionSettingsInitialized = false;
    const promptSettings = usePromptSettings();
    const promptSettingsState = promptSettings.state;
    const promptSettingsDirty = promptSettings.dirty;
    function reloadPromptSettings() { return promptSettings.load(activeProjectId.value); }
    watch(activeProjectId, () => {
      promptSettings.reset();
      if (activeSettingsPage.value === "general") void reloadPromptSettings();
    }, { flush: "sync" });
    onBeforeUnmount(promptSettings.reset);
    const settingsNav = ref<HTMLDetailsElement | null>(null);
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
    const selectedModelProviderSource = computed(() => modelsConfig.value?.providers.find(provider => provider.name === selectedProviderName.value)?.source);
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
    const pendingModelNavigation = ref<(() => void) | null>(null);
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
    const fileTreeRefreshKey = ref(0);
    const isRefreshingAll = ref(false);
    const isRefreshingFiles = ref(false);
    const refreshAllDone = ref(false);
    const refreshFilesDone = ref(false);
    const mobileLayoutMediaQuery = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 980px)") : null;
    const isMobileLayout = ref(mobileLayoutMediaQuery?.matches ?? window.innerWidth <= 980);
    const messagePageLimit = () => isMobileLayout.value ? mobileMessagePageSize : desktopMessagePageSize;
    const standaloneMediaQuery = typeof window.matchMedia === "function" ? window.matchMedia("(display-mode: standalone)") : null;
    const isStandaloneMode = ref(readStandaloneMode());
    const isStandaloneNavigationVisible = computed(() => !isExclusiveApp && isStandaloneMode.value && Boolean(authStatus.value)
      && !isAuthChecking.value && (!authRequired.value || authAuthenticated.value));

    function readStandaloneMode() {
      return (navigator as Navigator & { standalone?: boolean }).standalone === true || standaloneMediaQuery?.matches === true;
    }

    function handleStandaloneModeChange() {
      isStandaloneMode.value = readStandaloneMode();
    }
    const isSidebarVisible = ref(true);
    const isSidebarDrawerOpen = ref(false);
    const isRightPanelVisible = ref(false);
    const rightPanelTab = ref<RightPanelTab>("review");
    const sidebarWidth = ref(readStoredNumber("pinory.sidebarWidth", 260));
    const rightPanelWidth = ref(readStoredNumber("pinory.rightPanelWidth", 320));
    const activeColumnResize = ref<"sidebar" | "right" | null>(null);
    let activeColumnResizePointerId: number | null = null;
    let activeColumnResizeElement: HTMLElement | null = null;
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
    const composerPopoverAnchor = ref<HTMLElement | null>(null);
    const isStreaming = ref(false);
    const isSubmittingPrompt = ref(false);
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
    const assistantStream = new AssistantStreamAccumulator();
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
    let backgroundMessageLoadController: AbortController | null = null;
    let composerModelSelectionRevision = 0;
    let contextLoadRevision = 0;
    let modelsConfigLoadSeq = 0;
    let compactionOperation: { sessionId: string; viewRevision: number; cancelled: boolean } | null = null;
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
    const eventStreamIds = new Map<string, string>();
    let lastEventReceivedAt = Date.now(), lastRuntimeProgressAt = Date.now();
    let reconcilingEvents: string | null = null;
    const lifecycleKeyBySession = new Map<string, string>();
    const finalizedLifecycleKeyBySession = new Map<string, string>();
    let runtimeViewRevision = 0;
    const refreshTimer = ref<number | null>(null);
    let stopGenerationTimer: number | null = null;
    let stopGenerationRevision = 0;
    let pendingPromptSubmission: { promise: Promise<boolean>; viewRevision: number } | null = null;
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
    const voiceController = ref<VoiceControlsHandle | null>(null);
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
    const tokenDetails = ref<HTMLDetailsElement | null>(null);
    const newProjectName = ref("");
    const customProjectPath = ref("");
    const customProjectError = ref("");
    const customProjectMode = ref<"default" | "custom" | null>(null);
    const isCreatingDefaultProject = ref(false);
    const draft = ref("");
    const selectedCollaboration = ref<CollaborationSelection|null>(null);
    const collaborationView = ref<"select"|"tasks"|null>(null);
    const collaborationPending = ref(0);
    const collaborationTrigger = ref<HTMLButtonElement | null>(null);
    const sessionComposerDrafts = new Map<string,ComposerDraftSnapshot>();
    watch(()=>`${activeProjectId.value}:${activeSessionId.value||"draft"}`,(key,previous)=>{
      if(previous) {const snapshot=captureComposerDraft(false);if(hasComposerDraft(snapshot))sessionComposerDrafts.set(previous,snapshot);else sessionComposerDrafts.delete(previous);}
      let next=sessionComposerDrafts.get(key)??{text:"",attachments:[],editTargetId:null,capabilities:[]};
      const rejected=deferredComposerDrafts.get(activeSessionId.value);if(rejected){next=mergeRejectedComposerDraft(rejected,next);deferredComposerDrafts.delete(activeSessionId.value);}
      applyComposerDraft(next);
      while(sessionComposerDrafts.size>64)sessionComposerDrafts.delete(sessionComposerDrafts.keys().next().value!);
      collaborationView.value=null;
      void nextTick(resizeDraftInput);
    });
    async function openCollaborationOrigin(projectId:string,sessionId:string){
      if(activeProjectId.value!==projectId)await selectProject(projectId);
      if(activeProjectId.value===projectId)await selectSession(sessionId);
    }
    async function continueCollaboration(projectId:string,sessionId:string,taskId:string){await openCollaborationOrigin(projectId,sessionId);await nextTick();if(activeProjectId.value===projectId&&activeSessionId.value===sessionId)composeFromApp(`请检查协作 ${taskId} 的未完成项，核对已有操作后继续安排；不要重复已完成的步骤。`);}
    function cooperationDeleted(sessionIds:string[]){const removed=new Set(sessionIds);sessions.value=sessions.value.filter(s=>!removed.has(s.id));}
    async function openCollaborationApp(projectId:string,packageId:string){
      if(activeProjectId.value!==projectId)await selectProject(projectId);
      if(activeProjectId.value!==projectId)return;
      await loadApps(projectId);
      if(activeProjectId.value!==projectId)return;
      const key=appTabs.value.find(tab=>tab.definition.packageId===packageId)?.definition.key;
      const app=apps.value.find(app=>app.packageId===packageId&&(!key||app.key===key));
      if(app)await openApp(app);else notice.value='来源应用已不可用，请在扩展设置中查看。';
    }
    const deferredComposerDrafts = new Map<string, ComposerDraftSnapshot>();
    const isDraftComposing = ref(false);
    const lastDraftCompositionEndAt = ref(0);
    const notice = ref("正在连接 PiAgent...");
    const agentHealth = ref<AgentHealth | null>(null);
    const fallbackProject: Project = { id: "", name: "未选择项目", path: "", summary: "" };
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
    const speechInputAvailable = computed(() => Boolean(modelsConfig.value?.capabilityModels.speechToText.models.some(model => model.id.trim())));
    const speechOutputAvailable = computed(() => Boolean(modelsConfig.value?.capabilityModels.textToSpeech.models.some(model => model.id.trim())));
    const canAutoVoiceSend = computed(() => Boolean(activeProjectId.value)
      && Boolean(sendModel.value.provider && sendModel.value.modelId)
      && !draft.value.trim()
      && attachments.value.length === 0
      && selectedCapabilities.value.length === 0
      && !selectedCollaboration.value?.projects.length);
    const latestAssistantSpeech = computed(() => {
      for (let index = visibleMessages.value.length - 1; index >= 0; index -= 1) {
        const message = visibleMessages.value[index];
        if (!message || message.role !== "assistant" || !isAssistantTurnFinal(message)) continue;
        return { id: message.id, text: assistantSpeechText(message) };
      }
      return { id: "", text: "" };
    });
    const activeSpeechKey = computed(() => voiceController.value?.activeSpeechKey ?? "");
    const selectedSkill = computed(() => skills.value.find((skill) => skill.filePath === selectedSkillPath.value) ?? skills.value[0] ?? null);
    const extensionResources = computed(() => resources.value.filter((resource) => resource.type === "extension"));
    const hasExtensionDraftChanges = computed(() =>
      extensionPanelNeedsReload.value || extensionResources.value.some((resource) => extensionDraftChanged(resource))
    );
    const selectedExtension = computed(() => extensionResources.value.find((resource) => resource.path === selectedExtensionPath.value) ?? extensionResources.value[0] ?? null);
    const selectedExtensionDraft = computed(() => selectedExtension.value ? extensionDraft(selectedExtension.value) : null);
    const selectedExtensionConfig = computed(() => {
      const draft = selectedExtensionDraft.value;
      return draft?.config ?? {};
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
    const authRequired = computed(() => authStatus.value?.required === true);
    const authAuthenticated = computed(() => authStatus.value?.authenticated === true);
    const authMode = computed<AuthMode>(() => authStatus.value?.mode ?? "token");
    const authModeLabel = computed(() => {
      if (authMode.value === "password") return "账号密码登录";
      if (authMode.value === "none") return "无限制";
      return "Token 登录";
    });
    const activeBranchPathIds = computed(() => buildActivePath(sessionTree.value, activeLeafId.value));

    const branchRows = computed(() => {
      if (!sessionTree.value.length) return [];
      return flattenBranchRows(sessionTree.value, activeBranchPathIds.value);
    });
    const branchEmptyText = computed(() => {
      if (isBlankSession.value || !activeSessionId.value) return "没有活动会话";
      if (branchRows.value.length === 0) return "当前会话没有分支";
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
    const activeModel = computed(() => models.value.find((model) => model.id === activeModelId.value) ?? models.value[0] ?? fallbackModel);
    const sendModel = computed(() => models.value.find((model) => model.id === sendModelId.value) ?? models.value[0] ?? fallbackModel);
    const routedModelLabel = computed(() => {
      const routed = agentState.value?.routedModel?.model;
      return routed?.id && agentState.value?.model?.id === sendModel.value.modelId
        ? `${routed.provider ?? ''} / ${routed.name || routed.id}` : '';
    });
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
      const usages: ChatMessageUsage[] = [];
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
            usages.push(usage);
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
        cacheStatus: aggregateCacheStatus(usages),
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
        if (message.role === "tool" || message.role === "system") return 1;
        if (message.role !== "assistant") return Math.max(messageDisplayBlocks(message).length, 1);
        return assistantConversationPartCount(assistantDisplayItems(message));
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
      if (agentPhase.value?.kind === "running_tools" || agentPhase.value?.kind === "retrying") return phaseLabel(agentPhase.value).replace(/\.\.\.$/, "");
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
    const selectedModelInputCounting = computed(() => modelsConfig.value?.inputCounting?.[`${selectedProviderName.value}\0${selectedModelDraft.value?.id ?? ""}`]);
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
    const isChatModelConfigDirty = computed(() => providerDraftFingerprint() !== providerDraftBaseline.value);
    const isCapabilityModelConfigDirty = computed(() => capabilityDraftFingerprint() !== capabilityDraftBaseline.value);
    const modelSaveFeedback = computed(() => {
      const dirty = isChatModelConfigDirty.value || isCapabilityModelConfigDirty.value;
      if (dirty && !isSavingModelProvider.value && !isSavingCapabilityModels.value && !isDeletingModelProvider.value
        && (!modelSaveStatus.value || modelSaveStatus.value.includes("已保存"))) {
        return "有未保存的修改，点击“保存设置”后生效。";
      }
      return modelSaveStatus.value;
    });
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
    function selectProviderCapability(kind: ModelCapabilityKind, index: number) {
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
    const rightExtensionPanels = computed(() => {
      return collectRightExtensionPanels(resources.value, apps.value);
    });
    const activeRightExtensionPanel = computed<RightExtensionPanel | null>(() => {
      const tab = activeRightPanelTab(rightPanelTab.value, rightExtensionPanels.value);
      if (tab === "chat" || tab === "review") return null;
      return rightExtensionPanels.value.find((panel) => panel.key === tab) ?? null;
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
    const extensionPanelSourceUrl = computed(() => {
      const panel = activeRightExtensionPanel.value;
      if (!panel || !activeProjectId.value || !activeSessionId.value || isBlankSession.value) return "";
      return buildExtensionPanelUrl({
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
    const isSidebarOpen = computed(() => !isExclusiveApp && (isMobileLayout.value ? isSidebarDrawerOpen.value : isSidebarVisible.value));
    const isSidebarBackdropVisible = computed(() => !isExclusiveApp && isMobileLayout.value && isSidebarDrawerOpen.value);
    const isRightPanelBackdropVisible = computed(() => !activeSettingsPage.value && (isMobileLayout.value || (activeAppTab.value && isAppDrawerMode.value)) && isRightPanelVisible.value);
    const isComposerPopoverOpen = computed(() =>
        isModelDropdownOpen.value ||
        isThinkingDropdownOpen.value ||
        isCapabilityQuickOpen.value ||
        isCapabilityPickerOpen.value
    );
    const workspaceStyle = computed(() => {
      if (isMobileLayout.value) {
        return {
          gridTemplateColumns: "minmax(0, 1fr)"
        };
      }
      if (activeSettingsPage.value) return { gridTemplateColumns: isSidebarVisible.value ? `${sidebarWidth.value}px 6px minmax(0, 1fr)` : "minmax(0, 1fr)" };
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
    const isAppDrawerMode = computed(() => isMobileLayout.value || (isMobilePlatform.value && isMobileAppImmersive.value)
      || workspaceWidth.value - (isSidebarVisible.value ? sidebarWidth.value + 6 : 0) - rightPanelWidth.value - 6 < 400);
    const selectedApp = computed(() => apps.value.find(item => item.key === selectedAppKey.value) ?? apps.value[0] ?? null);

    const selectedAppConfig = computed(() => {
      const app = selectedApp.value;
      if (!app) return {};
      return appDraft(app).config;
    });
    const selectedAppFields = computed(() => selectedApp.value ? pluginSchemaFields({ manifest: selectedApp.value }, selectedAppConfig.value) : []);
    const visibleAppFields = computed(() => selectedAppFields.value.filter(field => appAdvancedOpen.value || !field.advanced));
    const hiddenAppFieldCount = computed(() => selectedAppFields.value.filter(field => field.advanced).length);
    const hasAppDraftChanges = computed(() => appPanelNeedsReload.value || apps.value.some(app => appDraftChanged(app)));
    function initialAppDraft(app: AppDefinition): ExtensionDraft {
      return { enabled: app.enabled,
        backgroundEnabled: app.projectBackgroundConfigured ? app.projectBackgroundEnabled ?? false : app.globalBackgroundEnabled ?? false,
        config: cloneConfig(app.config.effective) };
    }
    function appDraft(app: AppDefinition): ExtensionDraft {
      return appDrafts.value[app.packageId] ?? initialAppDraft(app);
    }
    function resetAppDrafts() {
      appDrafts.value = {};
      for (const app of apps.value) appDrafts.value[app.packageId] = appDraft(app);
      appPanelNeedsReload.value = false; appSaveStatus.value = "";
    }
    function appDraftChanged(app: AppDefinition) {
      const draft = appDrafts.value[app.packageId];
      return Boolean(draft && (draft.enabled !== app.enabled
        || draft.backgroundEnabled !== (app.projectBackgroundConfigured ? app.projectBackgroundEnabled ?? false : app.globalBackgroundEnabled ?? false)
        || !sameJsonObject(draft.config, app.config.effective)));
    }
    function appSettingEnabled(app: AppDefinition) { return appDraft(app).enabled; }
    function appBackgroundEnabled(app: AppDefinition) { return appDraft(app).backgroundEnabled; }
    function toggleAppBackground(app: AppDefinition) {
      const draft = appDraft(app);
      appDrafts.value = { ...appDrafts.value, [app.packageId]: { ...draft, backgroundEnabled: !draft.backgroundEnabled } };
      appSaveStatus.value = "待保存";
    }
    function toggleAppEnabled(app: AppDefinition) {
      const draft = appDraft(app);
      appDrafts.value = { ...appDrafts.value, [app.packageId]: { ...draft, enabled: !draft.enabled } };
      appSaveStatus.value = "待保存并重载";
    }
    function updateAppConfigFieldValue(field: PluginSchemaField, value: unknown) {
      const app = selectedApp.value;
      if (!app) return;
      const draft = appDraft(app);
      appDrafts.value = { ...appDrafts.value, [app.packageId]: { ...draft, config: setNestedConfigValue(draft.config, field.path, value) } };
      appSaveStatus.value = "待保存并重载";
    }
    function uninstallApp(app: AppDefinition) {
      const projectId = activeProjectId.value;
      if (!projectId || appAvailabilityBusy.value || app.installationScope === "system") return;
      uninstallRequest.value = { projectId, kind: "app", packageId: app.packageId, name: app.packageName };
    }
    function appConfigPanelUrl(app: AppDefinition) {
      return `/api/apps/config-panel?${new URLSearchParams({ projectId: activeProjectId.value, packageId: app.packageId, scope: "project" })}`;
    }
    async function saveAppChanges() {
      const projectId = activeProjectId.value;
      if (!projectId || appAvailabilityBusy.value) return;
      const patches: { packageId: string; scope: "project"; enabled?: boolean; backgroundEnabled?: boolean; config?: Record<string, unknown> }[] = [];
      for (const app of [...new Map(apps.value.map(app => [app.packageId, app])).values()]) {
        const draft = appDraft(app);
        const currentBackground = app.projectBackgroundConfigured ? app.projectBackgroundEnabled ?? false : app.globalBackgroundEnabled ?? false;
        if (appDraftChanged(app)) patches.push({ packageId: app.packageId, scope: "project",
          ...(draft.backgroundEnabled !== currentBackground ? { backgroundEnabled: draft.backgroundEnabled } : {}),
          ...(draft.enabled !== app.enabled ? { enabled: draft.enabled } : {}),
          ...(!sameJsonObject(draft.config, app.config.effective) ? { config: draft.config } : {}) });
      }
      appAvailabilityBusy.value = true;
      try {
        const response = await fetch("/api/apps/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, patches }) });
        const data = await response.json() as { error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (projectId !== activeProjectId.value) return;
        await loadApps(projectId);
        if (projectId !== activeProjectId.value) return;
        resetAppDrafts();
        await loadSkills();
        appSaveStatus.value = "已保存并重载";
      } catch (error) { if (projectId === activeProjectId.value) appSaveStatus.value = `保存失败：${error instanceof Error ? error.message : String(error)}`; }
      finally { appAvailabilityBusy.value = false; }
    }
    function selectExtensionTab(tab: "apps" | "plugins" | "skills") {
      extensionTab.value = tab;
      extensionDetailTab.value = "settings";
      skillAddMode.value = false;
      skillPluginMode.value = tab === "plugins";
    }
    function selectApp(app: AppDefinition) {
      selectedAppKey.value = app.key;
      extensionDetailTab.value = "settings";
      appAdvancedOpen.value = false;
      skillAddMode.value = false;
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
        value: formatCacheRate({ ...reportedSessionStats.value.tokens, cacheStatus: reportedSessionStats.value.cacheStatus })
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
        inputTokenLimit: model.inputTokenLimit ?? null,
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
      if (item.key === activeChatProviderKey.value) {
        openChatModelManager();
        selectProviderSettings();
        return;
      }
      requestModelProviderNavigation(() => {
        const provider = modelsConfig.value?.providers.find(provider => provider.name === item.key);
        if (!provider) return;
        selectProviderConfig(provider);
        openChatModelManager();
      });
    }

    function startNewProviderDraft() {
      requestModelProviderNavigation(() => {
        resetProviderDraft();
        openChatModelManager();
      });
    }

    function requestModelProviderNavigation(action: () => void) {
      if (isSavingModelProvider.value || isDeletingModelProvider.value || isSavingCapabilityModels.value) return;
      if (isChatModelConfigDirty.value) {
        modelSaveStatus.value = "";
        pendingModelNavigation.value = action;
        return;
      }
      action();
    }

    function cancelModelProviderNavigation() {
      if (!isSavingModelProvider.value) pendingModelNavigation.value = null;
    }

    async function confirmModelProviderNavigation(save: boolean) {
      const action = pendingModelNavigation.value;
      if (!action || isSavingModelProvider.value) return;
      if (save && !await saveModelProvider()) return;
      pendingModelNavigation.value = null;
      action();
    }

    function openCapabilityModelManager(kind: ModelCapabilityKind = activeCapabilityKind.value ?? "imageGeneration") {
      showModelDefaults.value = false;
      activeModelManagerTab.value = kind;
      syncSelectedCapabilityModelIndex();
    }

    function selectCapabilityModel(kind: ModelCapabilityKind, index: number) {
      const target = capabilityProviderOptions.value.find(provider => provider.name === capabilityModelDrafts.value[kind].models[index]?.provider);
      const select = () => {
        if (target && target.name !== selectedProviderName.value) {
          const provider = modelsConfig.value?.providers.find(provider => provider.name === target.name);
          if (!provider) return;
          selectProviderConfig(provider);
        }
        showModelDefaults.value = false;
        activeModelManagerTab.value = kind;
        selectedCapabilityModelIndex.value = index;
      };
      if (target && target.name !== selectedProviderName.value) requestModelProviderNavigation(select);
      else select();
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

    watch(rightExtensionPanels, (panels) => {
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
        projectId: activeProjectId.value,
        scope: modelConfigScope.value,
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

    async function changeModelConfigScope(event: Event) {
      const next = (event.target as HTMLSelectElement).value;
      if (next !== "project" && next !== "global") return;
      if (next === modelConfigScope.value || !await canLeaveSettingsPage()) {
        (event.target as HTMLSelectElement).value = modelConfigScope.value;
        return;
      }
      resetModelSettingsDrafts();
      modelConfigScope.value = next;
      await loadModelsConfig();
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
      const authenticated = props.initialAuthStatus
        ? !props.initialAuthStatus.required || props.initialAuthStatus.authenticated
        : await loadAuthStatus();
      if (authenticated) {
        await loadBootstrap();
      }
    }

    async function loadAuthStatus() {
      isAuthChecking.value = true;
      authError.value = "";
      try {
        const data = await readAuthStatus();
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
            : { token: authToken.value.trim() }),
          signal: AbortSignal.timeout(15_000)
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
        notice.value = "已刷新。";
        markRefreshDone("all");
      } catch (error) {
        notice.value = `刷新失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        isRefreshingAll.value = false;
      }
    }

    async function loadBootstrap() {
      appLaunchError.value = "";
      appLaunchLoading.value = Boolean(currentLaunchId());
      try {
        let intendedLaunch: AppLaunch | undefined;
        const launchId = currentLaunchId();
        if (launchId) {
          const target = await fetch(`/api/apps/launch-resolve?id=${encodeURIComponent(launchId)}`);
          const value = await target.json();
          if (!target.ok) throw new Error(value.error ?? "此应用已移除或停用");
          intendedLaunch = value;
          intendedAppLaunch.value = value;
        }
        const requestedProjectId = intendedLaunch?.projectId ?? readLocalStorage(activeProjectStorageKey);
        const bootstrapUrl = requestedProjectId
          ? `/api/bootstrap?projectId=${encodeURIComponent(requestedProjectId)}`
          : "/api/bootstrap";
        let response = await fetch(bootstrapUrl, { signal: AbortSignal.timeout(30_000) });
        if (response.status === 404 && requestedProjectId && !intendedLaunch) {
          response = await fetch("/api/bootstrap", { signal: AbortSignal.timeout(30_000) });
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as BootstrapData;
        agentHealth.value = data.health;
        projects.value = data.projects;
        // Use the project bound to this bootstrap response. Re-reading local
        // storage here lets another tab change the selection mid-request.
        const initialProjectId = intendedLaunch?.projectId ?? data.projectId;
        activeProjectId.value = initialProjectId;
        storeActiveProjectId(initialProjectId);
        const bootstrapMatchesProject = Boolean(initialProjectId && initialProjectId === data.projectId);
        sessions.value = bootstrapMatchesProject ? data.sessions : [];
        projectFiles.value = bootstrapMatchesProject ? data.files : [];
        activeSessionId.value = intendedLaunch?.sessionId ?? (bootstrapMatchesProject ? data.sessions[0]?.id ?? "" : "");
        applyMessagePage({ messages: [], total: 0, limit: 0, hasMoreBefore: false });
        const catalog = loadApps(initialProjectId);
        // Menus and Apps do not depend on the selected conversation. Start
        // their requests before reading history or preparing an Agent runtime.
        const menus = Promise.allSettled([loadResources(), loadSkills(), loadConfigSummary(), loadPromptFiles()]);
        const composer = Promise.allSettled([loadModels(), loadModelsConfig()]);
        if (intendedLaunch) {
          if (!bootstrapMatchesProject) {
            const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(initialProjectId)}`);
            const value = await response.json(); if (!response.ok) throw new Error(value.error ?? "无法读取应用会话");
            sessions.value = value.sessions;
          }
          const selected = sessions.value.find(session => session.id === intendedLaunch!.sessionId);
          if (!selected && !intendedLaunch.sessionPending) throw new Error("此入口绑定的会话已不存在，请重新生成应用入口");
          isBlankSession.value = !selected;
          blankSessionId.value = selected ? "" : intendedLaunch.sessionId;
          if (selected) { loadMessagesInBackground(selected); connectEvents(selected.id); }
          await catalog; await openPlatformApp(intendedLaunch);
        } else await loadInitialProjectDetails(initialProjectId, bootstrapMatchesProject);
        if (activeProjectId.value !== initialProjectId) return;
        enterBlankSessionIfEmptyProject();
        notice.value = data.health.ok
          ? `已连接 PiAgent ${data.health.piVersion ?? ""}，数据目录：${data.health.agentDir}`
          : `PiAgent 状态：${data.health.status}`;
        void menus;
        void composer;
        void loadRuntimeState().then(() => loadTools()).catch(() => {});
        if (bootstrapMatchesProject) void refreshGitReview(initialProjectId);
      } catch (error) {
        notice.value = `初始化失败：${error instanceof Error ? error.message : String(error)}`;
        if (currentLaunchId()) appLaunchError.value = notice.value;
      } finally { appLaunchLoading.value = false; }
    }

    async function loadInitialProjectDetails(projectId: string, bootstrapMatchesProject: boolean) {
      if (!projectId) return;
      if (!bootstrapMatchesProject) {
        await loadProjectDetails(projectId, true);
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

    async function loadProjectDetails(projectId: string, backgroundMessages = false) {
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
        if (backgroundMessages) loadMessagesInBackground(targetSession);
        else await loadMessages(targetSession, { viewRevision: requestViewRevision });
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
      signal?: AbortSignal;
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
      const url = apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}?view=chat&limit=${messagePageLimit()}`, requestProjectId);
      const response = await fetch(url, { signal: options.signal });
      if (!response.ok) return null;
      const data = (await response.json()) as {
        leafId?: string | null;
        tree?: SessionTreeNode[];
        context?: SessionComposerContext;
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
        pendingSessionComposerContext = { sessionId, context: data.context ?? {}, selectionRevision: requestModelSelectionRevision };
        syncModelSelectionFromSessionContext(data.context);
      }
      const page = data.messagePage ?? { messages: [], total: 0, limit: 0, hasMoreBefore: false };
      if (!options.deferApply) {
        applyMessagePage(page, "replace", options.preserveDisplayIds === true);
        clearResolvedPendingMessages();
      }
      return page;
    }

    function syncModelSelectionFromSessionContext(context: SessionComposerContext | undefined) {
      const resolved = resolveSessionComposerContext(models.value, context);
      if (resolved.modelId) {
        activeModelId.value = resolved.modelId;
        sendModelId.value = resolved.modelId;
      }
      sendThinkingLevel.value = resolved.thinkingLevel;
      if (resolved.thinkingLevel !== "auto") activeThinkingLevel.value = resolved.thinkingLevel;
      if (models.value.length) {
        clampActiveThinkingLevel();
        clampSendThinkingLevel();
      }
    }

    function restorePendingSessionComposerContext() {
      const pending = pendingSessionComposerContext;
      if (!pending || pending.sessionId !== activeSessionId.value || pending.selectionRevision !== composerModelSelectionRevision) return;
      syncModelSelectionFromSessionContext(pending.context);
    }

    function loadMessagesInBackground(session?: Session) {
      cancelBackgroundMessageLoad();
      if (isMobileLayout.value && activeAppTab.value) return;
      const sessionId = session?.id ?? activeSessionId.value;
      if (!sessionId) return;
      const loadToken = backgroundMessageLoadToken;
      const controller = new AbortController();
      backgroundMessageLoadController = controller;
      isLoadingMessages.value = true;
      void loadMessages(session, {
        signal: controller.signal,
        guard: () =>
          backgroundMessageLoadToken === loadToken &&
          messages.value.length === 0 &&
          pendingMessages.value.length === 0 &&
          !isStreaming.value &&
          !streamState.value.streamingMessage
      })
        .catch((error: unknown) => {
          if (!controller.signal.aborted && backgroundMessageLoadToken === loadToken && activeSessionId.value === sessionId) {
            notice.value = `加载消息失败：${error instanceof Error ? error.message : String(error)}`;
          }
        })
        .finally(() => {
          if (backgroundMessageLoadToken === loadToken) {
            backgroundMessageLoadController = null;
            isLoadingMessages.value = false;
          }
        });
    }

    function cancelBackgroundMessageLoad() {
      backgroundMessageLoadToken += 1;
      backgroundMessageLoadController?.abort();
      backgroundMessageLoadController = null;
      isLoadingMessages.value = false;
    }

    async function loadContext(sessionId: string, leafId: string | null, options: { syncModelSelection?: boolean } = {}) {
      const requestRevision = ++contextLoadRevision;
      const requestViewRevision = runtimeViewRevision;
      const requestModelSelectionRevision = composerModelSelectionRevision;
      const response = await fetch(buildContextUrl(sessionId, leafId, undefined, messagePageLimit()));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { context?: SessionComposerContext; messagePage?: MessagePage };
      if (
        runtimeViewRevision !== requestViewRevision
        || activeSessionId.value !== sessionId
        || contextLoadRevision !== requestRevision
      ) return;
      activeLeafId.value = leafId;
      if (options.syncModelSelection !== false && composerModelSelectionRevision === requestModelSelectionRevision) {
        pendingSessionComposerContext = { sessionId, context: data.context ?? {}, selectionRevision: requestModelSelectionRevision };
        syncModelSelectionFromSessionContext(data.context);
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
        const response = await fetch(buildContextUrl(requestSessionId, activeLeafId.value, cursor, messagePageLimit()));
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
      if (!sessionId) return apiUrl("/api/sessions//context", activeProjectId.value);
      const params = new URLSearchParams({ limit: String(limit) });
      params.set("view", "chat");
      if (leafId) params.set("leafId", leafId);
      if (cursor !== undefined) params.set("cursor", cursor);
      return apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/context?${params.toString()}`, projectIdForSession(sessionId));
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
      return createClientId();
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
      streamingPlainText.value = "";
      assistantStream.reset();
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
      streamState.value = streamReducer(action);
    }

    function streamReducer(action: StreamAction): StreamingState {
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
      if (phase?.kind === "retrying") {
        streamStatsUpdatedAt.value;
        const seconds = Math.max(0, Math.ceil((phase.waitUntil - Date.now()) / 1000));
        return `服务暂时不可用，${seconds > 0 ? `${seconds} 秒后` : "正在"}重试（${phase.attempt}/${phase.maxAttempts}）`;
      }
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
      if (phase?.kind === "waiting_model") return phase.stage === "response_headers" ? "已连接模型，等待内容..." : phase.stage === "provider_first_event" ? "模型已开始响应..." : "等待模型回答...";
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
      return toolActivityPreview(redactMcpValue(block.input));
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

    function limitToolPanelText(value: string) {
      if (value.length <= maxToolPanelTextLength) return value;
      return `${value.slice(0, maxToolPanelTextLength)}\n\n... 界面展示已截断，原始结果仍保存在会话记录中（共 ${value.length.toLocaleString()} 字符）。`;
    }

    async function loadModels() {
      const response = await fetch(`/api/models?projectId=${encodeURIComponent(activeProjectId.value)}`);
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
      restorePendingSessionComposerContext();
    }

    async function loadResources() {
      const request = projectRequests.begin("loadResources");
      if (!activeProjectId.value) return;
      const projectId = activeProjectId.value;
      const response = await fetch(`/api/resources?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { resources?: ResourceItem[] };
      if (!request.current()) return;
      void loadApps(projectId);
      invalidateCapabilityCatalogCache();
      const previous = Object.fromEntries(extensionResources.value.map(resource => [resource.path, initialExtensionDraft(resource)]));
      resources.value = data.resources ?? [];
      extensionDrafts.value = refreshExtensionDrafts(previous,
        Object.fromEntries(extensionResources.value.map(resource => [resource.path, initialExtensionDraft(resource)])), extensionDrafts.value);
      if (extensionResources.value.length === 0) {
        selectedExtensionPath.value = "";
      } else if (!extensionResources.value.some((resource) => resource.path === selectedExtensionPath.value)) {
        selectedExtensionPath.value = extensionResources.value[0].path;
      }
    }

    async function loadSkills() {
      const request = projectRequests.begin("loadSkills");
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
        if (!request.current()) return;
        invalidateCapabilityCatalogCache();
        skills.value = data.skills ?? [];
        if (!skills.value.some((skill) => skill.filePath === selectedSkillPath.value)) {
          selectedSkillPath.value = skills.value[0]?.filePath ?? "";
        }
      } catch (error) {
        if (!request.current()) return;
        skills.value = [];
        selectedSkillPath.value = "";
        skillError.value = error instanceof Error ? error.message : String(error);
      } finally {
        if (request.current()) isLoadingSkills.value = false;
      }
    }

    async function loadTools() {
      const request = projectRequests.begin("loadTools");
      const sid = activeSessionId.value;
      if (!sid || isBlankSession.value) {
        return;
      }
      try {
        const data = await sendAgentCommand<ToolEntry[] | { tools?: ToolEntry[] }>(sid, { type: "get_tools" });
        if (!request.current() || sid !== activeSessionId.value) return;
        const loadedTools = normalizeToolEntries(data);
        tools.value = loadedTools;
      } catch {
        if (request.current() && sid === activeSessionId.value) tools.value = [];
      }
    }

    async function loadConfigSummary() {
      const request = projectRequests.begin("loadConfigSummary");
      if (!activeProjectId.value) return;
      const projectId = activeProjectId.value, policyRevision = executionPolicyRevision;
      const response = await fetch(`/api/config-summary?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as ConfigSummary;
      if (!request.current()) return;
      const preservePolicy = executionPolicyDirty.value || policyRevision !== executionPolicyRevision;
      const previousPolicy = configSummary.value;
      configSummary.value = data;
      if (preservePolicy && previousPolicy) configSummary.value = { ...data, executionMode: previousPolicy.executionMode, approvalMode: previousPolicy.approvalMode, approvalTimeoutMs: previousPolicy.approvalTimeoutMs };
      if (preservePolicy && previousPolicy) {
        executionMode.value = previousPolicy.executionMode;
      } else {
        executionMode.value = data.executionMode;
      }
      if (!preservePolicy) {
        approvalMode.value = data.approvalMode;
        approvalTimeoutMs.value = data.approvalTimeoutMs;
      }
    }

    async function loadPromptFiles() {
      const request = projectRequests.begin("loadPromptFiles");
      if (!activeProjectId.value) return;
      const response = await fetch(`/api/prompt-files?projectId=${encodeURIComponent(activeProjectId.value)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { files?: PromptFile[] };
      if (!request.current()) return;
      promptFiles.value = data.files ?? [];
    }

    async function loadModelsConfig() {
      const projectId = activeProjectId.value;
      const requestId = ++modelsConfigLoadSeq;
      const query = new URLSearchParams({ scope: modelConfigScope.value });
      if (projectId) query.set("projectId", projectId);
      const response = await fetch(`/api/models-config?${query}`);
      if (!response.ok) return;
      const data = (await response.json()) as ModelsConfigResponse;
      if (requestId !== modelsConfigLoadSeq || projectId !== activeProjectId.value) return;
      const preserveCapabilityDrafts = activeSettingsPage.value === 'modelManager' && capabilityDraftBaseline.value && isCapabilityModelConfigDirty.value;
      modelsConfig.value = data;
      if (!preserveCapabilityDrafts) syncCapabilityModelDrafts(data);
      const provider = data.providers.find((item) => item.name === selectedProviderName.value) ?? data.providers[0];
      if (provider) {
        if (activeSettingsPage.value === "modelManager" && providerDraftBaseline.value && isChatModelConfigDirty.value) return;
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

    function resetModelSettingsDrafts() {
      const config = modelsConfig.value;
      const provider = config?.providers.find((item) => item.name === selectedProviderName.value) ?? config?.providers[0];
      const modelIndex = selectedModelIndex.value;
      if (provider) {
        selectProviderConfig(provider);
        if (modelIndex !== null && modelIndex < modelDrafts.value.length) selectedModelIndex.value = modelIndex;
      } else {
        resetProviderDraft();
      }
      syncCapabilityModelDrafts(config ?? {
        path: "", scope: modelConfigScope.value, globalPath: "", systemPath: "", exists: false, providers: [], capabilityModels: createEmptyCapabilityGroups(),
        projectDisabledCapabilityTools: [...defaultDisabledCapabilityTools]
      });
      capabilityFetchedModelIds.value = {};
      capabilityFetchedCatalogs.value = {};
      capabilityCatalogStatus.value = {};
      activeCapabilityPickerKey.value = "";
    }

    async function loadRuntimeState(options: {
      updateSystemPrompt?: boolean;
      preserveTransientState?: boolean;
      sessionId?: string;
      viewRevision?: number;
      guard?: () => boolean;
      deferStreamingState?: boolean;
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
      const stateResponse = await fetch(apiUrl(`/api/agent/${encodeURIComponent(requestSessionId)}`, projectIdForSession(requestSessionId)), { signal: AbortSignal.timeout(15_000) });
      if (!stateResponse.ok) {
        if (options.deferStreamingState) throw new Error(`Runtime state unavailable: HTTP ${stateResponse.status}`);
        return null;
      }
      const agent = (await stateResponse.json()) as { running?: boolean; state?: AgentState; error?: string };
      if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      if (options.guard && !options.guard()) return null;
      if (!agent.running || !agent.state) {
        if (!options.preserveTransientState || options.deferStreamingState) {
          agentState.value = null;
          sessionStats.value = null;
          if (options.updateSystemPrompt) systemPrompt.value = null;
          if (!options.deferStreamingState) { endStreamingDisplay(); isCompacting.value = false; }
        }
        return null;
      }
      const data = agent.state;
      agentState.value = data;
      contextPruningStats.value = compressOldToolResults.value ? readContextPruningStats(data.contextPruning) : null;
      sessionStats.value = data.sessionStats ?? null;
      if (options.updateSystemPrompt) {
        systemPrompt.value = typeof data.systemPrompt === "string" ? data.systemPrompt : null;
      }
      const preserveSendModel = isStreaming.value || data.isStreaming;
      if (!options.deferStreamingState) {
        isStreaming.value = data.isStreaming;
        isCompacting.value = data.isCompacting;
      }
      if (isThinkingLevelId(data.thinkingLevel)) {
        activeThinkingLevel.value = data.thinkingLevel;
        if (composerModelSelectionRevision === requestModelSelectionRevision && !preserveSendModel) {
          sendThinkingLevel.value = data.thinkingLevel;
        }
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
      compactionOperation = null;
      clearCompactError();
      setCompactStatus("", "success");
      contextPruningStats.value = null;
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
      carryBranchSummary.value = false;
      systemPrompt.value = null;
      agentPhase.value = null;
      endStreamingDisplay();
      settleGenerationStop();
      isSubmittingPrompt.value = false;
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
        const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(sid)}?view=tree`, projectIdForSession(sid)));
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
      const source = new EventSource(eventStreamUrl(sessionId, projectIdForSession(sessionId), lastEventSeqBySession.get(sessionId) ?? 0, eventStreamIds.get(sessionId)));
      eventSource.value = source;
      lastEventReceivedAt = Date.now();
      source.onopen = () => {
        if (eventSource.value !== source) return;
        if (activeSessionId.value !== sessionId) return;
        lastEventReceivedAt = Date.now();
      };
      source.onmessage = (event) => {
        if (eventSource.value !== source || activeSessionId.value !== sessionId) return;
        lastEventReceivedAt = Date.now();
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

    async function reconcileChatEvents(sessionId = activeSessionId.value, viewRevision = runtimeViewRevision) {
      const key = `${viewRevision}:${sessionId}`;
      if (reconcilingEvents === key || !sessionId || isBlankSession.value || isLoadingMessages.value) return;
      reconcilingEvents = key;
      try {
        // The stream can open before the prompt POST finishes. Do not treat
        // that earlier idle state as the completion of the pending turn.
        if (pendingPromptSubmission?.viewRevision === viewRevision) await pendingPromptSubmission.promise;
        if (!isCurrentRuntimeView(sessionId, viewRevision) || isSubmittingPrompt.value) return;
        const cursor = lastEventSeqBySession.get(sessionId);
        const streamId = eventStreamIds.get(sessionId);
        const current = () => isCurrentRuntimeView(sessionId, viewRevision) && !isSubmittingPrompt.value && cursor === lastEventSeqBySession.get(sessionId) && streamId === eventStreamIds.get(sessionId);
        const state = await loadRuntimeState({ sessionId, viewRevision, updateSystemPrompt: true, preserveTransientState: true, deferStreamingState: true, guard: current });
        if (!current() || state?.isStreaming || state?.isCompacting) return;
        const page = await loadMessages(sessions.value.find(session => session.id === sessionId), {
          deferApply: true, viewRevision, guard: current, signal: AbortSignal.timeout(15_000)
        });
        if (!page || !current()) return;
        applyMessagePage(page, "replace", true); clearResolvedPendingMessages();
        agentPhase.value = null; isCompacting.value = false;
        finishTurnPlanDisplay(); endStreamingDisplay(); settleGenerationStop();
      } catch { /* A temporary outage is retried by the watchdog or reconnect. */ }
      finally { if (reconcilingEvents === key) reconcilingEvents = null; }
    }

    function resumeChatEvents() {
      if (document.visibilityState === "hidden" || !activeSessionId.value || isBlankSession.value) return;
      if (!eventSource.value || eventSource.value.readyState === EventSource.CLOSED || Date.now() - lastEventReceivedAt > 25_000) connectEvents();
      void reconcileChatEvents();
    }
    const chatEventWatchdog = window.setInterval(() => {
      if ((isStreaming.value || isCompacting.value) && Date.now() - lastRuntimeProgressAt > 10_000) resumeChatEvents();
    }, 5000);
    window.addEventListener("online", resumeChatEvents);
    window.addEventListener("pageshow", resumeChatEvents);
    document.addEventListener("visibilitychange", resumeChatEvents);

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
      const processEvent = shouldProcessSessionEvent(sessionId, data);
      if (data.type === "connected") void reconcileChatEvents(sessionId, viewRevision);
      if (!processEvent) return;
      lastRuntimeProgressAt = Date.now();

      switch (data.type) {
        case "context_pruning":
          contextPruningStats.value = compressOldToolResults.value ? readContextPruningStats(data.stats) : null;
          break;
        case "session_file_changed":
          if (data.sessionId !== activeSessionId.value) break;
          if (data.cleared === true) {
            resetRuntimeView();
            messages.value = []; resetMessageWindow(); pendingMessages.value = [];
            connectEvents(sessionId);
            break;
          }
          if (isStreaming.value) {
            break;
          } else {
            void refreshActiveRuntime({ mergeMessages: true });
          }
          break;
        case "agent_start":
          lifecycleKeyBySession.set(sessionId, `${sessionId}:${typeof data.eventSeq === "number" ? data.eventSeq : Date.now()}`);
          resetTurnPlanDisplay();
          startStreamingDisplay();
          agentPhase.value = { kind: "waiting_model" };
          break;
        case "agent_end": {
          appendLatestAgentEndMessage(data.messages);
          break;
        }
        case "agent_settled": {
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
          if (isRecord(data.message) && data.message.role === "assistant") assistantStream.reset(data.message);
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
          const msg = data.assistantDelta ? assistantStream.apply(assistantEvent) : partial ?? data.message;
          if (!data.assistantDelta && isRecord(msg) && msg.role === "assistant") assistantStream.reset(msg);
          if (!isRecord(msg) || msg.role === "user" || msg.role === "system") break;
          if (!data.replayed && readAssistantMessageDelta(assistantEvent) !== null && !hasActiveStructuredStreamingMessage()) {
            const hasVisibleText = updateStreamingMessage(normalizeStreamingTextDeltaMessage(msg), assistantEvent);
            if (hasVisibleText) {
              agentPhase.value = null;
            }
            break;
          }
          const normalized = normalizeEventMessage(msg, "streaming-message", { cacheDisplayBlocks: false });
          if (normalized && normalized.role !== "user") {
            if (data.replayed) streamingPlainText.value = "";
            const hasVisibleText = updateStreamingMessage(normalized, data.replayed ? undefined : assistantEvent);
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
          agentPhase.value = { kind: "retrying", attempt: Number(data.attempt) || 1, maxAttempts: Number(data.maxAttempts) || 1,
            waitUntil: Date.now() + Math.max(0, Number(data.delayMs) || 0) };
          break;
        case "auto_retry_end":
          if (agentPhase.value?.kind === "retrying") agentPhase.value = data.success === true ? { kind: "waiting_model" } : null;
          break;
        case "model_request_stage":
          if (agentPhase.value?.kind === "waiting_model" && typeof data.stage === "string") agentPhase.value = { kind: "waiting_model", stage: data.stage };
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
        if (typeof data.eventStreamId === "string") {
          const previous = eventStreamIds.get(sessionId);
          if (data.replayReset || previous && previous !== data.eventStreamId || typeof data.latestEventSeq === "number" && (lastEventSeqBySession.get(sessionId) ?? 0) > data.latestEventSeq) {
            lastEventSeqBySession.set(sessionId, 0);
            lifecycleKeyBySession.delete(sessionId); finalizedLifecycleKeyBySession.delete(sessionId);
          }
          eventStreamIds.set(sessionId, data.eventStreamId);
        }
        if (!lastEventSeqBySession.has(sessionId)) lastEventSeqBySession.set(sessionId, 0);
        return false;
      }
      if (data.type === "heartbeat") return false;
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
        if (isSettledMessagePageReady(page, minimumMessageCount, expectedPersistedUserClientIds, fallbackMessages)) {
          applyMessagePage(page, "replace", true);
          clearResolvedPendingMessages();
          return;
        }
        await wait(180 + attempt * 120);
      }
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
      let sessionTreeLoaded = false;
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
        sessionTreeLoaded = page !== null;
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
        if (options.deferMessageApply === true) {
          if (!sessionTreeLoaded) await loadSessionTree(requestSessionId, requestViewRevision);
          return page;
        }
      } else if (
        !isStreaming.value &&
        runtimeMessageCount !== null &&
        runtimeMessageCount > messages.value.length
      ) {
        endStreamingDisplay();
        agentPhase.value = null;
        const page = await loadMessages(sessions.value.find((session) => session.id === requestSessionId), {
          viewRevision: requestViewRevision,
          guard: () => isCurrentRuntimeView(requestSessionId, requestViewRevision)
        });
        sessionTreeLoaded = page !== null;
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      }
      if (!sessionTreeLoaded) await loadSessionTree(requestSessionId, requestViewRevision);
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


    async function selectRuntimeSession(sessionId: string, sessionFile?: string) {
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      systemPrompt.value = null;
      isBlankSession.value = false;
      blankSessionId.value = "";
      activeSessionId.value = sessionId;
      pendingSessionComposerContext = null;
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
      const page = await loadMessages(targetSession, { viewRevision });
      if (!isCurrentRuntimeView(resolvedSessionId, viewRevision)) return;
      if (!page) {
        await loadSessionTree(resolvedSessionId, viewRevision);
        if (!isCurrentRuntimeView(resolvedSessionId, viewRevision)) return;
      }
      connectEvents(activeSessionId.value);
    }

    async function selectProject(projectId: string) {
      if (activeSettingsPage.value && !await closeSettingsPage()) return;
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
        const response = await fetch("/api/default-cwd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ permissionProjectId: activeProjectId.value })
        });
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




    function handleFileWorkspaceChanged(reloaded = false) {
      fileTreeRefreshKey.value += 1;
      void loadApps();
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
        body: JSON.stringify({ path: validateData.cwd, name, permissionProjectId: activeProjectId.value })
      });
      const projectData = (await response.json().catch(() => ({}))) as { project?: Project; error?: string };
      if (!response.ok) {
        customProjectError.value = projectData.error ?? "添加助手失败。";
        notice.value = customProjectError.value;
        return;
      }
      if (!projectData.project) {
        customProjectError.value = "添加助手失败。";
        notice.value = customProjectError.value;
        return;
      }
      const project = projectData.project;
      projects.value = [project, ...projects.value.filter((item) => item.id !== project.id)];
      isProjectMenuOpen.value = false;
      isCustomProjectOpen.value = false;
      customProjectMode.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      await selectProject(project.id);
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
          body: JSON.stringify({ projectId, mode, permissionProjectId: activeProjectId.value })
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

    }

    function startColumnResize(kind: "sidebar" | "right", event: PointerEvent) {
      if (activeColumnResize.value !== null) stopColumnResize();
      event.preventDefault();
      activeColumnResize.value = kind;
      activeColumnResizePointerId = event.pointerId;
      activeColumnResizeElement = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
      activeColumnResizeElement?.setPointerCapture?.(event.pointerId);
      window.addEventListener("pointermove", handleColumnResize);
      window.addEventListener("pointerup", stopColumnResize);
      window.addEventListener("pointercancel", stopColumnResize);
      window.addEventListener("blur", cancelColumnResize);
      document.addEventListener("visibilitychange", cancelColumnResize);
      activeColumnResizeElement?.addEventListener("lostpointercapture", cancelColumnResize);
      document.body.classList.add("is-resizing-columns");
    }

    function handleColumnResize(event: PointerEvent) {
      if (activeColumnResizePointerId !== null && event.pointerId !== activeColumnResizePointerId) return;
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

    function stopColumnResize(event?: PointerEvent) {
      if (event && activeColumnResizePointerId !== null && event.pointerId !== activeColumnResizePointerId) return;
      activeColumnResize.value = null;
      window.removeEventListener("pointermove", handleColumnResize);
      window.removeEventListener("pointerup", stopColumnResize);
      window.removeEventListener("pointercancel", stopColumnResize);
      window.removeEventListener("blur", cancelColumnResize);
      document.removeEventListener("visibilitychange", cancelColumnResize);
      activeColumnResizeElement?.removeEventListener("lostpointercapture", cancelColumnResize);
      if (activeColumnResizeElement && activeColumnResizePointerId !== null && activeColumnResizeElement.hasPointerCapture?.(activeColumnResizePointerId)) {
        activeColumnResizeElement.releasePointerCapture(activeColumnResizePointerId);
      }
      activeColumnResizeElement = null;
      activeColumnResizePointerId = null;
      document.body.classList.remove("is-resizing-columns");
    }

    function cancelColumnResize() {
      stopColumnResize();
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

    async function saveModelProvider(): Promise<boolean> {
      if (modelConfigReadOnly.value) return false;
      if (isSavingModelProvider.value || isDeletingModelProvider.value) return false;
      if (!isChatModelConfigDirty.value) return true;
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
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        notice.value = `保存模型失败：${message}`;
        modelSaveStatus.value = `保存失败：${message}`;
        return false;
      } finally {
        isSavingModelProvider.value = false;
      }
    }

    async function deleteModelProvider() {
      if (modelConfigReadOnly.value || selectedModelProviderSource.value !== modelConfigScope.value) return;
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
          body: JSON.stringify({ name: provider.name, projectId: activeProjectId.value, scope: modelConfigScope.value })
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
      if (modelConfigReadOnly.value) return;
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
            scope: modelConfigScope.value,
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
      if (activeSettingsPage.value && !await closeSettingsPage()) return;
      if (isExclusiveApp && intendedAppLaunch.value && sessionId !== intendedAppLaunch.value.sessionId) { notice.value = "独占模式使用此入口绑定的会话。"; return; }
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
      isLoadingMessages.value = true;
      connectEvents(sessionId);
      try {
        await loadMessages(session, { viewRevision });
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        await loadRuntimeState({ sessionId, viewRevision });
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        notice.value = "已切换会话。";
      } finally {
        if (isCurrentRuntimeView(sessionId, viewRevision)) isLoadingMessages.value = false;
      }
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

        const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}`, session?.projectId ?? projectIdForSession(sessionId)), {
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
      const projectId = session.projectId;
      const previousSessions = [...sessions.value];
      const previousActiveSessionId = activeSessionId.value;
      const nextSessions = sessions.value.filter((item) => item.id !== sessionId);

      // Remove it from the visible list before waiting on disk cleanup. This
      // keeps the sidebar and active view responsive even when the trash
      // directory contains many old archives.
      sessions.value = nextSessions;
      deletingSessionId.value = null;
      if (activeSessionId.value === sessionId) {
        activeSessionId.value = nextSessions[0]?.id ?? "";
        const nextSession = sessions.value.find((item) => item.id === activeSessionId.value);
        if (nextSession) {
          messages.value = [];
          resetMessageWindow();
          void loadMessages(nextSession).catch((error) => {
            if (activeSessionId.value === nextSession.id) notice.value = `加载会话失败：${error instanceof Error ? error.message : String(error)}`;
          });
        } else {
          messages.value = [];
          resetMessageWindow();
        }
      }
      notice.value = "正在删除会话…";

      try {
        const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}`, session.projectId), {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionPath: session.path })
        });
        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        notice.value = "会话已删除。";
      } catch (error) {
        if (activeProjectId.value === projectId) {
          sessions.value = previousSessions;
          if (previousActiveSessionId && activeSessionId.value !== previousActiveSessionId) {
            activeSessionId.value = previousActiveSessionId;
            const previousSession = previousSessions.find((item) => item.id === previousActiveSessionId);
            if (previousSession) void loadMessages(previousSession).catch(() => undefined);
          }
        }
        notice.value = `删除会话失败：${error instanceof Error ? error.message : String(error)}`;
      }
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

    function openStandaloneSidebar() {
      toggleSidebar();
    }

    function openStandaloneChat() {
      if (!activeAppTab.value) return;
      if (isChatDrawerOpen.value) closeRightPanel();
      else selectRightPanelTab("chat");
    }

    function closeRightPanel() {
      closeChatDrawer();
      if (isRightPanelVisible.value) {
        isRightPanelVisible.value = false;
      }
    }

    function closeMobileDrawers() {
      closeSidebarDrawer();
      // The App chat drawer is a workspace layout choice.  Switching the
      // conversation must not hide it on desktop; only mobile navigation
      // drawers are transient and should be dismissed after a selection.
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
      rightPanelTab.value = activeRightPanelTab(tab, rightExtensionPanels.value);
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
      if (event.target instanceof Node && tokenDetails.value && !tokenDetails.value.contains(event.target)) tokenDetails.value.open = false;
    }

    function handleTopPanelFocusIn(event: FocusEvent) {
      closeTopPanelIfOutside(event.target);
      if (event.target instanceof Node && settingsNav.value && !settingsNav.value.contains(event.target)) settingsNav.value.open = false;
      if (event.target instanceof Node && tokenDetails.value && !tokenDetails.value.contains(event.target)) tokenDetails.value.open = false;
    }

    async function exportHtml(format: "html" | "jsonl" = "html") {
      activeTopPanel.value = null;
      if (isBlankSession.value) {
        notice.value = "空白草稿还没有可导出的会话。";
        return;
      }
      notice.value = `正在导出 ${format.toUpperCase()}...`;
      try {
        const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(activeSessionId.value)}/export?format=${format}`, projectIdForSession(activeSessionId.value)));
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const blob = await response.blob();
        downloadBlob(blob, readDownloadFileName(response.headers.get("Content-Disposition")));
        notice.value = `已导出 ${format.toUpperCase()}。`;
      } catch (error) {
        notice.value = `导出失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function openSettings(page: "general" | "permissions" = "general") {
      if (settingsNav.value) settingsNav.value.open = false;
      await openSettingsPage(page);
    }

    function handleSettingsTabsKeydown(event: KeyboardEvent) {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const tabs = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]')];
      const current = tabs.findIndex(tab => tab.getAttribute("aria-selected") === "true");
      const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
      tabs[index]?.click(); tabs[index]?.focus();
    }

    function settleSettingsLeave(discard: boolean) {
      const resolve = pendingSettingsLeave.value;
      pendingSettingsLeave.value = null;
      resolve?.(discard);
    }

    async function canLeaveSettingsPage() {
      if (!activeSettingsPage.value) return true;
      if (settingsPageBusy.value || pendingSettingsLeave.value || uninstallRequest.value || pendingModelNavigation.value) return false;
      if (!settingsPageDirty.value) return true;
      return new Promise<boolean>(resolve => { pendingSettingsLeave.value = resolve; });
    }

    function isPreferencesPage(page: SettingsPageKey | null) { return page === "general" || page === "permissions"; }

    function resetSettingsPage() {
      if (isPreferencesPage(activeSettingsPage.value)) {
        promptSettings.reset();
        generalSettingsInitialized = false; permissionSettingsInitialized = false;
        fileAssociations.value = { ...savedFileAssociations.value };
        executionPolicyDirty.value = false;
        executionPolicyRevision++;
      } else if (activeSettingsPage.value === "modelManager") {
        modelsConfigLoadSeq += 1;
        resetModelSettingsDrafts();
      } else if (activeSettingsPage.value === "skillManager") {
        resetAppDrafts(); resetExtensionDrafts(); resetResourceImportPreview();
      }
      activeSettingsPage.value = null;
    }

    async function closeSettingsPage() {
      if (activeSettingsPage.value && !await canLeaveSettingsPage()) return false;
      resetSettingsPage();
      settingsNavigation.close();
      closeSidebarDrawer();
      return true;
    }

    async function openSettingsPage(page: SettingsPageKey) {
      if (isExclusiveApp) return false;
      closeSidebarDrawer();
      if (activeSettingsPage.value === page) return true;
      if (settingsPageBusy.value || pendingSettingsLeave.value || uninstallRequest.value || pendingModelNavigation.value) return false;
      // These pages keep independent drafts while the user moves between them.
      if (!(isPreferencesPage(activeSettingsPage.value) && isPreferencesPage(page))) {
        if (activeSettingsPage.value && !await canLeaveSettingsPage()) return false;
        resetSettingsPage();
      }
      activeSettingsPage.value = page;
      settingsNavigation.open(page);
      if (page === "skillManager") {
        extensionDetailTab.value = "settings";
        void loadApps(); void loadResources(); void loadSkills(); void loadConfigSummary();
        resetResourceImportPreview();
      } else if (page === "modelManager") {
        resetModelSettingsDrafts();
        void loadConfigSummary(); void loadModelsConfig();
        void nextTick(() => {
          if (models.value.length === 0 || providerApiKey.value.startsWith("$")) {
            apiKeyInput.value?.focus(); apiKeyInput.value?.select();
          }
        });
      } else if (page === "general" && !generalSettingsInitialized) {
        generalSettingsInitialized = true;
        void reloadPromptSettings(); void loadApps(); void loadFileAssociationSettings();
      } else if (page === "permissions" && !permissionSettingsInitialized) {
        permissionSettingsInitialized = true;
        executionPolicyDirty.value = false; executionPolicyRevision++;
        void loadConfigSummary(); void loadApps();
      }
      return true;
    }

    function openDialog(dialog: Exclude<DialogKey, null> | SettingsPageKey) {
      if (dialog === "general" || dialog === "permissions" || dialog === "modelManager" || dialog === "skillManager") {
        void openSettingsPage(dialog);
        return;
      }
      closeSidebarDrawer();
      activeDialog.value = dialog;
      if (dialog === "fork") void loadForkMessages();
    }

    function closeDialog() { activeDialog.value = null; }

    async function openApp(...args: Parameters<typeof openWorkspaceApp>) {
      if (activeSettingsPage.value && !await closeSettingsPage()) return false;
      return openWorkspaceApp(...args);
    }
    async function navigateApp(...args: Parameters<typeof navigateWorkspaceApp>) {
      if (activeSettingsPage.value && !await closeSettingsPage()) return false;
      return navigateWorkspaceApp(...args);
    }
    async function deliverFile(...args: Parameters<typeof deliverWorkspaceFile>) {
      if (activeSettingsPage.value && !await closeSettingsPage()) throw new Error("已取消离开设置");
      return deliverWorkspaceFile(...args);
    }
    function closeStandalonePage() {
      if (activeSettingsPage.value) void closeSettingsPage();
      else void closeApp(activeAppKey.value);
    }


    async function handleAppAgentWork(work: Record<string, unknown>) {
      const projectId = work.projectId, sessionId = work.sessionId;
      if (projectId !== activeProjectId.value || typeof sessionId !== "string") return;
      if (work.status === "running" && sessionId === activeSessionId.value && isBlankSession.value) {
        isBlankSession.value = false;
        blankSessionId.value = "";
        if (!sessions.value.some(session => session.id === sessionId)) {
          sessions.value = [{ id: sessionId, projectId: activeProjectId.value, title: "App 会话", time: formatEventTime(Date.now()), branch: "主线", depth: 0 }, ...sessions.value];
        }
        connectEvents(sessionId);
      }
      if (!["completed", "failed", "cancelled"].includes(String(work.status))) return;
      const viewRevision = runtimeViewRevision;
      try {
        const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(projectId)}`);
        if (projectId !== activeProjectId.value) return;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as { sessions: Session[] };
        if (projectId !== activeProjectId.value) return;
        const completedSession = data.sessions.find(session => session.id === sessionId);
        const localSessions = sessions.value.map(session => session.id === sessionId && completedSession ? completedSession : session);
        sessions.value = mergeSessionLists(localSessions, data.sessions, projectId);
        // Refresh only the view that still displays this request's original session.
        if (isCurrentRuntimeView(sessionId, viewRevision) && !isBlankSession.value) await refreshActiveRuntime({ mergeMessages: true, forceReloadMessages: true, sessionId, viewRevision });
      } catch (error) {
        if (isCurrentRuntimeView(sessionId, viewRevision)) notice.value = `刷新 App 会话失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function createNewSession() {
      if (activeSettingsPage.value && !await closeSettingsPage()) return;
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
      const sid = activeSessionId.value;
      if (!sid) return;
      const operation = { sessionId: sid, viewRevision: runtimeViewRevision, cancelled: false };
      compactionOperation = operation;
      const current = () => compactionOperation === operation && isCurrentRuntimeView(sid, operation.viewRevision);
      isCompacting.value = true;
      clearCompactError();
      setCompactStatus("正在总结...", "working");
      notice.value = "正在总结会话...";
      try {
        await sendAgentCommand(sid, { type: "compact" });
        if (!current() || operation.cancelled) return;
        closeDialog();
        await refreshActiveRuntime();
        if (!current() || operation.cancelled) return;
        setCompactStatus("已总结", "success", true);
        notice.value = "已总结会话。";
      } catch (error) {
        if (!current() || operation.cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        if (/Compaction cancel|cancelled|AbortError/i.test(message)) {
          setCompactStatus("已停止总结", "success", true);
          notice.value = "已停止总结。";
          return;
        }
        showCompactError(message);
        setCompactStatus("总结失败", "error");
        notice.value = `总结失败：${message}`;
      } finally {
        if (current()) {
          isCompacting.value = false;
          compactionOperation = null;
        }
      }
    }

    async function abortCompaction() {
      const sid = activeSessionId.value;
      const viewRevision = runtimeViewRevision;
      const operation = compactionOperation;
      if (!sid) return;
      if (operation?.sessionId === sid) operation.cancelled = true;
      try {
        await sendAgentCommand(sid, { type: "abort_compaction" });
        if (!isCurrentRuntimeView(sid, viewRevision) || compactionOperation && compactionOperation !== operation) return;
        isCompacting.value = false;
        setCompactStatus("已停止总结", "success", true);
        notice.value = "已停止总结。";
      } catch (error) {
        if (!isCurrentRuntimeView(sid, viewRevision)) return;
        if (operation && compactionOperation === operation) operation.cancelled = false;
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
      ++composerModelSelectionRevision;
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







    async function copyMessage(message: ChatMessage) {
      try {
        const turnKey = conversationTurnMeta(message)?.key;
        const turnAssistants = message.role === "assistant" && turnKey
          ? displayedConversationMessages.value.filter((candidate) =>
            candidate.role === "assistant" && conversationTurnMeta(candidate)?.key === turnKey)
          : [message];
        const text = message.role === "assistant"
          ? blocksToMessageText(assistantFinalReplyBlocks(turnAssistants.flatMap(assistantDisplayItems)))
            || message.errorMessage || message.error || ""
          : messageDisplayText(message);
        await writeClipboardText(text);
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
      if (navigatingBranch.value || isStreaming.value) return;
      if (leafId === activeLeafId.value) {
        activeTopPanel.value = null;
        return;
      }
      notice.value = "正在切换分支...";
      navigatingBranch.value = true;
      try {
        const sid = activeSessionId.value;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{ cancelled?: boolean; leafId?: string | null; editorText?: string }>(sid, { type: "navigate_tree", targetId: leafId, summarize: carryBranchSummary.value });
        if (data.cancelled) {
          notice.value = "分支切换已取消。";
          return;
        }
        activeTopPanel.value = null;
        pendingEditTargetId.value = null;
        pendingMessages.value = [];
        activeLeafId.value = data.leafId !== undefined ? data.leafId : leafId;
        if (data.editorText !== undefined) draft.value = stripPromptMetadataBlocks(data.editorText);
        await loadContext(sid, activeLeafId.value);
        await loadSessionTree();
        notice.value = "已切换分支。";
      } catch (error) {
        notice.value = `切换分支失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        navigatingBranch.value = false;
      }
    }

    async function abortBranchSummary() {
      if (activeSessionId.value) await sendAgentCommand(activeSessionId.value, { type: "abort_branch_summary" });
    }

    async function importSession(file: File) {
      if (file.size > 8 * 1024 * 1024) { notice.value = "会话文件最多 8 MB。"; return; }
      try {
        const response = await fetch(apiUrl("/api/sessions/import", activeProjectId.value), { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: activeProjectId.value, content: await file.text() }) });
        const data = await response.json() as { sessionId?: string; error?: string };
        if (!response.ok || !data.sessionId) throw new Error(data.error ?? "导入失败");
        const listed = await fetch(apiUrl(`/api/sessions?projectId=${encodeURIComponent(activeProjectId.value)}`));
        if (!listed.ok) throw new Error("会话已导入，刷新列表后可见");
        sessions.value = ((await listed.json()) as { sessions: Session[] }).sessions;
        await selectSession(data.sessionId);
        notice.value = "已导入为新会话。";
      } catch (error) { notice.value = error instanceof Error ? error.message : String(error); }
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

    async function openAppFileHandoff(value: { targetKey: string; handoffId: string }, signal: AbortSignal) {
      const target = apps.value.find(app => app.key === value.targetKey);
      if (!target?.enabled || !target.available) throw new Error("目标应用不可用，请选择其它应用");
      if (isExclusiveApp && target.key !== activeAppTab.value?.definition.key) throw new Error("请在普通工作区中向其它应用分享文件。");
      await deliverFile(target, value.handoffId, signal);
    }

    function assistantSpeechText(message: ChatMessage): string {
      return extractAssistantSpeechText(assistantOrderedBlocks(message), message.text);
    }

    function toggleMessageSpeech(message: ChatMessage) {
      if (activeSpeechKey.value === message.id) {
        voiceController.value?.stopSpeech();
        return;
      }
      const text = assistantSpeechText(message);
      if (text) void voiceController.value?.speak(text, message.id);
    }

    function handleVoiceTranscript(text: string, mode: "draft" | "send") {
      if (mode === "draft") {
        const current = draft.value.trim();
        draft.value = current ? `${current}\n${text}` : text;
        handleDraftInput();
        return;
      }
      if (!canAutoVoiceSend.value) {
        const current = draft.value.trim();
        draft.value = current ? `${current}\n${text}` : text;
        handleDraftInput();
        notice.value = "语音识别结果已放入输入框；请检查后手动发送。";
        return;
      }
      draft.value = text;
      handleDraftInput();
      void submitPrompt();
    }

    function openVoiceModelSettings(kind: "speechToText" | "textToSpeech") {
      openDialog("modelManager");
      void nextTick(() => openCapabilityModelManager(kind));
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
      if (cacheStatus(usage) !== "reported") parts.push(cacheStatus(usage) === "partial" ? "部分缓存统计缺失" : "未提供缓存统计");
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

    function closeComposerPopovers() {
      isModelDropdownOpen.value = false;
      isThinkingDropdownOpen.value = false;
      isCapabilityQuickOpen.value = false;
      isCapabilityPickerOpen.value = false;
      composerPopoverAnchor.value = null;
    }

    function toggleModelDropdown(event: MouseEvent) {
      const nextOpen = !isModelDropdownOpen.value;
      closeComposerPopovers();
      composerPopoverAnchor.value = event.currentTarget as HTMLElement;
      isModelDropdownOpen.value = nextOpen;
    }

    function toggleThinkingDropdown(event: MouseEvent) {
      const nextOpen = !isThinkingDropdownOpen.value;
      closeComposerPopovers();
      composerPopoverAnchor.value = event.currentTarget as HTMLElement;
      isThinkingDropdownOpen.value = nextOpen;
    }

    function toggleCapabilityQuickPanel(event: MouseEvent) {
      const nextOpen = !isCapabilityQuickOpen.value;
      closeComposerPopovers();
      composerPopoverAnchor.value = event.currentTarget as HTMLElement;
      isCapabilityQuickOpen.value = nextOpen;
    }

    function toggleCapabilityPicker(event: MouseEvent) {
      const nextOpen = !isCapabilityPickerOpen.value;
      closeComposerPopovers();
      composerPopoverAnchor.value = event.currentTarget as HTMLElement;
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
          const response = await uploadPreparedAttachment("/api/attachments?operation=upload", prepared, projectId);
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

    function captureComposerDraft(readInput=true): ComposerDraftSnapshot {
      return {
        text: readInput?readDraftValue():draft.value,
        attachments: attachments.value.map((attachment) => ({ ...attachment })),
        editTargetId: pendingEditTargetId.value,
        capabilities: selectedCapabilities.value.map((capability) => ({ ...capability, toolSets: [...capability.toolSets] })),
        ...(selectedCollaboration.value?{collaboration:{projects:selectedCollaboration.value.projects.map(p=>({...p}))}}:{})
      };
    }

    function applyComposerDraft(snapshot: ComposerDraftSnapshot) {
      const next = cloneComposerDraft(snapshot);
      draft.value = next.text;
      attachments.value = next.attachments;
      pendingEditTargetId.value = next.editTargetId;
      selectedCapabilities.value = next.capabilities;
      selectedCollaboration.value = next.collaboration??null;
    }

    function restoreRejectedDraft(sessionId: string, rejected: ComposerDraftSnapshot) {
      if (activeSessionId.value !== sessionId) {
        deferredComposerDrafts.set(sessionId, cloneComposerDraft(rejected));
        return;
      }
      applyComposerDraft(mergeRejectedComposerDraft(rejected, captureComposerDraft()));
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
      if(JSON.stringify(selectedCollaboration.value)===JSON.stringify(submitted.collaboration??null))selectedCollaboration.value=null;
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
          const response = await fetch(`/api/attachments?operation=download&projectId=${encodeURIComponent(activeProjectId.value)}&path=${encodeURIComponent(sourcePath)}`);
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




    function composeFromApp(text: string) {
      draft.value = `${draft.value.trimEnd()}${draft.value.trimEnd() ? "\n" : ""}${text}`;
      void nextTick(() => { resizeDraftInput(); draftInput.value?.focus(); });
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
      const response = await fetch(`/api/attachments?operation=download&projectId=${encodeURIComponent(activeProjectId.value)}&path=${encodeURIComponent(path)}`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const sourceFile = new File([blob], name, { type: blob.type || "application/octet-stream" });
      const prepared = await prepareAttachmentFileForUpload(sourceFile, force);
      if (!prepared.optimized) return null;
      const uploadResponse = await uploadPreparedAttachment("/api/attachments?operation=upload-temp", prepared, activeProjectId.value);
      const data = (await uploadResponse.json().catch(() => ({}))) as { name?: string; relativePath?: string; error?: string };
      if (!uploadResponse.ok || data.error || !data.name || !data.relativePath) {
        throw new Error(data.error ?? `HTTP ${uploadResponse.status}`);
      }
      return { name: data.name, relativePath: data.relativePath };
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
      fileAssociationsError.value = "";
      try {
        if (activeSettingsPage.value === "general") {
          const promptsChanged = await promptSettings.save(projectId);
          if (projectId !== activeProjectId.value) return;
          if (promptsChanged) {
            systemPrompt.value = null;
            void loadPromptFiles();
          }
          if (fileAssociationsLoaded.value) {
            const patch: Record<string, string | null> = {};
            for (const type of new Set([...Object.keys(savedFileAssociations.value), ...Object.keys(fileAssociations.value)])) {
              if (savedFileAssociations.value[type] !== fileAssociations.value[type]) patch[type] = fileAssociations.value[type] ?? null;
            }
            if (Object.keys(patch).length) {
              const saved = await fetch("/api/file-associations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ patch }) });
              const result = await saved.json();
              if (!saved.ok) throw new Error(result.error ?? "默认打开方式保存失败");
              savedFileAssociations.value = { ...result.associations }; fileAssociations.value = { ...result.associations };
            }
          }
          notice.value = promptsChanged ? "设置已保存，规则将在下一轮回答生效。" : "设置已保存。";
          return;
        }
        if (activeSettingsPage.value !== "permissions" || !executionPolicyDirty.value) return;
        const response = await fetch("/api/project-runtime-settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            executionMode: executionMode.value,
            approvalMode: approvalMode.value,
            approvalTimeoutMs: approvalTimeoutMs.value
          })
        });
        const data = (await response.json().catch(() => ({}))) as Partial<ConfigSummary> & { error?: string };
        if (!response.ok || data.error || !data.executionMode || !data.approvalMode || !data.approvalTimeoutMs) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        if (projectId !== activeProjectId.value) return;
        executionPolicyRevision++; executionPolicyDirty.value = false;
        approvalMode.value = data.approvalMode;
        approvalTimeoutMs.value = data.approvalTimeoutMs;
        executionMode.value = data.executionMode;
        if (configSummary.value) {
          configSummary.value = { ...configSummary.value, executionMode: data.executionMode, approvalMode: data.approvalMode, approvalTimeoutMs: data.approvalTimeoutMs };
        }
        notice.value = "当前项目的设置已保存。";
      } catch (error) {
        if (projectId === activeProjectId.value) fileAssociationsError.value = `设置保存失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        isSavingExecutionPolicy.value = false;
      }
    }

    function markExecutionPolicyDirty() { executionPolicyDirty.value = true; executionPolicyRevision++; }

    function toggleSessionContextPruning() {
      compressOldToolResults.value = !compressOldToolResults.value;
      contextPruningStats.value = null;
      writeSessionContextPruningPreference(activeSessionId.value, compressOldToolResults.value);
      const sessionId = activeSessionId.value;
      if (!sessionId || isBlankSession.value) return;
      void sendAgentCommand(sessionId, { type: "set_context_pruning", enabled: compressOldToolResults.value }).catch(() => {
        // The next prompt also carries this setting, so a temporarily inactive runtime can sync later.
      });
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
        notice.value = `已导入${data.preview.kind === "app" ? "应用" : data.preview.kind === "plugin" ? "插件" : "Skill"}：${data.preview.name}`;
      } catch (error) {
        resourceImportError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isApplyingResourceImport.value = false;
      }
    }

    function resetExtensionDrafts() {
      const next: Record<string, ExtensionDraft> = {};
      for (const resource of extensionResources.value) {
        next[resource.path] = initialExtensionDraft(resource);
      }
      extensionDrafts.value = next;
      if (!selectedExtensionPath.value && extensionResources.value.length > 0) {
        selectedExtensionPath.value = extensionResources.value[0].path;
      }
      extensionPanelNeedsReload.value = false;
      extensionPanelReloadPaths.clear();
      extensionSaveStatus.value = "";
    }

    function initialExtensionDraft(resource: ResourceItem): ExtensionDraft {
      return { enabled: resource.enabled,
        backgroundEnabled: resource.projectBackgroundConfigured ? resource.projectBackgroundEnabled ?? false : resource.globalBackgroundEnabled ?? false,
        config: cloneConfig(resource.config?.effective ?? {}) };
    }

    function extensionDraft(resource: ResourceItem): ExtensionDraft {
      return extensionDrafts.value[resource.path] ?? initialExtensionDraft(resource);
    }

    function extensionDraftChanged(resource: ResourceItem) {
      const draft = extensionDraft(resource);
      const original = initialExtensionDraft(resource);
      return draft.enabled !== original.enabled || draft.backgroundEnabled !== original.backgroundEnabled || !sameJsonObject(draft.config, original.config);
    }

    function extensionHasBackground(resource: ResourceItem) { return Object.keys(resource.manifest?.projectServices ?? {}).length > 0; }
    function extensionSettingEnabled(resource: ResourceItem) { return extensionDraft(resource).enabled; }
    function extensionBackgroundEnabled(resource: ResourceItem) {
      return extensionDraft(resource).backgroundEnabled;
    }
    function toggleExtensionBackground(resource: ResourceItem) {
      const draft = extensionDraft(resource);
      extensionDrafts.value = { ...extensionDrafts.value, [resource.path]: { ...draft, backgroundEnabled: !draft.backgroundEnabled } };
    }

    function toggleExtensionResource(resource: ResourceItem) {
      extensionError.value = "";
      extensionSaveStatus.value = "";
      const draft = extensionDraft(resource);
      extensionDrafts.value = {
        ...extensionDrafts.value,
        [resource.path]: { ...draft, enabled: !draft.enabled }
      };
    }

    function selectExtensionResource(resource: ResourceItem) {
      selectedExtensionPath.value = resource.path;
      extensionDetailTab.value = "settings";
      extensionConfigGroupId.value = "";
      extensionAdvancedOpen.value = false;
      skillPluginMode.value = true;
      skillAddMode.value = false;
      selectedSkillPath.value = "";
    }

    function extensionConfigPanelUrl(resource: ResourceItem): string {
      if (!activeProjectId.value || !resource.manifest?.configPanel) return "";
      const params = new URLSearchParams({
        projectId: activeProjectId.value,
        path: resource.path,
        scope: "project",
        theme: isDarkMode.value ? "dark" : "light"
      });
      return `/api/extensions/config-panel?${params.toString()}`;
    }

    function extensionConfigPanelHeight(resource: ResourceItem): string {
      const height = resource.manifest?.configPanel?.height;
      return `${typeof height === "number" && Number.isFinite(height) ? Math.max(180, height) : 260}px`;
    }


    function updateExtensionConfigFieldValue(field: PluginSchemaField, value: unknown) {
      const resource = selectedExtension.value;
      if (!resource) return;
      const draft = extensionDraft(resource);
      const nextConfig = setNestedConfigValue(draft.config, field.path, value);
      extensionDrafts.value = {
        ...extensionDrafts.value,
        [resource.path]: {
          ...draft,
          config: nextConfig
        }
      };
    }



    function pluginModelOptionsForSelectedField(field: PluginSchemaField) {
      const kind = field.modelKind ?? "chat";
      const options = kind === "chat"
        ? pluginModelOptions.value
        : pluginCapabilityModelOptions.value.filter((option) => option.kind === kind);
      return pluginModelOptionsForField(field, options);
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
      if (data.type === "pinory:extension-config-dirty") {
        const resource = selectedExtension.value;
        if (!resource || data.path !== resource.path) return;
        extensionPanelNeedsReload.value = true;
        extensionPanelReloadPaths.add(resource.path);
        extensionSaveStatus.value = "待保存并重载";
        return;
      }
      if (data.type !== "pinory:extension-config-group") return;
      const resource = selectedExtension.value;
      if (!resource || data.path !== resource.path || typeof data.groupId !== "string") return;
      if (!extensionConfigGroups.value.some((group) => group.id === data.groupId)) return;
      extensionConfigGroupId.value = data.groupId;
      extensionAdvancedOpen.value = false;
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
          return draft.enabled !== resource.enabled ? [{ path: resource.path, enabled: draft.enabled, targetScope: "project" }] : [];
        });
        const configPatches = extensionResources.value.flatMap((resource) => {
          const draft = extensionDraft(resource);
          return !sameJsonObject(draft.config, resource.config?.effective ?? {}) ? [{ path: resource.path, config: draft.config, targetScope: "project" }] : [];
        });
        const backgroundChanges = extensionResources.value.flatMap(resource => {
          if (!extensionHasBackground(resource)) return [];
          const draft = extensionDraft(resource);
          return draft.backgroundEnabled !== initialExtensionDraft(resource).backgroundEnabled ? [{ path: resource.path, targetScope: "project", backgroundEnabled: draft.backgroundEnabled }] : [];
        });
        const response = await fetch("/api/extensions", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            changes,
            configPatches,
            backgroundChanges,
            reload: extensionPanelNeedsReload.value,
            reloadPaths: [...extensionPanelReloadPaths]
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


    function extensionLevelLabel(resource: ResourceItem) {
      if (resource.extensionLevel === "project") return "项目插件";
      if (resource.extensionLevel === "global") return "全局插件";
      return "系统插件";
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

    function uninstallExtensionResource(resource: ResourceItem) {
      if (!activeProjectId.value || resource.scope === "builtin" || !["extension", "skill"].includes(resource.type) || isSavingExtensions.value) return;
      uninstallRequest.value = { projectId: activeProjectId.value, kind: resource.type === "skill" ? "skill" : "plugin", targetPath: resource.path, name: resource.name };
    }

    const selectedSkillUninstallResource = computed(() => {
      const skill = selectedSkill.value;
      if (!skill) return undefined;
      return resources.value.find(resource => resource.type === "skill" && resource.scope !== "builtin" &&
        (isSameDisplayPath(resource.path, skill.baseDir) || isSameDisplayPath(resource.path, skill.filePath)));
    });

    function isSameDisplayPath(left: string, right: string) {
      return isSameOrChildDisplayPath(left, right) && isSameOrChildDisplayPath(right, left);
    }

    async function handleUninstallCompleted(request: ExtensionUninstallRequest, warning: string) {
      uninstallRequest.value = null;
      notice.value = warning || `已卸载${{ app: "应用", plugin: "插件", skill: "Skill" }[request.kind]}：${request.name}`;
      if (request.projectId !== activeProjectId.value) return;
      await Promise.all([loadResources(), loadApps(request.projectId), loadSkills(), loadTools(), loadRuntimeState()]);
      resetExtensionDrafts();
      if (!extensionResources.value.some(item => item.path === selectedExtensionPath.value)) selectedExtensionPath.value = extensionResources.value[0]?.path ?? "";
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
      // Touch keyboards need an ordinary Return key. A narrow desktop window
      // still keeps Enter-to-send, so use the primary pointer, not layout width.
      if (window.matchMedia?.("(pointer: coarse)").matches) return;
      event.preventDefault();
      if (isStreaming.value) {
        void sendSteer();
        return;
      }
      void submitPrompt();
    }

    async function sendSteer() {
      if(selectedCollaboration.value){notice.value="请在当前回答结束后发送新的协作任务。";return;}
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
      const promptThinkingLevel = sendThinkingLevel.value;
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
        const command = wasStreaming
          ? attachPreparedImages({ type: "steer", message, ...clientIds }, preparedMessage)
          : attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, streamingBehavior: "steer", ...clientIds }, preparedMessage), promptModel, promptThinkingLevel);
        await sendAgentCommand(sid, { ...command, compressOldToolResults: compressOldToolResults.value });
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
      if(selectedCollaboration.value){notice.value="请在当前回答结束后发送新的协作任务。";return;}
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
      const promptThinkingLevel = sendThinkingLevel.value;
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
        const command = wasStreaming
          ? attachPreparedImages({ type: "follow_up", message, ...clientIds }, preparedMessage)
          : attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, streamingBehavior: "followUp", ...clientIds }, preparedMessage), promptModel, promptThinkingLevel);
        await sendAgentCommand(sid, { ...command, compressOldToolResults: compressOldToolResults.value });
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
      if (!activeSessionId.value || isStoppingGeneration.value) return;
      const revision = ++stopGenerationRevision;
      const viewRevision = runtimeViewRevision;
      const submission = pendingPromptSubmission?.viewRevision === viewRevision ? pendingPromptSubmission.promise : null;
      isStoppingGeneration.value = true;
      notice.value = "正在停止生成...";
      try {
        // The stop button is shown while a new session or prompt is still being
        // submitted. Abort only after that prompt has reached the session.
        const submitted = submission ? await submission : true;
        if (revision !== stopGenerationRevision || viewRevision !== runtimeViewRevision || !isStoppingGeneration.value) return;
        if (!submitted) {
          settleGenerationStop();
          return;
        }
        const sid = activeSessionId.value;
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
      if (isSubmittingPrompt.value) return;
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
      isSubmittingPrompt.value = true;
      notice.value = "正在准备发送…";
      const promptModel = snapshotPromptModelSelection(sendModel.value);
      const promptThinkingLevel = sendThinkingLevel.value;
      closeComposerPopovers();
      const pendingAttachments = submittedDraft.attachments;
      let preparedMessage: PreparedPromptMessage;
      try {
        preparedMessage = rawMessage
          ? await preparePromptMessageForSend(rawMessage, promptModel)
          : { message: "", images: [], optimizedCount: 0, skippedCount: 0, recentMediaCount: 0 };
      } catch (error) {
        isSubmittingPrompt.value = false;
        if (isSubmissionCurrent()) notice.value = `发送准备失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      if (!isSubmissionCurrent()) {
        isSubmittingPrompt.value = false;
        return;
      }
      const message = preparedMessage.message;
      let preparedCapabilities: PreparedCapability[];
      try {
        preparedCapabilities = await prepareCapabilitiesForSend(submittedDraft);
      } catch (error) {
        isSubmittingPrompt.value = false;
        if (isSubmissionCurrent()) notice.value = `能力准备失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      if (!isSubmissionCurrent()) {
        isSubmittingPrompt.value = false;
        return;
      }
      const clientIds = createClientTurnIds();
      const editTargetId = pendingEditTargetId.value;
      const promptTargetId = !isBlankSession.value ? editTargetId ?? activeLeafId.value : null;
      const existingSessionId = activeSessionId.value;
      let dispatchedSessionId = existingSessionId;
      const compressForPrompt = compressOldToolResults.value;
      if (editTargetId && existingSessionId && !isBlankSession.value && activeLeafId.value !== editTargetId) {
        try {
          await loadContext(existingSessionId, editTargetId, { syncModelSelection: false });
        } catch (error) {
          isSubmittingPrompt.value = false;
          if (isSubmissionCurrent()) notice.value = `上下文准备失败：${error instanceof Error ? error.message : String(error)}`;
          return;
        }
        if (!isSubmissionCurrent()) {
          isSubmittingPrompt.value = false;
          return;
        }
      }
      const localDisplayMessage = submittedDraft.capabilities.length > 0
        ? `${submittedDraft.capabilities.map((item) => `${capabilityDisplayPrefix(item.kind)} · ${item.label}`).join(" + ")}${rawMessage ? `\n\n${rawMessage}` : ""}`
        : rawMessage;
      const localUserMessage = createLocalUserMessage(localDisplayMessage, pendingAttachments, clientIds);
      let finishSubmission!: (submitted: boolean) => void;
      const submission = new Promise<boolean>((resolve) => { finishSubmission = resolve; });
      pendingPromptSubmission = { promise: submission, viewRevision: submissionViewRevision };
      let submitted = false;
      appendRuntimeMessage(localUserMessage);
      clearSubmittedComposerDraft(submittedDraft);
      startStreamingDisplay();
      agentPhase.value = { kind: "waiting_model" };
      notice.value = formatPreparedPromptNotice(preparedMessage, `正在发送，模型：${promptModel.label || "未配置"}`);
      scheduleMessagesBottomScroll("instant");
      try {
        if (isBlankSession.value) {
          const clientSessionId = existingSessionId || blankSessionId.value || createClientSessionId();
        const response = await fetch(apiUrl("/api/agent/new", submissionProjectId), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              cwd: activeProject.value.path,
              createOnly: true,
              sessionId: clientSessionId,
              provider: promptModel.provider,
              modelId: promptModel.modelId,
              ...(promptThinkingLevel !== "auto" ? { thinkingLevel: promptThinkingLevel } : {})
            })
          });
          const body = (await response.json().catch(() => ({}))) as { sessionId?: string; sessionPath?: string; error?: string };
          if (!response.ok || body.error || !body.sessionId) throw new Error(body.error ?? `HTTP ${response.status}`);
          dispatchedSessionId = body.sessionId;
          persistSessionContextPruningPreference(submissionProjectId, body.sessionId, compressForPrompt);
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
          await sendAgentCommand(body.sessionId, { ...attachPreparedCapabilities(attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, ...clientIds }, preparedMessage), promptModel, promptThinkingLevel), preparedCapabilities), compressOldToolResults: compressForPrompt, ...(submittedDraft.collaboration?{collaboration:submittedDraft.collaboration}:{}) });
        } else {
          const sid = existingSessionId;
          if (!sid) throw new Error("No active session");
          if (isSubmissionCurrent()) connectEvents(sid);
          await sendAgentCommand(sid, { ...attachPreparedCapabilities(attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, targetId: promptTargetId, ...clientIds }, preparedMessage), promptModel, promptThinkingLevel), preparedCapabilities), compressOldToolResults: compressForPrompt, ...(submittedDraft.collaboration?{collaboration:submittedDraft.collaboration}:{}) });
          if (isSubmissionCurrent()) pendingEditTargetId.value = null;
        }
        submitted = true;
        if (isSubmissionCurrent() && !isStoppingGeneration.value) notice.value = formatPreparedPromptNotice(preparedMessage, `已发送，模型：${promptModel.label || "未配置"}`);
        isSubmittingPrompt.value = false;
      } catch (error) {
        isSubmittingPrompt.value = false;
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
      } finally {
        finishSubmission(submitted);
        if (pendingPromptSubmission?.promise === submission) pendingPromptSubmission = null;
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

    function writeSessionContextPruningPreference(sessionId: string, enabled: boolean): void {
      if (!sessionId || !activeProjectId.value) return;
      persistSessionContextPruningPreference(activeProjectId.value, sessionId, enabled);
    }

    function loadSessionContextPruningPreference(projectId: string, sessionId: string): void {
      contextPruningStats.value = null;
      if (!projectId || !sessionId) {
        compressOldToolResults.value = false;
        return;
      }
      compressOldToolResults.value = readSessionContextPruningPreference(projectId, sessionId);
    }

    watch([activeProjectId, activeSessionId], ([projectId, sessionId]) => {
      loadSessionContextPruningPreference(projectId, sessionId);
    }, { flush: "sync", immediate: true });

    watch(activeSessionId, (nextSessionId, previousSessionId) => {
      if (nextSessionId && !isBlankSession.value) {
        void sendAgentCommand(nextSessionId, { type: "set_context_pruning", enabled: compressOldToolResults.value }).catch(() => {
          // Every prompt also carries this choice, allowing the runtime to resync when it is recreated.
        });
      }
      if (nextSessionId !== previousSessionId && activeProjectId.value) void refreshGitReview();
      initialMessageScrollDone.value = false;
      expandedToolMessageId.value = null;
      expandedUserMessageId.value = null;
      scrollAfterRender(() => {
        initialMessageScrollDone.value = true;
        settleConversationToBottom();
      });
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

    function showSecretApprovalExpiryNotice() {
      secretApprovalNotice.value = "审批已过期，操作未执行。请重新发起。";
      if (secretApprovalNoticeTimer !== null) window.clearTimeout(secretApprovalNoticeTimer);
      secretApprovalNoticeTimer = window.setTimeout(() => {
        secretApprovalNotice.value = "";
        secretApprovalNoticeTimer = null;
      }, 8_000);
    }

    function dismissSecretApprovalNotice() {
      if (secretApprovalNoticeTimer !== null) window.clearTimeout(secretApprovalNoticeTimer);
      secretApprovalNoticeTimer = null;
      secretApprovalNotice.value = "";
    }

    function isSecretApprovalExpired(request: PendingSecretRequest | null | undefined) {
      return Boolean(request?.expiresAt && Date.parse(request.expiresAt) <= Date.now());
    }

    function clearSecretApproval(expired = false) {
      secretApprovalRevision += 1;
      secretApprovalRequest.value = null;
      secretApprovalStatus.value = { requiresUnlock: false };
      secretApprovalError.value = "";
      if (expired) showSecretApprovalExpiryNotice();
    }

    watch([activeProjectId, authAuthenticated], () => {
      clearSecretApproval();
      dismissSecretApprovalNotice();
    }, { flush: "sync" });

    async function submitSecretApproval(approved: boolean, password = "", scope = "once") {
      const pending = secretApprovalRequest.value;
      if (!pending || pending.projectId !== activeProjectId.value || secretApprovalBusy.value) return;
      secretApprovalBusy.value = true;
      secretApprovalRevision += 1;
      secretApprovalError.value = "";
      try {
        const body = JSON.stringify({ projectId: pending.projectId, ...(pending.kind === "use" ? { scope, remember:Boolean(pending.permissionSource) } : {}), ...(approved && password ? { password } : {}) });
        password = "";
        const response = await fetch(apiUrl(`/api/secrets/pending/${encodeURIComponent(pending.id)}/${approved ? "confirm" : "deny"}`), {
          method: "POST", headers: { "Content-Type": "application/json" }, body
        });
        if (secretApprovalRequest.value?.id !== pending.id) return;
        if (response.ok || response.status === 404) {clearSecretApproval();if(response.ok)notifyPermissionChange(pending.projectId);}
        else if (response.status === 410) clearSecretApproval(isSecretApprovalExpired(pending));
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

    function approveSecret(password: string, scope: string) { return submitSecretApproval(true, password, scope); }

    async function pollSecretConfirmations() {
      secretConfirmationTimer = null;
      if (isSecretApprovalExpired(secretApprovalRequest.value)) clearSecretApproval(true);
      const projectId = activeProjectId.value;
      // Pending requests are authoritative; Apps and host services need not appear in the plugin list.
      if (secretConfirmationPollBusy || secretApprovalBusy.value || document.visibilityState !== "visible" || !projectId || (authRequired.value && !authAuthenticated.value)) {
        if (!projectId || (authRequired.value && !authAuthenticated.value)) clearSecretApproval();
        scheduleSecretConfirmationPolling(3000);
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
        if (!request) {
          clearSecretApproval(isSecretApprovalExpired(secretApprovalRequest.value));
          return;
        }
        if (isSecretApprovalExpired(request)) {
          clearSecretApproval(true);
          return;
        }
        const detail = await fetch(apiUrl(`/api/secrets/pending/${encodeURIComponent(request.id)}?projectId=${encodeURIComponent(projectId)}`), { cache: "no-store" });
        if (projectId !== activeProjectId.value || approvalRevision !== secretApprovalRevision || secretApprovalBusy.value) return;
        if (!detail.ok) {
          if (detail.status === 401 || detail.status === 404) clearSecretApproval();
          else if (detail.status === 410) clearSecretApproval(isSecretApprovalExpired(request) || isSecretApprovalExpired(secretApprovalRequest.value));
          return;
        }
        const state = await detail.json() as { request: PendingSecretRequest; providerStatus: SecretApprovalStatus };
        if (projectId !== activeProjectId.value || approvalRevision !== secretApprovalRevision || secretApprovalBusy.value) return;
        if (isSecretApprovalExpired(state.request)) {
          clearSecretApproval(true);
          return;
        }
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
      computed(() => activeSettingsPage.value === "permissions"),
      computed(() => isStreaming.value));
    provide(securityApprovalsKey, securityQueue);
    const securityPendingCount = computed(() => securityQueue.approvals.value.length);
    const securityApprovalNotice = computed(() => securityQueue.notice.value);
    const securityPlugins = computed(() => Object.fromEntries(resources.value.flatMap(resource => {
      const id = resource.pluginId || resource.manifest?.id;
      return id ? [[id, resource.manifest?.name || id]] : [];
    })));

    if (mobileLayoutMediaQuery) {
      mobileLayoutMediaQuery.addEventListener("change", handleMobileLayoutChange);
    }
    standaloneMediaQuery?.addEventListener("change", handleStandaloneModeChange);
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
      for (const request of appShareRequests.value) request.resolve(null);
      appShareRequests.value = [];
      if (mobileLayoutMediaQuery) {
        mobileLayoutMediaQuery.removeEventListener("change", handleMobileLayoutChange);
      }
      standaloneMediaQuery?.removeEventListener("change", handleStandaloneModeChange);
      window.removeEventListener("message", handleExtensionConfigPanelMessage);
      window.removeEventListener("keydown", handleImageViewerKeydown);
      window.removeEventListener("resize", handleImageViewerResize);
      document.removeEventListener("pointerdown", handleTopPanelPointerDown);
      document.removeEventListener("focusin", handleTopPanelFocusIn);
      eventSource.value?.close();
      window.clearInterval(chatEventWatchdog);
      window.removeEventListener("online", resumeChatEvents);
      window.removeEventListener("pageshow", resumeChatEvents);
      document.removeEventListener("visibilitychange", resumeChatEvents);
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
      dismissSecretApprovalNotice();
      stopStreamStatsRefresh();
      cancelTurnPlanClear();
      stopColumnResize();
    });

    return {
      selectedCollaboration, collaborationView, collaborationPending, collaborationTrigger, openCollaborationOrigin,openCollaborationApp,continueCollaboration,cooperationDeleted,
      uninstallApp, appDraft, appSettingEnabled, appBackgroundEnabled, toggleAppBackground, toggleAppEnabled, appAdvancedOpen, visibleAppFields, selectedAppFields, hiddenAppFieldCount, hasAppDraftChanges, appSaveStatus, appConfigPanelUrl, updateAppConfigFieldValue, saveAppChanges,
      extensionTab, extensionDetailTab, selectedApp, selectExtensionTab, selectApp, appAvailabilityBusy,
      appDirty, closeConfirmAppKey, appConfirmAction, appBusy, openingAppKey, appDetails, navigateApp, changeAppView, confirmAppAction, showAppDetails, showAppErrorDetails, isAppDrawerMode,
      isExclusiveApp, exclusiveAgentPanel, appLaunchLoading, appLaunchError, clearAppSessionConfirm, clearingAppSession, clearAppSession, loadBootstrap,
      isMobileAppImmersive, handleAppDisplayModeRequest, openImmersiveAppChat, isImmersiveAppMenuOpen, setImmersiveAppMenuOpen, isImmersiveAppOverlayOpen, handleImmersiveAppBack,
      secretApprovalRequest,
      secretApprovalStatus,
      secretApprovalBusy,
      secretApprovalError,
      secretApprovalNotice,
      dismissSecretApprovalNotice,
      secretApprovalPluginLabel,
      securityApprovalNotice,
      submitSecretApproval,
      approveSecret,
      activeDialog, activeSettingsPage, hasWorkspacePage, settingsReturnLabel, settingsPageBusy, pendingSettingsLeave,
      openSettingsPage, closeSettingsPage, closeStandalonePage, settleSettingsLeave,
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
      turnPlan,
      isTurnPlanExpanded,
      turnPlanProgressLabel,
      turnPlanCurrentLabel,
      apiKeyInput,
      topPanelTriggerGroup,
      topPanelPopover,
      tokenDetails,
      activeProject,
      activeProjectId,
      apps,
      appTabs,
      activeAppKey,
      activeAppTab,
      appListView,
      toggleAppListView,
      availableApps,
      pinnedApps,
      pinnedAppKeys,
      reorderApps,
      appError,
      appCatalogError,
      appPreferencesError,
      isAppsExpanded,
      isAllAppsOpen,
      isChatDrawerOpen,
      togglePinnedApp,
      appIsPinned,
      openApp,
      openAppFileHandoff,
      activeAppSharePrompt,
      openChatFile,
      fileAssociations, fileAssociationsLoaded, fileAssociationsError, fileAssociationsDirty, removeFileAssociation, associationApps,
      promptSettingsState, promptSettingsDirty, reloadPromptSettings,
      fileOpenError, failedDocument, chooseDocumentApp,
      openDocument,
      enqueueAppShare,
      cancelAppShareRequest,
      selectAppShareTarget,
      closeAppShare,
      closeApp,

      handleAppInvalidated,
      replaceAppConnection,
      openPlatformApp, openPlatformAgent, openPlatformActivity, platformMenuAction,
      handleAppAgentWork,
      closeChatDrawer,
      addManualModel,
      apiOptions,
      attachmentImageSrc,
      thinkingCompatOptions,
      sessionAffinityOptions,
      activeTopPanel,
      cancelDeleteSession,
      cancelRenameProject,
      cancelRenameSession,
      attachments,
      isAttachmentDragActive,
      isUploadingAttachments,
      pendingAttachmentUploadCount,
      availableSendThinkingLevels,
      collapsedSessionIds,
      compactError,
      compactStatus,
      compactStatusKind,
      closeComposerPopovers,
      capabilitySearch,
      visibleCapabilities,
      selectedCapabilities,
      selectedCapabilityIds,
      selectedCapabilityButtonLabel,
      customProjectError,
      customProjectMode,
      customProjectPath,
      customProjectInput,
      projectPicker,
      deletingSessionId,
      activeSessionId,
      draft,
      voiceController,
      speechInputAvailable,
      speechOutputAvailable,
      canAutoVoiceSend,
      latestAssistantSpeech,
      activeSpeechKey,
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
      fileTreeRefreshKey,
      hasEarlierConversationMessages,
      isBlankSession,
      isBlankSessionStart,
      isCompacting,
      isCustomProjectOpen,
      isDarkMode,
      isCreatingDefaultProject,
      isFetchingProviderModels,
      copiedMessageId,
      isProjectMenuOpen,
      isLoadingSkills,
      isLoadingMessages,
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
      refreshAllDone,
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
      rightExtensionPanels,
      activeRightExtensionPanel,
      extensionPanelSourceUrl,
      isRightPanelBackdropVisible,
      isSidebarBackdropVisible,
      isMobileLayout,
      isMobilePlatform,
      isStandaloneNavigationVisible,
      isComposerPopoverOpen,
      routedModelLabel,
      composerPopoverAnchor,
      isSidebarOpen,
      isSidebarVisible,
      isThinkingDropdownOpen,
      isStreaming,
      isSubmittingPrompt,
      isStoppingGeneration,
      assistantSpeechText,
      toggleMessageSpeech,
      handleVoiceTranscript,
      openVoiceModelSettings,
      isActiveUserMessage,
      isCollapsibleUserMessage,
      isUserMessageExpanded,
      showEarlierConversationMessages,
      handleFileWorkspaceChanged,
      openImageViewer,
      messages,
      messageWindowSummary,
      isLoadingEarlierMessages,
      messageList,
      messageContent,
      showJumpToBottom,
      models,
      activeModelManagerTab,
      showModelDefaults, modelManagerFilter, modelManagerSearch, visibleProviderTreeItems,
      modelConfigScope, canEditGlobalModels, canManageProjects, modelConfigReadOnly,
      selectedModelProviderSource, changeModelConfigScope,
      providerCapabilityNodes, standaloneCapabilityNodes, matchesModelFilter, selectProviderCapability, handleAddProviderCapability,
      defaultChatModelDraft, defaultChatModelOptions, openModelDefaults,
      providerModelSearch, filteredFetchedProviderModels, selectFilteredFetchedModels, applyFetchedModelSelection, providerCatalogStatus, catalogStatusLabel,
      capabilityModelSearch, capabilityCatalogStatus, capabilityConnection,
      selectedModelConnection, selectedModelCapabilityState, capabilityStateLabel, resetChatConnection, resetCapabilityConnection,
      modelTestKind, selectedModelAvailability,
      activeChatProviderKey,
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
      providerProfiles, providerProfileDraft, applyProviderProfile, providerSupportsChat,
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
      modelSaveFeedback,
      pendingModelNavigation,
      cancelModelProviderNavigation,
      confirmModelProviderNavigation,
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
      extensionResources,
      branchRows, carryBranchSummary, navigatingBranch, abortBranchSummary, importSession,
      branchEmptyText,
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
      projects,
      renamingSessionId,
      rightPanelToggleTitle,
      sendModel,
      sendModelId,
      sendThinkingLevel,
      selectedModelDraft,
      selectedModelInputCounting,
      selectedModelUsesOpenAICompat,
      selectedModelUsesOpenAICompletions,
      selectedModelThinkingSummary,
      selectedModelIndex,
      selectedFetchedModelIds,
      selectedFetchedModelCount,
      selectBranchLeaf,
      selectedProviderDisplayName,
      selectedProviderName,
      sessionNameDraft,
      sidebarToggleTitle,
      showApiKey,
      systemPrompt,
      skills,
      selectedSkill,
      selectedSkillPath,
      skillPluginMode,
      skillError,
      skillTogglePath,
      skillCanToggleModelInvocation,
      skillToggleTitle,
      skillAddMode,
      skillAddSource,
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
      installingSkillPackage,
      thinkingLabel,
      thinkingLevels,
      executionMode,
      approvalMode,
      approvalTimeoutMs,
      compressOldToolResults,
      contextPruningTooltip,
      executionModes,
      isSavingExecutionPolicy,
      executionPolicyDirty,
      handleSettingsTabsKeydown,
      testingModelKey,
      tools,
      topbarStats,
      tokenBreakdownRows,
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
      saveExecutionPolicySettings,
      toggleSessionContextPruning,
      setFetchedModelSelected,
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
      openDefaultProject,
      openCustomProject,
      openDialog,
      openSettings,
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
      cloneSession,
      copyMessage,
      copyCodeBlock,
      copiedCodeBlockId,
      editFromMessage,
      composeFromApp,
      referenceMediaBlock,
      canReferenceMediaBlock,
      handleAttachmentChange,
      searchSkills,
      installSkillPackage,
      setResourceImportKind,
      setResourceImportScope,
      previewResourceImport,
      applyResourceImport,
      toggleExtensionResource,
      extensionHasBackground, extensionSettingEnabled, extensionBackgroundEnabled, toggleExtensionBackground,
      saveExtensionChanges,
      hasExtensionDraftChanges,
      isSavingExtensions,
      extensionError,
      extensionSaveStatus,
      selectedExtension,
      selectedExtensionPath,
      extensionAdvancedOpen,
      visibleExtensionFields,
      hiddenExtensionFieldCount,
      selectedExtensionHasConfig,
      extensionLevelLabel,
      mcpServerSummary,
      mcpServerRuntimeLabel,
      mcpServerRuntimeTitle,
      uninstallExtensionResource,
      uninstallRequest,
      selectedSkillUninstallResource,
      handleUninstallCompleted,
      selectExtensionResource,
      extensionConfigPanelUrl,
      extensionConfigPanelHeight, updateExtensionConfigFieldValue,
      pluginModelOptionsForField: pluginModelOptionsForSelectedField,
      refreshAll,
      scrollMessagesToBottom,
      selectProject,
      selectSession,
      sendSteer,
      sendFollowUp,
      selectModelDraft,
      openFilePicker,
      removeAttachment,
      removeManualModel,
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
      handleCapabilityProviderChange,
      resetCapabilityModelDetails,
      fetchCapabilityModels,
      capabilityFetchKey,
      capabilityModelKey,
      capabilityModelTitle,
      themeToggleTitle,
      toggleProjectMenu,
      toggleRightPanel,
      selectRightPanelTab,
      toggleSidebar,
      openStandaloneSidebar,
      openStandaloneChat,
      toggleTheme,
      toggleTopPanel,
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
      messageDisplayBlocks,
      codeBlockId,
      codeBlockLanguage,
      messageImageSrc,
      messageVideoSrc,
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
      shouldShowCompletedAssistantProcess,
      isCompletedAssistantProcessExpanded,
      toggleCompletedAssistantProcess,
      shouldShowAssistantDisplayItem,
      shouldHideAssistantProcessMessage,
      completedAssistantProcessLabel,
      isAssistantTurnContinuation,
      isAssistantTurnFinal,
      isAssistantProcessActive,
      assistantProcessEntries,
      shouldShowAssistantHeader,
      shouldShowAssistantFooter,
      shouldVirtualizeMessage,
      toolActivityItems,
      toolMessageActivityItems,
      toggleToolActivity,
      toggleUserMessageExpansion,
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
  if (!value.includes("/api/attachments")) return "";
  try {
    const baseUrl = typeof window === "undefined" ? "http://localhost" : window.location.origin;
    const parsed = new URL(value, baseUrl);
    if (parsed.pathname !== "/api/attachments" || parsed.searchParams.get("operation") !== "download") return "";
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
    cacheStatus: cacheStatus(value),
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

function readStoredNumber(key: string, fallback: number): number {
  const value = readLocalStorage(key);
  if (value === null) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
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
