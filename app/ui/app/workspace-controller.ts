import { agentAllowsCapability } from "../../shared/agents.ts";
import { createModelSettingsController } from './model-settings-controller';
import { observeLayout } from "./observe-layout";
import {composeView, stateFields, readFields, computedFields} from './workspace-view';
import { executionModes, type ExecutionMode } from "../../shared/execution-mode.ts";
import { ownerPasswordMinLength } from "../../shared/identity.ts";
import { ProjectRequests } from "./project-requests";
import { AgentWorkspaceController } from "./agent-workspace-controller.ts";
import { readAuthStatus, type AuthStatus } from "./auth-status";
import { PromptSettingsController, promptDraftChanged } from "./prompt-settings";
import { writeClipboardText } from "./clipboard";
import { createClientId } from "./client-id";
import { resolveMediaUrl, mediaProjectRelativePath } from "./media-url";
import { resolveSessionComposerContext, type SessionComposerContext } from "./session-composer";
import { coverageStatus, aggregateCacheCoverage, cacheStatus, formatCacheRate } from "../../shared/cache-usage";
import { currentLaunchId, setLaunchDialog, requestAppBack } from "./app-platform";
import { readAppLaunchOptions } from "../../shared/app-launch";
import type { AppOpenTarget, AppLaunch, ActivityItem } from "../../../resources/extension-runtime/platform-contract";
import { refreshExtensionDrafts, type ExtensionDraft } from "./extension-drafts";
import { createMobileAppNavigation } from "./mobile-app-navigation";
import { createSettingsPageNavigation } from "./settings-page-navigation";
import type { ConversationBlockView, ConversationItemView, ConversationMessageView } from "./conversation-view";
import { resolveFileLink } from "../../../resources/extension-runtime/file-links";
import type { ExtensionUninstallRequest } from "../../shared/extension-uninstall";
import { mergeConfigPanelPatch, type ExtensionConfigField as PluginSchemaField } from "./extension-config";
import type { AppSharePrompt } from "../../shared/apps";
import { thinkingLevels } from "./constants";
import { transitionAgentPhase, type AgentPhase } from "./agent-phase";
import { assistantOutputStatus } from "./assistant-output-status";
import { StreamingTextProjection } from "./streaming-text-projection";
import { AssistantLiveBlocks } from "./assistant-live-blocks";
import { activeMediaTasks, appendRuntimeMessageToList, applyMessagePageToList, createClientTurnIds as createMessageFlowClientTurnIds, filterResolvedPendingMessages, hasMatchingPendingMessage as hasMatchingPendingMessageInQueue, hasMatchingRealMessageFrom as hasMatchingRealMessageFromList, mergeDisplayAndPendingMessages, mergeToolResultMediaBlocks, mediaTaskCustomType, messageKey } from "./message-flow";
import { isImageMediaPath, isVideoMediaPath } from "./markdown-media";
import { providerProfiles } from "../../shared/provider-profiles";
import { capabilityManagerTabs } from "./model-capabilities";
import { attachPromptModelSelection, reconcileRuntimeModelSelection, snapshotPromptModelSelection, type PromptModelSelection } from "./model-selection";
import { stripPromptMetadataBlocks } from "./prompt-metadata";
import { messageCanProvideRecentMedia, recentMediaReferenceMaxItems, recentMediaReferenceMaxTurns } from "./recent-media";
import { applyDocumentTheme, persistThemePreference, readThemePreference } from "./theme-preference";
import { defaultUiTheme, type UiTheme as ThemeDefinition, type UiThemeSource } from "../../shared/ui-theme";
import { readLocalStorage } from "./local-storage";
import { contextPruningTitle, readContextPruningStats, readSessionContextPruningPreference, writeSessionContextPruningPreference as persistSessionContextPruningPreference } from "./session-context-pruning";
import type { ContextPruningStats } from "../../shared/context-pruning";
import { activeRightPanelTab, buildExtensionPanelUrl, collectRightExtensionPanels, type RightPanelTab, type RightExtensionPanel } from "./right-panel";
import { assistantConversationPartCount, assistantFinalReplyBlocks, buildAssistantTurnProcessLayout, displayToolActivityName, groupAssistantDisplayBlocks, shouldShowAssistantReplyDivider as shouldShowAssistantReplyDividerForItems, toolActivityPreview, toolActivityStatus, type AssistantDisplayItem, type AssistantProcessViewEntry, type AssistantTurnProcessLayout, type ToolActivityItem, type ToolActivityState } from "./tool-activity";
import { uploadPreparedAttachment } from "./attachment-upload";
import { assistantSnapshotIdentity, projectLiveAssistant, buildAssistantRenderProjection, buildConversationTurnProjection, formatTurnDuration, isSettledMessagePageReady, persistedUserEntryId, unpersistedUserClientMessageIds, type AssistantRenderProjection, type ConversationTurnMeta } from "./conversation-turn";
import { conversationPartPageSize, fullyRenderedRecentTurnCount, fullConversationPartBudget, idsOutsideRecentTurns, selectRecentConversationTurns } from "./conversation-window";
import { shouldExpandComposer } from "./composer-layout";
import { assistantSpeechText as extractAssistantSpeechText } from "./speech-text";
import { estimateTokenBreakdown } from "./token-breakdown";
import { cloneComposerDraft, hasComposerDraft, mergeRejectedComposerDraft, type ComposerDraftSnapshot } from "./composer-draft";
import { notifyPermissionChange } from "./permission-changes";
import type { PendingSecretRequest, SecretApprovalStatus } from "./secret-approval";
import { parseTurnPlanResult, turnPlanToolName } from "../../shared/turn-plan";
import { redactMcpValue } from "../../core/mcp-security";
import { estimateBase64DecodedBytes, mediaInputDefaultMaxDecodeBytes } from "../../shared/media-policy";
import type { ClientTurnIds } from "./message-flow";
import type { AgentHealth, AgentState, AppDefinition, Attachment, BootstrapData, CapabilityItem, ChatMessage, ChatMessageBlock, ChatMessageContent, ChatMessageUsage, ConfigSummary, DialogKey, SettingsPageKey, ForkMessage, GitReviewSummary, McpServerConfig, MessagePage, Model, PreparedCapability, Project, ProjectFile, PromptFile, ResourceImportKind, ResourceImportPreview, ResourceImportScope, ResourceItem, Session, SessionStats, SessionTreeNode, SkillItem, ThinkingLevelId, ThinkingLevelMap, ToolEntry, TopPanelKey } from "./types";
import { observable, observableRef, computed, configure, runInAction } from 'mobx';
import { WorkspaceLifecycle } from './workspace-lifecycle';
import { AppWorkspaceController } from './app-workspace-controller';
import { SecurityApprovalsController } from './security-approvals-controller';
import { createConversationScroll } from './conversation-scroll';
import { type VoiceControlsHandle, type ProjectDeleteMode, type SendThinkingLevelId, type ExecutableCapabilityKind, type ImageViewerState, type PluginTransactionSummary, type SendThinkingLevelOption, type TurnPlanView, type RuntimeEventPayload, type StreamingState, type StreamAction, type PreparedPromptImage, type PreparedPromptMessage, type RecentMediaReference, type PromptImageReferenceMatch, type PreparedPromptImageReference, type ImageMessageBlock, type ToolCallMessageBlock } from './workspace-types';
import { downloadBlob, readDownloadFileName } from './workspace-downloads';
import { buildActivePath, flattenBranchRows } from './workspace-session-tree';
import { capabilityDisplayPrefix, normalizeEventMessage, isAssistantAbortMessage, messageDisplayBlocks, contentToMessageBlocks, normalizeLiveAssistantBlocks, blocksToMessageText, createDisplayBlocks, clampImageViewerZoom, messageImageMimeType, messageImageSrc, messageVideoSrc, mediaReferencePathForBlock, stripMediaUrlSuffix, codeBlockId, codeBlockLanguage, formatEventTime, isThinkingLevelId, normalizeToolEntries, isTextMessageBlock, isRecord, displayPromptFileBlocks, extractRecentMediaReferencesFromText, basenameForDisplay, unescapeXmlAttribute, normalizeModelInput, formatAttachmentForPrompt, readInlineAttachmentTextSnippet, escapeXmlAttribute } from './workspace-message-format';
import { pluginSchemaFields, pluginConfigGroups, pluginFieldRoot, createModelPatternOptions, createCapabilityModelPatternOptions, pluginModelOptionsForField, setNestedConfigValue, cloneConfig, sameJsonObject } from './workspace-extension-fields';
import { readFileAsBase64, readAttachmentUploadError, hasDraggedFiles, prepareAttachmentFileForUpload } from './workspace-attachments';
import { activeProjectStorageKey, formatBytes, readStoredNumber, storeActiveProjectId, clampNumber } from './workspace-preferences';

configure({ enforceActions: 'never' });

const maxComposerCapabilities = 8;

const preparedPromptImageMaxBytes = 10 * 1024 * 1024;





const desktopMessagePageSize = 120;

const mobileMessagePageSize = 60;

const maxToolPanelTextLength = 64 * 1024;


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

function eventStreamUrl(sessionId: string, projectId?: string, afterSeq = 0, streamId?: string, agentId?: string): string {
  const params = (afterSeq > 0 ? `?after=${encodeURIComponent(String(afterSeq))}` : "?replay=active") +
    (streamId ? `&stream=${encodeURIComponent(streamId)}` : "");
  return apiUrl(`/api/agent/${encodeURIComponent(sessionId)}/events${params}${agentId ? `&agentId=${encodeURIComponent(agentId)}` : ""}`, projectId);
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

export function createWorkspaceController(props: {initialAuthStatus:AuthStatus}) {
const lifecycle = new WorkspaceLifecycle();
const sessionViewKey = (sessionId: string, projectId = workspace.activeProjectId, agentId = agentWorkspace.activeId) => `${projectId}:${agentId}:${sessionId}`;
const fetch: typeof globalThis.fetch = (input, init) => {
  if (typeof input === "string" && /^\/api\/(?:sessions(?:[/?]|$)|agent\/)/.test(input)) {
    const url = new URL(input, location.origin), projectId = url.searchParams.get("projectId") ?? workspace.activeProjectId;
    url.searchParams.set("projectId", projectId);
    const agentId = projectId === workspace.activeProjectId ? agentWorkspace.activeId : "";
    if (agentId && !url.searchParams.has("agentId")) url.searchParams.set("agentId", agentId);
    input = url.pathname + url.search;
  }
  return lifecycle.fetch(input, init);
};
async function postAgentCommand<T = unknown>(sessionId: string, command: Record<string, unknown>, projectId?: string, agentId = agentWorkspace.activeId): Promise<T> {
  const response = await fetch(apiUrl(`/api/agent/${encodeURIComponent(sessionId)}?agentId=${encodeURIComponent(agentId)}`, projectId), {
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


const launchOptions = readAppLaunchOptions(new URL(location.href));
const mobileLayoutMediaQuery = typeof window.matchMedia==='function'?window.matchMedia('(max-width: 980px)'):null;
const standaloneMediaQuery = typeof window.matchMedia==='function'?window.matchMedia('(display-mode: standalone)'):null;
const promptSettings = new PromptSettingsController(fetch);
const workspace = observable({
activeProjectId: ("") as string,
projects: ([]) as Project[],
sessions: ([]) as Session[],
isChatDrawerOpen: (false) as boolean,
intendedAppLaunch: (undefined) as AppLaunch | undefined,
appLaunchLoading: (Boolean(currentLaunchId())),
appLaunchError: ("") as string,
clearAppSessionConfirm: (false) as boolean,
clearingAppSession: (false) as boolean,
workspaceWidth: (window.innerWidth),
isMobilePlatform: ((() => {
      const navigatorWithHints = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
      if (typeof navigatorWithHints.userAgentData?.mobile === "boolean") return navigatorWithHints.userAgentData.mobile;
      return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
        || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    })()),
appShareRequests: ([]) as AppSharePrompt[],
fileAssociations: ({}) as Record<string, string>,
savedFileAssociations: ({}) as Record<string, string>,
fileAssociationsLoaded: (false) as boolean,
fileAssociationCandidates: ({}) as Record<string, string[]>,
fileAssociationsError: ("") as string,
fileOpenError: ("") as string,
failedDocument: (undefined) as import("../../shared/apps").AppDocumentOpen | undefined,
isImmersiveAppMenuOpen: (false) as boolean,
projectFiles: ([]) as ProjectFile[],
gitReviewSummary: (null) as GitReviewSummary | null,
isGitReviewLoading: (false) as boolean,
gitReviewError: ("") as string,
forkMessages: ([]) as ForkMessage[],
secretApprovalRequest: (null) as PendingSecretRequest | null,
secretApprovalStatus: ({ requiresUnlock: false }) as SecretApprovalStatus,
secretApprovalBusy: (false) as boolean,
secretApprovalError: ("") as string,
secretApprovalNotice: ("") as string,
promptFiles: ([]) as PromptFile[],
configSummary: (null) as ConfigSummary | null,
tools: ([]) as ToolEntry[],
activeModelId: ("") as string,
sendModelId: ("") as string,
activeThinkingLevel: ("off") as ThinkingLevelId,
sendThinkingLevel: ("auto") as SendThinkingLevelId,
executionMode: ("project-isolated") as ExecutionMode,
approvalMode: ("smart") as ConfigSummary["approvalMode"],
approvalTimeoutMs: (60_000) as ConfigSummary["approvalTimeoutMs"],
compressOldToolResults: (false) as boolean,
contextPruningStats: (null) as ContextPruningStats | null,
isSavingExecutionPolicy: (false) as boolean,
executionPolicyDirty: (false) as boolean,
activeDialog: (null) as DialogKey,
activeSettingsPage: (null) as SettingsPageKey | null,
pendingSettingsLeave: (null) as ((discard: boolean) => void) | null,
promptSettingsState: (promptSettings.state),
settingsNav: (null) as HTMLDetailsElement | null,
isProjectMenuOpen: (false) as boolean,
isCustomProjectOpen: (false) as boolean,
editingProjectId: (null) as string | null,
deletingProjectId: (null) as string | null,
projectNameDraft: ("") as string,
renamingSessionId: (null) as string | null,
deletingSessionId: (null) as string | null,
sessionNameDraft: ("") as string,
expandedProjectFilePaths: ({}) as Record<string, boolean>,
selectedFetchedModelIds: ({}) as Record<string, boolean>,
fileTreeRefreshKey: (0),
isRefreshingAll: (false) as boolean,
isRefreshingFiles: (false) as boolean,
refreshAllDone: (false) as boolean,
refreshFilesDone: (false) as boolean,
isMobileLayout: (mobileLayoutMediaQuery?.matches ?? window.innerWidth <= 980),
isStandaloneMode: (readStandaloneMode()),
isSidebarVisible: (true) as boolean,
isSidebarDrawerOpen: (false) as boolean,
isRightPanelVisible: (false) as boolean,
rightPanelTab: ("review") as RightPanelTab,
sidebarWidth: (readStoredNumber("pinory.sidebarWidth", 260)),
rightPanelWidth: (readStoredNumber("pinory.rightPanelWidth", 320)),
activeColumnResize: (null) as "sidebar" | "right" | null,
isDarkMode: (readThemePreference() === "dark"),
uiTheme: (defaultUiTheme as ThemeDefinition),
uiThemeGlobalId: ("default") as string,
uiThemeProjectId: (null) as string | null,
uiThemeGlobalCatalog: ([]) as Array<ThemeDefinition & { source: UiThemeSource }>,
uiThemeProjectCatalog: ([]) as Array<ThemeDefinition & { source: UiThemeSource }>,
uiThemeLoading: (false) as boolean,
uiThemeSaving: (false) as boolean,
uiThemeError: ("") as string,
uiThemeRevision: (0),
settingsSaveError: ("") as string,
activeTopPanel: (null) as TopPanelKey | null,
isModelDropdownOpen: (false) as boolean,
isThinkingDropdownOpen: (false) as boolean,
isCapabilityQuickOpen: (false) as boolean,
isCapabilityPickerOpen: (false) as boolean,
isCapabilitiesLoading: (false) as boolean,
capabilities: ([]) as CapabilityItem[],
composerPopoverAnchor: (null) as HTMLElement | null,
imageViewer: (null) as ImageViewerState | null,
imageViewerViewport: (null) as HTMLElement | null,
imageViewerImage: (null) as HTMLImageElement | null,
refreshFeedbackTimer: (null) as number | null,
refreshTimer: (null) as number | null,
draftInput: (null) as HTMLTextAreaElement | null,
voiceController: (null) as VoiceControlsHandle | null,
composerForm: (null) as HTMLFormElement | null,
composerStatusStack: (null) as HTMLElement | null,
composerStatusHeight: (0),
isComposerExpanded: (false) as boolean,
apiKeyInput: (null) as HTMLInputElement | null,
fileInput: (null) as HTMLInputElement | null,
isAttachmentDragActive: (false) as boolean,
pendingAttachmentUploadCount: (0),
customProjectInput: (null) as HTMLInputElement | null,
projectPicker: (null) as HTMLElement | null,
topPanelTriggerGroup: (null) as HTMLElement | null,
topPanelPopover: (null) as HTMLElement | null,
tokenDetails: (null) as HTMLDetailsElement | null,
newProjectName: ("") as string,
customProjectPath: ("") as string,
customProjectError: ("") as string,
customProjectMode: (null) as "default" | "custom" | null,
isCreatingDefaultProject: (false) as boolean,
notice: ("正在连接 PiAgent...") as string
}, {appShareRequests: observableRef,failedDocument: observableRef,pendingSettingsLeave: observableRef,promptSettingsState: observableRef,settingsNav: observableRef,composerPopoverAnchor: observableRef,imageViewerViewport: observableRef,imageViewerImage: observableRef,draftInput: observableRef,voiceController: observableRef,composerForm: observableRef,composerStatusStack: observableRef,apiKeyInput: observableRef,fileInput: observableRef,customProjectInput: observableRef,projectPicker: observableRef,topPanelTriggerGroup: observableRef,topPanelPopover: observableRef,tokenDetails: observableRef});
const agentViewState = new Map<string, { sessionId: string; draft: ComposerDraftSnapshot; modelId: string; thinking: SendThinkingLevelId; scroll: { top: number; following: boolean } }>();
const agentWorkspace = new AgentWorkspaceController(fetch, selectProjectAgent);
const extensionSettings = observable({
extensionTab: ("apps") as "apps" | "plugins" | "skills",
selectedAppKey: ("") as string,
extensionDetailTab: ("settings") as "settings" | "permissions",
appAvailabilityBusy: (false) as boolean,
appDrafts: ({}) as Record<string, ExtensionDraft>,
appAdvancedOpen: (false) as boolean,
appPanelNeedsReload: (false) as boolean,
appSaveStatus: ("") as string,
resources: ([]) as ResourceItem[],
uninstallRequest: (null) as ExtensionUninstallRequest | null,
skills: ([]) as SkillItem[],
selectedSkillPath: ("") as string,
isLoadingSkills: (false) as boolean,
skillTogglePath: ("") as string,
skillError: ("") as string,
skillAddMode: (false) as boolean,
skillAddSource: ("search") as "search" | "local",
skillPluginMode: (false) as boolean,
skillInstallScope: ("global") as "global" | "project",
skillSearchQuery: ("") as string,
skillSearchResults: ([]) as Array<{ package: string; installs: string; url: string }>,
isSearchingSkills: (false) as boolean,
skillSearchError: ("") as string,
installingSkillPackage: ("") as string,
resourceImportKind: ("skill") as ResourceImportKind,
resourceImportScope: ("project") as ResourceImportScope,
resourceImportPath: ("") as string,
resourceImportPreview: (null) as ResourceImportPreview | null,
resourceImportOverwrite: (false) as boolean,
resourceImportError: ("") as string,
isPreviewingResourceImport: (false) as boolean,
isApplyingResourceImport: (false) as boolean,
extensionTogglePath: ("") as string,
extensionError: ("") as string,
extensionDrafts: ({}) as Record<string, ExtensionDraft>,
isSavingExtensions: (false) as boolean,
extensionSaveStatus: ("") as string,
extensionPanelNeedsReload: (false) as boolean,
selectedExtensionPath: ("") as string,
extensionConfigGroupId: ("") as string,
extensionAdvancedOpen: (false) as boolean
}, {});
const conversation = observable({
messages: ([]) as ChatMessage[],
pendingMessages: ([]) as ChatMessage[],
attachments: ([]) as Attachment[],
agentState: (null) as AgentState | null,
sessionStats: (null) as SessionStats | null,
sessionTree: ([]) as SessionTreeNode[],
carryBranchSummary: (false) as boolean,
navigatingBranch: (false) as boolean,
activeLeafId: (null) as string | null,
pendingEditTargetId: (null) as string | null,
systemPrompt: (null) as string | null,
activeSessionId: ("") as string,
isBlankSession: (false) as boolean,
blankSessionId: ("") as string,
collapsedSessionIds: ({}) as Record<string, boolean>,
selectedCapabilities: ([]) as CapabilityItem[],
isStreaming: (false) as boolean,
isSubmittingPrompt: (false) as boolean,
isStoppingGeneration: (false) as boolean,
expandedCompletedProcessTurns: ({}) as Record<string, boolean>,
completedTurnDurations: ({}) as Record<string, number>,
streamState: ({ isStreaming: false, streamingMessage: null }) as StreamingState,
streamStartedAt: (null) as number | null,
streamStatsUpdatedAt: (Date.now()),
streamStatsTimer: (null) as number | null,
streamCurrentChars: (0),
streamLastSampleAt: (Date.now()),
streamLastSampleChars: (0),
streamSpeedTps: (null) as number | null,
agentPhase: (null) as AgentPhase,
turnPlan: (null) as TurnPlanView | null,
isTurnPlanExpanded: (false) as boolean,
isCompacting: (false) as boolean,
compactError: ("") as string,
compactErrorTimer: (null) as number | null,
compactStatus: ("") as string,
compactStatusKind: ("working") as "working" | "success" | "error",
compactStatusTimer: (null) as number | null,
messageWindowTotal: (0),
messageWindowCursor: (null) as string | null,
messageWindowHasMoreBefore: (false) as boolean,
isLoadingMessages: (false) as boolean,
isLoadingEarlierMessages: (false) as boolean,
expandedToolMessageId: (null) as string | null,
expandedUserMessageId: (null) as string | null,
copiedMessageId: ("") as string,
copiedCodeBlockId: ("") as string,
copyFeedbackTimer: (null) as number | null,
codeCopyFeedbackTimer: (null) as number | null,
eventSource: (null) as EventSource | null,
messageList: (null) as HTMLElement | null,
messageContent: (null) as HTMLElement | null,
initialMessageScrollDone: (false) as boolean,
isPreservingMessageScroll: (false) as boolean,
conversationPartBudget: (fullConversationPartBudget),
draft: ("") as string,
collaborationView: (null) as "tasks"|null,
collaborationRecords: (0),
collaborationTrigger: (null) as HTMLButtonElement | null,
isDraftComposing: (false) as boolean,
lastDraftCompositionEndAt: (0),
agentHealth: (null) as AgentHealth | null
}, {streamState: observableRef,eventSource: observableRef,messageList: observableRef,messageContent: observableRef,collaborationTrigger: observableRef});
const modelController = createModelSettingsController({lifecycle,workspace,canEditGlobalModels:()=>canEditGlobalModels.get(),canLeaveSettingsPage,loadModels,loadRuntimeState,loadConfigSummary,wait});
const {modelSettings, isChatModelConfigDirty, isCapabilityModelConfigDirty, cancelModelProviderNavigation, isThinkingLevelAvailable, loadModelsConfig, resetModelSettingsDrafts, openCapabilityModelManager, activeCapabilityKind, isExecutableCapabilityKind, setCapabilityToolEnabled, saveCapabilityModels, setCapabilityDefaultModel, visibleProviderTreeItems, modelConfigReadOnly, selectedModelProviderSource, standaloneCapabilityNodes, defaultChatModelOptions, filteredFetchedProviderModels, selectedModelConnection, selectedModelCapabilityState, selectedModelAvailability, activeChatProviderKey, activeCapabilityGroup, activeCapabilityLabel, activeCapabilityDescription, selectedCapabilityModel, providerSupportsChat, capabilityProviderOptions, capabilityQuickItems, modelSaveFeedback, selectedProviderAuth, modelAuthProviderId, modelAuthEvents, selectedModelDraft, selectedModelInputCounting, selectedModelUsesOpenAICompat, selectedModelUsesOpenAICompletions, selectedModelThinkingSummary, selectedFetchedModelCount, selectedProviderDisplayName, addManualModel, changeModelConfigScope, providerCapabilityNodes, matchesModelFilter, selectProviderCapability, handleAddProviderCapability, openModelDefaults, selectFilteredFetchedModels, applyFetchedModelSelection, catalogStatusLabel, capabilityConnection, capabilityStateLabel, resetChatConnection, resetCapabilityConnection, capabilityTimeoutSeconds, isCapabilityToolEnabled, handleCapabilityToolEnabledChange, applyProviderProfile, capabilityProtocolRecommendation, capabilityProtocolTitle, changeCapabilityProtocol, capabilityProvider, capabilityVisibleProtocolOptions, capabilityFetchedModels, showCapabilityModelPicker, hideCapabilityModelPickerSoon, openChatModelManager, selectChatProviderTreeItem, startNewProviderDraft, selectCapabilityModel, confirmModelProviderNavigation, startModelOAuthLogin, submitModelAuthPrompt, logoutModelOAuth, fetchProviderModels, saveModelProvider, deleteModelProvider, setFetchedModelSelected, handleThinkingLevelModeChange, handleThinkingLevelValueInput, selectModelDraft, removeManualModel, testSelectedModel, addCapabilityModel, removeCapabilityModel, handleCapabilityProviderChange, resetCapabilityModelDetails, fetchCapabilityModels, capabilityFetchKey, capabilityModelKey, capabilityModelTitle, thinkingLevelMode, thinkingLevelValue}=modelController;
const identity = observable({
authStatus: (props.initialAuthStatus) as AuthStatus | null,
isAuthChecking: (!props.initialAuthStatus),
isLoggingIn: (false) as boolean,
authSetupCode: ("") as string,
authUsername: ("") as string,
authPassword: ("") as string,
authError: ("") as string
}, {});
const projectRequests = new ProjectRequests(workspace.activeProjectId);
lifecycle.react(()=>workspace.activeProjectId, projectRequests.setProject, false);
lifecycle.cleanup(projectRequests.dispose);
const isExclusiveApp = launchOptions.exclusive;
const exclusiveAgentPanel = launchOptions.agentPanel;
const appWorkspace = new AppWorkspaceController({
      projectId: workspace.activeProjectId,
      onCatalogLoaded: previous => {
        extensionSettings.appDrafts = refreshExtensionDrafts(
          Object.fromEntries(previous.map(app => [app.packageId, initialAppDraft(app)])),
          Object.fromEntries(appWorkspaceState.snapshot.apps.map(app => [app.packageId, initialAppDraft(app)])),
          extensionSettings.appDrafts
        );
      },
      onOpenStarted: () => {
        if (workspace.isMobileLayout) cancelBackgroundMessageLoad();
      },
      onOpenFailed: () => {
        if (workspace.isMobileLayout && !appWorkspaceState.snapshot.activeAppTab && !conversation.messages.length && conversation.activeSessionId && !conversation.isBlankSession) {
          loadMessagesInBackground(workspace.sessions.find(session => session.id === conversation.activeSessionId));
        }
      },
      onActivate: () => {
        // An open App owns the main workspace. Keep its chat companion in the
        // right column on desktop, while mobile continues to use the App's
        // own immersive navigation.
        workspace.isChatDrawerOpen = !workspace.isMobileLayout && (!isExclusiveApp || exclusiveAgentPanel);
        workspace.rightPanelTab = "chat";
        workspace.isRightPanelVisible = false;
        if (workspace.isMobileLayout) closeSidebarDrawer();
        else {
          workspace.isSidebarVisible = false;
          appWorkspace.setAllAppsOpen(true);
          appWorkspace.setAppsExpanded(true);
        }
      },
      onEmpty: () => {
        workspace.isChatDrawerOpen = false;
        workspace.isRightPanelVisible = false;
        if (workspace.isMobileLayout) {
          workspace.isSidebarDrawerOpen = false;
          if (!conversation.messages.length && conversation.activeSessionId && !conversation.isBlankSession) {
            loadMessagesInBackground(workspace.sessions.find(session => session.id === conversation.activeSessionId));
          }
        } else workspace.isSidebarVisible = true;
      },
    }, fetch, (input, init) => globalThis.fetch(input, init));
const appWorkspaceState = observable({snapshot: appWorkspace.getSnapshot()}, {snapshot:observableRef});
lifecycle.cleanup(appWorkspace.subscribe(() => runInAction(() => { appWorkspaceState.snapshot = appWorkspace.getSnapshot(); })));
lifecycle.cleanup(appWorkspace.dispose);
const { loadApps, setMobileDisplayMode, openApp: openWorkspaceApp, navigateApp: navigateWorkspaceApp, deliverFile: deliverWorkspaceFile, changeAppView, showAppDetails, closeApp } = appWorkspace;
lifecycle.react(() => workspace.activeProjectId, appWorkspace.setProject, false);
const fileAssociationsDirty = computed(() => JSON.stringify(workspace.fileAssociations) !== JSON.stringify(workspace.savedFileAssociations));
async function loadFileAssociationSettings() {
      workspace.fileAssociationsLoaded = false;
      workspace.fileAssociationsError = "";
      try {
        const response = await fetch("/api/file-associations?" + new URLSearchParams({ projectId: workspace.activeProjectId }), { signal: AbortSignal.timeout(20_000) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "无法读取默认打开方式");
        workspace.fileAssociations = { ...data.associations }; workspace.savedFileAssociations = { ...data.associations }; workspace.fileAssociationCandidates = data.candidates ?? {}; workspace.fileAssociationsLoaded = true;
      } catch (error) { workspace.fileAssociationsError = String(error); }
    }
function removeFileAssociation(type: string) { delete workspace.fileAssociations[type]; }
function associationApps(type: string) {
      return appWorkspaceState.snapshot.apps.filter(app => workspace.fileAssociationCandidates[type]?.includes(app.key));
    }
const activeAppSharePrompt = computed(() => workspace.appShareRequests[0] ?? null);
lifecycle.react(()=>workspace.activeProjectId, () => {
      for (const request of workspace.appShareRequests) request.resolve(null);
      workspace.appShareRequests = [];
    }, false);
function settleAppShareRequest(requestId: string, targetKey: string | null) {
      const index = workspace.appShareRequests.findIndex(request => request.requestId === requestId);
      if (index < 0) return;
      const request = workspace.appShareRequests[index]!;
      workspace.appShareRequests = workspace.appShareRequests.filter((_, itemIndex) => itemIndex !== index);
      request.resolve(targetKey);
    }
function enqueueAppShare(prompt: AppSharePrompt) {
      if (workspace.appShareRequests.some(request => request.requestId === prompt.requestId)) {
        prompt.resolve(null);
        return;
      }
      workspace.appShareRequests = [...workspace.appShareRequests, prompt];
    }
function selectAppShareTarget(targetKey: string, remember = false) {
      const prompt = activeAppSharePrompt.get();
      if (prompt?.targets.some(target => target.key === targetKey)) { if (remember) prompt.onRemember?.(targetKey); settleAppShareRequest(prompt.requestId, targetKey); }
    }
function closeAppShare() {
      const prompt = activeAppSharePrompt.get();
      if (prompt) settleAppShareRequest(prompt.requestId, null);
    }
function cancelAppShareRequest(requestId: string) { settleAppShareRequest(requestId, null); }
async function openChatFile(href: string) {
      const project = activeProject.get();
      if (!project) return;
      workspace.fileOpenError = ""; workspace.failedDocument = undefined;
      const link = resolveFileLink(href, project.path);
      if (link.kind !== "file") { if (link.kind === "invalid") workspace.fileOpenError = link.message; return; }
      const projectId = project.id;
      try {
        const response = await fetch("/api/attachments?" + new URLSearchParams({ operation: "inspect", projectId, path: link.path }), { signal: AbortSignal.timeout(20_000) });
        const file = await response.json();
        if (!response.ok) throw new Error(file.error ?? "无法打开文件");
        if (projectId === workspace.activeProjectId) await openDocument({ ...file, fragment: link.fragment, line: link.line });
      } catch (error) { if (projectId === workspace.activeProjectId) workspace.fileOpenError = error instanceof Error ? error.message : String(error); }
    }
async function openDocument(file: import("../../shared/apps").AppDocumentOpen, signal = AbortSignal.timeout(120_000)) {
      const projectId = workspace.activeProjectId;
      if (!projectId) throw new Error("请先选择项目");
      if (!appWorkspaceState.snapshot.apps.length) await loadApps(projectId);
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
      if (projectId !== workspace.activeProjectId) throw new Error("项目已切换，打开已取消");
      const target = appWorkspaceState.snapshot.apps.find(app => app.key === key && app.enabled && app.available);
      if (!target) throw new Error("目标应用已不可用，请重新选择打开方式");
      if (isExclusiveApp && target.key !== appWorkspaceState.snapshot.activeAppTab?.definition.key) throw new Error("请在普通工作区中使用其它应用打开文件。");
      try { await deliverFile(target, "document:" + createClientId(), signal, { path: file.path, type: file.type, fragment: file.fragment, line: file.line }); }
      catch (error) { if (projectId === workspace.activeProjectId) { workspace.failedDocument = file; workspace.fileOpenError = error instanceof Error ? error.message : String(error); } throw error; }
      if (remember && projectId === workspace.activeProjectId) {
        try {
          const response = await fetch("/api/file-associations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ patch: { [file.associationType]: key } }) });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error ?? "保存失败");
        } catch (error) { workspace.fileOpenError = "文件已打开，但默认打开方式保存失败：" + String(error); }
      }
      return { cancelled: false, targetKey: key };
    }
async function chooseDocumentApp() {
      const file = workspace.failedDocument; workspace.fileOpenError = ""; workspace.failedDocument = undefined;
      if (file) try { await openDocument({ ...file, chooseApp: true }); } catch { /* Shown by openDocument. */ }
    }
const activeAppDisplayMode = computed(() => {
      const tab = appWorkspaceState.snapshot.activeAppTab;
      if (!workspace.isMobilePlatform || !tab) return "inline" as const;
      if (isExclusiveApp) return "fullscreen" as const;
      return tab.mobileDisplayMode ?? (tab.definition.presentation?.mobile === "mobile-immersive" ? "fullscreen" as const : "inline" as const);
    });
const isMobileAppImmersive = computed(() => workspace.isMobilePlatform && activeAppDisplayMode.get() === "fullscreen"
      && (isExclusiveApp || appWorkspaceState.snapshot.activeAppTab?.definition.presentation?.mobile === "mobile-immersive"));
async function openPlatformApp(target: AppOpenTarget) {
      const locked = workspace.intendedAppLaunch;
      if (isExclusiveApp && locked && (target.projectId && target.projectId !== locked.projectId || target.packageId !== locked.packageId || target.viewId !== locked.viewId)) throw new Error("请在普通工作区打开其它应用");
      if (!target || typeof target.packageId !== "string" || typeof target.viewId !== "string"
        || target.data !== undefined && (!target.data || typeof target.data !== "object" || Array.isArray(target.data)
        || new TextEncoder().encode(JSON.stringify(target.data)).length > 8192)) throw new Error("应用打开参数不正确");
      const projectId = target.projectId ?? workspace.activeProjectId;
      if (!workspace.projects.some(project => project.id === projectId)) throw new Error("目标项目已不存在");
      if (projectId !== workspace.activeProjectId) {
        if (Object.values(appWorkspaceState.snapshot.appDirty).some(Boolean) && !window.confirm("切换项目会关闭当前应用，确定继续吗？")) throw new Error("已取消切换项目");
        await selectProject(projectId);
        await loadApps(projectId);
      }
      const app = appWorkspaceState.snapshot.apps.find(item => item.packageId === target.packageId && item.id === target.viewId);
      if (!app || app.available === false) throw new Error("此应用已移除、停用或不可用");
      if (!await navigateApp(app, target.data ?? {})) throw new Error("未能打开目标应用");
    }
async function openPlatformAgent(sessionId?: string, agentId?: string) {
      if (isExclusiveApp && !exclusiveAgentPanel) throw new Error("此入口未开启右栏会话，请使用应用内的 Agent 功能");
      if (isExclusiveApp && sessionId && sessionId !== conversation.activeSessionId) throw new Error("独占模式使用此入口绑定的会话");
      if (agentId && agentWorkspace.activeId !== agentId) await selectProjectAgent(agentId);
      if (agentId && agentWorkspace.activeId !== agentId) return;
      if (sessionId) {
        await loadProjectSessions(workspace.activeProjectId, false);
        if (!workspace.sessions.some(session => session.id === sessionId)) throw new Error("目标会话不存在或不属于此项目");
        await selectSession(sessionId);
      }
      openImmersiveAppChat();
    }
async function openPlatformActivity(item: ActivityItem) {
      try {
        if (item.projectId !== workspace.activeProjectId) await selectProject(item.projectId);
        if (item.kind === "app") {
          await loadApps(item.projectId);
          const app = appWorkspaceState.snapshot.apps.find(app => app.packageId === item.packageId && (!item.target?.viewId || app.id === item.target.viewId));
          if (!app) throw new Error("来源应用已不可用");
          await openPlatformApp({projectId:item.projectId, packageId:item.packageId, viewId:app.id, data:item.target?.data});
        }
        if (item.target?.sessionId) await openPlatformAgent(item.target.sessionId, item.target.agentId);
      } catch (error) { workspace.notice = error instanceof Error ? error.message : String(error); }
    }
async function platformMenuAction(action: "refresh"|"reload"|"details"|"install") {
      try {
        if (action === "details") { await showAppDetails(); return; }
        if (action === "refresh" || action === "reload") { await changeAppView(action); return; }
        const token = appWorkspaceState.snapshot.activeAppTab?.connection?.token;
        if (!token) throw new Error("请先打开应用");
        const response = await fetch("/api/apps/platform", {method:"POST", headers:{"Content-Type":"application/json", "x-pinory-app-connection":token}, body:JSON.stringify({action:"launch", agentId:agentWorkspace.activeId, sessionId:conversation.activeSessionId || undefined, sessionPending:conversation.isBlankSession})});
        const launch = await response.json();
        if (!response.ok) throw new Error(launch.error);
        setLaunchDialog({launch, action});
      } catch (error) { workspace.notice = error instanceof Error ? error.message : String(error); }
    }
async function handleAppDisplayModeRequest(key: string, mode: "inline" | "fullscreen") {
      if (appWorkspaceState.snapshot.activeAppTab?.definition.key !== key) return "inline" as const;
      if (isExclusiveApp && workspace.isMobilePlatform) return "fullscreen" as const;
      if (mode === "fullscreen" && (!workspace.isMobilePlatform || appWorkspaceState.snapshot.activeAppTab.definition.presentation?.mobile !== "mobile-immersive")) return "inline" as const;
      if (mode === "inline" && document.fullscreenElement instanceof HTMLElement
        && document.fullscreenElement.classList.contains("mobile-app-immersive")) {
        try { await document.exitFullscreen(); } catch { /* Keep the current presentation if the browser refuses to exit. */ return "fullscreen" as const; }
      }
      if (mode === "inline") mobileAppNavigation.leaveToWorkspace();
      return setMobileDisplayMode(key, mode);
    }
function openImmersiveAppChat() { if (!isExclusiveApp || exclusiveAgentPanel) selectRightPanelTab("chat"); }
async function clearAppSession() {
      if (workspace.clearingAppSession || conversation.isStreaming || conversation.isSubmittingPrompt) return;
      workspace.clearingAppSession = true;
      try {
        if (!conversation.isBlankSession && conversation.activeSessionId) {
          await sendAgentCommand(conversation.activeSessionId, { type: "clear_session_context" });
          resetRuntimeView();
          conversation.messages = []; resetMessageWindow(); conversation.pendingMessages = [];
          conversation.sessionTree = []; conversation.activeLeafId = null;
          connectEvents(conversation.activeSessionId);
        }
        workspace.clearAppSessionConfirm = false;
        workspace.notice = "已清空当前会话。";
      } catch (error) { workspace.notice = error instanceof Error ? error.message : String(error); }
      finally { workspace.clearingAppSession = false; }
    }
function setImmersiveAppMenuOpen(open: boolean) { workspace.isImmersiveAppMenuOpen = open; }
const isImmersiveAppOverlayOpen = computed(() => Boolean(appWorkspaceState.snapshot.activeAppTab)
      && (workspace.isChatDrawerOpen || workspace.isRightPanelVisible || Boolean(appWorkspaceState.snapshot.appDetails) || Boolean(appWorkspaceState.snapshot.closeConfirmAppKey)));
function handleImmersiveAppBack(): boolean {
      if (!isImmersiveAppOverlayOpen.get()) return false;
      if (appWorkspaceState.snapshot.appDetails) { appWorkspace.dismissDetails(); return true; }
      if (appWorkspaceState.snapshot.closeConfirmAppKey) { appWorkspace.dismissCloseConfirmation(); return true; }
      closeRightPanel();
      return true;
    }
const mobileAppNavigation = createMobileAppNavigation({
      history: window.history,
      current: () => ({
        immersive: !isExclusiveApp && isMobileAppImmersive.get(),
        appKey: appWorkspaceState.snapshot.activeAppTab?.id,
        menuOpen: workspace.isImmersiveAppMenuOpen,
        overlayOpen: isImmersiveAppOverlayOpen.get(),
        browserFullscreen: document.fullscreenElement instanceof HTMLElement && document.fullscreenElement.classList.contains("mobile-app-immersive"),
      }),
      closeMenu: () => { workspace.isImmersiveAppMenuOpen = false; },
      closeOverlay: handleImmersiveAppBack,
      appBack: () => requestAppBack(appWorkspaceState.snapshot.activeAppTab?.connection?.token),
      exitBrowserFullscreen: async () => { try { await document.exitFullscreen(); } catch { /* Continue Pinory back navigation if the browser refuses to exit. */ } },
      returnToWorkspace: () => { const key = appWorkspaceState.snapshot.activeAppTab?.definition.key; if (key) void handleAppDisplayModeRequest(key, "inline"); },
    });
lifecycle.react(()=>[isMobileAppImmersive.get(),appWorkspaceState.snapshot.activeAppKey] as const, () => mobileAppNavigation.sync(), false);
function handleWorkspacePopState() {
      if (!settingsNavigation.handlePopState()) mobileAppNavigation.handlePopState();
    }
lifecycle.start(() => window.addEventListener("popstate", handleWorkspacePopState));
lifecycle.cleanup(() => {
      window.removeEventListener("popstate", handleWorkspacePopState);
      mobileAppNavigation.dispose();
    });
const extensionPanelReloadPaths = new Set<string>();
lifecycle.react(()=>workspace.activeProjectId, () => {
      extensionSettings.appDrafts = {};
      extensionSettings.extensionDrafts = {};
      extensionSettings.resources = [];
      extensionSettings.appPanelNeedsReload = false;
      extensionSettings.extensionPanelNeedsReload = false;
      extensionPanelReloadPaths.clear();
      extensionSettings.appSaveStatus = "";
      extensionSettings.extensionSaveStatus = "";
    }, false);
let secretConfirmationTimer: number | null = null;
let secretConfirmationPollBusy = false;
let secretApprovalRevision = 0;
let secretApprovalNoticeTimer: number | null = null;
const secretApprovalPluginLabel = computed(() => extensionSettings.resources.find((resource) => resource.pluginId === workspace.secretApprovalRequest?.pluginId)?.manifest?.name ?? workspace.secretApprovalRequest?.pluginId ?? "插件");
const canEditGlobalSettings = computed(() => workspace.configSummary?.executionMode === "host-unrestricted");
const canEditGlobalModels = computed(() => canEditGlobalSettings.get());
const canManageProjects = computed(() => agentWorkspace.shellPolicy.projectNavigation === "local-picker" && workspace.configSummary?.executionMode === "host-unrestricted");

const projectIdForSession = (sessionId: string): string | undefined =>
      workspace.sessions.find((session) => session.id === sessionId)?.projectId
      ?? (sessionId === conversation.activeSessionId ? workspace.activeProjectId || undefined : undefined);
const sendAgentCommand = <T = unknown>(sessionId: string, command: Record<string, unknown>, projectId?: string, agentId?: string): Promise<T> =>
      postAgentCommand<T>(sessionId, command, projectId ?? projectIdForSession(sessionId), agentId);
let pendingSessionComposerContext: { sessionId: string; context: SessionComposerContext; selectionRevision: number } | null = null;
const contextPruningTooltip = computed(() => contextPruningTitle(workspace.compressOldToolResults, workspace.contextPruningStats));
let executionPolicyRevision = 0;
lifecycle.react(()=>workspace.activeProjectId, () => {
      workspace.executionPolicyDirty = false;
      executionPolicyRevision++;
    }, false);
const hasWorkspacePage = computed(() => Boolean(appWorkspaceState.snapshot.activeAppTab || workspace.activeSettingsPage));
const settingsReturnLabel = computed(() => appWorkspaceState.snapshot.activeAppTab ? `返回${appWorkspaceState.snapshot.activeAppTab.definition.label}` : "返回聊天");
const settingsPageBusy = computed(() => isPreferencesPage(workspace.activeSettingsPage) ? workspace.isSavingExecutionPolicy || agentWorkspace.saving || agentWorkspace.loading
      : workspace.activeSettingsPage === "appearance" ? workspace.uiThemeLoading || workspace.uiThemeSaving
      : workspace.activeSettingsPage === "modelManager" ? modelSettings.isSavingModelProvider || modelSettings.isSavingCapabilityModels || modelSettings.isDeletingModelProvider
      : workspace.activeSettingsPage === "skillManager" && (extensionSettings.isSavingExtensions || extensionSettings.appAvailabilityBusy || extensionSettings.isApplyingResourceImport));
const settingsPageDirty = computed(() => workspace.activeSettingsPage === "agent" ? promptSettingsDirty.get()
      : workspace.activeSettingsPage === "applications" ? fileAssociationsDirty.get()
      : workspace.activeSettingsPage === "permissions" ? workspace.executionPolicyDirty
      : workspace.activeSettingsPage === "modelManager" ? isChatModelConfigDirty.get() || isCapabilityModelConfigDirty.get()
      : workspace.activeSettingsPage === "skillManager" && (hasAppDraftChanges.get() || hasExtensionDraftChanges.get()));
const settingsNavigation = createSettingsPageNavigation({
      history: window.history,
      isOpen: () => Boolean(workspace.activeSettingsPage),
      requestClose: async () => {
        if (workspace.pendingSettingsLeave) { settleSettingsLeave(false); return; }
        if (modelSettings.pendingModelNavigation) { cancelModelProviderNavigation(); return; }
        if (extensionSettings.uninstallRequest) return;
        if (workspace.activeDialog) { closeDialog(); return; }
        if (workspace.isSidebarDrawerOpen) { closeSidebarDrawer(); return; }
        await closeSettingsPage();
      },
    });
lifecycle.cleanup(() => { settleSettingsLeave(false); settingsNavigation.close(); });
let agentSettingsInitialized = false;
let applicationSettingsInitialized = false;
let permissionSettingsInitialized = false;
const stopPromptSettings = promptSettings.subscribe(() => { workspace.promptSettingsState = promptSettings.state; });
const promptSettingsDirty = computed(() => agentWorkspace.dirty || workspace.promptSettingsState.files.some(promptDraftChanged));
function reloadPromptSettings() {
  promptSettings.setGlobalEditable(canEditGlobalSettings.get());
  return promptSettings.load(workspace.activeProjectId);
}
lifecycle.react(() => canEditGlobalSettings.get(), allowed => promptSettings.setGlobalEditable(allowed), false);
lifecycle.react(()=>workspace.activeProjectId, () => {
      promptSettings.reset();
      if (workspace.activeSettingsPage === "agent") void reloadPromptSettings();
    }, false);
lifecycle.cleanup(() => { stopPromptSettings(); promptSettings.reset(); });



const messagePageLimit = () => workspace.isMobileLayout ? mobileMessagePageSize : desktopMessagePageSize;
const isStandaloneNavigationVisible = computed(() => !isExclusiveApp && workspace.isStandaloneMode && Boolean(identity.authStatus)
      && !identity.isAuthChecking && (!authRequired.get() || authAuthenticated.get()));
function readStandaloneMode() {
      return (navigator as Navigator & { standalone?: boolean }).standalone === true || standaloneMediaQuery?.matches === true;
    }
function handleStandaloneModeChange() {
      workspace.isStandaloneMode = readStandaloneMode();
    }
let activeColumnResizePointerId: number | null = null;
let activeColumnResizeElement: HTMLElement | null = null;
let capabilityCatalogRevision = 0;
let liveAssistantMessage: ChatMessage | null = null;
const liveAssistantBlocks = new AssistantLiveBlocks();
const liveAssistantText = new StreamingTextProjection();
let turnPlanClearTimer: number | null = null;
let backgroundMessageLoadToken = 0;
let backgroundMessageLoadController: AbortController | null = null;
let composerModelSelectionRevision = 0;
let contextLoadRevision = 0;

let compactionOperation: { sessionId: string; viewRevision: number; cancelled: boolean } | null = null;
let gitReviewRequestSeq = 0;
let eventSourceSessionId: string | null = null;
let eventSourceViewRevision = -1;
const lastEventSeqBySession = new Map<string, number>();
const eventStreamIds = new Map<string, string>();
let lastEventReceivedAt = Date.now(), lastRuntimeProgressAt = Date.now();
let nextRuntimeReconcileAt = 0;
let reconcilingEvents: string | null = null;
const lifecycleKeyBySession = new Map<string, string>();
const finalizedLifecycleKeyBySession = new Map<string, string>();
let runtimeViewRevision = 0;
let stopGenerationTimer: number | null = null;
let stopGenerationRevision = 0;
let pendingPromptSubmission: { promise: Promise<boolean>; viewRevision: number } | null = null;
const conversationScroll = createConversationScroll();
const scrollState = observable({ following: conversationScroll.getSnapshot() });
lifecycle.cleanup(conversationScroll.subscribe(() => { scrollState.following = conversationScroll.getSnapshot(); }));
lifecycle.cleanup(conversationScroll.dispose);
const { pauseFollowing:pauseMessageFollowing, requestFollow:requestMessageFollow, settleToBottom:settleConversationToBottom, scrollToBottom:scrollConversationToBottom } = conversationScroll;
lifecycle.react(() => [conversation.messageList,conversation.messageContent] as const, ([viewport,content]) => conversationScroll.attach(viewport,content), true);
const composerStatusClearance = computed(() => `${workspace.composerStatusHeight}px`);
let stopComposerLayout: (() => void) | null = null;
let stopComposerStatusLayout: (() => void) | null = null;
const isUploadingAttachments = computed(() => workspace.pendingAttachmentUploadCount > 0);
let attachmentUploadQueue: Promise<void> = Promise.resolve();
const sessionComposerDrafts = new Map<string,ComposerDraftSnapshot>();
lifecycle.react(()=>sessionViewKey(conversation.activeSessionId||"draft"), (key,previous)=>{
      if(previous) {const snapshot=captureComposerDraft(false);if(hasComposerDraft(snapshot))sessionComposerDrafts.set(previous,snapshot);else sessionComposerDrafts.delete(previous);}
      let next=sessionComposerDrafts.get(key)??{text:"",attachments:[],editTargetId:null,capabilities:[]};
      const rejected=deferredComposerDrafts.get(key);if(rejected){next=mergeRejectedComposerDraft(rejected,next);deferredComposerDrafts.delete(key);}
      applyComposerDraft(next);
      while(sessionComposerDrafts.size>64)sessionComposerDrafts.delete(sessionComposerDrafts.keys().next().value!);
      conversation.collaborationView=null;
      void lifecycle.afterRender(resizeDraftInput);
    }, false);
async function openCollaborationOrigin(projectId:string,sessionId:string,agentId?:string){
      if(workspace.activeProjectId!==projectId)await selectProject(projectId);
      if(workspace.activeProjectId!==projectId)return;
      if (agentId && agentWorkspace.activeId !== agentId) await selectProjectAgent(agentId);
      if(!agentId || agentWorkspace.activeId===agentId)await selectSession(sessionId);
    }
async function continueCollaboration(projectId:string,sessionId:string,taskId:string,agentId?:string){await openCollaborationOrigin(projectId,sessionId,agentId);await lifecycle.afterRender();if(workspace.activeProjectId===projectId&&conversation.activeSessionId===sessionId)composeFromApp(`请检查协作 ${taskId} 的未完成项，核对已有操作后继续安排；不要重复已完成的步骤。`);}
function cooperationDeleted(sessionIds:string[]){const removed=new Set(sessionIds);workspace.sessions=workspace.sessions.filter(s=>!removed.has(s.id));}
async function openCollaborationApp(projectId:string,packageId:string){
      if(workspace.activeProjectId!==projectId)await selectProject(projectId);
      if(workspace.activeProjectId!==projectId)return;
      await loadApps(projectId);
      if(workspace.activeProjectId!==projectId)return;
      const key=appWorkspaceState.snapshot.appTabs.find(tab=>tab.definition.packageId===packageId)?.definition.key;
      const app=appWorkspaceState.snapshot.apps.find(app=>app.packageId===packageId&&(!key||app.key===key));
      if(app)await openApp(app);else workspace.notice='来源应用已不可用，请在扩展设置中查看。';
    }
const deferredComposerDrafts = new Map<string, ComposerDraftSnapshot>();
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
const activeProject = computed(() => workspace.projects.find((project) => project.id === workspace.activeProjectId) ?? workspace.projects[0] ?? fallbackProject);
const speechInputAvailable = computed(() => Boolean(modelSettings.modelsConfig?.capabilityModels.speechToText.models.some(model => model.id.trim())));
const speechOutputAvailable = computed(() => Boolean(modelSettings.modelsConfig?.capabilityModels.textToSpeech.models.some(model => model.id.trim())));
const canAutoVoiceSend = computed(() => Boolean(workspace.activeProjectId)
      && Boolean(sendModel.get().provider && sendModel.get().modelId)
      && !conversation.draft.trim()
      && conversation.attachments.length === 0
      && conversation.selectedCapabilities.length === 0
);
const latestAssistantSpeech = computed(() => {
      for (let index = visibleMessages.get().length - 1; index >= 0; index -= 1) {
        const message = visibleMessages.get()[index];
        if (!message || message.role !== "assistant" || !isAssistantTurnFinal(message)) continue;
        return { id: message.id, text: assistantSpeechText(message) };
      }
      return { id: "", text: "" };
    });
const activeSpeechKey = computed(() => workspace.voiceController?.activeSpeechKey ?? "");
const selectedSkill = computed(() => extensionSettings.skills.find((skill) => skill.filePath === extensionSettings.selectedSkillPath) ?? extensionSettings.skills[0] ?? null);
const extensionResources = computed(() => extensionSettings.resources.filter((resource) => resource.type === "extension"));
const hasExtensionDraftChanges = computed(() =>
      extensionSettings.extensionPanelNeedsReload || extensionResources.get().some((resource) => extensionDraftChanged(resource))
    );
const selectedExtension = computed(() => extensionResources.get().find((resource) => resource.path === extensionSettings.selectedExtensionPath) ?? extensionResources.get()[0] ?? null);
const selectedExtensionDraft = computed(() => selectedExtension.get() ? extensionDraft(selectedExtension.get()) : null);
const selectedExtensionConfig = computed(() => {
      const draft = selectedExtensionDraft.get();
      return draft?.config ?? {};
    });
const selectedExtensionFields = computed(() => selectedExtension.get() ? pluginSchemaFields(selectedExtension.get(), selectedExtensionConfig.get()) : []);
const extensionConfigGroups = computed(() => selectedExtension.get() ? pluginConfigGroups(selectedExtension.get(), selectedExtensionFields.get()) : []);
const activeExtensionConfigGroupId = computed(() => {
      if (extensionConfigGroups.get().length < 2) return "";
      return extensionConfigGroups.get().some((group) => group.id === extensionSettings.extensionConfigGroupId)
        ? extensionSettings.extensionConfigGroupId
        : extensionConfigGroups.get()[0]?.id ?? "";
    });
const groupedExtensionFields = computed(() => {
      const activeGroup = activeExtensionConfigGroupId.get();
      if (!activeGroup) return selectedExtensionFields.get();
      return selectedExtensionFields.get().filter((field) => pluginFieldRoot(field.path) === activeGroup);
    });
const visibleExtensionFields = computed(() => groupedExtensionFields.get().filter((field) => extensionSettings.extensionAdvancedOpen || !field.advanced));
const hiddenExtensionFieldCount = computed(() => groupedExtensionFields.get().filter((field) => field.advanced).length);
const selectedExtensionHasConfig = computed(() => selectedExtensionFields.get().length > 0);
const authRequired = computed(() => identity.authStatus?.required === true);
const authAuthenticated = computed(() => identity.authStatus?.authenticated === true);
const authSetup = computed(() => identity.authStatus?.initialized === false);
const authModeLabel = computed(() => authSetup.get() ? "设置本机所有者" : "账号密码登录");
const activeBranchPathIds = computed(() => buildActivePath(conversation.sessionTree, conversation.activeLeafId));
const branchRows = computed(() => {
      if (!conversation.sessionTree.length) return [];
      return flattenBranchRows(conversation.sessionTree, activeBranchPathIds.get());
    });
const branchEmptyText = computed(() => {
      if (conversation.isBlankSession || !conversation.activeSessionId) return "没有活动会话";
      if (branchRows.get().length === 0) return "当前会话没有分支";
      return "";
    });
const visibleSessions = computed(() => {
      const projectSessions = workspace.sessions.filter((session) => session.projectId === workspace.activeProjectId);
      const result: Session[] = [];
      const collapsedDepths: number[] = [];

      for (const session of projectSessions) {
        while (collapsedDepths.length > 0 && collapsedDepths[collapsedDepths.length - 1] >= session.depth) {
          collapsedDepths.pop();
        }
        if (collapsedDepths.length > 0) continue;
        result.push(session);
        if (conversation.collapsedSessionIds[session.id]) {
          collapsedDepths.push(session.depth);
        }
      }

      return result;
    });
const activeModel = computed(() => modelSettings.models.find((model) => model.id === workspace.activeModelId) ?? modelSettings.models[0] ?? fallbackModel);
const sendModel = computed(() => modelSettings.models.find((model) => model.id === workspace.sendModelId) ?? modelSettings.models[0] ?? fallbackModel);
const routedModelLabel = computed(() => {
      const routed = conversation.agentState?.routedModel?.model;
      return routed?.id && conversation.agentState?.model?.id === sendModel.get().modelId
        ? `${routed.provider ?? ''} / ${routed.name || routed.id}` : '';
    });
const pluginModelOptions = computed(() => createModelPatternOptions(modelSettings.models));
const pluginCapabilityModelOptions = computed(() => createCapabilityModelPatternOptions(modelSettings.capabilityModelDrafts));








const pairedToolCallIds = computed(() => collectToolCallIds(conversation.messages));
const visibleMessages = computed(() => {
      const displayMessages = conversation.messages.filter((message) => shouldShowMessage(message, pairedToolCallIds.get()));
      return mergeDisplayAndPendingMessages(
        displayMessages,
        conversation.pendingMessages.filter((pending) => !hasMatchingRealMessage(pending))
      );
    });
const activeBackgroundMediaTasks = computed(() => activeMediaTasks(conversation.messages));
const activeBackgroundMediaTask = computed(() => activeBackgroundMediaTasks.get().at(-1) ?? null);
const activeBackgroundMediaTaskIds = computed(() => new Set(
      activeBackgroundMediaTasks.get().map((task) => task.taskId)
    ));
const activeBackgroundMediaTaskLabel = computed(() => (
      activeBackgroundMediaTask.get()?.kind === "video" ? "视频后台生成中" : "图片后台生成中"
    ));
const toolResultsByCallId = computed(() => {
      const results = new Map<string, ChatMessage>();
      for (const message of conversation.messages) {
        if (message.role === "tool" && message.toolCallId) results.set(message.toolCallId, message);
      }
      return results;
    });
const latestVisibleUserMessageId = computed(() => {
      for (let index = visibleMessages.get().length - 1; index >= 0; index -= 1) {
        const message = visibleMessages.get()[index];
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
      for (const message of conversation.messages) {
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
      const cacheCoverage=aggregateCacheCoverage(usages);
      return {
        sessionFile: conversation.agentState?.sessionFile,
        sessionId: conversation.activeSessionId,
        totalMessages: conversation.messageWindowTotal || conversation.messages.length,
        userMessages: conversation.messages.filter((message) => message.role === "user").length,
        assistantMessages,
        toolCalls,
        toolResults,
        tokens,
        cacheStatus: coverageStatus(cacheCoverage),
        cacheCoverage,
        cost,
        contextUsage: conversation.agentState?.contextUsage
          ? {
              percentage: conversation.agentState.contextUsage.percentage ?? conversation.agentState.contextUsage.percent,
              usedTokens: conversation.agentState.contextUsage.tokens ?? undefined,
              maxTokens: conversation.agentState.contextUsage.contextWindow
            }
          : undefined
      };
    });
const reportedSessionStats = computed(() => conversation.sessionStats ?? currentSessionStats.get());
const currentSessionContextPercent = computed(() =>
      reportedSessionStats.get().contextUsage?.percentage ?? conversation.agentState?.contextUsage?.percentage ?? conversation.agentState?.contextUsage?.percent
    );
const hasEarlierMessages = computed(() => conversation.messageWindowHasMoreBefore && Boolean(conversation.messageWindowCursor));
const messageWindowSummary = computed(() => (
      conversation.messageWindowTotal > conversation.messages.length
        ? `已显示 ${conversation.messages.length} / ${conversation.messageWindowTotal} 条`
        : ""
    ));
const visibleStreamingMessage = computed(() => {
      const message = conversation.streamState.streamingMessage;
      if (!message) return null;
      if (!shouldShowMessage(message, pairedToolCallIds.get())) return null;
      return message;
    });
const liveSnapshotIdentity = computed(() => assistantSnapshotIdentity(visibleStreamingMessage.get()));
const settledVisibleMessages = computed(() => {
      const identity = liveSnapshotIdentity.get();
      const messages = visibleMessages.get();
      return identity ? messages.filter(message => assistantSnapshotIdentity(message) !== identity) : messages;
    });
const assistantRenderProjection = computed<AssistantRenderProjection>(() =>
      buildAssistantRenderProjection(settledVisibleMessages.get(), messageDisplayBlocks)
    );
const streamingRenderMessage = computed(() => projectLiveAssistant(
      settledVisibleMessages.get(), assistantRenderProjection.get(), visibleStreamingMessage.get()
    ));
const conversationTurnProjection = computed(() =>
      buildConversationTurnProjection(
        settledVisibleMessages.get(),
        activeModel.get().label,
        assistantRenderProjection.get().renderAnchorByAssistantId
      )
    );
const activeSettledTurnMeta = computed(() => {
      const last = settledVisibleMessages.get().at(-1);
      return last ? conversationTurnProjection.get().get(last.id) ?? null : null;
    });
const displayedConversationMessages = computed(() =>
      settledVisibleMessages.get().filter((message) => (
        (message.role !== "tool" || message.toolName !== turnPlanToolName)
        && (
          message.role !== "assistant"
          || !assistantRenderProjection.get().hiddenAssistantIds.has(message.id)
        )
      ))
    );
const assistantTurnProcessEntries = computed(() => {
      const entriesByTurn = new Map<string, Array<{ messageId: string; items: AssistantDisplayItem[] }>>();
      for (const message of displayedConversationMessages.get()) {
        if (message.role !== "assistant") continue;
        const turnKey = conversationTurnMeta(message)?.key ?? message.id;
        const entries = entriesByTurn.get(turnKey) ?? [];
        entries.push({ messageId: message.id, items: assistantDisplayItems(message, true) });
        entriesByTurn.set(turnKey, entries);
      }
      return entriesByTurn;
    });
const assistantTurnProcessLayouts = computed(() => new Map(
      [...assistantTurnProcessEntries.get()].map(([turnKey, entries]) => (
        [turnKey, buildAssistantTurnProcessLayout(entries)]
      ))
    ));
const streamingAssistantTurnKey = computed(() => {
      const streaming = streamingRenderMessage.get();
      return streaming ? activeSettledTurnMeta.get()?.key ?? streaming.id : null;
    });
let streamingProcessLayoutCache: {
      turnKey: string;
      historyEntries: Array<{ messageId: string; items: AssistantDisplayItem[] }>;
      streamingItems: AssistantDisplayItem[];
      layout: AssistantTurnProcessLayout;
    } | null = null;
const streamingAssistantTurnProcessLayout = computed(() => {
      const streaming = streamingRenderMessage.get();
      const turnKey = streamingAssistantTurnKey.get();
      if (!streaming || !turnKey) return null;
      const historyEntries = assistantTurnProcessEntries.get().get(turnKey) ?? [];
      const streamingItems = assistantDisplayItems(streaming);
      if (streamingProcessLayoutCache?.turnKey === turnKey
        && streamingProcessLayoutCache.historyEntries === historyEntries
        && streamingProcessLayoutCache.streamingItems === streamingItems) {
        return streamingProcessLayoutCache.layout;
      }
      const entries = [...historyEntries]
        .filter(entry => entry.messageId !== streaming.id);
      entries.push({ messageId: streaming.id, items: streamingItems });
      const layout = buildAssistantTurnProcessLayout(entries);
      streamingProcessLayoutCache = { turnKey, historyEntries, streamingItems, layout };
      return layout;
    });
const conversationWindow = computed(() => selectRecentConversationTurns(
      displayedConversationMessages.get(),
      conversation.conversationPartBudget,
      (message) => message.role === "user",
      (message) => {
        if (message.role === "tool" || message.role === "system") return 1;
        if (message.role !== "assistant") return Math.max(messageDisplayBlocks(message).length, 1);
        return assistantConversationPartCount(assistantDisplayItems(message));
      }
    ));
const renderedConversationMessages = computed(() => {
      const streaming = streamingRenderMessage.get();
      const items = conversationWindow.get().items;
      if (!streaming) return items;
      return items.some(message => message.id === streaming.id)
        ? items.map(message => message.id === streaming.id ? streaming : message)
        : [...items, streaming];
    });
const hasBudgetedEarlierMessages = computed(() => conversationWindow.get().hiddenItemCount > 0);
const hasEarlierConversationMessages = computed(() => hasBudgetedEarlierMessages.get() || hasEarlierMessages.get());
const virtualizedMessageIds = computed(() => idsOutsideRecentTurns(
      conversationWindow.get().items.filter((message) => message.status !== "pending"),
      fullyRenderedRecentTurnCount,
      (message) => message.role === "user",
      (message) => message.id
    ));
const isBlankSessionStart = computed(() =>
      conversation.isBlankSession && visibleMessages.get().length === 0 && !visibleStreamingMessage.get() && !conversation.isStreaming
    );
const streamingTokenStats = computed(() => {
      const message = visibleStreamingMessage.get();
      if (!message) return { estimatedTokens: 0, tokensPerSecond: null as number | null };
      const estimatedTokens = Math.round(messageApproxChars(message) / 4);
      return { estimatedTokens, tokensPerSecond: conversation.streamSpeedTps };
    });
const streamElapsedSeconds = computed(() => {
      conversation.streamStatsUpdatedAt;
      if (!conversation.isStreaming || conversation.streamStartedAt === null) return 0;
      return Math.max(0, Math.floor((Date.now() - conversation.streamStartedAt) / 1000));
    });
const liveStreamStatusLabel = computed(() => {
      conversation.streamStatsUpdatedAt;
      if (conversation.agentPhase?.kind === "running_tools" || conversation.agentPhase?.kind === "retrying") return phaseLabel(conversation.agentPhase).replace(/\.\.\.$/, "");
      const message = visibleStreamingMessage.get();
      const blocks = message ? assistantOrderedBlocks(message) : [];
      const lastBlock = blocks.at(-1);
      const outputStatus = assistantOutputStatus(lastBlock?.type, blocks.some((block) => block.type === "text" && block.text.trim().length > 0));
      if (outputStatus) return outputStatus;
      return phaseLabel(conversation.agentPhase).replace(/\.\.\.$/, "");
    });
const turnPlanCompletedCount = computed(() => conversation.turnPlan?.items.filter((item) => (
      item.status === "completed" || item.status === "cancelled"
    )).length ?? 0);
const turnPlanProgressLabel = computed(() => {
      const plan = conversation.turnPlan;
      return plan ? `${turnPlanCompletedCount.get()}/${plan.items.length}` : "0/0";
    });
const turnPlanCurrentLabel = computed(() => {
      const plan = conversation.turnPlan;
      if (!plan) return "";
      if (plan.finished) return plan.items.every((item) => item.status === "completed") ? "已完成" : "本轮已结束";
      return plan.items.find((item) => item.status === "in_progress")?.title
        ?? plan.items.find((item) => item.status === "pending")?.title
        ?? "正在收尾";
    });
const availableThinkingLevels = computed(() => {
      if (!sendModel.get().reasoning) return thinkingLevels.filter((level) => level.id === "off");
      return thinkingLevels.filter((level) => isThinkingLevelAvailable(sendModel.get().thinkingLevelMap, level.id));
    });
const availableSendThinkingLevels = computed<SendThinkingLevelOption[]>(() => [
      { id: "auto" as const, label: "自动", description: "沿用默认设置" },
      ...availableThinkingLevels.get().map((level) => ({
        id: level.id,
        label: availableThinkingLevels.get().filter(item => item.id !== "off").length === 1 && level.id !== "off" ? "开启" : level.label,
        description: availableThinkingLevels.get().filter(item => item.id !== "off").length === 1 && level.id !== "off" ? "启用模型思考" : thinkingLevelDescriptions[level.id] ?? level.label
      }))
    ]);

















































const visibleCapabilities = computed(() => {
      const skillPlugins = new Set(workspace.capabilities.filter((item) => item.kind === "skill" && item.pluginId).map((item) => item.pluginId));
      const skillToolSets = new Set(workspace.capabilities.filter((item) => item.kind === "skill").flatMap((item) => item.toolSets));
      const setPlugins = new Set(workspace.capabilities.filter((item) => item.kind === "tool-set").map((item) => item.pluginId).filter(Boolean));
      const query = modelSettings.capabilitySearch.trim().toLocaleLowerCase();
      return workspace.capabilities.filter((item) => {
        if (!agentAllowsCapability(agentWorkspace.active?.extensions, item)) return false;
        if (item.kind === "plugin" && (skillPlugins.has(item.pluginId) || setPlugins.has(item.pluginId))) return false;
        if (item.kind === "tool-set" && item.toolSets.some((set) => skillToolSets.has(set))) return false;
        if (!query) return true;
        return `${item.label} ${item.description} ${item.pluginId ?? ""}`.toLocaleLowerCase().includes(query);
      });
    });
const selectedCapabilityIds = computed(() => new Set(conversation.selectedCapabilities.map((item) => item.id)));
const selectedCapabilityButtonLabel = computed(() => {
      if (conversation.selectedCapabilities.length === 0) return "Skill";
      if (conversation.selectedCapabilities.length === 1) return conversation.selectedCapabilities[0]?.label ?? "Skill";
      return `${conversation.selectedCapabilities.length} 个能力`;
    });
const rightExtensionPanels = computed(() => {
      return collectRightExtensionPanels(extensionSettings.resources, appWorkspaceState.snapshot.apps);
    });
const activeRightExtensionPanel = computed<RightExtensionPanel | null>(() => {
      const tab = activeRightPanelTab(workspace.rightPanelTab, rightExtensionPanels.get());
      if (tab === "chat" || tab === "review") return null;
      return rightExtensionPanels.get().find((panel) => panel.key === tab) ?? null;
    });
const gitReviewChangeCount = computed(() => {
      const turnCount = workspace.gitReviewSummary?.turn?.files.length ?? 0;
      if (turnCount > 0) return turnCount;
      return workspace.gitReviewSummary?.repository ? workspace.gitReviewSummary.files.length : 0;
    });
const gitReviewAdditions = computed(() => {
      const turn = workspace.gitReviewSummary?.turn;
      return turn && turn.files.length > 0 ? turn.additions : workspace.gitReviewSummary?.additions ?? 0;
    });
const gitReviewDeletions = computed(() => {
      const turn = workspace.gitReviewSummary?.turn;
      return turn && turn.files.length > 0 ? turn.deletions : workspace.gitReviewSummary?.deletions ?? 0;
    });
const extensionPanelSourceUrl = computed(() => {
      const panel = activeRightExtensionPanel.get();
      if (!panel || !workspace.activeProjectId || !conversation.activeSessionId || conversation.isBlankSession) return "";
      return buildExtensionPanelUrl({
        projectId: workspace.activeProjectId,
        sessionId: conversation.activeSessionId,
        panel,
        darkMode: workspace.isDarkMode
      });
    });
const imageViewerStyle = computed(() => {
      const viewer = workspace.imageViewer;
      if (!viewer?.naturalWidth || !viewer.naturalHeight) return undefined;
      return {
        width: `${Math.max(1, Math.round(viewer.naturalWidth * viewer.zoom))}px`,
        height: `${Math.max(1, Math.round(viewer.naturalHeight * viewer.zoom))}px`
      };
    });
const imageViewerZoomLabel = computed(() => `${Math.round((workspace.imageViewer?.zoom ?? 1) * 100)}%`);
const imageViewerMeta = computed(() => {
      const viewer = workspace.imageViewer;
      if (!viewer) return "";
      const parts: string[] = [];
      if (viewer.naturalWidth && viewer.naturalHeight) parts.push(`${viewer.naturalWidth} x ${viewer.naturalHeight}`);
      if (viewer.mimeType) parts.push(viewer.mimeType);
      if (viewer.size !== null) parts.push(formatBytes(viewer.size));
      return parts.join(" · ");
    });
const isSidebarOpen = computed(() => !isExclusiveApp && (workspace.isMobileLayout ? workspace.isSidebarDrawerOpen : workspace.isSidebarVisible));
const isSidebarBackdropVisible = computed(() => !isExclusiveApp && workspace.isMobileLayout && workspace.isSidebarDrawerOpen);
const isRightPanelBackdropVisible = computed(() => !workspace.activeSettingsPage && (workspace.isMobileLayout || (appWorkspaceState.snapshot.activeAppTab && isAppDrawerMode.get())) && workspace.isRightPanelVisible);
const isComposerPopoverOpen = computed(() =>
        workspace.isModelDropdownOpen ||
        workspace.isThinkingDropdownOpen ||
        workspace.isCapabilityQuickOpen ||
        workspace.isCapabilityPickerOpen
    );
const workspaceStyle = computed(() => {
      if (workspace.isMobileLayout) {
        return {
          gridTemplateColumns: "minmax(0, 1fr)"
        };
      }
      if (workspace.activeSettingsPage) return { gridTemplateColumns: workspace.isSidebarVisible ? `${workspace.sidebarWidth}px 6px minmax(0, 1fr)` : "minmax(0, 1fr)" };
      if (appWorkspaceState.snapshot.activeAppTab) {
        if (isAppDrawerMode.get() || (!workspace.isChatDrawerOpen && !workspace.isRightPanelVisible)) return { gridTemplateColumns: workspace.isSidebarVisible ? `${workspace.sidebarWidth}px 6px minmax(0, 1fr)` : "minmax(0, 1fr)" };
        if (workspace.isSidebarVisible) {
          return {
            gridTemplateColumns: `${workspace.sidebarWidth}px 6px minmax(0, 1fr) 6px ${workspace.rightPanelWidth}px`
          };
        }
        return {
          gridTemplateColumns: `minmax(0, 1fr) 6px ${workspace.rightPanelWidth}px`
        };
      }
      if (workspace.isSidebarVisible && workspace.isRightPanelVisible) {
        return {
          gridTemplateColumns: `${workspace.sidebarWidth}px 6px minmax(0, 1fr) 6px ${workspace.rightPanelWidth}px`
        };
      }
      if (workspace.isSidebarVisible) {
        return {
          gridTemplateColumns: `${workspace.sidebarWidth}px 6px minmax(0, 1fr)`
        };
      }
      if (workspace.isRightPanelVisible) {
        return {
          gridTemplateColumns: `minmax(0, 1fr) 6px ${workspace.rightPanelWidth}px`
        };
      }
      return {
        gridTemplateColumns: "minmax(0, 1fr)"
      };
    });
const thinkingLabel = computed(
      () => workspace.sendThinkingLevel === "auto"
        ? "自动"
        : availableSendThinkingLevels.get().find((level) => level.id === workspace.sendThinkingLevel)?.label ?? "中"
    );
const sidebarToggleTitle = computed(() => (isSidebarOpen.get() ? "隐藏侧边栏" : "显示侧边栏"));
const rightPanelToggleTitle = computed(() => ((workspace.isRightPanelVisible || (appWorkspaceState.snapshot.activeAppTab && workspace.isChatDrawerOpen)) ? "隐藏右侧栏" : "显示右侧栏"));
const themeToggleTitle = computed(() => (workspace.isDarkMode ? "切换日间模式" : "切换夜间模式"));
const isAppDrawerMode = computed(() => workspace.isMobileLayout || (workspace.isMobilePlatform && isMobileAppImmersive.get())
      || workspace.workspaceWidth - (workspace.isSidebarVisible ? workspace.sidebarWidth + 6 : 0) - workspace.rightPanelWidth - 6 < 400);
const selectedApp = computed(() => appWorkspaceState.snapshot.apps.find(item => item.key === extensionSettings.selectedAppKey) ?? appWorkspaceState.snapshot.apps[0] ?? null);
const selectedAppConfig = computed(() => {
      const app = selectedApp.get();
      if (!app) return {};
      return appDraft(app).config;
    });
const selectedAppFields = computed(() => selectedApp.get() ? pluginSchemaFields({ manifest: selectedApp.get() }, selectedAppConfig.get()) : []);
const visibleAppFields = computed(() => selectedAppFields.get().filter(field => extensionSettings.appAdvancedOpen || !field.advanced));
const hiddenAppFieldCount = computed(() => selectedAppFields.get().filter(field => field.advanced).length);
const hasAppDraftChanges = computed(() => extensionSettings.appPanelNeedsReload || appWorkspaceState.snapshot.apps.some(app => appDraftChanged(app)));
function initialAppDraft(app: AppDefinition): ExtensionDraft {
      return { enabled: app.enabled,
        backgroundEnabled: app.projectBackgroundConfigured ? app.projectBackgroundEnabled ?? false : app.globalBackgroundEnabled ?? false,
        config: cloneConfig(app.config.effective) };
    }
function appDraft(app: AppDefinition): ExtensionDraft {
      return extensionSettings.appDrafts[app.packageId] ?? initialAppDraft(app);
    }
function resetAppDrafts() {
      extensionSettings.appDrafts = {};
      for (const app of appWorkspaceState.snapshot.apps) extensionSettings.appDrafts[app.packageId] = appDraft(app);
      extensionSettings.appPanelNeedsReload = false; extensionSettings.appSaveStatus = "";
    }
function appDraftChanged(app: AppDefinition) {
      const draft = extensionSettings.appDrafts[app.packageId];
      return Boolean(draft && (draft.enabled !== app.enabled
        || draft.backgroundEnabled !== (app.projectBackgroundConfigured ? app.projectBackgroundEnabled ?? false : app.globalBackgroundEnabled ?? false)
        || !sameJsonObject(draft.config, app.config.effective)));
    }
function appSettingEnabled(app: AppDefinition) { return appDraft(app).enabled; }
function appBackgroundEnabled(app: AppDefinition) { return appDraft(app).backgroundEnabled; }
function toggleAppBackground(app: AppDefinition) {
      const draft = appDraft(app);
      extensionSettings.appDrafts = { ...extensionSettings.appDrafts, [app.packageId]: { ...draft, backgroundEnabled: !draft.backgroundEnabled } };
      extensionSettings.appSaveStatus = "待保存";
    }
function toggleAppEnabled(app: AppDefinition) {
      const draft = appDraft(app);
      extensionSettings.appDrafts = { ...extensionSettings.appDrafts, [app.packageId]: { ...draft, enabled: !draft.enabled } };
      extensionSettings.appSaveStatus = "待保存并重载";
    }
function updateAppConfigFieldValue(field: PluginSchemaField, value: unknown) {
      const app = selectedApp.get();
      if (!app) return;
      const draft = appDraft(app);
      extensionSettings.appDrafts = { ...extensionSettings.appDrafts, [app.packageId]: { ...draft, config: setNestedConfigValue(draft.config, field.path, value) } };
      extensionSettings.appSaveStatus = "待保存并重载";
    }
function uninstallApp(app: AppDefinition) {
      const projectId = workspace.activeProjectId;
      if (!projectId || extensionSettings.appAvailabilityBusy || app.installationScope === "system") return;
      extensionSettings.uninstallRequest = { projectId, kind: "app", packageId: app.packageId, name: app.packageName };
    }
function appConfigPanelUrl(app: AppDefinition) {
      return `/api/apps/config-panel?${new URLSearchParams({ projectId: workspace.activeProjectId, packageId: app.packageId, scope: "project" })}`;
    }
async function saveAppChanges() {
      const projectId = workspace.activeProjectId;
      if (!projectId || extensionSettings.appAvailabilityBusy) return;
      const patches: { packageId: string; scope: "project"; enabled?: boolean; backgroundEnabled?: boolean; config?: Record<string, unknown> }[] = [];
      for (const app of [...new Map(appWorkspaceState.snapshot.apps.map(app => [app.packageId, app])).values()]) {
        const draft = appDraft(app);
        const currentBackground = app.projectBackgroundConfigured ? app.projectBackgroundEnabled ?? false : app.globalBackgroundEnabled ?? false;
        if (appDraftChanged(app)) patches.push({ packageId: app.packageId, scope: "project",
          ...(draft.backgroundEnabled !== currentBackground ? { backgroundEnabled: draft.backgroundEnabled } : {}),
          ...(draft.enabled !== app.enabled ? { enabled: draft.enabled } : {}),
          ...(!sameJsonObject(draft.config, app.config.effective) ? { config: draft.config } : {}) });
      }
      extensionSettings.appAvailabilityBusy = true;
      try {
        const response = await fetch("/api/apps/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, patches }) });
        const data = await response.json() as { error?: string };
        if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (projectId !== workspace.activeProjectId) return;
        await loadApps(projectId);
        if (projectId !== workspace.activeProjectId) return;
        resetAppDrafts();
        await loadSkills();
        extensionSettings.appSaveStatus = "已保存并重载";
      } catch (error) { if (projectId === workspace.activeProjectId) extensionSettings.appSaveStatus = `保存失败：${error instanceof Error ? error.message : String(error)}`; }
      finally { extensionSettings.appAvailabilityBusy = false; }
    }
function selectExtensionTab(tab: "apps" | "plugins" | "skills") {
      extensionSettings.extensionTab = tab;
      extensionSettings.extensionDetailTab = "settings";
      extensionSettings.skillAddMode = false;
      extensionSettings.skillPluginMode = tab === "plugins";
    }
function selectApp(app: AppDefinition) {
      extensionSettings.selectedAppKey = app.key;
      extensionSettings.extensionDetailTab = "settings";
      extensionSettings.appAdvancedOpen = false;
      extensionSettings.skillAddMode = false;
    }
function closeChatDrawer() {
      workspace.isChatDrawerOpen = false;
    }
const topbarStats = computed(() => [
      { label: "消息", value: formatStat(reportedSessionStats.get().totalMessages) },
      { label: "输入", value: formatStat(reportedSessionStats.get().tokens.input) },
      { label: "输出", value: formatStat(reportedSessionStats.get().tokens.output) },
      {
        label: "缓存命中率",
        value: formatCacheRate({ ...reportedSessionStats.get().tokens, cacheStatus: reportedSessionStats.get().cacheStatus, cacheCoverage: reportedSessionStats.get().cacheCoverage })
      },
      { label: "上下文", value: formatContextPercent(currentSessionContextPercent.get()) }
    ]);
const tokenBreakdown = computed(() => estimateTokenBreakdown({
      systemPrompt: conversation.systemPrompt,
      messages: conversation.messages,
      tools: workspace.tools
    }));
const tokenBreakdownRows = computed(() => {
      const breakdown = tokenBreakdown.get();
      return [
        { label: "系统提示词", value: formatStat(breakdown.systemPrompt) },
        { label: "Skill", value: formatStat(breakdown.skills) },
        { label: "工具 Schema", value: formatStat(breakdown.toolSchemas) },
        { label: "最近历史", value: formatStat(breakdown.recentHistory) },
        { label: "工具结果", value: formatStat(breakdown.toolResults) },
        { label: "思考内容", value: formatStat(breakdown.thinking) },
        { label: "附件", value: formatStat(breakdown.attachments) },
        { label: "合计", value: formatStat(breakdown.total) },
        ...(reportedSessionStats.get().cacheCoverage?.missing ? [{ label: "缓存统计缺失", value: `${reportedSessionStats.get().cacheCoverage!.missing} 次（命中率仅统计已报告用量）` }] : [])
      ];
    });
const modelSetupHint = computed(() => {
      if (modelSettings.models.length > 0) return "";
      const providers = modelSettings.modelsConfig?.providers ?? [];
      if (providers.length === 0) return "还没有配置模型供应商。先添加 provider、API 地址、API Key 和模型 ID。";
      const unresolvedEnvKeys = providers
        .map((provider) => provider.apiKey.trim())
        .filter((apiKey) => apiKey.startsWith("$"));
      if (unresolvedEnvKeys.length > 0) {
        return `models.json 已配置供应商，但环境变量 ${Array.from(new Set(unresolvedEnvKeys)).join("、")} 当前没有解析到真实值。可以设置环境变量，或直接在这里保存真实 API Key。`;
      }
      return "models.json 已配置供应商，但 PiAgent 仍判断没有可用授权。检查 API Key、authHeader 和 provider 名称后保存并重载。";
    });









































lifecycle.react(()=>rightExtensionPanels.get(), (panels) => {
      workspace.rightPanelTab = activeRightPanelTab(workspace.rightPanelTab, panels);
    }, false);



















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
      if (availableThinkingLevels.get().some((level) => level.id === workspace.activeThinkingLevel)) return;
      workspace.activeThinkingLevel = availableThinkingLevels.get()[0]?.id ?? "off";
    }
function clampSendThinkingLevel() {
      if (workspace.sendThinkingLevel === "auto") return;
      if (availableThinkingLevels.get().some((level) => level.id === workspace.sendThinkingLevel)) return;
      workspace.sendThinkingLevel = "auto";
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
      identity.isAuthChecking = true;
      identity.authError = "";
      try {
        const data = await readAuthStatus();
        identity.authStatus = data;
        return data.authenticated;
      } catch (error) {
        identity.authError = `认证状态读取失败：${error instanceof Error ? error.message : String(error)}`;
        return false;
      } finally {
        identity.isAuthChecking = false;
      }
    }
async function submitLogin() {
      if (identity.isLoggingIn) return;
      identity.isLoggingIn = true;
      identity.authError = "";
      try {
        const response = await fetch(authSetup.get() ? "/api/auth/setup" : "/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: identity.authUsername.trim(), password: identity.authPassword, setupCode: identity.authSetupCode.trim() }),
          signal: AbortSignal.timeout(15_000)
        });
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        const authenticated = await loadAuthStatus();
        if (authenticated) {
          identity.authSetupCode = "";
          identity.authPassword = "";
          await loadBootstrap();
        }
      } catch (error) {
        identity.authError = error instanceof Error ? error.message : String(error);
      } finally {
        identity.isLoggingIn = false;
      }
    }
async function refreshHealth() {
      try {
        const response = await fetch("/api/health");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as AgentHealth;
        conversation.agentHealth = data;
        workspace.notice = data.ok
          ? `已连接 PiAgent ${data.piVersion ?? ""}，数据目录：${data.agentDir}`
          : `PiAgent 状态：${data.status}`;
      } catch (error) {
        workspace.notice = `PiAgent 后端未连接：${error instanceof Error ? error.message : String(error)}`;
      }
    }
async function refreshAll() {
      if (workspace.isRefreshingAll) return;
      clearRefreshFeedback();
      workspace.isRefreshingAll = true;
      workspace.notice = "正在刷新...";
      try {
        const previousProjectId = workspace.activeProjectId;
        const projectsResponse = await fetch("/api/projects");
        if (projectsResponse.ok) {
          const data = (await projectsResponse.json()) as { projects: Project[] };
          workspace.projects = data.projects;
          workspace.activeProjectId = workspace.projects.some((project) => project.id === previousProjectId)
            ? previousProjectId
            : workspace.projects[0]?.id ?? "";
          storeActiveProjectId(workspace.activeProjectId);
        }
        if (workspace.activeProjectId) {
          await fetch("/api/active-project", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: workspace.activeProjectId })
          });
        }
        // Project IDs can remain unchanged during a manual refresh, so the
        // project watcher is not guaranteed to reload the App catalog.
        await loadApps(workspace.activeProjectId);
        await refreshHealth();
        await loadProjectDetails(workspace.activeProjectId);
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
        workspace.notice = "已刷新。";
        markRefreshDone("all");
      } catch (error) {
        workspace.notice = `刷新失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        workspace.isRefreshingAll = false;
      }
    }
async function loadBootstrap() {
      workspace.appLaunchError = "";
      workspace.appLaunchLoading = Boolean(currentLaunchId());
      try {
        let intendedLaunch: AppLaunch | undefined;
        const launchId = currentLaunchId();
        if (launchId) {
          const target = await fetch(`/api/apps/launch-resolve?id=${encodeURIComponent(launchId)}`);
          const value = await target.json();
          if (!target.ok) throw new Error(value.error ?? "此应用已移除或停用");
          intendedLaunch = value;
          workspace.intendedAppLaunch = value;
        }
        const requestedProjectId = intendedLaunch?.projectId ?? readLocalStorage(activeProjectStorageKey);
        const rememberedAgent = intendedLaunch?.agentId ?? (requestedProjectId ? readLocalStorage(`pinory.agent.${requestedProjectId}`) : null);
        const bootstrapUrl = requestedProjectId
          ? `/api/bootstrap?projectId=${encodeURIComponent(requestedProjectId)}${rememberedAgent ? `&agentId=${encodeURIComponent(rememberedAgent)}` : ""}`
          : "/api/bootstrap";
        let response = await fetch(bootstrapUrl, { signal: AbortSignal.timeout(30_000) });
        if (response.status === 404 && requestedProjectId && !intendedLaunch) {
          response = await fetch(`/api/bootstrap?projectId=${encodeURIComponent(requestedProjectId)}`, { signal: AbortSignal.timeout(30_000) });
          if (response.status === 404) response = await fetch("/api/bootstrap", { signal: AbortSignal.timeout(30_000) });
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as BootstrapData;
        conversation.agentHealth = data.health;
        workspace.projects = data.projects;
        // Use the project bound to this bootstrap response. Re-reading local
        // storage here lets another tab change the selection mid-request.
        const initialProjectId = intendedLaunch?.projectId ?? data.projectId;
        workspace.activeProjectId = initialProjectId;
        agentWorkspace.adopt(initialProjectId, data.agents ?? [], data.agentId, data.shellPolicy);
        storeActiveProjectId(initialProjectId);
        const bootstrapMatchesProject = Boolean(initialProjectId && initialProjectId === data.projectId);
        workspace.sessions = bootstrapMatchesProject ? data.sessions : [];
        workspace.projectFiles = bootstrapMatchesProject ? data.files : [];
        conversation.activeSessionId = intendedLaunch?.sessionId ?? (bootstrapMatchesProject ? data.sessions[0]?.id ?? "" : "");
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
            workspace.sessions = value.sessions;
          }
          const selected = workspace.sessions.find(session => session.id === intendedLaunch!.sessionId);
          if (!selected && !intendedLaunch.sessionPending) throw new Error("此入口绑定的会话已不存在，请重新生成应用入口");
          conversation.isBlankSession = !selected;
          conversation.blankSessionId = selected ? "" : intendedLaunch.sessionId;
          if (selected) { loadMessagesInBackground(selected); connectEvents(selected.id); }
          await catalog; await openPlatformApp(intendedLaunch);
        } else await loadInitialProjectDetails(initialProjectId, bootstrapMatchesProject);
        if (workspace.activeProjectId !== initialProjectId) return;
        enterBlankSessionIfEmptyProject();
        workspace.notice = data.health.ok
          ? `已连接 PiAgent ${data.health.piVersion ?? ""}，数据目录：${data.health.agentDir}`
          : `PiAgent 状态：${data.health.status}`;
        void menus;
        void composer;
        void loadRuntimeState().then(() => loadTools()).catch(() => {});
        if (bootstrapMatchesProject) void refreshGitReview(initialProjectId);
      } catch (error) {
        workspace.notice = `初始化失败：${error instanceof Error ? error.message : String(error)}`;
        if (currentLaunchId()) workspace.appLaunchError = workspace.notice;
      } finally { workspace.appLaunchLoading = false; }
    }
async function loadInitialProjectDetails(projectId: string, bootstrapMatchesProject: boolean) {
      if (!projectId) return;
      if (!bootstrapMatchesProject) {
        await loadProjectDetails(projectId, true);
        return;
      }
      if (!conversation.isBlankSession) {
        const targetSession = workspace.sessions.find((session) => session.id === conversation.activeSessionId) ?? workspace.sessions[0];
        loadMessagesInBackground(targetSession);
      }
      if (conversation.activeSessionId && !conversation.isBlankSession) {
        connectEvents(conversation.activeSessionId);
      }
    }
async function loadProjectDetails(projectId: string, backgroundMessages = false) {
      if (!projectId) return;
      const requestViewRevision = runtimeViewRevision;
      void refreshGitReview(projectId);
      const filesPromise = loadProjectFiles(projectId);
      const targetSession = await loadProjectSessions(projectId, false);
      if (runtimeViewRevision !== requestViewRevision || workspace.activeProjectId !== projectId) return;
      if (!targetSession) {
        enterBlankSession();
      }
      if (!conversation.isBlankSession) {
        if (backgroundMessages) loadMessagesInBackground(targetSession);
        else await loadMessages(targetSession, { viewRevision: requestViewRevision });
      }
      await filesPromise;
    }
async function refreshGitReview(projectId = workspace.activeProjectId, sessionId = conversation.activeSessionId) {
      const request = ++gitReviewRequestSeq;
      if (!projectId) {
        workspace.gitReviewSummary = null;
        workspace.gitReviewError = "";
        return;
      }
      workspace.isGitReviewLoading = true;
      workspace.gitReviewError = "";
      try {
        const params = new URLSearchParams({ projectId });
        if (sessionId) params.set("sessionId", sessionId);
        const response = await fetch(`/api/review?${params.toString()}`);
        const data = await response.json() as GitReviewSummary & { error?: string };
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
        if (request === gitReviewRequestSeq && projectId === workspace.activeProjectId && sessionId === conversation.activeSessionId) {
          workspace.gitReviewSummary = data;
        }
      } catch (error) {
        if (request === gitReviewRequestSeq && projectId === workspace.activeProjectId && sessionId === conversation.activeSessionId) {
          workspace.gitReviewSummary = null;
          workspace.gitReviewError = error instanceof Error ? error.message : String(error);
        }
      } finally {
        if (request === gitReviewRequestSeq) workspace.isGitReviewLoading = false;
      }
    }
function updateGitReviewSummary(summary: GitReviewSummary) {
      workspace.gitReviewSummary = {
        ...summary,
        turn: summary.turn ?? workspace.gitReviewSummary?.turn ?? {
          sessionId: conversation.activeSessionId,
          files: [],
          additions: 0,
          deletions: 0,
          truncated: false
        }
      };
      workspace.gitReviewError = "";
    }
async function loadProjectFiles(projectId: string, announce = false) {
      if (!projectId) return;
      workspace.isRefreshingFiles = true;
      try {
        const response = await fetch(`/api/project-files?projectId=${encodeURIComponent(projectId)}`);
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { files: ProjectFile[] };
        if (workspace.activeProjectId === projectId) {
          workspace.projectFiles = data.files;
          if (announce) {
            workspace.notice = "工作目录已刷新。";
            markRefreshDone("files");
          }
        }
      } catch (error) {
        if (workspace.activeProjectId === projectId) {
          workspace.notice = `刷新工作目录失败：${error instanceof Error ? error.message : String(error)}`;
        }
      } finally {
        if (workspace.activeProjectId === projectId) {
          workspace.isRefreshingFiles = false;
        }
      }
    }
function markRefreshDone(kind: "all" | "files") {
      if (kind === "all") {
        workspace.refreshAllDone = true;
      } else {
        workspace.refreshFilesDone = true;
      }
      if (workspace.refreshFeedbackTimer !== null) {
        window.clearTimeout(workspace.refreshFeedbackTimer);
      }
      workspace.refreshFeedbackTimer = window.setTimeout(() => {
        workspace.refreshAllDone = false;
        workspace.refreshFilesDone = false;
        workspace.refreshFeedbackTimer = null;
      }, 1500);
    }
function clearRefreshFeedback() {
      workspace.refreshAllDone = false;
      workspace.refreshFilesDone = false;
      if (workspace.refreshFeedbackTimer !== null) {
        window.clearTimeout(workspace.refreshFeedbackTimer);
        workspace.refreshFeedbackTimer = null;
      }
    }
async function loadProjectSessions(projectId: string, loadMessagesAfter = true): Promise<Session | undefined> {
      if (!projectId) return undefined;
      const requestViewRevision = runtimeViewRevision;
      const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return undefined;
      const data = (await response.json()) as { sessions: Session[] };
      if (runtimeViewRevision !== requestViewRevision || workspace.activeProjectId !== projectId) return undefined;
      const mergedSessions = mergeSessionLists(workspace.sessions, data.sessions, projectId);
      workspace.sessions = mergedSessions;
      if (conversation.isBlankSession) {
        conversation.messages = [];
        resetMessageWindow();
        return undefined;
      }
      if (!mergedSessions.some((session) => session.id === conversation.activeSessionId)) {
        conversation.activeSessionId = mergedSessions[0]?.id ?? "";
      }
      const targetSession = mergedSessions.find((session) => session.id === conversation.activeSessionId) ?? mergedSessions[0];
      if (loadMessagesAfter) {
        await loadMessages(targetSession);
      }
      if (runtimeViewRevision !== requestViewRevision || workspace.activeProjectId !== projectId) return undefined;
      if (conversation.activeSessionId && !conversation.isBlankSession) {
        connectEvents(conversation.activeSessionId);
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
      const sessionId = session?.id ?? conversation.activeSessionId;
      if (!sessionId) {
        if (runtimeViewRevision === requestViewRevision) {
          applyMessagePage({ messages: [], total: 0, limit: 0, hasMoreBefore: false });
        }
        return null;
      }
      const requestProjectId = session?.projectId ?? workspace.activeProjectId;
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
        || conversation.activeSessionId !== sessionId
        || workspace.activeProjectId !== requestProjectId
      ) return null;
      if (data.leafId !== undefined) conversation.activeLeafId = data.leafId;
      if (data.tree) conversation.sessionTree = data.tree;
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
      const resolved = resolveSessionComposerContext(modelSettings.models, context);
      if (resolved.modelId) {
        workspace.activeModelId = resolved.modelId;
        workspace.sendModelId = resolved.modelId;
      }
      workspace.sendThinkingLevel = resolved.thinkingLevel;
      if (resolved.thinkingLevel !== "auto") workspace.activeThinkingLevel = resolved.thinkingLevel;
      if (modelSettings.models.length) {
        clampActiveThinkingLevel();
        clampSendThinkingLevel();
      }
    }
function restorePendingSessionComposerContext() {
      const pending = pendingSessionComposerContext;
      if (!pending || pending.sessionId !== conversation.activeSessionId || pending.selectionRevision !== composerModelSelectionRevision) return;
      syncModelSelectionFromSessionContext(pending.context);
    }
function loadMessagesInBackground(session?: Session) {
      cancelBackgroundMessageLoad();
      if (workspace.isMobileLayout && appWorkspaceState.snapshot.activeAppTab) return;
      const sessionId = session?.id ?? conversation.activeSessionId;
      if (!sessionId) return;
      const loadToken = backgroundMessageLoadToken;
      const controller = new AbortController();
      backgroundMessageLoadController = controller;
      conversation.isLoadingMessages = true;
      void loadMessages(session, {
        signal: controller.signal,
        guard: () =>
          backgroundMessageLoadToken === loadToken &&
          conversation.messages.length === 0 &&
          conversation.pendingMessages.length === 0 &&
          !conversation.isStreaming &&
          !conversation.streamState.streamingMessage
      })
        .catch((error: unknown) => {
          if (!controller.signal.aborted && backgroundMessageLoadToken === loadToken && conversation.activeSessionId === sessionId) {
            workspace.notice = `加载消息失败：${error instanceof Error ? error.message : String(error)}`;
          }
        })
        .finally(() => {
          if (backgroundMessageLoadToken === loadToken) {
            backgroundMessageLoadController = null;
            conversation.isLoadingMessages = false;
          }
        });
    }
function cancelBackgroundMessageLoad() {
      backgroundMessageLoadToken += 1;
      backgroundMessageLoadController?.abort();
      backgroundMessageLoadController = null;
      conversation.isLoadingMessages = false;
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
        || conversation.activeSessionId !== sessionId
        || contextLoadRevision !== requestRevision
      ) return;
      conversation.activeLeafId = leafId;
      if (options.syncModelSelection !== false && composerModelSelectionRevision === requestModelSelectionRevision) {
        pendingSessionComposerContext = { sessionId, context: data.context ?? {}, selectionRevision: requestModelSelectionRevision };
        syncModelSelectionFromSessionContext(data.context);
      }
      applyMessagePage(data.messagePage ?? { messages: [], total: 0, limit: 0, hasMoreBefore: false });
      clearResolvedPendingMessages();
    }
async function loadEarlierMessages() {
      if (conversation.isLoadingEarlierMessages || !hasEarlierMessages.get()) return;
      const requestSessionId = conversation.activeSessionId;
      const requestViewRevision = runtimeViewRevision;
      conversation.isLoadingEarlierMessages = true;
      try {
        const cursor = conversation.messageWindowCursor;
        if (!cursor) return;
        const response = await fetch(buildContextUrl(requestSessionId, conversation.activeLeafId, cursor, messagePageLimit()));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as { messagePage?: MessagePage };
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return;
        const container = conversation.messageList;
        const previousScrollHeight = container?.scrollHeight ?? 0;
        const previousScrollTop = container?.scrollTop ?? 0;
        pauseMessageFollowing();
        conversation.isPreservingMessageScroll = true;
        conversation.conversationPartBudget += conversationPartPageSize;
        applyMessagePage(data.messagePage ?? { messages: [], total: 0, limit: 0, hasMoreBefore: false }, "prepend");
        scrollAfterRender(() => {
          const currentContainer = conversation.messageList;
          if (container && currentContainer === container) {
            const heightDelta = currentContainer.scrollHeight - previousScrollHeight;
            currentContainer.scrollTo({ top: Math.max(previousScrollTop + heightDelta, 0), behavior: "instant" });
          }
          conversation.isPreservingMessageScroll = false;
        });
      } catch (error) {
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return;
        conversation.isPreservingMessageScroll = false;
        workspace.notice = `加载更早消息失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        if (runtimeViewRevision === requestViewRevision) conversation.isLoadingEarlierMessages = false;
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
      if (!hasBudgetedEarlierMessages.get()) {
        void loadEarlierMessages();
        return;
      }
      const container = conversation.messageList;
      const previousScrollHeight = container?.scrollHeight ?? 0;
      const previousScrollTop = container?.scrollTop ?? 0;
      pauseMessageFollowing();
      conversation.isPreservingMessageScroll = true;
      conversation.conversationPartBudget += conversationPartPageSize;
      scrollAfterRender(() => {
        const currentContainer = conversation.messageList;
        if (container && currentContainer === container) {
          const heightDelta = currentContainer.scrollHeight - previousScrollHeight;
          currentContainer.scrollTo({ top: Math.max(previousScrollTop + heightDelta, 0), behavior: "instant" });
        }
        conversation.isPreservingMessageScroll = false;
      });
    }
function buildContextUrl(sessionId: string | undefined, leafId: string | null | undefined, cursor: string | undefined, limit: number) {
      if (!sessionId) return apiUrl("/api/sessions//context", workspace.activeProjectId);
      const params = new URLSearchParams({ limit: String(limit) });
      params.set("view", "chat");
      if (leafId) params.set("leafId", leafId);
      if (cursor !== undefined) params.set("cursor", cursor);
      return apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/context?${params.toString()}`, projectIdForSession(sessionId));
    }
function applyMessagePage(page: MessagePage, mode: "replace" | "prepend" = "replace", preserveDisplayIds = false) {
      conversation.messages = applyMessagePageToList(conversation.messages, page, mode, preserveDisplayIds);
      conversation.messageWindowTotal = page.total;
      conversation.messageWindowCursor = page.nextCursor ?? null;
      conversation.messageWindowHasMoreBefore = page.hasMoreBefore;
      if (mode === "replace") conversation.conversationPartBudget = fullConversationPartBudget;
    }
function resetMessageWindow() {
      conversation.messageWindowTotal = 0;
      conversation.messageWindowCursor = null;
      conversation.messageWindowHasMoreBefore = false;
    }
function appendRuntimeMessage(message: ChatMessage) {
      const nextMessages = appendRuntimeMessageToList(conversation.messages, message);
      if (nextMessages.length > conversation.messages.length) {
        conversation.messageWindowTotal = Math.max(conversation.messageWindowTotal + 1, nextMessages.length);
      }
      conversation.messages = nextMessages;
      clearResolvedPendingMessages();
    }
function hasMatchingRealMessage(pending: ChatMessage) {
      return hasMatchingRealMessageFrom(conversation.messages, pending);
    }
function hasMatchingRealMessageFrom(sourceMessages: ChatMessage[], pending: ChatMessage) {
      return hasMatchingRealMessageFromList(sourceMessages, pending);
    }
function hasMatchingPendingMessage(message: ChatMessage) {
      return hasMatchingPendingMessageInQueue(conversation.pendingMessages, message);
    }
function clearResolvedPendingMessages() {
      if (conversation.pendingMessages.length === 0) return;
      conversation.pendingMessages = filterResolvedPendingMessages(conversation.pendingMessages, conversation.messages);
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
      const pairedToolCallIds = collectToolCallIds(conversation.messages);
      const displayMessages = conversation.messages.filter((message) => shouldShowMessage(message, pairedToolCallIds));
      const lastMessage = displayMessages[displayMessages.length - 1];
      return lastMessage ? messageKey(lastMessage) : undefined;
    }
function markPendingMessageSent(id: string, time: string) {
      conversation.pendingMessages = conversation.pendingMessages.map((message) => (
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
      if (!workspace.activeProjectId || workspace.sessions.length > 0 || conversation.activeSessionId) return;
      enterBlankSession();
    }
function enterBlankSession() {
      resetRuntimeView();
      conversation.isBlankSession = true;
      conversation.blankSessionId = createClientSessionId();
      conversation.activeSessionId = conversation.blankSessionId;
      conversation.messages = [];
      resetMessageWindow();
      conversation.pendingMessages = [];
      clearStreamingMessage();
      conversation.sessionTree = [];
      conversation.activeLeafId = null;
    }
function failPendingMessage(id: string, error: string) {
      conversation.pendingMessages = conversation.pendingMessages.map((message) => (
        message.id === id
          ? { ...message, time: "发送失败", status: "failed", error }
          : message
      ));
    }
function failLocalMessage(id: string, error: string) {
      conversation.messages = conversation.messages.map((message) => (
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
        for (const block of messageDisplayBlocks(message)) {
          if (block.type === "toolCall" && block.toolCallId) ids.add(block.toolCallId);
        }
      }
      return ids;
    }
function shouldShowMessage(message: ChatMessage, pairedToolCallIds = new Set<string>()) {
      if (message.role === "tool" && message.toolCallId && pairedToolCallIds.has(message.toolCallId)) return false;
      if (message.role !== "assistant") return true;
      if (!isAssistantAbortMessage(message) && (message.errorMessage || message.stopReason === "error")) return true;
      if (messageDisplayBlocks(message).some((block) => block.type === "thinking" || block.type === "toolCall" || block.type === "image" || block.type === "video")) return true;
      return message.text.trim().length > 0;
    }
type AssistantBlocksProjection = {
      toolResults: Map<string, ChatMessage>;
      orderedBlocks: ChatMessageBlock[];
    };
function assistantBlockProjection(message: ChatMessage, settled = false): AssistantBlocksProjection {
      const blocks: readonly ChatMessageBlock[] = !settled && isStreamingConversationMessage(message)
        ? message.blocks?.length ? message.blocks : contentToMessageBlocks(message.content)
        : assistantRenderProjection.get().blocksByAssistantId.get(message.id) ?? messageDisplayBlocks(message);
      const toolResults = toolResultsByCallId.get();
      return { toolResults, orderedBlocks: mergeToolResultMediaBlocks(blocks, (toolCallId) => {
        const result = toolResults.get(toolCallId);
        return result ? messageDisplayBlocks(result) : undefined;
      }) };
    }
function assistantOrderedBlocks(message: ChatMessage): ChatMessageBlock[] {
      return assistantBlockProjection(message).orderedBlocks;
    }
function startStreamingDisplay() {
      if (conversation.isStreaming) return;
      conversation.isStreaming = true;
      conversation.expandedUserMessageId = null;
      resetStreamMetrics();
      liveAssistantMessage = null;
      streamDispatch({ type: "start" });
      conversation.streamStartedAt = Date.now();
      conversation.streamStatsUpdatedAt = Date.now();
      scheduleStreamStatsRefresh();
    }
function updateStreamingMessage(message: ChatMessage) {
      if (conversation.streamStartedAt === null) {
        conversation.streamStartedAt = Date.now();
      }
      streamDispatch({ type: "update", message });
      if (conversation.pendingMessages.length > 0) clearResolvedPendingMessages();
    }
function resetLiveAssistantMessage(value: unknown): ChatMessage | null {
      const message = normalizeEventMessage(value, "streaming-message", { cacheDisplayBlocks: false });
      if (!message || message.role !== "assistant") return null;
      liveAssistantBlocks.reset(isRecord(value) ? value.content : undefined);
      const entries = liveAssistantBlocks.snapshotEntries();
      const rawBlocks = entries.map(([, block]) => block);
      const projected = normalizeLiveAssistantBlocks(rawBlocks);
      liveAssistantMessage = { ...message, content: undefined, displayBlocks: undefined,
        blocks: projected };
      let activeTextIndex = -1;
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        if (entries[index]?.[1].type === "text") {
          activeTextIndex = entries[index]![0];
          break;
        }
      }
      const activeText = activeTextIndex >= 0 ? liveAssistantBlocks.getBlock(activeTextIndex) : null;
      const textProjection = liveAssistantText.reset(
        message.text,
        activeTextIndex >= 0 ? activeTextIndex : null,
        isRecord(activeText) && typeof activeText.text === "string" && activeText.text.length > 0
      );
      liveAssistantMessage.text = textProjection.text;
      return liveAssistantMessage;
    }
function applyLiveAssistantDelta(event: Record<string, unknown>): ChatMessage | null {
      const current = liveAssistantMessage;
      if (!current || current.role !== "assistant") return null;
      const type = typeof event.type === "string" ? event.type : "";
      if ((type === "done" || type === "error") && isRecord(event.message ?? event.error)) {
        return resetLiveAssistantMessage(event.message ?? event.error);
      }
      if (type === "start") return null;
      const contentIndex = Number(event.contentIndex);
      if (!Number.isSafeInteger(contentIndex) || contentIndex < 0) return current;
      const rawBlocks = liveAssistantBlocks.applyDelta(event);
      const content = liveAssistantBlocks.getBlock(contentIndex);
      const blocks = normalizeLiveAssistantBlocks(rawBlocks);
      const formattedText = type === "text_start" || type === "text_end" ? blocksToMessageText(blocks) : undefined;
      const textProjection = liveAssistantText.apply({
        type,
        contentIndex,
        delta: typeof event.delta === "string" ? event.delta : undefined,
        formattedText,
        blockHasText: isRecord(content) && typeof content.text === "string" && content.text.length > 0
      });
      liveAssistantMessage = { ...current, text: textProjection.text, content: undefined, blocks, displayBlocks: undefined };
      return liveAssistantMessage;
    }
function finishStreamingMessage(message?: ChatMessage | null) {
      if (message && message.role !== "user") {
        appendRuntimeMessage(message);
      }
      clearStreamingMessage();
    }
function endStreamingDisplay() {
      const startedAt = conversation.streamStartedAt;
      const turnKey = activeSettledTurnMeta.get()?.key;
      if (startedAt !== null && turnKey) {
        conversation.completedTurnDurations = {
          ...conversation.completedTurnDurations,
          [turnKey]: Math.max(0, Date.now() - startedAt)
        };
      }
      clearStreamingMessage();
      conversation.isStreaming = false;
      streamDispatch({ type: "end" });
      stopStreamStatsRefresh();
      conversation.streamStartedAt = null;
      conversation.streamStatsUpdatedAt = Date.now();
    }
function clearStreamingMessage() {
      liveAssistantMessage = null;
      liveAssistantBlocks.reset([]);
      liveAssistantText.reset("", null, false);
      streamDispatch({ type: "reset" });
    }
function streamDispatch(action: StreamAction) {
      conversation.streamState = streamReducer(action);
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
      conversation.streamCurrentChars = 0;
      conversation.streamLastSampleAt = now;
      conversation.streamLastSampleChars = 0;
      conversation.streamSpeedTps = null;
    }
function resetStreamMessageSample() {
      resetStreamMetrics();
    }
function recordStreamDelta(delta: string) {
      const now = Date.now();
      const chars = conversation.streamCurrentChars + delta.length;
      conversation.streamCurrentChars = chars;
      const deltaChars = Math.max(0, chars - conversation.streamLastSampleChars);
      const deltaSeconds = Math.max(0, (now - conversation.streamLastSampleAt) / 1000);
      if (deltaChars > 0 && deltaSeconds >= 0.15) {
        const latestTps = deltaChars / 4 / deltaSeconds;
        conversation.streamSpeedTps = conversation.streamSpeedTps === null
          ? latestTps
          : conversation.streamSpeedTps * 0.65 + latestTps * 0.35;
        conversation.streamLastSampleAt = now;
        conversation.streamLastSampleChars = chars;
      }
    }
function scheduleStreamStatsRefresh() {
      if (conversation.streamStatsTimer !== null) return;
      conversation.streamStatsTimer = window.setTimeout(() => {
        conversation.streamStatsTimer = null;
        conversation.streamStatsUpdatedAt = Date.now();
        if (conversation.streamCurrentChars === conversation.streamLastSampleChars && Date.now() - conversation.streamLastSampleAt > 1600) {
          conversation.streamSpeedTps = null;
        }
        if (conversation.isStreaming) scheduleStreamStatsRefresh();
      }, 300);
    }
function stopStreamStatsRefresh() {
      if (conversation.streamStatsTimer === null) return;
      window.clearTimeout(conversation.streamStatsTimer);
      conversation.streamStatsTimer = null;
      conversation.streamSpeedTps = null;
    }
function formatStreamingSpeed(value: number | null) {
      return value === null ? "" : `${value.toFixed(1)} t/s`;
    }
function applyTurnPlanResult(value: unknown) {
      const update = parseTurnPlanResult(value);
      if (!update) return;
      cancelTurnPlanClear();
      if (update.items.length === 0) {
        conversation.turnPlan = null;
        conversation.isTurnPlanExpanded = false;
        return;
      }
      conversation.turnPlan = { ...update, finished: false };
    }
function resetTurnPlanDisplay() {
      cancelTurnPlanClear();
      conversation.turnPlan = null;
      conversation.isTurnPlanExpanded = false;
    }
function finishTurnPlanDisplay() {
      if (!conversation.turnPlan) return;
      conversation.turnPlan = { ...conversation.turnPlan, finished: true };
      cancelTurnPlanClear();
      turnPlanClearTimer = window.setTimeout(() => {
        turnPlanClearTimer = null;
        conversation.turnPlan = null;
        conversation.isTurnPlanExpanded = false;
      }, 5000);
    }
function cancelTurnPlanClear() {
      if (turnPlanClearTimer === null) return;
      window.clearTimeout(turnPlanClearTimer);
      turnPlanClearTimer = null;
    }
function toggleTurnPlanExpanded() {
      conversation.isTurnPlanExpanded = !conversation.isTurnPlanExpanded;
    }
function turnPlanItemStateLabel(status: string) {
      if (status === "completed") return "已完成";
      if (status === "cancelled") return "已取消";
      if (status === "in_progress") return "进行中";
      return "待处理";
    }
function phaseLabel(phase: AgentPhase) {
      if (phase?.kind === "retrying") {
        conversation.streamStatsUpdatedAt;
        const seconds = Math.max(0, Math.ceil((phase.waitUntil - Date.now()) / 1000));
        return `服务暂时不可用，${seconds > 0 ? `${seconds} 秒后` : "正在"}重试（${phase.attempt}/${phase.maxAttempts}）`;
      }
      if (phase?.kind === "running_tools") {
        conversation.streamStatsUpdatedAt;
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
      if (phase?.kind === "waiting_model") {
        if (phase.stage === "payload_ready") return "请求已发送，等待模型响应...";
        if (phase.stage === "response_headers") return "模型服务已接收请求，等待内容...";
        if (phase.stage === "provider_first_event") return "模型正在准备回复...";
        if (phase.stage === "first_thinking_delta") return "模型正在组织回复...";
        return "等待模型回答...";
      }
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
      return toolResultsByCallId.get().get(toolCallId) ?? null;
    }
function toolCallPanelId(_message: ChatMessage, block: ToolCallMessageBlock) {
      return `tool:${block.toolCallId || block.toolName}`;
    }
function isToolCallBlockExpanded(message: ChatMessage, block: ToolCallMessageBlock) {
      return conversation.expandedToolMessageId === toolCallPanelId(message, block);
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
        conversation.streamStatsUpdatedAt;
        const active = conversation.agentPhase?.kind === "running_tools"
          ? conversation.agentPhase.tools.find((tool) => tool.id === block.toolCallId)
          : null;
        if (active) {
          const elapsed = Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000));
          return `${active.status === "cancelling" ? "正在取消" : "运行中"} · ${elapsed}s`;
        }
        return conversation.isStreaming ? "运行中" : "等待结果";
      }
      return toolActivityStatus(toolResultText(result), isToolMessageError(result));
    }
function assistantDisplayItems(message: ChatMessage, settled = false): AssistantDisplayItem[] {
      const projection = assistantBlockProjection(message, settled);
      return groupAssistantDisplayBlocks(projection.orderedBlocks.filter((block) => (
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
      const turnKey = completedAssistantProcessKey(message);
      if (turnKey === streamingAssistantTurnKey.get()) return streamingAssistantTurnProcessLayout.get();
      return assistantTurnProcessLayouts.get().get(turnKey) ?? null;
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
      return conversation.expandedCompletedProcessTurns[completedAssistantProcessKey(message)] === true;
    }
function toggleCompletedAssistantProcess(message: ChatMessage): void {
      const key = completedAssistantProcessKey(message);
      conversation.expandedCompletedProcessTurns = {
        ...conversation.expandedCompletedProcessTurns,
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
      const turnIsStreaming = conversation.isStreaming && activeSettledTurnMeta.get()?.key === turnKey;
      const durationMs = turnIsStreaming
        ? streamElapsedSeconds.get() * 1000
        : conversationTurnMeta(message)?.durationMs ?? conversation.completedTurnDurations[turnKey];
      const duration = formatTurnDuration(durationMs);
      return duration ? `已处理 ${duration}` : "已处理";
    }
function isAssistantProcessActive(message: ChatMessage, item: AssistantDisplayItem) {
      if (item.kind !== "processGroup" || !isStreamingConversationMessage(message)) return false;
      const items = assistantDisplayItems(message);
      return items.at(-1)?.key === item.key;
    }
function assistantProcessEntries(message: ChatMessage, item: AssistantDisplayItem, processActive = isAssistantProcessActive(message, item)): AssistantProcessViewEntry[] {
      if (item.kind !== "processGroup") return [];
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
      if (!result) return conversation.isStreaming ? "running" : "waiting";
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
      return Boolean(taskId && activeBackgroundMediaTaskIds.get().has(taskId));
    }
function conversationBlockView(message: ChatMessage, block: ChatMessageBlock, index: number): ConversationBlockView {
      return {
        block, index,
        mediaUrl: block.type === "image" ? messageImageSrc(block, workspace.activeProjectId, activeProject.get().path)
          : block.type === "video" ? messageVideoSrc(block, workspace.activeProjectId, activeProject.get().path) : "",
        referenceable: (block.type === "image" || block.type === "video") && canReferenceMediaBlock(block),
        language: block.type === "code" ? codeBlockLanguage(block) : "",
        copied: block.type === "code" && conversation.copiedCodeBlockId === codeBlockId(message, index)
      };
    }
const conversationMessageViews = computed<ConversationMessageView[]>(() => renderedConversationMessages.get().map(message => {
      const items = message.role === "assistant" ? assistantDisplayItems(message) : [];
      const completed = shouldShowCompletedAssistantProcess(message);
      const assistantItems: ConversationItemView[] = items.map((item, index) => {
        const common = { key: item.key, visible: shouldShowAssistantDisplayItem(message, index),
          divider: !hasCompletedAssistantProcess(message) && shouldShowAssistantReplyDividerForItems(items, index) };
        if (item.kind === "toolGroup") return { ...common, kind: "toolGroup", items: toolActivityItems(message, item.blocks) };
        if (item.kind === "processGroup") {
          const active = isStreamingConversationMessage(message) && items.at(-1)?.key === item.key;
          return { ...common, kind: "processGroup", active, entries: assistantProcessEntries(message, item, active) };
        }
        return { ...common, kind: "block", content: conversationBlockView(message, item.block, item.index) };
      });
      const flags = {
        "user-message": message.role === "user",
        "assistant-message": message.role !== "user",
        "tool-message": message.role === "tool",
        "system-message": message.role === "system",
        "compact-marker-message": isCompactMarker(message),
        "message-error": isAssistantMessageError(message),
        "message-pending": message.status === "pending",
        "message-failed": message.status === "failed",
        "message-virtualized": shouldVirtualizeMessage(message),
        "assistant-process-hidden-message": shouldHideAssistantProcessMessage(message),
        "streaming-message": isStreamingConversationMessage(message),
        "assistant-turn-continuation": isAssistantTurnContinuation(message),
        "assistant-turn-final": isAssistantTurnFinal(message),
        "active-user-message": isActiveUserMessage(message),
        "user-message-collapsible": isCollapsibleUserMessage(message),
        "user-message-expanded": isUserMessageExpanded(message)
      };
      return {
        message: { ...message },
        className: ["message", ...Object.entries(flags).filter(([, enabled]) => enabled).map(([name]) => name)].join(" "),
        blocks: message.role === "user" ? messageDisplayBlocks(message).map((block, index) => conversationBlockView(message, block, index)) : [],
        items: assistantItems,
        compact: isCompactMarker(message), compactText: isCompactMarker(message) ? compactMarkerText(message) : "",
        header: message.role === "tool" ? isToolMessageError(message) ? "工具失败" : "工具结果"
          : message.role === "system" ? systemMetaLabel(message) : shouldShowAssistantHeader(message) ? assistantTurnMetaLabel(message) : null,
        toolItems: message.role === "tool" ? toolMessageActivityItems(message) : [],
        completedProcess: completed ? { expanded: isCompletedAssistantProcessExpanded(message), label: completedAssistantProcessLabel(message) } : null,
        error: isAssistantMessageError(message) ? { title: assistantErrorTitle(message), detail: message.errorMessage || "PiAgent 返回了错误，但没有提供错误详情。" } : null,
        footer: message.role === "system" || shouldShowAssistantFooter(message) ? {
          label: message.role === "system" ? systemMetaLabel(message) : assistantTurnUsageLabel(message),
          speech: message.role === "assistant" && speechOutputAvailable.get() && Boolean(assistantSpeechText(message)),
          speaking: activeSpeechKey.get() === message.id
        } : null,
        copied: conversation.copiedMessageId === message.id,
        editable: message.role === "user" && canEditFromMessage(message), editDisabled: conversation.isStreaming || conversation.isStoppingGeneration,
        forkable: message.role === "user" && canForkFromMessage(message),
        collapsible: isCollapsibleUserMessage(message), expanded: isUserMessageExpanded(message)
      };
    }));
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
        expanded: conversation.expandedToolMessageId === message.id
      };
      return [item];
    }
function toggleToolActivity(id: string) {
      conversation.expandedToolMessageId = conversation.expandedToolMessageId === id ? null : id;
    }
function isActiveUserMessage(message: ChatMessage) {
      return conversation.isStreaming && message.role === "user" && message.id === latestVisibleUserMessageId.get();
    }
function shouldVirtualizeMessage(message: ChatMessage) {
      return virtualizedMessageIds.get().has(message.id);
    }
function isCollapsibleUserMessage(message: ChatMessage) {
      if (!isActiveUserMessage(message) || message.text.trim().length <= 180) return false;
      return !messageDisplayBlocks(message).some((block) => block.type === "image" || block.type === "video");
    }
function isUserMessageExpanded(message: ChatMessage) {
      return conversation.expandedUserMessageId === message.id;
    }
function toggleUserMessageExpansion(message: ChatMessage) {
      conversation.expandedUserMessageId = conversation.expandedUserMessageId === message.id ? null : message.id;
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
      const projectId = workspace.activeProjectId, agentId = agentWorkspace.activeId;
      const response = await fetch(`/api/models?projectId=${encodeURIComponent(workspace.activeProjectId)}`);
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
      if (workspace.activeProjectId !== projectId || agentWorkspace.activeId !== agentId) return;
      modelSettings.models = nextModels;
      const defaultModelId = data.defaultModel
        ? `${data.defaultModel.provider}:${data.defaultModel.modelId}`
        : "";
      if (!nextModels.some((model) => model.id === workspace.activeModelId)) {
        workspace.activeModelId = nextModels.some((model) => model.id === defaultModelId)
          ? defaultModelId
          : nextModels[0]?.id ?? "";
      }
      if (!nextModels.some((model) => model.id === workspace.sendModelId)) {
        workspace.sendModelId = workspace.activeModelId || defaultModelId || nextModels[0]?.id || "";
      }
      const preference = agentWorkspace.active?.model;
      if (preference?.mode === "select" && (conversation.isBlankSession || !conversation.activeSessionId)) {
        workspace.sendModelId = `${preference.provider}:${preference.modelId}`;
        workspace.sendThinkingLevel = (preference.thinking as SendThinkingLevelId | undefined) ?? "auto";
      }
      clampActiveThinkingLevel();
      clampSendThinkingLevel();
      restorePendingSessionComposerContext();
    }
async function loadResources() {
      const request = projectRequests.begin("loadResources");
      if (!workspace.activeProjectId) return;
      const projectId = workspace.activeProjectId;
      const response = await fetch(`/api/resources?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { resources?: ResourceItem[] };
      if (!request.current()) return;
      void loadApps(projectId);
      invalidateCapabilityCatalogCache();
      const previous = Object.fromEntries(extensionResources.get().map(resource => [resource.path, initialExtensionDraft(resource)]));
      extensionSettings.resources = data.resources ?? [];
      extensionSettings.extensionDrafts = refreshExtensionDrafts(previous,
        Object.fromEntries(extensionResources.get().map(resource => [resource.path, initialExtensionDraft(resource)])), extensionSettings.extensionDrafts);
      if (extensionResources.get().length === 0) {
        extensionSettings.selectedExtensionPath = "";
      } else if (!extensionResources.get().some((resource) => resource.path === extensionSettings.selectedExtensionPath)) {
        extensionSettings.selectedExtensionPath = extensionResources.get()[0].path;
      }
    }
async function loadSkills() {
      const request = projectRequests.begin("loadSkills");
      if (!workspace.activeProjectId) return;
      extensionSettings.isLoadingSkills = true;
      extensionSettings.skillError = "";
      try {
        const response = await fetch(`/api/skills?projectId=${encodeURIComponent(workspace.activeProjectId)}`);
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { skills?: SkillItem[] };
        if (!request.current()) return;
        invalidateCapabilityCatalogCache();
        extensionSettings.skills = data.skills ?? [];
        if (!extensionSettings.skills.some((skill) => skill.filePath === extensionSettings.selectedSkillPath)) {
          extensionSettings.selectedSkillPath = extensionSettings.skills[0]?.filePath ?? "";
        }
      } catch (error) {
        if (!request.current()) return;
        extensionSettings.skills = [];
        extensionSettings.selectedSkillPath = "";
        extensionSettings.skillError = error instanceof Error ? error.message : String(error);
      } finally {
        if (request.current()) extensionSettings.isLoadingSkills = false;
      }
    }
async function loadTools() {
      const request = projectRequests.begin("loadTools");
      const sid = conversation.activeSessionId;
      if (!sid || conversation.isBlankSession) {
        return;
      }
      try {
        const data = await sendAgentCommand<ToolEntry[] | { tools?: ToolEntry[] }>(sid, { type: "get_tools" });
        if (!request.current() || sid !== conversation.activeSessionId) return;
        const loadedTools = normalizeToolEntries(data);
        workspace.tools = loadedTools;
      } catch {
        if (request.current() && sid === conversation.activeSessionId) workspace.tools = [];
      }
    }
async function loadConfigSummary() {
      const request = projectRequests.begin("loadConfigSummary");
      if (!workspace.activeProjectId) return;
      const projectId = workspace.activeProjectId, policyRevision = executionPolicyRevision;
      const response = await fetch(`/api/config-summary?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as ConfigSummary;
      if (!request.current()) return;
      const preservePolicy = workspace.executionPolicyDirty || policyRevision !== executionPolicyRevision;
      const previousPolicy = workspace.configSummary;
      workspace.configSummary = data;
      if (preservePolicy && previousPolicy) workspace.configSummary = { ...data, executionMode: previousPolicy.executionMode, approvalMode: previousPolicy.approvalMode, approvalTimeoutMs: previousPolicy.approvalTimeoutMs };
      if (preservePolicy && previousPolicy) {
        workspace.executionMode = previousPolicy.executionMode;
      } else {
        workspace.executionMode = data.executionMode;
      }
      if (!preservePolicy) {
        workspace.approvalMode = data.approvalMode;
        workspace.approvalTimeoutMs = data.approvalTimeoutMs;
      }
    }
async function loadPromptFiles() {
      const request = projectRequests.begin("loadPromptFiles");
      if (!workspace.activeProjectId) return;
      const response = await fetch(`/api/prompt-files?projectId=${encodeURIComponent(workspace.activeProjectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { files?: PromptFile[] };
      if (!request.current()) return;
      workspace.promptFiles = data.files ?? [];
    }








async function loadRuntimeState(options: {
      updateSystemPrompt?: boolean;
      preserveTransientState?: boolean;
      sessionId?: string;
      viewRevision?: number;
      guard?: () => boolean;
      deferStreamingState?: boolean;
    } = {}): Promise<AgentState | null> {
      const requestSessionId = options.sessionId ?? conversation.activeSessionId;
      const requestViewRevision = options.viewRevision ?? runtimeViewRevision;
      if (!requestSessionId || conversation.isBlankSession) {
        if (runtimeViewRevision === requestViewRevision && !options.preserveTransientState) {
          conversation.agentState = null;
          conversation.sessionStats = null;
          if (options.updateSystemPrompt) conversation.systemPrompt = null;
          endStreamingDisplay();
          conversation.isCompacting = false;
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
          conversation.agentState = null;
          conversation.sessionStats = null;
          if (options.updateSystemPrompt) conversation.systemPrompt = null;
          if (!options.deferStreamingState) { endStreamingDisplay(); conversation.isCompacting = false; }
        }
        return null;
      }
      const data = agent.state;
      conversation.agentState = data;
      workspace.contextPruningStats = workspace.compressOldToolResults ? readContextPruningStats(data.contextPruning) : null;
      conversation.sessionStats = data.sessionStats ?? null;
      if (options.updateSystemPrompt) {
        conversation.systemPrompt = typeof data.systemPrompt === "string" ? data.systemPrompt : null;
      }
      const preserveSendModel = conversation.isStreaming || data.isStreaming;
      if (!options.deferStreamingState) {
        conversation.isStreaming = data.isStreaming;
        conversation.isCompacting = data.isCompacting;
      }
      if (isThinkingLevelId(data.thinkingLevel)) {
        workspace.activeThinkingLevel = data.thinkingLevel;
        if (composerModelSelectionRevision === requestModelSelectionRevision && !preserveSendModel) {
          workspace.sendThinkingLevel = data.thinkingLevel;
        }
      }
      if (data.model?.id) {
        const model = modelSettings.models.find((item) => item.provider === data.model?.provider && item.modelId === data.model?.id);
        if (model && composerModelSelectionRevision === requestModelSelectionRevision) {
          const selection = reconcileRuntimeModelSelection({
            activeModelId: workspace.activeModelId,
            sendModelId: workspace.sendModelId
          }, model.id, preserveSendModel);
          workspace.activeModelId = selection.activeModelId;
          workspace.sendModelId = selection.sendModelId;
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
      workspace.contextPruningStats = null;
      runtimeViewRevision += 1;
      stopGenerationRevision += 1;
      contextLoadRevision += 1;
      cancelBackgroundMessageLoad();
      conversation.eventSource?.close();
      conversation.eventSource = null;
      eventSourceSessionId = null;
      eventSourceViewRevision = -1;
      if (workspace.refreshTimer !== null) {
        window.clearTimeout(workspace.refreshTimer);
        workspace.refreshTimer = null;
      }
      conversation.agentState = null;
      conversation.sessionStats = null;
      conversation.sessionTree = [];
      conversation.activeLeafId = null;
      conversation.pendingEditTargetId = null;
      conversation.carryBranchSummary = false;
      conversation.systemPrompt = null;
      conversation.agentPhase = null;
      endStreamingDisplay();
      settleGenerationStop();
      conversation.isSubmittingPrompt = false;
      conversation.isStreaming = false;
      conversation.isCompacting = false;
      conversation.isLoadingEarlierMessages = false;
      conversation.isPreservingMessageScroll = false;
      conversation.expandedCompletedProcessTurns = {};
      conversation.completedTurnDurations = {};
      resetTurnPlanDisplay();
    }
function isCurrentConversationView(sessionId: string, viewRevision: number): boolean {
      return runtimeViewRevision === viewRevision && conversation.activeSessionId === sessionId;
    }
function isCurrentRuntimeView(sessionId: string, viewRevision: number): boolean {
      return runtimeViewRevision === viewRevision
        && conversation.activeSessionId === sessionId
        && !conversation.isBlankSession;
    }
function isCurrentProjectView(projectId: string, viewRevision: number): boolean {
      return runtimeViewRevision === viewRevision && workspace.activeProjectId === projectId;
    }
async function loadSessionTree(sessionId = conversation.activeSessionId, viewRevision = runtimeViewRevision) {
      if (conversation.isBlankSession) {
        conversation.sessionTree = [];
        conversation.activeLeafId = null;
        conversation.systemPrompt = null;
        return;
      }

      const sid = sessionId;
      if (!sid) {
        conversation.sessionTree = [];
        conversation.activeLeafId = null;
        conversation.systemPrompt = null;
        return;
      }

      try {
        const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(sid)}?view=tree`, projectIdForSession(sid)));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as { tree?: SessionTreeNode[]; leafId?: string | null };
        if (!isCurrentRuntimeView(sid, viewRevision)) return;
        conversation.sessionTree = data.tree ?? [];
        conversation.activeLeafId = typeof data.leafId === "string" ? data.leafId : null;
      } catch {
        if (!isCurrentRuntimeView(sid, viewRevision)) return;
        conversation.sessionTree = [];
        conversation.activeLeafId = null;
      }
    }
function connectEvents(sessionId = conversation.activeSessionId, force = false) {
      if (!sessionId || sessionId !== conversation.activeSessionId || conversation.isBlankSession) return;
      const viewRevision = runtimeViewRevision;
      const current = conversation.eventSource;
      if (!force && current && current.readyState !== EventSource.CLOSED
        && eventSourceSessionId === sessionId && eventSourceViewRevision === viewRevision) return;
      conversation.eventSource?.close();
      const source = new EventSource(eventStreamUrl(sessionId, projectIdForSession(sessionId), lastEventSeqBySession.get(sessionViewKey(sessionId)) ?? 0, eventStreamIds.get(sessionViewKey(sessionId)), agentWorkspace.activeId));
      conversation.eventSource = source;
      eventSourceSessionId = sessionId;
      eventSourceViewRevision = viewRevision;
      lastEventReceivedAt = Date.now();
      lastRuntimeProgressAt = Date.now();
      source.onopen = () => {
        if (conversation.eventSource !== source) return;
        if (conversation.activeSessionId !== sessionId) return;
        lastEventReceivedAt = Date.now();
      };
      source.onmessage = (event) => {
        if (conversation.eventSource !== source || conversation.activeSessionId !== sessionId) return;
        lastEventReceivedAt = Date.now();
        handlePiAgentEvent(event, sessionId, viewRevision);
      };
      source.addEventListener("error", () => {
        if (conversation.eventSource !== source || conversation.activeSessionId !== sessionId) return;
        if (conversation.isStreaming) {
          source.close();
          conversation.eventSource = null;
          eventSourceSessionId = null;
          eventSourceViewRevision = -1;
          window.setTimeout(() => {
            if (runtimeViewRevision === viewRevision && conversation.isStreaming && conversation.activeSessionId === sessionId) connectEvents(sessionId);
          }, 1000);
        } else {
          workspace.notice = "PiAgent 事件通道已断开。";
        }
      });
    }
async function reconcileChatEvents(sessionId = conversation.activeSessionId, viewRevision = runtimeViewRevision, force = false) {
      const key = `${viewRevision}:${sessionId}`;
      if (reconcilingEvents === key || !sessionId || conversation.isBlankSession || conversation.isLoadingMessages) return;
      if (!force && Date.now() < nextRuntimeReconcileAt) return;
      reconcilingEvents = key;
      const progressAtStart = lastRuntimeProgressAt;
      let cooldownMs = 15_000;
      nextRuntimeReconcileAt = Date.now() + cooldownMs;
      try {
        // The stream can open before the prompt POST finishes. Do not treat
        // that earlier idle state as the completion of the pending turn.
        if (pendingPromptSubmission?.viewRevision === viewRevision) await pendingPromptSubmission.promise;
        if (!isCurrentRuntimeView(sessionId, viewRevision) || conversation.isSubmittingPrompt) return;
        const cursor = lastEventSeqBySession.get(sessionViewKey(sessionId));
        const streamId = eventStreamIds.get(sessionViewKey(sessionId));
        const current = () => isCurrentRuntimeView(sessionId, viewRevision) && !conversation.isSubmittingPrompt && cursor === lastEventSeqBySession.get(sessionViewKey(sessionId)) && streamId === eventStreamIds.get(sessionViewKey(sessionId));
        const state = await loadRuntimeState({ sessionId, viewRevision, updateSystemPrompt: true, preserveTransientState: true, deferStreamingState: true, guard: current });
        if (!current() || state?.isStreaming || state?.isCompacting) return;
        const page = await loadMessages(workspace.sessions.find(session => session.id === sessionId), {
          deferApply: true, viewRevision, guard: current, signal: AbortSignal.timeout(15_000)
        });
        if (!current()) return;
        if (!page) { cooldownMs = 2000; return; }
        applyMessagePage(page, "replace", true); clearResolvedPendingMessages();
        const lifecycleKey = lifecycleKeyBySession.get(sessionViewKey(sessionId));
        if (lifecycleKey) finalizedLifecycleKeyBySession.set(sessionViewKey(sessionId), lifecycleKey);
        conversation.agentPhase = null; conversation.isCompacting = false;
        finishTurnPlanDisplay(); endStreamingDisplay(); settleGenerationStop();
        if (!force) connectEvents(sessionId, true);
      } catch {
        cooldownMs = 2000;
      }
      finally {
        if (lastRuntimeProgressAt === progressAtStart) nextRuntimeReconcileAt = Date.now() + cooldownMs;
        if (reconcilingEvents === key) reconcilingEvents = null;
      }
    }
function resumeChatEvents() {
      if (document.visibilityState === "hidden" || !conversation.activeSessionId || conversation.isBlankSession) return;
      if (!conversation.eventSource || conversation.eventSource.readyState === EventSource.CLOSED) {
        connectEvents();
        return;
      }
      if (Date.now() - lastEventReceivedAt > 25_000) {
        connectEvents(conversation.activeSessionId, true);
        return;
      }
      void reconcileChatEvents();
    }
let chatEventWatchdog: number | undefined;
lifecycle.start(() => { chatEventWatchdog = window.setInterval(() => {
      if (!(conversation.isStreaming || conversation.isCompacting)) return;
      const source = conversation.eventSource;
      if (!source || source.readyState === EventSource.CLOSED || Date.now() - lastRuntimeProgressAt > 3_000) resumeChatEvents();
    }, 1000); });
lifecycle.start(()=>{window.addEventListener("online", resumeChatEvents);});
lifecycle.start(()=>{window.addEventListener("pageshow", resumeChatEvents);});
lifecycle.start(()=>{document.addEventListener("visibilitychange", resumeChatEvents);});
function handlePiAgentEvent(event: Event, sessionId = conversation.activeSessionId, viewRevision = runtimeViewRevision) {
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
      if (data.type === "connected" && data.replayReset === true) void reconcileChatEvents(sessionId, viewRevision, true);
      if (!processEvent) return;
      lastRuntimeProgressAt = Date.now();
      nextRuntimeReconcileAt = 0;
      conversation.agentPhase = transitionAgentPhase(conversation.agentPhase, data, Date.now(), turnPlanToolName);

      switch (data.type) {
        case "context_pruning":
          workspace.contextPruningStats = workspace.compressOldToolResults ? readContextPruningStats(data.stats) : null;
          break;
        case "session_file_changed":
          if (data.sessionId !== conversation.activeSessionId) break;
          if (data.cleared === true) {
            resetRuntimeView();
            conversation.messages = []; resetMessageWindow(); conversation.pendingMessages = [];
            connectEvents(sessionId);
            break;
          }
          if (conversation.isStreaming) {
            break;
          } else {
            void refreshActiveRuntime({ mergeMessages: true });
          }
          break;
        case "agent_start":
          lifecycleKeyBySession.set(sessionViewKey(sessionId), `${sessionId}:${typeof data.eventSeq === "number" ? data.eventSeq : Date.now()}`);
          resetTurnPlanDisplay();
          startStreamingDisplay();
          break;
        case "agent_end": {
          appendLatestAgentEndMessage(data.messages);
          break;
        }
          break;
        case "agent_settled": {
          const lifecycleKey = lifecycleKeyBySession.get(sessionViewKey(sessionId)) ?? `${sessionId}:terminal`;
          if (finalizedLifecycleKeyBySession.get(sessionViewKey(sessionId)) === lifecycleKey) break;
          finalizedLifecycleKeyBySession.set(sessionViewKey(sessionId), lifecycleKey);
          const fallbackMessages = [...conversation.messages];
          // The live user and assistant messages have already been appended to
          // the local window before `agent_settled`, so messageWindowTotal is
          // already inclusive of this turn. Adding them again made the ready
          // check impossible and left the local user without its entryId until
          // a full page refresh.
          const minimumMessageCount = Math.max(conversation.messageWindowTotal, fallbackMessages.length);
          finishTurnPlanDisplay();
          endStreamingDisplay();
          settleGenerationStop();
          void refreshRuntimeAfterAgentEnd(minimumMessageCount, fallbackMessages, sessionId, runtimeViewRevision);
          if (workspace.isRightPanelVisible && workspace.rightPanelTab === "review") void refreshGitReview();
          break;
        }
        case "message_start":
          if (isRecord(data.message) && data.message.role === "assistant") {
            resetStreamMessageSample();
            resetLiveAssistantMessage(data.message);
          }
          if (isMediaTaskCustomMessage(data.message)) break;
          if (isRecord(data.message) && data.message.role === "system") break;
          break;
        case "message_update": {
          const assistantEvent = data.assistantMessageEvent;
          const partial = isRecord(assistantEvent) && isRecord(assistantEvent.partial)
            ? assistantEvent.partial
            : null;
          if (data.assistantDelta && isRecord(assistantEvent)) {
            const updated = applyLiveAssistantDelta(assistantEvent);
            if (updated) {
              if ((assistantEvent.type === "text_delta" || assistantEvent.type === "thinking_delta") && typeof assistantEvent.delta === "string") {
                recordStreamDelta(assistantEvent.delta);
              }
              updateStreamingMessage(updated);
            }
            break;
          }
          const msg = partial ?? data.message;
          if (isRecord(msg) && msg.role === "assistant") {
            resetStreamMessageSample();
            const updated = resetLiveAssistantMessage(msg);
            if (updated) updateStreamingMessage(updated);
          }
          break;
        }
        case "message_end": {
          if (isRecord(data.message) && data.message.role === "system") break;
          const completed = normalizeEventMessage(data.message, `stream-${Date.now()}`);
          clearStreamingMessage();
          if (completed && (completed.role !== "user" || data.sessionSource === "channel" || hasMatchingPendingMessage(completed))) {
            appendRuntimeMessage(completed);
          }
          break;
        }
        case "tool_execution_start": {
          if (data.toolName === turnPlanToolName) break;
          break;
        }
        case "tool_execution_update": {
          if (data.toolName === turnPlanToolName) break;
          break;
        }
        case "tool_execution_end": {
          if (data.toolName === turnPlanToolName) {
            applyTurnPlanResult(data.result);
            break;
          }
          break;
        }
        case "auto_retry_start":
        case "auto_retry_end":
        case "model_request_stage":
          break;
        case "compaction_start":
        case "auto_compaction_start":
          conversation.isCompacting = true;
          clearCompactError();
          setCompactStatus("正在总结...", "working");
          workspace.notice = "正在总结会话...";
          break;
        case "summarization_retry_scheduled": {
          if (!conversation.isCompacting) break;
          const attempt = typeof data.attempt === "number" ? data.attempt : undefined;
          const maxAttempts = typeof data.maxAttempts === "number" ? data.maxAttempts : undefined;
          const progress = attempt !== undefined && maxAttempts !== undefined ? `（${attempt}/${maxAttempts}）` : "";
          setCompactStatus(`总结请求暂时失败，等待重试${progress}`, "working");
          workspace.notice = `总结请求暂时失败，正在等待重试${progress}。`;
          break;
        }
        case "summarization_retry_attempt_start":
          if (data.source !== "compaction" || !conversation.isCompacting) break;
          setCompactStatus("正在重试总结...", "working");
          workspace.notice = "正在重试总结会话...";
          break;
        case "summarization_retry_finished":
          break;
        case "compaction_end":
        case "auto_compaction_end":
          conversation.isCompacting = false;
          if (typeof data.errorMessage === "string" && data.errorMessage.trim()) {
            showCompactError(data.errorMessage);
            setCompactStatus("总结失败", "error");
            workspace.notice = `总结失败：${data.errorMessage}`;
          } else if (data.aborted) {
            setCompactStatus("已停止总结", "success", true);
            workspace.notice = "已停止总结。";
          } else {
            clearCompactError();
            setCompactStatus("已总结", "success", true);
            workspace.notice = "已总结会话。";
            void refreshActiveRuntime({
              mergeMessages: true,
              forceReloadMessages: conversation.pendingMessages.length > 0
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
          const previous = eventStreamIds.get(sessionViewKey(sessionId));
          if (data.replayReset || previous && previous !== data.eventStreamId || typeof data.latestEventSeq === "number" && (lastEventSeqBySession.get(sessionViewKey(sessionId)) ?? 0) > data.latestEventSeq) {
            lastEventSeqBySession.set(sessionViewKey(sessionId), 0);
            lifecycleKeyBySession.delete(sessionViewKey(sessionId)); finalizedLifecycleKeyBySession.delete(sessionViewKey(sessionId));
          }
          eventStreamIds.set(sessionViewKey(sessionId), data.eventStreamId);
        }
        if (!lastEventSeqBySession.has(sessionViewKey(sessionId))) lastEventSeqBySession.set(sessionViewKey(sessionId), 0);
        return false;
      }
      if (data.type === "heartbeat") return false;
      const seq = typeof data.eventSeq === "number" ? data.eventSeq : undefined;
      if (seq === undefined) return true;
      const lastSeq = lastEventSeqBySession.get(sessionViewKey(sessionId)) ?? 0;
      if (seq <= lastSeq) return false;
      lastEventSeqBySession.set(sessionViewKey(sessionId), seq);
      return true;
    }
function appendLatestAgentEndMessage(value: unknown): boolean {
      if (!Array.isArray(value)) return false;
      for (let index = value.length - 1; index >= 0; index -= 1) {
        const message = normalizeEventMessage(value[index], `agent-end-${Date.now()}-${index}`);
        if (!message || message.role === "user") continue;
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
      const preserveTransientState =
        conversation.messages.length > 0 ||
        conversation.pendingMessages.length > 0 ||
        conversation.isStreaming ||
        conversation.streamState.streamingMessage !== null;
      await loadRuntimeState({
        updateSystemPrompt: true,
        preserveTransientState,
        sessionId,
        viewRevision
      });
      if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
      const targetSession = workspace.sessions.find((session) => session.id === sessionId);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const page = await loadMessages(targetSession, {
          preserveDisplayIds: true,
          deferApply: true,
          viewRevision,
          guard: () => isCurrentRuntimeView(sessionId, viewRevision)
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
      sessionId?: string;
      viewRevision?: number;
    } = {}) {
      const requestSessionId = options.sessionId ?? conversation.activeSessionId;
      const requestViewRevision = options.viewRevision ?? runtimeViewRevision;
      if (!requestSessionId || !isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      const preserveTransientState =
        options.mergeMessages === true &&
        (conversation.messages.length > 0 || conversation.pendingMessages.length > 0 || conversation.isStreaming || conversation.streamState.streamingMessage !== null);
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
        (conversation.messages.length === 0 &&
          conversation.pendingMessages.length === 0 &&
          !conversation.isStreaming &&
          !conversation.streamState.streamingMessage);
      let sessionTreeLoaded = false;
      if (conversation.isBlankSession) {
        conversation.messages = [];
        resetMessageWindow();
      } else if (shouldReloadMessages) {
        const targetSession = workspace.sessions.find((session) => session.id === requestSessionId);
        const page = await loadMessages(targetSession, {
          preserveDisplayIds: options.mergeMessages === true,
          viewRevision: requestViewRevision,
          guard: () => isCurrentRuntimeView(requestSessionId, requestViewRevision)
        });
        sessionTreeLoaded = page !== null;
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      } else if (
        !conversation.isStreaming &&
        runtimeMessageCount !== null &&
        runtimeMessageCount > conversation.messages.length
      ) {
        endStreamingDisplay();
        conversation.agentPhase = null;
        const page = await loadMessages(workspace.sessions.find((session) => session.id === requestSessionId), {
          viewRevision: requestViewRevision,
          guard: () => isCurrentRuntimeView(requestSessionId, requestViewRevision)
        });
        sessionTreeLoaded = page !== null;
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      }
      if (!sessionTreeLoaded) await loadSessionTree(requestSessionId, requestViewRevision);
      if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
      if (workspace.activeProjectId) {
        const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(workspace.activeProjectId)}`);
        if (response.ok && isCurrentRuntimeView(requestSessionId, requestViewRevision)) {
          const data = (await response.json()) as { sessions: Session[] };
          if (!isCurrentRuntimeView(requestSessionId, requestViewRevision)) return null;
          workspace.sessions = mergeSessionLists(workspace.sessions, data.sessions, workspace.activeProjectId);
        }
      }
      return null;
    }
async function selectRuntimeSession(sessionId: string, sessionFile?: string) {
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      conversation.systemPrompt = null;
      conversation.isBlankSession = false;
      conversation.blankSessionId = "";
      conversation.activeSessionId = sessionId;
      pendingSessionComposerContext = null;
      conversation.pendingEditTargetId = null;
      conversation.messages = [];
      resetMessageWindow();
      conversation.pendingMessages = [];
      const viewRevision = runtimeViewRevision;
      await loadRuntimeState({ sessionId, viewRevision });
      if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
      const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(workspace.activeProjectId)}`);
      if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
      if (response.ok) {
        const data = (await response.json()) as { sessions: Session[] };
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        workspace.sessions = mergeSessionLists(workspace.sessions, data.sessions, workspace.activeProjectId);
      }

      const targetSession =
        workspace.sessions.find((session) => session.id === sessionId) ??
        (sessionFile ? workspace.sessions.find((session) => session.path?.toLowerCase() === sessionFile.toLowerCase()) : undefined);
      conversation.activeSessionId = targetSession?.id ?? sessionId;
      const resolvedSessionId = conversation.activeSessionId;
      const page = await loadMessages(targetSession, { viewRevision });
      if (!isCurrentRuntimeView(resolvedSessionId, viewRevision)) return;
      if (!page) {
        await loadSessionTree(resolvedSessionId, viewRevision);
        if (!isCurrentRuntimeView(resolvedSessionId, viewRevision)) return;
      }
      connectEvents(conversation.activeSessionId);
    }
async function selectProject(projectId: string) {
      if (workspace.activeSettingsPage && !await closeSettingsPage()) return;
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      workspace.activeProjectId = projectId;
      conversation.selectedCapabilities = [];
      workspace.capabilities = [];
      modelSettings.capabilityCatalogProjectId = "";
      capabilityCatalogRevision += 1;
      modelSettings.capabilitySearch = "";
      workspace.fileTreeRefreshKey += 1;
      storeActiveProjectId(projectId);
      workspace.gitReviewSummary = null;
      workspace.gitReviewError = "";
      void refreshGitReview(projectId);
      conversation.isBlankSession = false;
      conversation.blankSessionId = "";
      conversation.activeSessionId = "";
      conversation.pendingMessages = [];
      workspace.projectFiles = [];
      workspace.sessions = [];
      conversation.messages = [];
      resetMessageWindow();
      workspace.expandedProjectFilePaths = {};
      workspace.isProjectMenuOpen = false;
      workspace.isCustomProjectOpen = false;
      workspace.editingProjectId = null;
      workspace.notice = "正在切换项目...";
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
        await agentWorkspace.load(projectId);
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
          targetSession && !conversation.isBlankSession ? loadMessages(targetSession) : Promise.resolve()
        ]);
        if (workspace.activeProjectId !== projectId) return;
        workspace.notice = "已切换项目。";
      } catch (error) {
        workspace.notice = `切换项目失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
async function selectProjectAgent(id: string): Promise<void> {
      if (workspace.activeSettingsPage && !await closeSettingsPage()) return;
      const projectId = workspace.activeProjectId;
      const oldKey = `${projectId}:${agentWorkspace.activeId}`;
      agentViewState.set(oldKey, { sessionId: conversation.activeSessionId, draft: captureComposerDraft(false), modelId: workspace.sendModelId, thinking: workspace.sendThinkingLevel, scroll: conversationScroll.capturePosition() });
      while (agentViewState.size > 100) agentViewState.delete(agentViewState.keys().next().value!);
      resetRuntimeView();
      agentWorkspace.remember(id);
      conversation.activeSessionId = ""; conversation.isBlankSession = false; conversation.blankSessionId = "";
      workspace.sessions = []; conversation.messages = []; conversation.pendingMessages = []; resetMessageWindow();
      conversation.draft = ""; conversation.attachments = []; conversation.selectedCapabilities = [];
      workspace.isProjectMenuOpen = false; closeSidebarDrawer();
      const state = agentViewState.get(`${projectId}:${id}`), revision = runtimeViewRevision;
      try {
        const target = await loadProjectSessions(projectId, false);
        if (!isCurrentProjectView(projectId, revision) || agentWorkspace.activeId !== id) return;
        const previous = state && workspace.sessions.find(session => session.id === state.sessionId);
        if (previous) await selectSession(previous.id);
        else if (target) await selectSession(target.id);
        else enterBlankSession();
        if (agentWorkspace.activeId !== id || workspace.activeProjectId !== projectId) return;
        if (state) applyComposerDraft(state.draft);
        if (previous && state) {
          const restoredRevision = runtimeViewRevision;
          scrollAfterRender(() => {
            if (runtimeViewRevision === restoredRevision && agentWorkspace.activeId === id && workspace.activeProjectId === projectId) conversationScroll.restorePosition(state.scroll);
          });
        }
        const model = agentWorkspace.active?.model;
        if (state) { workspace.sendModelId = state.modelId; workspace.sendThinkingLevel = state.thinking; }
        else if (model?.mode === "select") { workspace.sendModelId = `${model.provider}:${model.modelId}`; workspace.sendThinkingLevel = (model.thinking as SendThinkingLevelId | undefined) ?? "auto"; }
        else { workspace.sendModelId = ""; workspace.sendThinkingLevel = "auto"; }
      } catch (error) { if (agentWorkspace.activeId === id) workspace.notice = `切换 Agent 失败：${error instanceof Error ? error.message : String(error)}`; }
    }
function toggleProjectMenu() {
      workspace.isProjectMenuOpen = !workspace.isProjectMenuOpen;
      if (!workspace.isProjectMenuOpen) {
        closeProjectMenu();
      }
    }
function closeProjectMenu() {
      workspace.isProjectMenuOpen = false;
      workspace.isCustomProjectOpen = false;
      workspace.deletingProjectId = null;
      workspace.editingProjectId = null;
      workspace.customProjectMode = null;
      workspace.customProjectError = "";
    }
async function openDefaultProject() {
      workspace.isCustomProjectOpen = true;
      workspace.customProjectMode = "default";
      workspace.editingProjectId = null;
      workspace.deletingProjectId = null;
      workspace.newProjectName = "";
      workspace.customProjectPath = "";
      workspace.customProjectError = "";
      workspace.isCreatingDefaultProject = true;
      workspace.notice = "正在生成默认工作目录...";
      try {
        const response = await fetch("/api/default-cwd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ permissionProjectId: workspace.activeProjectId })
        });
        const data = (await response.json()) as { cwd?: string; error?: string };
        if (!response.ok || !data.cwd) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        workspace.customProjectPath = data.cwd;
        workspace.notice = "已生成默认工作目录，填写助手名称后添加。";
      } catch (error) {
        workspace.customProjectError = `生成默认目录失败：${error instanceof Error ? error.message : String(error)}`;
        workspace.notice = workspace.customProjectError;
      } finally {
        workspace.isCreatingDefaultProject = false;
        void lifecycle.afterRender(() => {
          workspace.customProjectInput?.focus();
          workspace.customProjectInput?.select();
        });
      }
    }
async function refreshProjectFiles() {
      if (!workspace.activeProjectId) return;
      if (workspace.isRefreshingFiles) return;
      await loadProjectFiles(workspace.activeProjectId, true);
      workspace.fileTreeRefreshKey += 1;
    }
function handleFileWorkspaceChanged(reloaded = false) {
      workspace.fileTreeRefreshKey += 1;
      void loadApps();
      if (reloaded) void refreshRuntimeAfterFileReload();
    }
function openCustomProject() {
      workspace.isCustomProjectOpen = true;
      workspace.customProjectMode = "custom";
      workspace.editingProjectId = null;
      workspace.deletingProjectId = null;
      workspace.newProjectName = "";
      workspace.customProjectPath = "";
      workspace.customProjectError = "";
      void lifecycle.afterRender(() => {
        workspace.customProjectInput?.focus();
      });
    }
function cancelCustomProject() {
      workspace.isCustomProjectOpen = false;
      workspace.customProjectMode = null;
      workspace.newProjectName = "";
      workspace.customProjectPath = "";
      workspace.customProjectError = "";
    }
async function applyCustomProject() {
      const name = workspace.newProjectName.trim();
      const path = workspace.customProjectPath.trim();
      workspace.customProjectError = "";
      if (!name) {
        workspace.customProjectError = "先填写助手名称。";
        workspace.notice = workspace.customProjectError;
        return;
      }
      if (!path) {
        workspace.customProjectError = "先填写工作目录。";
        workspace.notice = workspace.customProjectError;
        return;
      }

      const validateResponse = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path })
      });
      const validateData = (await validateResponse.json()) as { cwd?: string; error?: string };
      if (!validateResponse.ok || !validateData.cwd) {
        workspace.customProjectError = validateData.error ?? "目录校验失败。";
        workspace.notice = workspace.customProjectError;
        return;
      }

      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: validateData.cwd, name, permissionProjectId: workspace.activeProjectId })
      });
      const projectData = (await response.json().catch(() => ({}))) as { project?: Project; error?: string };
      if (!response.ok) {
        workspace.customProjectError = projectData.error ?? "添加助手失败。";
        workspace.notice = workspace.customProjectError;
        return;
      }
      if (!projectData.project) {
        workspace.customProjectError = "添加助手失败。";
        workspace.notice = workspace.customProjectError;
        return;
      }
      const project = projectData.project;
      workspace.projects = [project, ...workspace.projects.filter((item) => item.id !== project.id)];
      workspace.isProjectMenuOpen = false;
      workspace.isCustomProjectOpen = false;
      workspace.customProjectMode = null;
      workspace.newProjectName = "";
      workspace.customProjectPath = "";
      await selectProject(project.id);
      workspace.notice = "已添加并切换助手。";
    }
function startRenameProject(project: Project) {
      if (!canManageProjects.get()) return;
      workspace.editingProjectId = project.id;
      workspace.deletingProjectId = null;
      workspace.isCustomProjectOpen = false;
      workspace.projectNameDraft = project.name;
      void lifecycle.afterRender(() => {
        const input = document.querySelector<HTMLInputElement>(".project-rename-input");
        input?.focus();
        input?.select();
      });
    }
function cancelRenameProject() {
      workspace.editingProjectId = null;
      workspace.projectNameDraft = "";
    }
function startDeleteProject(project: Project) {
      workspace.deletingProjectId = project.id;
      workspace.editingProjectId = null;
      workspace.isCustomProjectOpen = false;
    }
function cancelDeleteProject() {
      workspace.deletingProjectId = null;
    }
async function confirmDeleteProject(projectId: string, mode: ProjectDeleteMode) {
      const wasActiveProject = projectId === workspace.activeProjectId;
      workspace.deletingProjectId = null;
      try {
        const response = await fetch("/api/project-delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, mode, permissionProjectId: workspace.activeProjectId })
        });
        const data = (await response.json().catch(() => ({}))) as { projects?: Project[]; error?: string };
        if (!response.ok || !data.projects) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        workspace.projects = data.projects;
        workspace.isProjectMenuOpen = false;

        const activeProjectStillExists = workspace.projects.some((project) => project.id === workspace.activeProjectId);
        if (wasActiveProject || !activeProjectStillExists) {
          const nextProjectId = workspace.projects[0]?.id ?? "";
          if (nextProjectId) {
            await selectProject(nextProjectId);
          } else {
            workspace.activeProjectId = "";
            storeActiveProjectId("");
            resetRuntimeView();
            conversation.activeSessionId = "";
            workspace.sessions = [];
            workspace.projectFiles = [];
            conversation.messages = [];
            resetMessageWindow();
          }
        }

        workspace.notice = mode === "deleteData" ? "已完全删除项目。" : "已删除项目，数据已保留。";
      } catch (error) {
        workspace.notice = `删除项目失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const clickedProjectPicker = Boolean(workspace.projectPicker?.contains(target));

      if (workspace.editingProjectId && !target.closest(".project-rename-input")) {
        void applyRenameProject();
      }

      if (workspace.renamingSessionId && !target.closest(".session-rename-input")) {
        void applyRenameSession();
      }

      if (
        workspace.deletingProjectId &&
        !target.closest(".project-delete-confirm") &&
        !target.closest(".project-delete-trigger")
      ) {
        workspace.deletingProjectId = null;
      }

      if (workspace.isProjectMenuOpen && !clickedProjectPicker) {
        closeProjectMenu();
      }

    }
function startColumnResize(kind: "sidebar" | "right", event: PointerEvent) {
      if (workspace.activeColumnResize !== null) stopColumnResize();
      event.preventDefault();
      workspace.activeColumnResize = kind;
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
      const workspaceElement = document.querySelector<HTMLElement>(".workspace");
      if (!workspaceElement || workspace.activeColumnResize === null) return;

      const rect = workspaceElement.getBoundingClientRect();
      if (workspace.activeColumnResize === "sidebar") {
        workspace.sidebarWidth = clampNumber(event.clientX - rect.left, 220, 420);
        window.localStorage.setItem("pinory.sidebarWidth", String(workspace.sidebarWidth));
        return;
      }

      workspace.rightPanelWidth = clampNumber(rect.right - event.clientX, 240, 520);
      window.localStorage.setItem("pinory.rightPanelWidth", String(workspace.rightPanelWidth));
    }
function stopColumnResize(event?: PointerEvent) {
      if (event && activeColumnResizePointerId !== null && event.pointerId !== activeColumnResizePointerId) return;
      workspace.activeColumnResize = null;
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
      const projectId = workspace.editingProjectId;
      const name = workspace.projectNameDraft.trim();
      if (!projectId || !name) {
        cancelRenameProject();
        return;
      }

      workspace.editingProjectId = null;
      workspace.projectNameDraft = "";
      const response = await fetch("/api/project-name", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, name, permissionProjectId: workspace.activeProjectId })
      });
      if (response.ok) {
        const data = (await response.json()) as { projects: Project[] };
        workspace.projects = data.projects;
        if (projectId === workspace.activeProjectId) {
          await loadPromptFiles();
          await loadConfigSummary();
          await loadRuntimeState();
        }
        workspace.notice = "已改名项目助手。";
        return;
      }
      workspace.notice = "改名失败。";
    }










async function refreshRuntimeAfterFileReload() {
      await Promise.all([
        loadModels(),
        loadResources(),
        loadSkills(),
        loadConfigSummary(),
        loadPromptFiles()
      ]);
      if (conversation.activeSessionId && !conversation.isBlankSession) {
        connectEvents(conversation.activeSessionId);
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
      if (workspace.activeSettingsPage && !await closeSettingsPage()) return;
      if (isExclusiveApp && workspace.intendedAppLaunch && sessionId !== workspace.intendedAppLaunch.sessionId) { workspace.notice = "独占模式使用此入口绑定的会话。"; return; }
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      conversation.systemPrompt = null;
      conversation.isBlankSession = false;
      conversation.blankSessionId = "";
      conversation.activeSessionId = sessionId;
      conversation.pendingEditTargetId = null;
      conversation.pendingMessages = [];
      conversation.messages = [];
      resetMessageWindow();
      workspace.renamingSessionId = null;
      workspace.deletingSessionId = null;
      const session = workspace.sessions.find((item) => item.id === sessionId);
      if (!session) return;
      const viewRevision = runtimeViewRevision;
      conversation.isLoadingMessages = true;
      connectEvents(sessionId);
      try {
        await loadMessages(session, { viewRevision });
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        await loadRuntimeState({ sessionId, viewRevision });
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        workspace.notice = "已切换会话。";
      } finally {
        if (isCurrentRuntimeView(sessionId, viewRevision)) conversation.isLoadingMessages = false;
      }
    }
function startRenameSession(session: Session) {
      workspace.renamingSessionId = session.id;
      workspace.deletingSessionId = null;
      workspace.sessionNameDraft = session.title;
      void lifecycle.afterRender(() => {
        const input = document.querySelector<HTMLInputElement>(".session-rename-input");
        input?.focus();
        input?.select();
      });
    }
function cancelRenameSession() {
      workspace.renamingSessionId = null;
      workspace.sessionNameDraft = "";
    }
async function applyRenameSession() {
      const sessionId = workspace.renamingSessionId;
      const name = workspace.sessionNameDraft.trim();
      if (!sessionId || !name) {
        cancelRenameSession();
        return;
      }

      workspace.renamingSessionId = null;
      workspace.sessionNameDraft = "";
      const session = workspace.sessions.find((item) => item.id === sessionId);
      try {
        if (sessionId !== conversation.activeSessionId) {
          conversation.activeSessionId = sessionId;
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

        workspace.sessions = workspace.sessions.map((item) => (item.id === sessionId ? { ...item, title: name } : item));
        workspace.notice = "已改名会话。";
      } catch (error) {
        workspace.renamingSessionId = sessionId;
        workspace.sessionNameDraft = name;
        workspace.notice = `会话改名失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
function startDeleteSession(sessionId: string) {
      workspace.deletingSessionId = sessionId;
      workspace.renamingSessionId = null;
    }
function cancelDeleteSession() {
      workspace.deletingSessionId = null;
    }
async function confirmDeleteSession(sessionId: string) {
      const session = workspace.sessions.find((item) => item.id === sessionId);
      if (!session) {
        workspace.notice = "会话不存在。";
        workspace.deletingSessionId = null;
        return;
      }
      const projectId = session.projectId;
      const previousSessions = [...workspace.sessions];
      const previousActiveSessionId = conversation.activeSessionId;
      const nextSessions = workspace.sessions.filter((item) => item.id !== sessionId);

      // Remove it from the visible list before waiting on disk cleanup. This
      // keeps the sidebar and active view responsive even when the trash
      // directory contains many old archives.
      workspace.sessions = nextSessions;
      workspace.deletingSessionId = null;
      if (conversation.activeSessionId === sessionId) {
        conversation.activeSessionId = nextSessions[0]?.id ?? "";
        const nextSession = workspace.sessions.find((item) => item.id === conversation.activeSessionId);
        if (nextSession) {
          conversation.messages = [];
          resetMessageWindow();
          void loadMessages(nextSession).catch((error) => {
            if (conversation.activeSessionId === nextSession.id) workspace.notice = `加载会话失败：${error instanceof Error ? error.message : String(error)}`;
          });
        } else {
          conversation.messages = [];
          resetMessageWindow();
        }
      }
      workspace.notice = "正在删除会话…";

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
        workspace.notice = "会话已删除。";
      } catch (error) {
        if (workspace.activeProjectId === projectId) {
          workspace.sessions = previousSessions;
          if (previousActiveSessionId && conversation.activeSessionId !== previousActiveSessionId) {
            conversation.activeSessionId = previousActiveSessionId;
            const previousSession = previousSessions.find((item) => item.id === previousActiveSessionId);
            if (previousSession) void loadMessages(previousSession).catch(() => undefined);
          }
        }
        workspace.notice = `删除会话失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
function toggleSidebar() {
      if (workspace.isMobileLayout) {
        const nextOpen = !workspace.isSidebarDrawerOpen;
        workspace.isSidebarDrawerOpen = nextOpen;
        if (nextOpen) {
          workspace.isRightPanelVisible = false;
          workspace.isChatDrawerOpen = false;
        }
        workspace.notice = workspace.isSidebarDrawerOpen ? "已显示侧边栏。" : "已隐藏侧边栏。";
        return;
      }
      workspace.isSidebarVisible = !workspace.isSidebarVisible;
      workspace.notice = workspace.isSidebarVisible ? "已显示侧边栏。" : "已隐藏侧边栏。";
    }
function closeSidebarDrawer() {
      if (workspace.isSidebarDrawerOpen) {
        workspace.isSidebarDrawerOpen = false;
      }
    }
function openStandaloneSidebar() {
      toggleSidebar();
    }
function openStandaloneChat() {
      if (!appWorkspaceState.snapshot.activeAppTab) return;
      if (workspace.isChatDrawerOpen) closeRightPanel();
      else selectRightPanelTab("chat");
    }
function closeRightPanel() {
      closeChatDrawer();
      if (workspace.isRightPanelVisible) {
        workspace.isRightPanelVisible = false;
      }
    }
function closeMobileDrawers() {
      closeSidebarDrawer();
      // The App chat drawer is a workspace layout choice.  Switching the
      // conversation must not hide it on desktop; only mobile navigation
      // drawers are transient and should be dismissed after a selection.
      if (workspace.isMobileLayout) closeRightPanel();
    }
function handleMobileLayoutChange(event: MediaQueryListEvent) {
      workspace.isMobileLayout = event.matches;
      if (event.matches) {
        closeMobileDrawers();
      }
    }
function toggleRightPanel() {
      if (appWorkspaceState.snapshot.activeAppTab) {
        if (workspace.isRightPanelVisible || workspace.isChatDrawerOpen) closeRightPanel();
        else selectRightPanelTab(workspace.rightPanelTab);
        return;
      }
      if (workspace.isMobileLayout && !workspace.isRightPanelVisible) {
        closeSidebarDrawer();
        closeChatDrawer();
      }
      workspace.isRightPanelVisible = !workspace.isRightPanelVisible;
      if (workspace.isRightPanelVisible && workspace.rightPanelTab === "chat") workspace.rightPanelTab = "review";
      if (workspace.isRightPanelVisible && workspace.rightPanelTab === "review") void refreshGitReview();
      workspace.notice = workspace.isRightPanelVisible ? "已显示右侧栏。" : "已隐藏右侧栏。";
    }
function selectRightPanelTab(tab: string) {
      workspace.rightPanelTab = activeRightPanelTab(tab, rightExtensionPanels.get());
      if (workspace.rightPanelTab === "review") void refreshGitReview();
      if (workspace.isMobileLayout || (appWorkspaceState.snapshot.activeAppTab && isAppDrawerMode.get())) closeSidebarDrawer();
      workspace.isChatDrawerOpen = workspace.rightPanelTab === "chat" && Boolean(appWorkspaceState.snapshot.activeAppTab);
      workspace.isRightPanelVisible = workspace.rightPanelTab !== "chat";
    }
type UiThemeCatalogEntry = ThemeDefinition & { source: UiThemeSource };
type UiThemeApiResult = {
  selection: {
    globalThemeId: string;
    projectThemeId: string | null;
    effectiveThemeId: string;
    theme: UiThemeCatalogEntry;
  };
  catalog?: { global: UiThemeCatalogEntry[]; project: UiThemeCatalogEntry[]; issues: string[] };
  error?: string;
};
let loadedUiThemeProjectId = "";
let loadedUiThemeCatalogProjectId = "";
let uiThemeLoadSequence = 0;

function applyActiveUiTheme() {
      applyDocumentTheme(workspace.isDarkMode ? "dark" : "light", workspace.uiTheme);
      workspace.uiThemeRevision++;
    }
async function loadUiThemeSettings(projectId: string, includeCatalog = false, forceCatalog = false) {
      if (!projectId || workspace.activeProjectId !== projectId) return;
      if (!includeCatalog && loadedUiThemeProjectId === projectId) return;
      if (includeCatalog && loadedUiThemeCatalogProjectId === projectId && !forceCatalog) return;
      const sequence = ++uiThemeLoadSequence;
      workspace.uiThemeError = "";
      if (includeCatalog) workspace.uiThemeLoading = true;
      try {
        const params = new URLSearchParams({ projectId });
        if (includeCatalog) params.set("catalog", "1");
        const response = await fetch(`/api/ui-theme?${params}`);
        const data = await response.json() as UiThemeApiResult;
        if (!response.ok || data.error || !data.selection) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (sequence !== uiThemeLoadSequence || projectId !== workspace.activeProjectId) return;
        workspace.uiTheme = data.selection.theme;
        workspace.uiThemeGlobalId = data.selection.globalThemeId;
        workspace.uiThemeProjectId = data.selection.projectThemeId;
        if (data.catalog) {
          workspace.uiThemeGlobalCatalog = data.catalog.global;
          workspace.uiThemeProjectCatalog = data.catalog.project;
          loadedUiThemeCatalogProjectId = projectId;
          if (data.catalog.issues.length) workspace.uiThemeError = data.catalog.issues.join("；");
        }
        loadedUiThemeProjectId = projectId;
        applyActiveUiTheme();
      } catch (error) {
        if (sequence === uiThemeLoadSequence && projectId === workspace.activeProjectId && includeCatalog) {
          workspace.uiThemeError = `主题读取失败：${error instanceof Error ? error.message : String(error)}`;
        }
      } finally {
        if (sequence === uiThemeLoadSequence) workspace.uiThemeLoading = false;
      }
    }
async function selectUiTheme(scope: "global" | "project", themeId: string | null) {
      const projectId = workspace.activeProjectId;
      if (scope === "global" && !canEditGlobalSettings.get()) {
        workspace.uiThemeError = "隔离项目只能修改当前项目主题。";
        return;
      }
      if (!projectId || workspace.uiThemeSaving) return;
      workspace.uiThemeSaving = true;
      workspace.uiThemeError = "";
      try {
        const response = await fetch("/api/ui-theme", {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, scope, themeId }),
        });
        const data = await response.json() as UiThemeApiResult;
        if (!response.ok || data.error || !data.selection) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (projectId !== workspace.activeProjectId) return;
        workspace.uiTheme = data.selection.theme;
        workspace.uiThemeGlobalId = data.selection.globalThemeId;
        workspace.uiThemeProjectId = data.selection.projectThemeId;
        applyActiveUiTheme();
        workspace.notice = "主题已保存。";
      } catch (error) {
        if (projectId === workspace.activeProjectId) workspace.uiThemeError = `主题保存失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        workspace.uiThemeSaving = false;
      }
    }
function setThemeMode(mode: "light" | "dark") {
      workspace.isDarkMode = mode === "dark";
      persistThemePreference(mode);
      applyActiveUiTheme();
      workspace.notice = mode === "dark" ? "已切换夜间模式。" : "已切换日间模式。";
    }
function toggleTheme() { setThemeMode(workspace.isDarkMode ? "light" : "dark"); }

lifecycle.react(() => workspace.activeProjectId, projectId => {
      if (!projectId) return;
      loadedUiThemeProjectId = "";
      loadedUiThemeCatalogProjectId = "";
      workspace.uiThemeGlobalCatalog = [];
      workspace.uiThemeProjectCatalog = [];
      void loadUiThemeSettings(projectId);
    }, false);
function toggleTopPanel(panel: TopPanelKey) {
      workspace.activeTopPanel = workspace.activeTopPanel === panel ? null : panel;
      if (workspace.activeTopPanel === "branches") {
        void loadSessionTree();
        workspace.notice = "已打开分支面板。";
      } else if (workspace.activeTopPanel === "system") {
        void loadSessionTree();
        workspace.notice = "已打开提示词面板。";
      }
    }
function closeTopPanelIfOutside(target: EventTarget | null) {
      if (!workspace.activeTopPanel || !(target instanceof Node)) return;
      if (workspace.topPanelTriggerGroup?.contains(target) || workspace.topPanelPopover?.contains(target)) return;
      workspace.activeTopPanel = null;
    }
function handleTopPanelPointerDown(event: PointerEvent) {
      closeTopPanelIfOutside(event.target);
      if (event.target instanceof Node && workspace.settingsNav && !workspace.settingsNav.contains(event.target)) workspace.settingsNav.open = false;
      if (event.target instanceof Node && workspace.tokenDetails && !workspace.tokenDetails.contains(event.target)) workspace.tokenDetails.open = false;
    }
function handleTopPanelFocusIn(event: FocusEvent) {
      closeTopPanelIfOutside(event.target);
      if (event.target instanceof Node && workspace.settingsNav && !workspace.settingsNav.contains(event.target)) workspace.settingsNav.open = false;
      if (event.target instanceof Node && workspace.tokenDetails && !workspace.tokenDetails.contains(event.target)) workspace.tokenDetails.open = false;
    }
async function exportHtml(format: "html" | "jsonl" = "html") {
      workspace.activeTopPanel = null;
      if (conversation.isBlankSession) {
        workspace.notice = "空白草稿还没有可导出的会话。";
        return;
      }
      workspace.notice = `正在导出 ${format.toUpperCase()}...`;
      try {
        const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(conversation.activeSessionId)}/export?format=${format}`, projectIdForSession(conversation.activeSessionId)));
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const blob = await response.blob();
        downloadBlob(blob, readDownloadFileName(response.headers.get("Content-Disposition")));
        workspace.notice = `已导出 ${format.toUpperCase()}。`;
      } catch (error) {
        workspace.notice = `导出失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
async function openSettings(page: SettingsPageKey = "account") {
      if (workspace.settingsNav) workspace.settingsNav.open = false;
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
      const resolve = workspace.pendingSettingsLeave;
      workspace.pendingSettingsLeave = null;
      resolve?.(discard);
    }
async function canLeaveSettingsPage() {
      if (!workspace.activeSettingsPage) return true;
      if (settingsPageBusy.get() || workspace.pendingSettingsLeave || extensionSettings.uninstallRequest || modelSettings.pendingModelNavigation) return false;
      if (!settingsPageDirty.get()) return true;
      return new Promise<boolean>(resolve => { workspace.pendingSettingsLeave = resolve; });
    }
function isPreferencesPage(page: SettingsPageKey | null) { return page === "agent" || page === "applications" || page === "permissions"; }
function resetSettingsPage() {
      if (isPreferencesPage(workspace.activeSettingsPage)) {
        promptSettings.reset();
        agentWorkspace.discard();
        agentSettingsInitialized = false; applicationSettingsInitialized = false; permissionSettingsInitialized = false;
        workspace.fileAssociations = { ...workspace.savedFileAssociations };
        workspace.executionPolicyDirty = false;
        executionPolicyRevision++;
      } else if (workspace.activeSettingsPage === "modelManager") {
        modelController.invalidateConfigRequests();
        resetModelSettingsDrafts();
      } else if (workspace.activeSettingsPage === "skillManager") {
        resetAppDrafts(); resetExtensionDrafts(); resetResourceImportPreview();
      }
      workspace.activeSettingsPage = null;
    }
async function closeSettingsPage() {
      if (workspace.activeSettingsPage && !await canLeaveSettingsPage()) return false;
      resetSettingsPage();
      settingsNavigation.close();
      closeSidebarDrawer();
      return true;
    }
async function openSettingsPage(page: SettingsPageKey) {
      if (isExclusiveApp) return false;
      closeSidebarDrawer();
      if (workspace.activeSettingsPage === page) return true;
      if (settingsPageBusy.get() || workspace.pendingSettingsLeave || extensionSettings.uninstallRequest || modelSettings.pendingModelNavigation) return false;
      // These pages keep independent drafts while the user moves between them.
      if (!(isPreferencesPage(workspace.activeSettingsPage) && isPreferencesPage(page))) {
        if (workspace.activeSettingsPage && !await canLeaveSettingsPage()) return false;
        resetSettingsPage();
      }
      workspace.activeSettingsPage = page;
      settingsNavigation.open(page);
      if (page === "skillManager") {
        extensionSettings.extensionDetailTab = "settings";
        void loadApps(); void loadResources(); void loadSkills(); void loadConfigSummary();
        resetResourceImportPreview();
      } else if (page === "modelManager") {
        resetModelSettingsDrafts();
        void loadConfigSummary(); void loadModelsConfig();
        void lifecycle.afterRender(() => {
          if (modelSettings.models.length === 0 || modelSettings.providerApiKey.startsWith("$")) {
            workspace.apiKeyInput?.focus(); workspace.apiKeyInput?.select();
          }
        });
      } else if (page === "agent") {
        if (!agentSettingsInitialized) { agentSettingsInitialized = true; void reloadPromptSettings(); }
        if (!agentWorkspace.draft) void agentWorkspace.edit(agentWorkspace.activeId);
      } else if (page === "applications" && !applicationSettingsInitialized) {
        applicationSettingsInitialized = true;
        void loadApps(); void loadFileAssociationSettings();
      } else if (page === "permissions" && !permissionSettingsInitialized) {
        permissionSettingsInitialized = true;
        workspace.executionPolicyDirty = false; executionPolicyRevision++;
        void loadConfigSummary(); void loadApps();
      } else if (page === "appearance") {
        void loadUiThemeSettings(workspace.activeProjectId, true);
      }
      return true;
    }
function openDialog(dialog: Exclude<DialogKey, null> | SettingsPageKey) {
      if (dialog !== "newSession" && dialog !== "fork" && dialog !== "compact") {
        void openSettingsPage(dialog);
        return;
      }
      closeSidebarDrawer();
      workspace.activeDialog = dialog;
      if (dialog === "fork") void loadForkMessages();
    }
function closeDialog() { workspace.activeDialog = null; }
async function openApp(...args: Parameters<typeof openWorkspaceApp>) {
      if (workspace.activeSettingsPage && !await closeSettingsPage()) return false;
      return openWorkspaceApp(...args);
    }
async function navigateApp(...args: Parameters<typeof navigateWorkspaceApp>) {
      if (workspace.activeSettingsPage && !await closeSettingsPage()) return false;
      return navigateWorkspaceApp(...args);
    }
async function deliverFile(...args: Parameters<typeof deliverWorkspaceFile>) {
      if (workspace.activeSettingsPage && !await closeSettingsPage()) throw new Error("已取消离开设置");
      return deliverWorkspaceFile(...args);
    }
function closeStandalonePage() {
      if (workspace.activeSettingsPage) void closeSettingsPage();
      else void closeApp(appWorkspaceState.snapshot.activeAppKey);
    }
async function handleAppAgentWork(work: Record<string, unknown>) {
      const projectId = work.projectId, sessionId = work.sessionId;
      if (projectId !== workspace.activeProjectId || work.agentId !== agentWorkspace.activeId || typeof sessionId !== "string") return;
      if (work.status === "running" && sessionId === conversation.activeSessionId && conversation.isBlankSession) {
        conversation.isBlankSession = false;
        conversation.blankSessionId = "";
        if (!workspace.sessions.some(session => session.id === sessionId)) {
          workspace.sessions = [{ id: sessionId, projectId: workspace.activeProjectId, title: "App 会话", time: formatEventTime(Date.now()), branch: "主线", depth: 0 }, ...workspace.sessions];
        }
        connectEvents(sessionId);
      }
      if (!["completed", "failed", "cancelled"].includes(String(work.status))) return;
      const viewRevision = runtimeViewRevision;
      try {
        const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(projectId)}`);
        if (projectId !== workspace.activeProjectId) return;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as { sessions: Session[] };
        if (projectId !== workspace.activeProjectId) return;
        const completedSession = data.sessions.find(session => session.id === sessionId);
        const localSessions = workspace.sessions.map(session => session.id === sessionId && completedSession ? completedSession : session);
        workspace.sessions = mergeSessionLists(localSessions, data.sessions, projectId);
        // Refresh only the view that still displays this request's original session.
        if (isCurrentRuntimeView(sessionId, viewRevision) && !conversation.isBlankSession) await refreshActiveRuntime({ mergeMessages: true, forceReloadMessages: true, sessionId, viewRevision });
      } catch (error) {
        if (isCurrentRuntimeView(sessionId, viewRevision)) workspace.notice = `刷新 App 会话失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
async function createNewSession() {
      if (workspace.activeSettingsPage && !await closeSettingsPage()) return;
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      conversation.systemPrompt = null;
      conversation.isBlankSession = true;
      conversation.blankSessionId = createClientSessionId();
      conversation.activeSessionId = conversation.blankSessionId;
      conversation.messages = [];
      resetMessageWindow();
      conversation.pendingMessages = [];
      conversation.sessionTree = [];
      conversation.activeLeafId = null;
      conversation.pendingEditTargetId = null;
      conversation.systemPrompt = null;
      closeDialog();
      workspace.notice = "已准备空白会话，发送第一条消息后创建。";
      void focusDraftInput();
    }
async function loadForkMessages() {
      const sid = conversation.activeSessionId;
      if (!sid || conversation.isBlankSession) {
        workspace.forkMessages = [];
        return;
      }
      const data = await sendAgentCommand<{ messages?: ForkMessage[] }>(sid, { type: "get_fork_messages" });
      workspace.forkMessages = data.messages ?? [];
    }
async function forkFromMessage(messageOrEntryId: ChatMessage | string) {
      const entryId = typeof messageOrEntryId === "string" ? messageOrEntryId : messageOrEntryId.entryId ?? messageOrEntryId.id;
      if (!entryId) return;
      workspace.notice = "正在创建子会话...";
      try {
        const sid = conversation.activeSessionId;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{
          cancelled?: boolean;
          newSessionId?: string;
          sessionId?: string;
          sessionFile?: string;
        }>(sid, { type: "fork", entryId });
        if (data.cancelled) {
          workspace.notice = "子会话已取消。";
          return;
        }
        const newSessionId = data.newSessionId ?? data.sessionId;
        if (!newSessionId) throw new Error("PiAgent 没有返回子会话 ID");
        closeDialog();
        await selectRuntimeSession(newSessionId, data.sessionFile);
        workspace.notice = "已从这里创建子会话。";
      } catch (error) {
        workspace.notice = `创建子会话失败：${error instanceof Error ? error.message : String(error)}`;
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
      workspace.notice = "正在克隆当前会话...";
      try {
        const sid = conversation.activeSessionId;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string; sessionId?: string; sessionFile?: string }>(sid, { type: "clone" });
        if (data.cancelled) {
          workspace.notice = "克隆已取消。";
          return;
        }
        const newSessionId = data.newSessionId ?? data.sessionId;
        if (newSessionId) {
          await selectRuntimeSession(newSessionId, data.sessionFile);
        } else {
          await refreshActiveRuntime();
        }
        closeDialog();
        workspace.notice = "已克隆当前会话。";
      } catch (error) {
        workspace.notice = `克隆失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
async function compactSession() {
      if (conversation.isCompacting) {
        await abortCompaction();
        return;
      }
      const sid = conversation.activeSessionId;
      if (!sid) return;
      const operation = { sessionId: sid, viewRevision: runtimeViewRevision, cancelled: false };
      compactionOperation = operation;
      const current = () => compactionOperation === operation && isCurrentRuntimeView(sid, operation.viewRevision);
      conversation.isCompacting = true;
      clearCompactError();
      setCompactStatus("正在总结...", "working");
      workspace.notice = "正在总结会话...";
      try {
        await sendAgentCommand(sid, { type: "compact" });
        if (!current() || operation.cancelled) return;
        closeDialog();
        await refreshActiveRuntime();
        if (!current() || operation.cancelled) return;
        setCompactStatus("已总结", "success", true);
        workspace.notice = "已总结会话。";
      } catch (error) {
        if (!current() || operation.cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        if (/Compaction cancel|cancelled|AbortError/i.test(message)) {
          setCompactStatus("已停止总结", "success", true);
          workspace.notice = "已停止总结。";
          return;
        }
        showCompactError(message);
        setCompactStatus("总结失败", "error");
        workspace.notice = `总结失败：${message}`;
      } finally {
        if (current()) {
          conversation.isCompacting = false;
          compactionOperation = null;
        }
      }
    }
async function abortCompaction() {
      const sid = conversation.activeSessionId;
      const viewRevision = runtimeViewRevision;
      const operation = compactionOperation;
      if (!sid) return;
      if (operation?.sessionId === sid) operation.cancelled = true;
      try {
        await sendAgentCommand(sid, { type: "abort_compaction" });
        if (!isCurrentRuntimeView(sid, viewRevision) || compactionOperation && compactionOperation !== operation) return;
        conversation.isCompacting = false;
        setCompactStatus("已停止总结", "success", true);
        workspace.notice = "已停止总结。";
      } catch (error) {
        if (!isCurrentRuntimeView(sid, viewRevision)) return;
        if (operation && compactionOperation === operation) operation.cancelled = false;
        const message = error instanceof Error ? error.message : String(error);
        showCompactError(message);
        setCompactStatus("停止总结失败", "error");
        workspace.notice = `停止总结失败：${message}`;
      }
    }
function setCompactStatus(text: string, kind: "working" | "success" | "error", autoClear = false) {
      if (conversation.compactStatusTimer !== null) {
        window.clearTimeout(conversation.compactStatusTimer);
        conversation.compactStatusTimer = null;
      }
      conversation.compactStatus = text;
      conversation.compactStatusKind = kind;
      if (autoClear) {
        conversation.compactStatusTimer = window.setTimeout(() => {
          conversation.compactStatus = "";
          conversation.compactStatusTimer = null;
        }, 3000);
      }
    }
function showCompactError(message: string) {
      if (conversation.compactErrorTimer !== null) {
        window.clearTimeout(conversation.compactErrorTimer);
        conversation.compactErrorTimer = null;
      }
      conversation.compactError = message;
    }
function clearCompactError() {
      if (conversation.compactErrorTimer !== null) {
        window.clearTimeout(conversation.compactErrorTimer);
        conversation.compactErrorTimer = null;
      }
      conversation.compactError = "";
    }
async function applyModelInline() {
      const model = sendModel.get();
      const selectionRevision = ++composerModelSelectionRevision;
      if (!model.provider || !model.modelId) {
        workspace.notice = "当前没有可切换的模型。";
        return;
      }
      workspace.notice = `正在切换模型：${model.label}`;
      const sid = conversation.activeSessionId;
      if (!sid) {
        workspace.notice = "当前没有活动会话。";
        return;
      }
      try {
        await sendAgentCommand(sid, { type: "set_model", provider: model.provider, modelId: model.modelId });
      } catch (error) {
        if (selectionRevision !== composerModelSelectionRevision || workspace.sendModelId !== model.id) return;
        workspace.notice = `模型切换失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      if (selectionRevision !== composerModelSelectionRevision || workspace.sendModelId !== model.id) return;
      workspace.activeModelId = model.id;
      workspace.notice = `模型已切换为 ${model.label}。`;
    }
async function applyThinkingInline(level: SendThinkingLevelId = workspace.sendThinkingLevel) {
      ++composerModelSelectionRevision;
      workspace.sendThinkingLevel = level;
      if (level === "auto") {
        workspace.isThinkingDropdownOpen = false;
        workspace.notice = "推理等级将沿用 PiAgent 当前设置。";
        return;
      }
      workspace.activeThinkingLevel = level;
      workspace.notice = `正在切换思考等级：${thinkingLabel.get()}`;
      const sid = conversation.activeSessionId;
      if (!sid) {
        workspace.notice = "当前没有活动会话。";
        return;
      }
      try {
        await sendAgentCommand(sid, { type: "set_thinking_level", level });
      } catch (error) {
        workspace.notice = `思考等级切换失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      workspace.isThinkingDropdownOpen = false;
      workspace.notice = `思考等级已切到“${thinkingLabel.get()}”。`;
    }
async function copyMessage(message: ChatMessage) {
      try {
        const turnKey = conversationTurnMeta(message)?.key;
        const turnAssistants = message.role === "assistant" && turnKey
          ? displayedConversationMessages.get().filter((candidate) =>
            candidate.role === "assistant" && conversationTurnMeta(candidate)?.key === turnKey)
          : [message];
        const streaming = visibleStreamingMessage.get();
        if (streaming && turnKey && conversationTurnMeta(streaming)?.key === turnKey
          && !turnAssistants.some(candidate => candidate.id === streaming.id)) turnAssistants.push(streaming);
        const text = message.role === "assistant"
          ? blocksToMessageText(assistantFinalReplyBlocks(turnAssistants.flatMap(message => assistantDisplayItems(message))))
            || message.errorMessage || message.error || ""
          : messageDisplayText(message);
        await writeClipboardText(text);
        conversation.copiedMessageId = message.id;
        if (conversation.copyFeedbackTimer !== null) {
          window.clearTimeout(conversation.copyFeedbackTimer);
        }
        conversation.copyFeedbackTimer = window.setTimeout(() => {
          if (conversation.copiedMessageId === message.id) conversation.copiedMessageId = "";
          conversation.copyFeedbackTimer = null;
        }, 1500);
        workspace.notice = "已复制消息。";
      } catch (error) {
        workspace.notice = `复制失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
async function copyCodeBlock(message: ChatMessage, block: Extract<ChatMessageBlock, { type: "code" }>, index: number) {
      const id = codeBlockId(message, index);
      try {
        await writeClipboardText(block.code);
        conversation.copiedCodeBlockId = id;
        if (conversation.codeCopyFeedbackTimer !== null) {
          window.clearTimeout(conversation.codeCopyFeedbackTimer);
        }
        conversation.codeCopyFeedbackTimer = window.setTimeout(() => {
          if (conversation.copiedCodeBlockId === id) conversation.copiedCodeBlockId = "";
          conversation.codeCopyFeedbackTimer = null;
        }, 1500);
      } catch (error) {
        workspace.notice = `复制代码失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
async function editFromMessage(message: ChatMessage) {
      pauseMessageFollowing();
      const editableText = stripPromptMetadataBlocks(message.text);
      const targetId = persistedUserEntryId(message);
      if (!targetId) {
        conversation.draft = editableText;
        workspace.notice = "这条消息尚未写入会话，已放回输入框。";
        await focusDraftInput();
        return;
      }
      workspace.notice = "正在回到这条消息...";
      try {
        const sid = conversation.activeSessionId;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{ cancelled?: boolean; editorText?: string; leafId: string | null }>(sid, { type: "navigate_tree", targetId });
        if (data.cancelled) {
          workspace.notice = "编辑已取消。";
          return;
        }
        conversation.activeLeafId = data.leafId;
        conversation.pendingEditTargetId = data.leafId;
        conversation.draft = stripPromptMetadataBlocks(data.editorText ?? message.text);
        conversation.pendingMessages = [];
        await loadContext(sid, data.leafId);
        await loadSessionTree();
        await focusDraftInput();
        workspace.notice = "已回到这条消息之前，内容已放回输入框。";
      } catch (error) {
        conversation.draft = editableText;
        await focusDraftInput();
        workspace.notice = `从这里编辑失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }
async function focusDraftInput() {
      await lifecycle.afterRender();
      resizeDraftInput();
      workspace.draftInput?.focus();
    }
function canEditFromMessage(message: ChatMessage) {
      return persistedUserEntryId(message) !== null;
    }
async function selectBranchLeaf(leafId: string) {
      if (conversation.navigatingBranch || conversation.isStreaming) return;
      if (leafId === conversation.activeLeafId) {
        workspace.activeTopPanel = null;
        return;
      }
      workspace.notice = "正在切换分支...";
      conversation.navigatingBranch = true;
      try {
        const sid = conversation.activeSessionId;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{ cancelled?: boolean; leafId?: string | null; editorText?: string }>(sid, { type: "navigate_tree", targetId: leafId, summarize: conversation.carryBranchSummary });
        if (data.cancelled) {
          workspace.notice = "分支切换已取消。";
          return;
        }
        workspace.activeTopPanel = null;
        conversation.pendingEditTargetId = null;
        conversation.pendingMessages = [];
        conversation.activeLeafId = data.leafId !== undefined ? data.leafId : leafId;
        if (data.editorText !== undefined) conversation.draft = stripPromptMetadataBlocks(data.editorText);
        await loadContext(sid, conversation.activeLeafId);
        await loadSessionTree();
        workspace.notice = "已切换分支。";
      } catch (error) {
        workspace.notice = `切换分支失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        conversation.navigatingBranch = false;
      }
    }
async function abortBranchSummary() {
      if (conversation.activeSessionId) await sendAgentCommand(conversation.activeSessionId, { type: "abort_branch_summary" });
    }
async function importSession(file: File) {
      if (file.size > 8 * 1024 * 1024) { workspace.notice = "会话文件最多 8 MB。"; return; }
      try {
        const response = await fetch(apiUrl("/api/sessions/import", workspace.activeProjectId), { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: workspace.activeProjectId, content: await file.text() }) });
        const data = await response.json() as { sessionId?: string; error?: string };
        if (!response.ok || !data.sessionId) throw new Error(data.error ?? "导入失败");
        const listed = await fetch(apiUrl(`/api/sessions?projectId=${encodeURIComponent(workspace.activeProjectId)}`));
        if (!listed.ok) throw new Error("会话已导入，刷新列表后可见");
        workspace.sessions = ((await listed.json()) as { sessions: Session[] }).sessions;
        await selectSession(data.sessionId);
        workspace.notice = "已导入为新会话。";
      } catch (error) { workspace.notice = error instanceof Error ? error.message : String(error); }
    }
function canForkFromMessage(message: ChatMessage) {
      if (conversation.isStreaming) return false;
      if (message.role !== "user") return false;
      if (!message.entryId || message.entryId.startsWith("pending-")) return false;
      const index = conversation.messages.findIndex((item) => messageKey(item) === messageKey(message));
      return index > 0;
    }
function hasSessionChildren(session: Session) {
      return workspace.sessions.some((item) => item.parentSessionId === session.id);
    }
function toggleSessionCollapsed(sessionId: string) {
      conversation.collapsedSessionIds = {
        ...conversation.collapsedSessionIds,
        [sessionId]: !conversation.collapsedSessionIds[sessionId]
      };
    }
function isStreamingConversationMessage(message: ChatMessage) {
      return message.role === "assistant" && message.id === streamingRenderMessage.get()?.id;
    }
function conversationTurnMeta(message: ChatMessage): ConversationTurnMeta | null {
      if (isStreamingConversationMessage(message)) return activeSettledTurnMeta.get();
      return conversationTurnProjection.get().get(message.id) ?? null;
    }
function shouldShowAssistantHeader(message: ChatMessage) {
      if (message.role !== "assistant") return false;
      const meta = conversationTurnMeta(message);
      if (isStreamingConversationMessage(message)) return !meta?.firstAssistantId || meta.firstAssistantId === message.id;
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
      if (conversation.isStreaming && activeSettledTurnMeta.get()?.key === meta?.key) return false;
      if (assistantTurnHasActiveMediaTask(meta)) return false;
      return meta?.lastAssistantId === message.id;
    }
function shouldShowAssistantFooter(message: ChatMessage) {
      if (message.role !== "assistant" || isStreamingConversationMessage(message)) return false;
      const meta = conversationTurnMeta(message);
      if (!meta || meta.lastAssistantId !== message.id) return false;
      if (conversation.isStreaming && activeSettledTurnMeta.get()?.key === meta.key) return false;
      if (assistantTurnHasActiveMediaTask(meta)) return false;
      return Boolean(meta.usage || message.time || message.text.trim() || message.errorMessage);
    }
function assistantTurnHasActiveMediaTask(meta: ConversationTurnMeta | null): boolean {
      return Boolean(meta?.mediaTaskIds.some((taskId) => activeBackgroundMediaTaskIds.get().has(taskId)));
    }
function assistantTurnUsageLabel(message: ChatMessage) {
      const usage = conversationTurnMeta(message)?.usage;
      return usage ? `本轮累计 ${formatUsage(usage)}` : "";
    }
async function openAppFileHandoff(value: { targetKey: string; handoffId: string }, signal: AbortSignal) {
      const target = appWorkspaceState.snapshot.apps.find(app => app.key === value.targetKey);
      if (!target?.enabled || !target.available) throw new Error("目标应用不可用，请选择其它应用");
      if (isExclusiveApp && target.key !== appWorkspaceState.snapshot.activeAppTab?.definition.key) throw new Error("请在普通工作区中向其它应用分享文件。");
      await deliverFile(target, value.handoffId, signal);
    }
function assistantSpeechText(message: ChatMessage): string {
      return extractAssistantSpeechText(assistantOrderedBlocks(message), message.text);
    }
function toggleMessageSpeech(message: ChatMessage) {
      if (activeSpeechKey.get() === message.id) {
        workspace.voiceController?.stopSpeech();
        return;
      }
      const text = assistantSpeechText(message);
      if (text) void workspace.voiceController?.speak(text, message.id);
    }
function handleVoiceTranscript(text: string, mode: "draft" | "send") {
      if (mode === "draft") {
        const current = conversation.draft.trim();
        conversation.draft = current ? `${current}\n${text}` : text;
        handleDraftInput();
        return;
      }
      if (!canAutoVoiceSend.get()) {
        const current = conversation.draft.trim();
        conversation.draft = current ? `${current}\n${text}` : text;
        handleDraftInput();
        workspace.notice = "语音识别结果已放入输入框；请检查后手动发送。";
        return;
      }
      conversation.draft = text;
      handleDraftInput();
      void submitPrompt();
    }
function openVoiceModelSettings(kind: "speechToText" | "textToSpeech") {
      openDialog("modelManager");
      void lifecycle.afterRender(() => openCapabilityModelManager(kind));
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
      return activeModel.get().label;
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
      if (cacheStatus(usage) !== "reported") parts.push(usage.cacheCoverage?.missing ? `缓存统计缺失 ${usage.cacheCoverage.missing} 次` : "未提供缓存统计");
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
      workspace.isModelDropdownOpen = false;
      workspace.isThinkingDropdownOpen = false;
      workspace.isCapabilityQuickOpen = false;
      workspace.isCapabilityPickerOpen = false;
      workspace.composerPopoverAnchor = null;
    }
function toggleModelDropdown(event: MouseEvent) {
      toggleModelDropdownAt(event.currentTarget as HTMLElement);
    }
function toggleModelDropdownAt(anchor: HTMLElement) {
      const nextOpen = !workspace.isModelDropdownOpen;
      closeComposerPopovers();
      workspace.composerPopoverAnchor = anchor;
      workspace.isModelDropdownOpen = nextOpen;
    }
function toggleThinkingDropdown(event: MouseEvent) {
      toggleThinkingDropdownAt(event.currentTarget as HTMLElement);
    }
function toggleThinkingDropdownAt(anchor: HTMLElement) {
      const nextOpen = !workspace.isThinkingDropdownOpen;
      closeComposerPopovers();
      workspace.composerPopoverAnchor = anchor;
      workspace.isThinkingDropdownOpen = nextOpen;
    }
function toggleCapabilityQuickPanel(event: MouseEvent) {
      toggleCapabilityQuickPanelAt(event.currentTarget as HTMLElement);
    }
function toggleCapabilityQuickPanelAt(anchor: HTMLElement) {
      const nextOpen = !workspace.isCapabilityQuickOpen;
      closeComposerPopovers();
      workspace.composerPopoverAnchor = anchor;
      workspace.isCapabilityQuickOpen = nextOpen;
    }
function toggleCapabilityPicker(event: MouseEvent) {
      toggleCapabilityPickerAt(event.currentTarget as HTMLElement);
    }
function toggleCapabilityPickerAt(anchor: HTMLElement) {
      const nextOpen = !workspace.isCapabilityPickerOpen;
      closeComposerPopovers();
      workspace.composerPopoverAnchor = anchor;
      workspace.isCapabilityPickerOpen = nextOpen;
      if (nextOpen) void loadCapabilityCatalog();
    }
async function loadCapabilityCatalog(force = false) {
      const projectId = workspace.activeProjectId;
      if (!projectId || workspace.isCapabilitiesLoading) return;
      if (!force && modelSettings.capabilityCatalogProjectId === projectId) return;
      const revision = capabilityCatalogRevision;
      workspace.isCapabilitiesLoading = true;
      try {
        const response = await fetch(`/api/capabilities?projectId=${encodeURIComponent(projectId)}`);
        const data = (await response.json().catch(() => ({}))) as { capabilities?: CapabilityItem[]; error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (revision !== capabilityCatalogRevision || projectId !== workspace.activeProjectId) return;
        workspace.capabilities = data.capabilities ?? [];
        modelSettings.capabilityCatalogProjectId = projectId;
        const catalogById = new Map(workspace.capabilities.map((item) => [item.id, item]));
        conversation.selectedCapabilities = conversation.selectedCapabilities
          .map((item) => catalogById.get(item.id))
          .filter((item): item is CapabilityItem => item !== undefined)
          .map((item) => ({ ...item, toolSets: [...item.toolSets] }));
      } catch (error) {
        if (revision === capabilityCatalogRevision && projectId === workspace.activeProjectId) {
          workspace.notice = `能力目录加载失败：${error instanceof Error ? error.message : String(error)}`;
        }
      } finally {
        workspace.isCapabilitiesLoading = false;
        if (revision !== capabilityCatalogRevision && workspace.isCapabilityPickerOpen) void loadCapabilityCatalog(true);
      }
    }
function invalidateCapabilityCatalogCache() {
      capabilityCatalogRevision += 1;
      modelSettings.capabilityCatalogProjectId = "";
      if (workspace.isCapabilityPickerOpen && !workspace.isCapabilitiesLoading) void loadCapabilityCatalog(true);
    }
function selectCapability(item: CapabilityItem) {
      if (item.availability === "unavailable") return;
      if (conversation.selectedCapabilities.some((selected) => selected.id === item.id)) {
        removeSelectedCapability(item.id);
        return;
      }
      if (conversation.selectedCapabilities.length >= maxComposerCapabilities) {
        workspace.notice = `每次最多选择 ${maxComposerCapabilities} 个 Skill 或能力。`;
        return;
      }
      conversation.selectedCapabilities = [...conversation.selectedCapabilities, { ...item, toolSets: [...item.toolSets] }];
    }
function removeSelectedCapability(id: string) {
      conversation.selectedCapabilities = conversation.selectedCapabilities.filter((item) => item.id !== id);
    }
function openCapabilityQuickManager(kind: ExecutableCapabilityKind) {
      workspace.isCapabilityQuickOpen = false;
      openCapabilityModelManager(kind);
      openDialog("modelManager");
    }
function openCapabilityQuickSettings() {
      const activeKind = activeCapabilityKind.get();
      const kind = isExecutableCapabilityKind(activeKind) ? activeKind : "imageGeneration";
      openCapabilityQuickManager(kind);
    }
function selectModelFromComposerPopover(id: string) {
      workspace.sendModelId = id;
      workspace.isModelDropdownOpen = false;
      void applyModelInline();
    }
async function setCapabilityQuickToolEnabled(kind: ExecutableCapabilityKind, enabled: boolean) {
      setCapabilityToolEnabled(kind, enabled);
      await saveCapabilityModels();
    }
async function setCapabilityQuickDefaultModel(kind: ExecutableCapabilityKind, model: string) {
      setCapabilityDefaultModel(kind, model);
      await saveCapabilityModels();
    }
function openFilePicker(accept?: string) {
      if (workspace.fileInput) {
        workspace.fileInput.accept = accept ?? "";
        workspace.fileInput.value = "";
      }
      workspace.fileInput?.click();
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
      const projectId = workspace.activeProjectId;
      if (!projectId) {
        workspace.notice = "请先选择项目，再添加附件。";
        return Promise.resolve();
      }
      workspace.pendingAttachmentUploadCount += files.length;
      attachmentUploadQueue = attachmentUploadQueue
        .catch(() => undefined)
        .then(() => processAttachmentFiles(files, projectId))
        .finally(() => {
          workspace.pendingAttachmentUploadCount = Math.max(0, workspace.pendingAttachmentUploadCount - files.length);
        });
      return attachmentUploadQueue;
    }
async function processAttachmentFiles(files: File[], projectId: string) {
      workspace.notice = `正在上传 ${files.length} 个附件...`;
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
          if (workspace.activeProjectId !== projectId) continue;
          const attachmentPath = projectRelativePathForCurrentProject(data.path);
          const inlineText = await readInlineAttachmentTextSnippet(file, data.name, data.mimeType).catch(() => null);
          conversation.attachments = [
            ...conversation.attachments,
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
      if (uploadedCount > 0 && workspace.activeProjectId === projectId) void refreshProjectFiles();
      if (workspace.activeProjectId !== projectId) return;
      if (failures.length > 0) {
        const detail = failures.slice(0, 3).join("；");
        const remaining = failures.length > 3 ? `；另有 ${failures.length - 3} 个失败` : "";
        workspace.notice = uploadedCount > 0
          ? `已添加 ${uploadedCount} 个附件，${failures.length} 个失败：${detail}${remaining}`
          : `附件上传失败：${detail}${remaining}`;
        return;
      }
      workspace.notice = optimizedCount > 0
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
      workspace.isAttachmentDragActive = true;
    }
function handleAttachmentDragOver(event: DragEvent) {
      if (!hasDraggedFiles(event)) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      workspace.isAttachmentDragActive = true;
    }
function handleAttachmentDragLeave(event: DragEvent) {
      const currentTarget = event.currentTarget;
      const relatedTarget = event.relatedTarget;
      if (
        currentTarget instanceof HTMLElement
        && relatedTarget instanceof Node
        && currentTarget.contains(relatedTarget)
      ) return;
      workspace.isAttachmentDragActive = false;
    }
async function handleAttachmentDrop(event: DragEvent) {
      workspace.isAttachmentDragActive = false;
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      await enqueueAttachmentFiles(files);
    }
function removeAttachment(id: string) {
      conversation.attachments = conversation.attachments.filter((attachment) => attachment.id !== id);
    }
function attachmentImageSrc(attachment: Attachment): string {
      if (!attachment.mimeType.startsWith("image/")) return "";
      return resolveMediaUrl(attachment.path, workspace.activeProjectId, activeProject.get().path);
    }
function readDraftValue() {
      const inputValue = workspace.draftInput?.value;
      if (typeof inputValue === "string" && inputValue !== conversation.draft) {
        conversation.draft = inputValue;
      }
      return conversation.draft;
    }
function captureComposerDraft(readInput=true): ComposerDraftSnapshot {
      return {
        text: readInput?readDraftValue():conversation.draft,
        attachments: conversation.attachments.map((attachment) => ({ ...attachment })),
        editTargetId: conversation.pendingEditTargetId,
        capabilities: conversation.selectedCapabilities.map((capability) => ({ ...capability, toolSets: [...capability.toolSets] })),

      };
    }
function applyComposerDraft(snapshot: ComposerDraftSnapshot) {
      const next = cloneComposerDraft(snapshot);
      conversation.draft = next.text;
      conversation.attachments = next.attachments;
      conversation.pendingEditTargetId = next.editTargetId;
      conversation.selectedCapabilities = next.capabilities;
    }
function restoreRejectedDraft(sessionId: string, rejected: ComposerDraftSnapshot, owner = sessionViewKey(sessionId)) {
      if (sessionViewKey(conversation.activeSessionId) !== owner) {
        deferredComposerDrafts.set(owner, cloneComposerDraft(rejected));
        while (deferredComposerDrafts.size > 64) deferredComposerDrafts.delete(deferredComposerDrafts.keys().next().value!);
        return;
      }
      applyComposerDraft(mergeRejectedComposerDraft(rejected, captureComposerDraft()));
    }
function clearSubmittedComposerDraft(submitted: ComposerDraftSnapshot) {
      const currentText = readDraftValue();
      if (currentText === submitted.text) {
        conversation.draft = "";
      } else if (submitted.text && currentText.startsWith(submitted.text)) {
        conversation.draft = currentText.slice(submitted.text.length).replace(/^\r?\n{1,2}/, "");
      }
      const submittedAttachmentIds = new Set(submitted.attachments.map((attachment) => attachment.id));
      conversation.attachments = conversation.attachments.filter((attachment) => !submittedAttachmentIds.has(attachment.id));
      const submittedCapabilityIds = new Set(submitted.capabilities.map((item) => item.id));
      conversation.selectedCapabilities = conversation.selectedCapabilities.filter((item) => !submittedCapabilityIds.has(item.id));
    }
function buildPromptMessage() {
      const message = readDraftValue().trim();
      if (!message && conversation.attachments.length === 0) return "";
      if (conversation.attachments.length === 0) return message;
      const attachmentLines = conversation.attachments
        .map(formatAttachmentForPrompt);
      return `${message}${message ? "\n\n" : ""}${attachmentLines.join("\n")}`;
    }
async function prepareCapabilitiesForSend(snapshot: ComposerDraftSnapshot): Promise<PreparedCapability[]> {
      if (snapshot.capabilities.length === 0) return [];
      const response = await fetch("/api/capabilities/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: workspace.activeProjectId,
          agentId: agentWorkspace.activeId,
          capabilityIds: snapshot.capabilities.map((item) => item.id),
          ...(!conversation.isBlankSession && conversation.activeSessionId ? { sessionId: conversation.activeSessionId } : {})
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
        extensionKind: item.extensionKind,
        pluginEnabled: item.pluginEnabled,
        manualOnly: item.manualOnly,
        toolSets: [...item.toolSets],
        availability: item.availability
      }));
      snapshot.capabilities = catalogItems;
      const enabledPluginIds = new Set(data.enabledPluginIds ?? []);
      const preparedById = new Map(catalogItems.map((item) => [item.id, item]));
      workspace.capabilities = workspace.capabilities.map((item) => preparedById.get(item.id)
        ?? (item.pluginId && enabledPluginIds.has(item.pluginId)
          ? { ...item, pluginEnabled: true, availability: item.availability === "plugin-disabled" ? "available" : item.availability }
          : item));
      if (enabledPluginIds.size > 0) {
        extensionSettings.resources = extensionSettings.resources.map((resource) => resource.pluginId && enabledPluginIds.has(resource.pluginId)
          ? { ...resource, enabled: true, projectEnabled: true, projectConfigured: true }
          : resource);
        void loadSkills();
      }
      conversation.selectedCapabilities = catalogItems;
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
      for (let index = conversation.messages.length - 1; index >= 0 && refs.length < maxItems && userTurns < maxTurns; index -= 1) {
        const messageItem = conversation.messages[index];
        if (messageCanProvideRecentMedia(messageItem)) {
          for (const block of messageDisplayBlocks(messageItem)) {
            if (refs.length >= maxItems) break;
            if (block.type === "image") pushRef("image", mediaReferencePathForBlock(block, activeProject.get().path));
            if (block.type === "video") pushRef("video", mediaReferencePathForBlock(block, activeProject.get().path));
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
      const relativePath = mediaProjectRelativePath(value, activeProject.get().path);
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
          const response = await fetch(`/api/attachments?operation=download&projectId=${encodeURIComponent(workspace.activeProjectId)}&path=${encodeURIComponent(sourcePath)}`);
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
      conversation.draft = `${conversation.draft.trimEnd()}${conversation.draft.trimEnd() ? "\n" : ""}${text}`;
      void lifecycle.afterRender(() => { resizeDraftInput(); workspace.draftInput?.focus(); });
    }
function canReferenceMediaBlock(block: ChatMessageBlock): boolean {
      return mediaReferencePathForBlock(block, activeProject.get().path).length > 0;
    }
function referenceMediaBlock(block: ChatMessageBlock) {
      const path = mediaReferencePathForBlock(block, activeProject.get().path);
      if (!path) return;
      appendProjectReference(path, `已引用 ${basenameForDisplay(path)}。`);
    }
function appendProjectReference(path: string, message: string) {
      const prefix = conversation.draft.trimEnd() ? "\n" : "";
      conversation.draft = `${conversation.draft.trimEnd()}${prefix}@${path}`;
      workspace.notice = message;
      void lifecycle.afterRender(() => {
        resizeDraftInput();
        workspace.draftInput?.focus();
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
      return mediaProjectRelativePath(path, activeProject.get().path) || path;
    }
async function optimizeReferencedProjectImage(path: string, name: string, force = false): Promise<{ name: string; relativePath: string } | null> {
      const response = await fetch(`/api/attachments?operation=download&projectId=${encodeURIComponent(workspace.activeProjectId)}&path=${encodeURIComponent(path)}`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      const sourceFile = new File([blob], name, { type: blob.type || "application/octet-stream" });
      const prepared = await prepareAttachmentFileForUpload(sourceFile, force);
      if (!prepared.optimized) return null;
      const uploadResponse = await uploadPreparedAttachment("/api/attachments?operation=upload-temp", prepared, workspace.activeProjectId);
      const data = (await uploadResponse.json().catch(() => ({}))) as { name?: string; relativePath?: string; error?: string };
      if (!uploadResponse.ok || data.error || !data.name || !data.relativePath) {
        throw new Error(data.error ?? `HTTP ${uploadResponse.status}`);
      }
      return { name: data.name, relativePath: data.relativePath };
    }
function openImageViewer(next: Omit<ImageViewerState, "naturalWidth" | "naturalHeight" | "zoom" | "fitMode">) {
      workspace.imageViewer = {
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
      workspace.imageViewer = null;
    }
function handleImageViewerLoad(event: Event) {
      const viewer = workspace.imageViewer;
      const image = event.currentTarget;
      if (!viewer || !(image instanceof HTMLImageElement)) return;
      viewer.naturalWidth = image.naturalWidth;
      viewer.naturalHeight = image.naturalHeight;
      void lifecycle.afterRender(fitImageViewer);
    }
function fitImageViewer() {
      const viewer = workspace.imageViewer;
      const viewport = workspace.imageViewerViewport;
      if (!viewer?.naturalWidth || !viewer.naturalHeight || !viewport) return;
      const availableWidth = Math.max(1, viewport.clientWidth - 48);
      const availableHeight = Math.max(1, viewport.clientHeight - 48);
      viewer.zoom = clampImageViewerZoom(Math.min(1, availableWidth / viewer.naturalWidth, availableHeight / viewer.naturalHeight));
      viewer.fitMode = true;
      viewport.scrollTo({ top: 0, left: 0 });
    }
function showImageAtActualSize() {
      const viewer = workspace.imageViewer;
      if (!viewer) return;
      viewer.zoom = 1;
      viewer.fitMode = false;
    }
function zoomImageViewer(factor: number) {
      const viewer = workspace.imageViewer;
      if (!viewer) return;
      viewer.zoom = clampImageViewerZoom(viewer.zoom * factor);
      viewer.fitMode = false;
    }
function handleImageViewerWheel(event: WheelEvent) {
      const viewer = workspace.imageViewer;
      const viewport = workspace.imageViewerViewport;
      const image = workspace.imageViewerImage;
      if (!viewer || !viewport || !image) return;
      const before = image.getBoundingClientRect();
      const imageX = before.width > 0 ? (event.clientX - before.left) / before.width : 0.5;
      const imageY = before.height > 0 ? (event.clientY - before.top) / before.height : 0.5;
      const nextZoom = clampImageViewerZoom(viewer.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
      if (nextZoom === viewer.zoom) return;
      viewer.zoom = nextZoom;
      viewer.fitMode = false;
      void lifecycle.afterRender(() => {
        const after = workspace.imageViewerImage?.getBoundingClientRect();
        if (!after) return;
        viewport.scrollLeft += after.left + imageX * after.width - event.clientX;
        viewport.scrollTop += after.top + imageY * after.height - event.clientY;
      });
    }
function handleImageViewerKeydown(event: KeyboardEvent) {
      if (!workspace.imageViewer) return;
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
      workspace.workspaceWidth = window.innerWidth;
      if (workspace.imageViewer?.fitMode) fitImageViewer();
    }
async function saveExecutionPolicySettings() {
      if (!workspace.activeProjectId || workspace.isSavingExecutionPolicy) return;
      const projectId = workspace.activeProjectId;
      workspace.isSavingExecutionPolicy = true;
      workspace.fileAssociationsError = "";
      workspace.settingsSaveError = "";
      try {
        if (workspace.activeSettingsPage === "agent") {
          if (!await agentWorkspace.save()) { workspace.settingsSaveError = agentWorkspace.error; return; }
          const promptsChanged = await promptSettings.save(projectId);
          if (projectId !== workspace.activeProjectId) return;
          if (promptsChanged) {
            conversation.systemPrompt = null;
            void loadPromptFiles();
          }
          workspace.notice = promptsChanged ? "设置已保存，规则将在下一轮回答生效。" : "设置已保存。";
          return;
        }
        if (workspace.activeSettingsPage === "applications") {
          if (!workspace.fileAssociationsLoaded || !fileAssociationsDirty.get()) return;
          const patch: Record<string, string | null> = {};
          for (const type of new Set([...Object.keys(workspace.savedFileAssociations), ...Object.keys(workspace.fileAssociations)])) {
            if (workspace.savedFileAssociations[type] !== workspace.fileAssociations[type]) patch[type] = workspace.fileAssociations[type] ?? null;
          }
          const saved = await fetch("/api/file-associations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ patch }) });
          const result = await saved.json();
          if (!saved.ok) throw new Error(result.error ?? "默认打开方式保存失败");
          if (projectId !== workspace.activeProjectId) return;
          workspace.savedFileAssociations = { ...result.associations }; workspace.fileAssociations = { ...result.associations };
          workspace.notice = "设置已保存。";
          return;
        }
        if (workspace.activeSettingsPage !== "permissions" || !workspace.executionPolicyDirty) return;
        const response = await fetch("/api/project-runtime-settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            executionMode: workspace.executionMode,
            approvalMode: workspace.approvalMode,
            approvalTimeoutMs: workspace.approvalTimeoutMs
          })
        });
        const data = (await response.json().catch(() => ({}))) as Partial<ConfigSummary> & { error?: string };
        if (!response.ok || data.error || !data.executionMode || !data.approvalMode || !data.approvalTimeoutMs) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        if (projectId !== workspace.activeProjectId) return;
        executionPolicyRevision++; workspace.executionPolicyDirty = false;
        workspace.approvalMode = data.approvalMode;
        workspace.approvalTimeoutMs = data.approvalTimeoutMs;
        workspace.executionMode = data.executionMode;
        if (workspace.configSummary) {
          workspace.configSummary = { ...workspace.configSummary, executionMode: data.executionMode, approvalMode: data.approvalMode, approvalTimeoutMs: data.approvalTimeoutMs };
        }
        workspace.notice = "当前项目的设置已保存。";
      } catch (error) {
        if (projectId === workspace.activeProjectId) {
          const message = `设置保存失败：${error instanceof Error ? error.message : String(error)}`;
          if (workspace.activeSettingsPage === "applications") workspace.fileAssociationsError = message;
          else workspace.settingsSaveError = message;
        }
      } finally {
        workspace.isSavingExecutionPolicy = false;
      }
    }
function markExecutionPolicyDirty() { workspace.executionPolicyDirty = true; executionPolicyRevision++; }
function toggleSessionContextPruning() {
      workspace.compressOldToolResults = !workspace.compressOldToolResults;
      workspace.contextPruningStats = null;
      writeSessionContextPruningPreference(conversation.activeSessionId, workspace.compressOldToolResults);
      const sessionId = conversation.activeSessionId;
      if (!sessionId || conversation.isBlankSession) return;
      void sendAgentCommand(sessionId, { type: "set_context_pruning", enabled: workspace.compressOldToolResults }).catch(() => {
        // The next prompt also carries this setting, so a temporarily inactive runtime can sync later.
      });
    }
async function toggleSkillModelInvocation(skill: SkillItem) {
      if (!skillCanToggleModelInvocation(skill)) {
        extensionSettings.skillError = "系统内置 Skill 不能在这里直接修改；如需调整，请复制到全局或项目 Skill 后再改。";
        return;
      }
      extensionSettings.skillTogglePath = skill.filePath;
      extensionSettings.skillError = "";
      const nextDisabled = !skill.disableModelInvocation;
      try {
        const response = await fetch("/api/skills", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: workspace.activeProjectId, skillId: skill.id, disableModelInvocation: nextDisabled })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        extensionSettings.skills = extensionSettings.skills.map((item) =>
          item.filePath === skill.filePath ? { ...item, disableModelInvocation: nextDisabled } : item
        );
        workspace.notice = nextDisabled ? "已从模型提示词隐藏该 Skill。" : "已允许模型自动看到该 Skill。";
      } catch (error) {
        extensionSettings.skillError = error instanceof Error ? error.message : String(error);
      } finally {
        extensionSettings.skillTogglePath = "";
      }
    }
async function searchSkills() {
      const query = extensionSettings.skillSearchQuery.trim();
      if (!query) return;
      extensionSettings.isSearchingSkills = true;
      extensionSettings.skillSearchError = "";
      extensionSettings.skillSearchResults = [];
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
        extensionSettings.skillSearchResults = data.results ?? [];
        if (extensionSettings.skillSearchResults.length === 0) extensionSettings.skillSearchError = "没有搜到匹配的 Skill。";
      } catch (error) {
        extensionSettings.skillSearchError = error instanceof Error ? error.message : String(error);
      } finally {
        extensionSettings.isSearchingSkills = false;
      }
    }
async function installSkillPackage(result: { package: string }) {
      extensionSettings.installingSkillPackage = result.package;
      extensionSettings.skillSearchError = "";
      try {
        const response = await fetch("/api/skills/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ package: result.package, scope: extensionSettings.skillInstallScope, projectId: workspace.activeProjectId })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        extensionSettings.skillAddMode = false;
        extensionSettings.skillPluginMode = false;
        await loadSkills();
        workspace.notice = `已安装 Skill：${result.package}`;
      } catch (error) {
        extensionSettings.skillSearchError = error instanceof Error ? error.message : String(error);
      } finally {
        extensionSettings.installingSkillPackage = "";
      }
    }
function resetResourceImportPreview() {
      extensionSettings.resourceImportPreview = null;
      extensionSettings.resourceImportOverwrite = false;
      extensionSettings.resourceImportError = "";
    }
function setResourceImportKind(kind: ResourceImportKind) {
      extensionSettings.resourceImportKind = kind;
      resetResourceImportPreview();
    }
function setResourceImportScope(scope: ResourceImportScope) {
      extensionSettings.resourceImportScope = scope;
      resetResourceImportPreview();
    }
async function previewResourceImport() {
      if (!workspace.activeProjectId) return;
      const sourcePath = extensionSettings.resourceImportPath.trim();
      if (!sourcePath) {
        extensionSettings.resourceImportError = "先填写本地来源路径。";
        return;
      }
      extensionSettings.isPreviewingResourceImport = true;
      extensionSettings.resourceImportError = "";
      extensionSettings.resourceImportPreview = null;
      extensionSettings.resourceImportOverwrite = false;
      try {
        const response = await fetch("/api/resources/import/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: workspace.activeProjectId,
            kind: extensionSettings.resourceImportKind,
            scope: extensionSettings.resourceImportScope,
            sourcePath
          })
        });
        const data = (await response.json()) as { preview?: ResourceImportPreview; error?: string };
        if (!response.ok || !data.preview) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        extensionSettings.resourceImportPreview = data.preview;
        extensionSettings.resourceImportOverwrite = false;
      } catch (error) {
        extensionSettings.resourceImportError = error instanceof Error ? error.message : String(error);
      } finally {
        extensionSettings.isPreviewingResourceImport = false;
      }
    }
async function applyResourceImport() {
      if (!workspace.activeProjectId || !extensionSettings.resourceImportPreview) return;
      if (extensionSettings.resourceImportPreview.exists && !extensionSettings.resourceImportOverwrite) {
        extensionSettings.resourceImportError = "目标已存在，勾选覆盖后再导入。";
        return;
      }
      extensionSettings.isApplyingResourceImport = true;
      extensionSettings.resourceImportError = "";
      try {
        const response = await fetch("/api/resources/import/apply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: workspace.activeProjectId,
            kind: extensionSettings.resourceImportPreview.kind,
            scope: extensionSettings.resourceImportPreview.scope,
            sourcePath: extensionSettings.resourceImportPreview.sourcePath,
            overwrite: extensionSettings.resourceImportOverwrite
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
        extensionSettings.resources = data.resources ?? extensionSettings.resources;
        extensionSettings.skills = data.skills ?? extensionSettings.skills;
        resetExtensionDrafts();
        if (data.preview.kind === "app") {
          extensionSettings.extensionTab = "apps"; extensionSettings.skillPluginMode = false; extensionSettings.skillAddMode = false;
          await loadApps(); extensionSettings.selectedAppKey = appWorkspaceState.snapshot.apps.find(app => app.packageId === data.preview?.id)?.key ?? "";
        } else if (data.preview.kind === "plugin") {
          extensionSettings.extensionTab = "plugins";
          extensionSettings.skillPluginMode = true;
          extensionSettings.skillAddMode = false;
          extensionSettings.selectedSkillPath = "";
          extensionSettings.selectedExtensionPath = data.preview.targetPath;
        } else {
          extensionSettings.extensionTab = "skills";
          extensionSettings.skillPluginMode = false;
          extensionSettings.skillAddMode = false;
          extensionSettings.selectedSkillPath = data.preview.detailPath;
        }
        extensionSettings.resourceImportPreview = null;
        extensionSettings.resourceImportPath = "";
        extensionSettings.resourceImportOverwrite = false;
        await Promise.all([loadSkills(), loadResources(), loadTools(), loadRuntimeState()]);
        workspace.notice = `已导入${data.preview.kind === "app" ? "应用" : data.preview.kind === "plugin" ? "插件" : "Skill"}：${data.preview.name}`;
      } catch (error) {
        extensionSettings.resourceImportError = error instanceof Error ? error.message : String(error);
      } finally {
        extensionSettings.isApplyingResourceImport = false;
      }
    }
function resetExtensionDrafts() {
      const next: Record<string, ExtensionDraft> = {};
      for (const resource of extensionResources.get()) {
        next[resource.path] = initialExtensionDraft(resource);
      }
      extensionSettings.extensionDrafts = next;
      if (!extensionSettings.selectedExtensionPath && extensionResources.get().length > 0) {
        extensionSettings.selectedExtensionPath = extensionResources.get()[0].path;
      }
      extensionSettings.extensionPanelNeedsReload = false;
      extensionPanelReloadPaths.clear();
      extensionSettings.extensionSaveStatus = "";
    }
function initialExtensionDraft(resource: ResourceItem): ExtensionDraft {
      return { enabled: resource.enabled,
        backgroundEnabled: resource.projectBackgroundConfigured ? resource.projectBackgroundEnabled ?? false : resource.globalBackgroundEnabled ?? false,
        config: cloneConfig(resource.config?.effective ?? {}) };
    }
function extensionDraft(resource: ResourceItem): ExtensionDraft {
      return extensionSettings.extensionDrafts[resource.path] ?? initialExtensionDraft(resource);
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
      extensionSettings.extensionDrafts = { ...extensionSettings.extensionDrafts, [resource.path]: { ...draft, backgroundEnabled: !draft.backgroundEnabled } };
    }
function toggleExtensionResource(resource: ResourceItem) {
      extensionSettings.extensionError = "";
      extensionSettings.extensionSaveStatus = "";
      const draft = extensionDraft(resource);
      extensionSettings.extensionDrafts = {
        ...extensionSettings.extensionDrafts,
        [resource.path]: { ...draft, enabled: !draft.enabled }
      };
    }
function selectExtensionResource(resource: ResourceItem) {
      extensionSettings.selectedExtensionPath = resource.path;
      extensionSettings.extensionDetailTab = "settings";
      extensionSettings.extensionConfigGroupId = "";
      extensionSettings.extensionAdvancedOpen = false;
      extensionSettings.skillPluginMode = true;
      extensionSettings.skillAddMode = false;
      extensionSettings.selectedSkillPath = "";
    }
function extensionConfigPanelUrl(resource: ResourceItem): string {
      if (!workspace.activeProjectId || !resource.manifest?.configPanel) return "";
      const params = new URLSearchParams({
        projectId: workspace.activeProjectId,
        path: resource.path,
        scope: "project",
        theme: workspace.isDarkMode ? "dark" : "light"
      });
      return `/api/extensions/config-panel?${params.toString()}`;
    }
function extensionConfigPanelHeight(resource: ResourceItem): string {
      const height = resource.manifest?.configPanel?.height;
      return `${typeof height === "number" && Number.isFinite(height) ? Math.max(180, height) : 260}px`;
    }
function updateExtensionConfigFieldValue(field: PluginSchemaField, value: unknown) {
      const resource = selectedExtension.get();
      if (!resource) return;
      const draft = extensionDraft(resource);
      const nextConfig = setNestedConfigValue(draft.config, field.path, value);
      extensionSettings.extensionDrafts = {
        ...extensionSettings.extensionDrafts,
        [resource.path]: {
          ...draft,
          config: nextConfig
        }
      };
    }
function pluginModelOptionsForSelectedField(field: PluginSchemaField) {
      const kind = field.modelKind ?? "chat";
      const options = kind === "chat"
        ? pluginModelOptions.get()
        : pluginCapabilityModelOptions.get().filter((option) => option.kind === kind);
      return pluginModelOptionsForField(field, options);
    }
function handleExtensionConfigPanelMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const data = event.data as unknown;
      if (!isRecord(data)) return;
      if (data.type === "pinory:config-panel-patch") {
        const panel = [...document.querySelectorAll<HTMLIFrameElement>(".extension-panel-host iframe")].find(frame => frame.contentWindow === event.source);
        if (!panel) return;
        try {
          if (data.kind === "plugin") {
            const resource = selectedExtension.get();
            if (!resource?.manifest?.configPanel || data.path !== resource.path) return;
            const draft = extensionDraft(resource);
            extensionSettings.extensionDrafts = { ...extensionSettings.extensionDrafts, [resource.path]: { ...draft, config: mergeConfigPanelPatch(draft.config, data.patch) } };
            extensionSettings.extensionPanelNeedsReload = true;
            extensionPanelReloadPaths.add(resource.path);
            extensionSettings.extensionSaveStatus = "待保存并重载";
          } else if (data.kind === "app") {
            const app = selectedApp.get();
            if (!app?.configPanel || data.packageId !== app.packageId) return;
            const draft = appDraft(app);
            extensionSettings.appDrafts = { ...extensionSettings.appDrafts, [app.packageId]: { ...draft, config: mergeConfigPanelPatch(draft.config, data.patch) } };
            extensionSettings.appPanelNeedsReload = true;
            extensionSettings.appSaveStatus = "待保存并重载";
          }
        } catch (error) {
          extensionSettings.extensionError = error instanceof Error ? error.message : String(error);
        }
        return;
      }
      if (data.type === "pinory:app-config-dirty") {
        const app = selectedApp.get();
        if (app && data.packageId === app.packageId) { extensionSettings.appPanelNeedsReload = true; extensionSettings.appSaveStatus = "待保存并重载"; }
        return;
      }
      if (data.type === "pinory:extension-config-dirty") {
        const resource = selectedExtension.get();
        if (!resource || data.path !== resource.path) return;
        extensionSettings.extensionPanelNeedsReload = true;
        extensionPanelReloadPaths.add(resource.path);
        extensionSettings.extensionSaveStatus = "待保存并重载";
        return;
      }
      if (data.type !== "pinory:extension-config-group") return;
      const resource = selectedExtension.get();
      if (!resource || data.path !== resource.path || typeof data.groupId !== "string") return;
      if (!extensionConfigGroups.get().some((group) => group.id === data.groupId)) return;
      extensionSettings.extensionConfigGroupId = data.groupId;
      extensionSettings.extensionAdvancedOpen = false;
    }
async function saveExtensionChanges() {
      if (!workspace.activeProjectId || !hasExtensionDraftChanges.get()) return;
      extensionSettings.isSavingExtensions = true;
      extensionSettings.extensionTogglePath = "";
      extensionSettings.extensionError = "";
      extensionSettings.extensionSaveStatus = "";
      try {
        const changes = extensionResources.get().flatMap((resource) => {
          const draft = extensionDraft(resource);
          return draft.enabled !== resource.enabled ? [{ path: resource.path, enabled: draft.enabled, targetScope: "project" }] : [];
        });
        const configPatches = extensionResources.get().flatMap((resource) => {
          const draft = extensionDraft(resource);
          return !sameJsonObject(draft.config, resource.config?.effective ?? {}) ? [{ path: resource.path, config: draft.config, targetScope: "project" }] : [];
        });
        const backgroundChanges = extensionResources.get().flatMap(resource => {
          if (!extensionHasBackground(resource)) return [];
          const draft = extensionDraft(resource);
          return draft.backgroundEnabled !== initialExtensionDraft(resource).backgroundEnabled ? [{ path: resource.path, targetScope: "project", backgroundEnabled: draft.backgroundEnabled }] : [];
        });
        const response = await fetch("/api/extensions", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: workspace.activeProjectId,
            changes,
            configPatches,
            backgroundChanges,
            reload: extensionSettings.extensionPanelNeedsReload,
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
        extensionSettings.resources = data.resources ?? [];
        resetExtensionDrafts();
        await Promise.all([loadSkills(), loadTools()]);
        if (conversation.activeSessionId && !conversation.isBlankSession) {
          await sendAgentCommand(conversation.activeSessionId, { type: "get_state" });
          connectEvents(conversation.activeSessionId);
          await loadRuntimeState();
        } else {
          await loadRuntimeState();
        }
        const failedMcpRefreshes = (data.mcpToolCache ?? []).filter((item) => !item.success);
        if (failedMcpRefreshes.length > 0) {
          const detail = failedMcpRefreshes.map((item) => `${item.pluginId}/${item.serverName}: ${item.error ?? "刷新失败"}${item.stale ? "（仍保留旧缓存）" : ""}`).join("；");
          extensionSettings.extensionError = `插件设置已保存，但 MCP 工具清单刷新失败：${detail}`;
          extensionSettings.extensionSaveStatus = "已保存，MCP 刷新失败";
          workspace.notice = extensionSettings.extensionError;
        } else {
          extensionSettings.extensionSaveStatus = "已保存并重载";
          workspace.notice = "插件设置已保存并重载。";
        }
      } catch (error) {
        extensionSettings.extensionError = error instanceof Error ? error.message : String(error);
        extensionSettings.extensionSaveStatus = "保存失败";
      } finally {
        extensionSettings.isSavingExtensions = false;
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
      const projectPath = activeProject.get().path.replace(/[\\/]+$/, "");
      if (isSameOrChildDisplayPath(normalized, projectPath)) {
        const relative = normalized.slice(projectPath.length).replace(/^\//, "");
        return relative || ".";
      }
      const agentPath = workspace.configSummary?.agentDir.replace(/[\\/]+$/, "");
      if (agentPath && isSameOrChildDisplayPath(normalized, agentPath)) {
        return `~/.pi${normalized.slice(agentPath.length).replace(/\\/g, "/")}`;
      }
      return normalized;
    }
function uninstallExtensionResource(resource: ResourceItem) {
      if (!workspace.activeProjectId || resource.scope === "builtin" || !["extension", "skill"].includes(resource.type) || extensionSettings.isSavingExtensions) return;
      extensionSettings.uninstallRequest = { projectId: workspace.activeProjectId, kind: resource.type === "skill" ? "skill" : "plugin", targetPath: resource.path, name: resource.name };
    }
const selectedSkillUninstallResource = computed(() => {
      const skill = selectedSkill.get();
      if (!skill) return undefined;
      return extensionSettings.resources.find(resource => resource.type === "skill" && resource.scope !== "builtin" &&
        (isSameDisplayPath(resource.path, skill.baseDir) || isSameDisplayPath(resource.path, skill.filePath)));
    });
function isSameDisplayPath(left: string, right: string) {
      return isSameOrChildDisplayPath(left, right) && isSameOrChildDisplayPath(right, left);
    }
async function handleUninstallCompleted(request: ExtensionUninstallRequest, warning: string) {
      extensionSettings.uninstallRequest = null;
      workspace.notice = warning || `已卸载${{ app: "应用", plugin: "插件", skill: "Skill" }[request.kind]}：${request.name}`;
      if (request.projectId !== workspace.activeProjectId) return;
      await Promise.all([loadResources(), loadApps(request.projectId), loadSkills(), loadTools(), loadRuntimeState()]);
      resetExtensionDrafts();
      if (!extensionResources.get().some(item => item.path === extensionSettings.selectedExtensionPath)) extensionSettings.selectedExtensionPath = extensionResources.get()[0]?.path ?? "";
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
      const textarea = workspace.draftInput;
      if (!textarea) return;

      textarea.style.height = "auto";
      const maxHeight = Math.max(120, Math.round(window.innerHeight * 0.32));
      const nextHeight = Math.min(textarea.scrollHeight, maxHeight);
      textarea.style.height = `${nextHeight}px`;
      textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
    }
function syncComposerLayout() {
      const textarea = workspace.draftInput;
      const composer = workspace.composerForm;
      if (!textarea || !composer) return;
      const next = shouldExpandComposer({
        editorHeight: textarea.getBoundingClientRect().height,
        composerWidth: composer.getBoundingClientRect().width,
        hasAttachments: conversation.attachments.length > 0
      });
      if (workspace.isComposerExpanded !== next) workspace.isComposerExpanded = next;
    }
function connectComposerLayoutObserver() {
      stopComposerLayout?.();
      stopComposerLayout = null;
      if (!workspace.draftInput || !workspace.composerForm) {
        syncComposerLayout();
        return;
      }
      stopComposerLayout = observeLayout([workspace.draftInput, workspace.composerForm], syncComposerLayout);
      syncComposerLayout();
    }
function connectComposerStatusObserver(statusElement: HTMLElement | null) {
      stopComposerStatusLayout?.();
      stopComposerStatusLayout = null;
      if (!statusElement) {
        workspace.composerStatusHeight = 0;
        return;
      }
      const sync = () => {
        workspace.composerStatusHeight = Math.ceil(statusElement.getBoundingClientRect().height) + 6;
      };
      sync();
      stopComposerStatusLayout = observeLayout([statusElement], sync);
    }
function handleDraftInput() {
      resizeDraftInput();
    }
function handleDraftCompositionStart() {
      conversation.isDraftComposing = true;
    }
function handleDraftCompositionEnd() {
      conversation.isDraftComposing = false;
      conversation.lastDraftCompositionEndAt = Date.now();
    }
function handleDraftKeydown(event: KeyboardEvent) {
      if (event.key !== "Enter" || event.shiftKey) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.isComposing || conversation.isDraftComposing || event.keyCode === 229) return;
      if (Date.now() - conversation.lastDraftCompositionEndAt < 80) return;
      // Mobile Return inserts a newline; touch-enabled desktop computers still
      // use Enter to send. Pointer precision and viewport width are not an OS.
      if (workspace.isMobilePlatform) return;
      event.preventDefault();
      if (conversation.isStreaming) {
        void sendSteer();
        return;
      }
      void submitPrompt();
    }
async function sendSteer() {
      if (conversation.selectedCapabilities.length > 0) {
        workspace.notice = "当前回复完成后再使用所选 Skill 或能力。";
        return;
      }
      const rawMessage = buildPromptMessage();
      if (!rawMessage) return;
      const submittedDraft = captureComposerDraft();
      cancelBackgroundMessageLoad();
      closeComposerPopovers();
      const sid = conversation.activeSessionId;
      if (!sid) return;
      const wasStreaming = conversation.isStreaming;
      if (!wasStreaming && !ensureModelReady()) return;
      const promptModel = snapshotPromptModelSelection(wasStreaming ? activeModel.get() : sendModel.get());
      const promptThinkingLevel = workspace.sendThinkingLevel;
      const preparedMessage = await preparePromptMessageForSend(rawMessage, promptModel);
      const message = preparedMessage.message;
      const clientIds = createClientTurnIds();
      const pendingMessage = createPendingMessage(rawMessage, submittedDraft.attachments, pendingAnchorKeyForCurrentTurn(), clientIds);
      pendingMessage.time = "引导中";
      conversation.pendingMessages = [...conversation.pendingMessages, pendingMessage];
      clearSubmittedComposerDraft(submittedDraft);
      workspace.notice = formatPreparedPromptNotice(preparedMessage, "正在发送引导...");
      try {
        connectEvents(sid);
        const command = wasStreaming
          ? attachPreparedImages({ type: "steer", message, ...clientIds }, preparedMessage)
          : attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, streamingBehavior: "steer", ...clientIds }, preparedMessage), promptModel, promptThinkingLevel);
        await sendAgentCommand(sid, { ...command, compressOldToolResults: workspace.compressOldToolResults });
        markPendingMessageSent(pendingMessage.id, "已发送引导");
        workspace.notice = formatPreparedPromptNotice(preparedMessage, "已发送引导。");
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        failPendingMessage(pendingMessage.id, errorMessage);
        restoreRejectedDraft(sid, submittedDraft);
        workspace.notice = `引导失败：${errorMessage}`;
      }
    }
async function sendFollowUp() {
      if (conversation.selectedCapabilities.length > 0) {
        workspace.notice = "当前回复完成后再使用所选 Skill 或能力。";
        return;
      }
      const rawMessage = buildPromptMessage();
      if (!rawMessage) return;
      const submittedDraft = captureComposerDraft();
      cancelBackgroundMessageLoad();
      closeComposerPopovers();
      const sid = conversation.activeSessionId;
      if (!sid) return;
      const wasStreaming = conversation.isStreaming;
      if (!wasStreaming && !ensureModelReady()) return;
      const promptModel = snapshotPromptModelSelection(wasStreaming ? activeModel.get() : sendModel.get());
      const promptThinkingLevel = workspace.sendThinkingLevel;
      const preparedMessage = await preparePromptMessageForSend(rawMessage, promptModel);
      const message = preparedMessage.message;
      const clientIds = createClientTurnIds();
      const pendingMessage = createPendingMessage(rawMessage, submittedDraft.attachments, pendingAnchorKeyForCurrentTurn(), clientIds);
      pendingMessage.time = "跟进排队";
      conversation.pendingMessages = [...conversation.pendingMessages, pendingMessage];
      clearSubmittedComposerDraft(submittedDraft);
      workspace.notice = formatPreparedPromptNotice(preparedMessage, "正在发送跟进...");
      try {
        connectEvents(sid);
        const command = wasStreaming
          ? attachPreparedImages({ type: "follow_up", message, ...clientIds }, preparedMessage)
          : attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, streamingBehavior: "followUp", ...clientIds }, preparedMessage), promptModel, promptThinkingLevel);
        await sendAgentCommand(sid, { ...command, compressOldToolResults: workspace.compressOldToolResults });
        markPendingMessageSent(pendingMessage.id, "已排队");
        workspace.notice = formatPreparedPromptNotice(preparedMessage, "已发送跟进。");
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        failPendingMessage(pendingMessage.id, errorMessage);
        restoreRejectedDraft(sid, submittedDraft);
        workspace.notice = `跟进失败：${errorMessage}`;
      }
    }
function clearStopGenerationTimer() {
      if (stopGenerationTimer === null) return;
      window.clearTimeout(stopGenerationTimer);
      stopGenerationTimer = null;
    }
function settleGenerationStop() {
      clearStopGenerationTimer();
      conversation.isStoppingGeneration = false;
    }
function scheduleStopGenerationReconciliation(sessionId: string, revision: number, viewRevision: number) {
      clearStopGenerationTimer();
      stopGenerationTimer = window.setTimeout(() => {
        stopGenerationTimer = null;
        if (
          revision !== stopGenerationRevision
          || !isCurrentRuntimeView(sessionId, viewRevision)
          || !conversation.isStoppingGeneration
        ) return;
        const fallbackMessages = [...conversation.messages];
        void refreshRuntimeAfterAgentEnd(
          Math.max(conversation.messageWindowTotal, fallbackMessages.length),
          fallbackMessages,
          sessionId,
          viewRevision
        ).catch(() => undefined).then(() => {
          if (
            revision !== stopGenerationRevision
            || !isCurrentRuntimeView(sessionId, viewRevision)
            || !conversation.isStoppingGeneration
          ) return;
          endStreamingDisplay();
          conversation.agentPhase = null;
          settleGenerationStop();
          workspace.notice = "已停止生成。";
        });
      }, 1500);
    }
async function stopGeneration() {
      if (!conversation.activeSessionId || conversation.isStoppingGeneration) return;
      const revision = ++stopGenerationRevision;
      const viewRevision = runtimeViewRevision;
      const submission = pendingPromptSubmission?.viewRevision === viewRevision ? pendingPromptSubmission.promise : null;
      conversation.isStoppingGeneration = true;
      workspace.notice = "正在停止生成...";
      try {
        // The stop button is shown while a new session or prompt is still being
        // submitted. Abort only after that prompt has reached the session.
        const submitted = submission ? await submission : true;
        if (revision !== stopGenerationRevision || viewRevision !== runtimeViewRevision || !conversation.isStoppingGeneration) return;
        if (!submitted) {
          settleGenerationStop();
          return;
        }
        const sid = conversation.activeSessionId;
        await sendAgentCommand(sid, { type: "abort" });
        if (
          revision !== stopGenerationRevision
          || !isCurrentRuntimeView(sid, viewRevision)
          || !conversation.isStoppingGeneration
        ) return;
        scheduleStopGenerationReconciliation(sid, revision, viewRevision);
      } catch (error) {
        if (revision !== stopGenerationRevision) return;
        settleGenerationStop();
        const message = error instanceof Error ? error.message : String(error);
        workspace.notice = `停止生成失败：${message}`;
      }
    }
async function submitPrompt() {
      if (conversation.isStreaming) {
        await sendSteer();
        return;
      }
      if (conversation.isSubmittingPrompt) return;
      const rawMessage = buildPromptMessage();
      if (!rawMessage && conversation.selectedCapabilities.length === 0) return;
      const submittedDraft = captureComposerDraft();
      const submissionViewRevision = runtimeViewRevision;
      let submissionSessionId = conversation.activeSessionId;
      const submissionProjectId = workspace.activeProjectId;
      const submissionAgentId = agentWorkspace.activeId;
      const isSubmissionCurrent = () => isCurrentConversationView(submissionSessionId, submissionViewRevision)
        && workspace.activeProjectId === submissionProjectId && agentWorkspace.activeId === submissionAgentId;
      cancelBackgroundMessageLoad();
      if (!ensureModelReady()) return;
      conversation.isSubmittingPrompt = true;
      workspace.notice = "正在准备发送…";
      const promptModel = snapshotPromptModelSelection(sendModel.get());
      const promptThinkingLevel = workspace.sendThinkingLevel;
      closeComposerPopovers();
      const pendingAttachments = submittedDraft.attachments;
      let preparedMessage: PreparedPromptMessage;
      try {
        preparedMessage = rawMessage
          ? await preparePromptMessageForSend(rawMessage, promptModel)
          : { message: "", images: [], optimizedCount: 0, skippedCount: 0, recentMediaCount: 0 };
      } catch (error) {
        if (isSubmissionCurrent()) conversation.isSubmittingPrompt = false;
        if (isSubmissionCurrent()) workspace.notice = `发送准备失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      if (!isSubmissionCurrent()) {
        if (isSubmissionCurrent()) conversation.isSubmittingPrompt = false;
        return;
      }
      const message = preparedMessage.message;
      let preparedCapabilities: PreparedCapability[];
      try {
        preparedCapabilities = await prepareCapabilitiesForSend(submittedDraft);
      } catch (error) {
        if (isSubmissionCurrent()) conversation.isSubmittingPrompt = false;
        if (isSubmissionCurrent()) workspace.notice = `能力准备失败：${error instanceof Error ? error.message : String(error)}`;
        return;
      }
      if (!isSubmissionCurrent()) {
        if (isSubmissionCurrent()) conversation.isSubmittingPrompt = false;
        return;
      }
      const clientIds = createClientTurnIds();
      const editTargetId = conversation.pendingEditTargetId;
      const promptTargetId = !conversation.isBlankSession ? editTargetId ?? conversation.activeLeafId : null;
      const existingSessionId = conversation.activeSessionId;
      let dispatchedSessionId = existingSessionId;
      const compressForPrompt = workspace.compressOldToolResults;
      if (editTargetId && existingSessionId && !conversation.isBlankSession && conversation.activeLeafId !== editTargetId) {
        try {
          await loadContext(existingSessionId, editTargetId, { syncModelSelection: false });
        } catch (error) {
          if (isSubmissionCurrent()) conversation.isSubmittingPrompt = false;
          if (isSubmissionCurrent()) workspace.notice = `上下文准备失败：${error instanceof Error ? error.message : String(error)}`;
          return;
        }
        if (!isSubmissionCurrent()) {
          if (isSubmissionCurrent()) conversation.isSubmittingPrompt = false;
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
      conversation.agentPhase = { kind: "waiting_model" };
      workspace.notice = formatPreparedPromptNotice(preparedMessage, `正在发送，模型：${promptModel.label || "未配置"}`);
      scheduleMessagesBottomScroll("instant");
      try {
        if (conversation.isBlankSession) {
          const clientSessionId = existingSessionId || conversation.blankSessionId || createClientSessionId();
        const response = await fetch(apiUrl(`/api/agent/new?agentId=${encodeURIComponent(submissionAgentId)}`, submissionProjectId), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              cwd: activeProject.get().path,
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
            agentId: submissionAgentId,
            title: trimSessionTitle(message),
            time: formatEventTime(Date.now()),
            branch: "主线",
            depth: 0,
            ...(body.sessionPath ? { path: body.sessionPath } : {})
          };
          const existingSession = workspace.sessions.some((item) => item.id === body.sessionId);
          if (workspace.activeProjectId === submissionProjectId && agentWorkspace.activeId === submissionAgentId) {
            workspace.sessions = existingSession
              ? workspace.sessions.map((item) => (item.id === body.sessionId ? { ...item, ...localSession } : item))
              : [localSession, ...workspace.sessions];
          }
          if (isSubmissionCurrent()) {
            conversation.isBlankSession = false;
            conversation.blankSessionId = "";
            conversation.activeSessionId = body.sessionId;
            submissionSessionId = body.sessionId;
            connectEvents(body.sessionId);
          }
          await sendAgentCommand(body.sessionId, { ...attachPreparedCapabilities(attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, ...clientIds }, preparedMessage), promptModel, promptThinkingLevel), preparedCapabilities), compressOldToolResults: compressForPrompt }, submissionProjectId, submissionAgentId);
        } else {
          const sid = existingSessionId;
          if (!sid) throw new Error("No active session");
          if (isSubmissionCurrent()) connectEvents(sid);
          await sendAgentCommand(sid, { ...attachPreparedCapabilities(attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, targetId: promptTargetId, ...clientIds }, preparedMessage), promptModel, promptThinkingLevel), preparedCapabilities), compressOldToolResults: compressForPrompt }, submissionProjectId, submissionAgentId);
          if (isSubmissionCurrent()) conversation.pendingEditTargetId = null;
        }
        submitted = true;
        if (isSubmissionCurrent() && !conversation.isStoppingGeneration) workspace.notice = formatPreparedPromptNotice(preparedMessage, `已发送，模型：${promptModel.label || "未配置"}`);
        if (isSubmissionCurrent()) conversation.isSubmittingPrompt = false;
      } catch (error) {
        if (isSubmissionCurrent()) conversation.isSubmittingPrompt = false;
        if (!isSubmissionCurrent()) {
          restoreRejectedDraft(dispatchedSessionId, submittedDraft, sessionViewKey(dispatchedSessionId, submissionProjectId, submissionAgentId));
          return;
        }
        endStreamingDisplay();
        conversation.agentPhase = null;
        finishStreamingMessage(null);
        const errorMessage = error instanceof Error ? error.message : String(error);
        failLocalMessage(localUserMessage.id, errorMessage);
        restoreRejectedDraft(dispatchedSessionId, submittedDraft);
        workspace.notice = `发送失败：${errorMessage}`;
      } finally {
        finishSubmission(submitted);
        if (pendingPromptSubmission?.promise === submission) pendingPromptSubmission = null;
      }
    }
function ensureModelReady() {
      if (sendModel.get().provider && sendModel.get().modelId) return true;
      workspace.notice = modelSetupHint.get() || "当前没有可用模型，先在“模型”里保存可用配置。";
      openDialog("modelManager");
      return false;
    }
lifecycle.react(()=>conversation.draft, () => {
      void lifecycle.afterRender(resizeDraftInput);
    }, false);
lifecycle.react(()=>conversation.attachments, () => {
      void lifecycle.afterRender(syncComposerLayout);
    }, false);
lifecycle.react(()=>[workspace.composerForm,workspace.draftInput] as const, ([composer, textarea]) => {
      if (!composer || !textarea) return;
      void lifecycle.afterRender(connectComposerLayoutObserver);
    }, false);
lifecycle.react(()=>workspace.composerStatusStack, (statusElement) => {
      connectComposerStatusObserver(statusElement);
    }, false);
lifecycle.react(()=>workspace.sendModelId, () => {
      clampActiveThinkingLevel();
      clampSendThinkingLevel();
    }, false);
function writeSessionContextPruningPreference(sessionId: string, enabled: boolean): void {
      if (!sessionId || !workspace.activeProjectId) return;
      persistSessionContextPruningPreference(workspace.activeProjectId, sessionId, enabled);
    }
function loadSessionContextPruningPreference(projectId: string, sessionId: string): void {
      workspace.contextPruningStats = null;
      if (!projectId || !sessionId) {
        workspace.compressOldToolResults = false;
        return;
      }
      workspace.compressOldToolResults = readSessionContextPruningPreference(projectId, sessionId);
    }
lifecycle.react(()=>[workspace.activeProjectId,conversation.activeSessionId] as const, ([projectId, sessionId]) => {
      loadSessionContextPruningPreference(projectId, sessionId);
    }, true);
lifecycle.react(()=>conversation.activeSessionId, (nextSessionId, previousSessionId) => {
      if (nextSessionId && !conversation.isBlankSession) {
        void sendAgentCommand(nextSessionId, { type: "set_context_pruning", enabled: workspace.compressOldToolResults }).catch(() => {
          // Every prompt also carries this choice, allowing the runtime to resync when it is recreated.
        });
      }
      if (nextSessionId !== previousSessionId && workspace.activeProjectId) void refreshGitReview();
      conversation.initialMessageScrollDone = false;
      conversation.expandedToolMessageId = null;
      conversation.expandedUserMessageId = null;
      scrollAfterRender(() => {
        conversation.initialMessageScrollDone = true;
        settleConversationToBottom();
      });
    }, false);
lifecycle.react(() => visibleMessages.get().length, () => {
        if (conversation.isPreservingMessageScroll) return;
        void lifecycle.afterRender(syncMessageScroll);
      }, false);
function syncMessageScroll() {
      if (visibleMessages.get().length === 0) return;
      if (!conversation.initialMessageScrollDone) {
        conversation.initialMessageScrollDone = true;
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
      void lifecycle.afterRender(() => {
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
      workspace.secretApprovalNotice = "审批已过期，操作未执行。请重新发起。";
      if (secretApprovalNoticeTimer !== null) window.clearTimeout(secretApprovalNoticeTimer);
      secretApprovalNoticeTimer = window.setTimeout(() => {
        workspace.secretApprovalNotice = "";
        secretApprovalNoticeTimer = null;
      }, 8_000);
    }
function dismissSecretApprovalNotice() {
      if (secretApprovalNoticeTimer !== null) window.clearTimeout(secretApprovalNoticeTimer);
      secretApprovalNoticeTimer = null;
      workspace.secretApprovalNotice = "";
    }
function isSecretApprovalExpired(request: PendingSecretRequest | null | undefined) {
      return Boolean(request?.expiresAt && Date.parse(request.expiresAt) <= Date.now());
    }
function clearSecretApproval(expired = false) {
      secretApprovalRevision += 1;
      workspace.secretApprovalRequest = null;
      workspace.secretApprovalStatus = { requiresUnlock: false };
      workspace.secretApprovalError = "";
      if (expired) showSecretApprovalExpiryNotice();
    }
lifecycle.react(()=>[workspace.activeProjectId,authAuthenticated.get()] as const, () => {
      clearSecretApproval();
      dismissSecretApprovalNotice();
    }, false);
async function submitSecretApproval(approved: boolean, password = "", scope = "once") {
      const pending = workspace.secretApprovalRequest;
      if (!pending || pending.projectId !== workspace.activeProjectId || workspace.secretApprovalBusy) return;
      workspace.secretApprovalBusy = true;
      secretApprovalRevision += 1;
      workspace.secretApprovalError = "";
      try {
        const body = JSON.stringify({ projectId: pending.projectId, ...(pending.kind === "use" ? { scope, fields: pending.approvalFields } : {}), ...(approved && password ? { password } : {}) });
        password = "";
        const response = await fetch(apiUrl(`/api/secrets/pending/${encodeURIComponent(pending.id)}/${approved ? "confirm" : "deny"}`), {
          method: "POST", headers: { "Content-Type": "application/json" }, body
        });
        if (workspace.secretApprovalRequest?.id !== pending.id) return;
        if (response.ok || response.status === 404) {clearSecretApproval();if(response.ok)notifyPermissionChange(pending.projectId);}
        else if (response.status === 410) clearSecretApproval(isSecretApprovalExpired(pending));
        else {
          const payload = await response.json() as { error?: string };
          workspace.secretApprovalError = payload.error || "授权失败，请重试。";
          if (response.status === 401) clearSecretApproval();
        }
      } catch {
        if (workspace.secretApprovalRequest?.id === pending.id) workspace.secretApprovalError = "暂时无法连接服务器，请重试。";
      } finally {
        password = "";
        workspace.secretApprovalBusy = false;
        scheduleSecretConfirmationPolling(300);
      }
    }
function approveSecret(password: string, scope: string) { return submitSecretApproval(true, password, scope); }
async function pollSecretConfirmations() {
      secretConfirmationTimer = null;
      if (isSecretApprovalExpired(workspace.secretApprovalRequest)) clearSecretApproval(true);
      const projectId = workspace.activeProjectId;
      // Pending requests are authoritative; Apps and host services need not appear in the plugin list.
      if (secretConfirmationPollBusy || workspace.secretApprovalBusy || document.visibilityState !== "visible" || !projectId || (authRequired.get() && !authAuthenticated.get())) {
        if (!projectId || (authRequired.get() && !authAuthenticated.get())) clearSecretApproval();
        scheduleSecretConfirmationPolling(3000);
        return;
      }
      secretConfirmationPollBusy = true;
      const approvalRevision = secretApprovalRevision;
      try {
        const response = await fetch(apiUrl(`/api/secrets/pending?projectId=${encodeURIComponent(projectId)}`), { cache: "no-store" });
        if (!response.ok) { if (response.status === 401) clearSecretApproval(); return; }
        const payload = await response.json() as { requests?: PendingSecretRequest[] };
        if (projectId !== workspace.activeProjectId || approvalRevision !== secretApprovalRevision) return;
        const requests = payload.requests ?? [];
        const request = requests.find((item) => item.id === workspace.secretApprovalRequest?.id) ?? requests[0];
        if (!request) {
          clearSecretApproval(isSecretApprovalExpired(workspace.secretApprovalRequest));
          return;
        }
        if (isSecretApprovalExpired(request)) {
          clearSecretApproval(true);
          return;
        }
        const detail = await fetch(apiUrl(`/api/secrets/pending/${encodeURIComponent(request.id)}?projectId=${encodeURIComponent(projectId)}`), { cache: "no-store" });
        if (projectId !== workspace.activeProjectId || approvalRevision !== secretApprovalRevision || workspace.secretApprovalBusy) return;
        if (!detail.ok) {
          if (detail.status === 401 || detail.status === 404) clearSecretApproval();
          else if (detail.status === 410) clearSecretApproval(isSecretApprovalExpired(request) || isSecretApprovalExpired(workspace.secretApprovalRequest));
          return;
        }
        const state = await detail.json() as { request: PendingSecretRequest; providerStatus: SecretApprovalStatus };
        if (projectId !== workspace.activeProjectId || approvalRevision !== secretApprovalRevision || workspace.secretApprovalBusy) return;
        if (isSecretApprovalExpired(state.request)) {
          clearSecretApproval(true);
          return;
        }
        if (workspace.secretApprovalRequest?.id !== state.request.id) workspace.secretApprovalError = "";
        workspace.secretApprovalRequest = state.request;
        workspace.secretApprovalStatus = state.providerStatus;
      } catch {
        // Broker confirmation is fail-closed; polling retries without affecting chat.
      } finally {
        secretConfirmationPollBusy = false;
        scheduleSecretConfirmationPolling(conversation.isStreaming ? 1200 : 4000);
      }
    }
const securityQueue = new SecurityApprovalsController({ projectId:workspace.activeProjectId, enabled:false, grantView:false, active:false });
const securityState = observable({snapshot:securityQueue.getSnapshot()}, {snapshot:observableRef});
lifecycle.cleanup(securityQueue.subscribe(() => {securityState.snapshot=securityQueue.getSnapshot();}));
lifecycle.react(() => ({projectId:workspace.activeProjectId,enabled:!identity.isAuthChecking&&(!authRequired.get()||authAuthenticated.get()),grantView:workspace.activeSettingsPage==='permissions',active:conversation.isStreaming||Boolean(appWorkspaceState.snapshot.activeAppTab)}), securityQueue.updateOptions, true);
lifecycle.start(() => securityQueue.connect());
const securityPendingCount = computed(() => securityState.snapshot.approvals.length);
const securityApprovalNotice = computed(() => securityState.snapshot.notice);
const securityPlugins = computed(() => Object.fromEntries(extensionSettings.resources.flatMap(resource => {
      const id = resource.pluginId || resource.manifest?.id;
      return id ? [[id, resource.manifest?.name || id]] : [];
    })));
lifecycle.start(()=>{if (mobileLayoutMediaQuery) {
      mobileLayoutMediaQuery.addEventListener("change", handleMobileLayoutChange);
    }});
lifecycle.start(()=>{standaloneMediaQuery?.addEventListener("change", handleStandaloneModeChange);});
lifecycle.start(()=>{window.addEventListener("message", handleExtensionConfigPanelMessage);});
lifecycle.start(()=>{window.addEventListener("keydown", handleImageViewerKeydown);});
lifecycle.start(()=>{window.addEventListener("resize", handleImageViewerResize);});
lifecycle.start(()=>{document.addEventListener("pointerdown", handleTopPanelPointerDown);});
lifecycle.start(()=>{document.addEventListener("focusin", handleTopPanelFocusIn);});
lifecycle.start(()=>{void lifecycle.afterRender(() => {
      resizeDraftInput();
      connectComposerLayoutObserver();
    });});
lifecycle.start(()=>{scheduleSecretConfirmationPolling();});
lifecycle.start(()=>{void initializeApp();});
lifecycle.cleanup(() => {
      for (const request of workspace.appShareRequests) request.resolve(null);
      workspace.appShareRequests = [];
      if (mobileLayoutMediaQuery) {
        mobileLayoutMediaQuery.removeEventListener("change", handleMobileLayoutChange);
      }
      standaloneMediaQuery?.removeEventListener("change", handleStandaloneModeChange);
      window.removeEventListener("message", handleExtensionConfigPanelMessage);
      window.removeEventListener("keydown", handleImageViewerKeydown);
      window.removeEventListener("resize", handleImageViewerResize);
      document.removeEventListener("pointerdown", handleTopPanelPointerDown);
      document.removeEventListener("focusin", handleTopPanelFocusIn);
      conversation.eventSource?.close();
      window.clearInterval(chatEventWatchdog);
      window.removeEventListener("online", resumeChatEvents);
      window.removeEventListener("pageshow", resumeChatEvents);
      document.removeEventListener("visibilitychange", resumeChatEvents);
      stopComposerLayout?.();
      stopComposerStatusLayout?.();
      clearStopGenerationTimer();
      if (workspace.refreshTimer !== null) {
        window.clearTimeout(workspace.refreshTimer);
      }
      if (conversation.compactStatusTimer !== null) {
        window.clearTimeout(conversation.compactStatusTimer);
      }
      if (conversation.compactErrorTimer !== null) {
        window.clearTimeout(conversation.compactErrorTimer);
      }
      if (conversation.copyFeedbackTimer !== null) {
        window.clearTimeout(conversation.copyFeedbackTimer);
      }
      if (conversation.codeCopyFeedbackTimer !== null) {
        window.clearTimeout(conversation.codeCopyFeedbackTimer);
      }
      if (workspace.refreshFeedbackTimer !== null) {
        window.clearTimeout(workspace.refreshFeedbackTimer);
      }
      if (secretConfirmationTimer !== null) {
        window.clearTimeout(secretConfirmationTimer);
      }
      dismissSecretApprovalNotice();
      stopStreamStatsRefresh();
      cancelTurnPlanClear();
      stopColumnResize();
    });
const view = composeView(
{ agentWorkspace },
computedFields({ canEditGlobalSettings }),
stateFields(conversation, ["collaborationView", "collaborationRecords", "collaborationTrigger", "turnPlan", "isTurnPlanExpanded", "attachments", "collapsedSessionIds", "compactError", "compactStatus", "compactStatusKind", "selectedCapabilities", "activeSessionId", "draft", "isBlankSession", "isCompacting", "copiedMessageId", "isLoadingMessages", "isStreaming", "isSubmittingPrompt", "isStoppingGeneration", "messages", "isLoadingEarlierMessages", "messageList", "messageContent", "carryBranchSummary", "navigatingBranch", "systemPrompt", "copiedCodeBlockId"]),
stateFields(extensionSettings, ["appAdvancedOpen", "appSaveStatus", "extensionTab", "extensionDetailTab", "appAvailabilityBusy", "isLoadingSkills", "skills", "selectedSkillPath", "skillPluginMode", "skillError", "skillTogglePath", "skillAddMode", "skillAddSource", "skillInstallScope", "skillSearchQuery", "skillSearchResults", "skillSearchError", "resourceImportKind", "resourceImportScope", "resourceImportPath", "resourceImportPreview", "resourceImportOverwrite", "resourceImportError", "isPreviewingResourceImport", "isApplyingResourceImport", "isSearchingSkills", "installingSkillPackage", "isSavingExtensions", "extensionError", "extensionSaveStatus", "selectedExtensionPath", "extensionAdvancedOpen", "uninstallRequest"]),
readFields(() => appWorkspaceState.snapshot, ["appDirty", "appConfirmAction", "appBusy", "openingAppKey", "apps", "appTabs", "activeAppTab", "appListView", "availableApps", "pinnedApps", "pinnedAppKeys", "appError", "appCatalogError", "appPreferencesError"]),
stateFields(workspace, ["appLaunchLoading", "appLaunchError", "clearAppSessionConfirm", "clearingAppSession", "isImmersiveAppMenuOpen", "secretApprovalRequest", "secretApprovalStatus", "secretApprovalBusy", "secretApprovalError", "secretApprovalNotice", "activeDialog", "activeSettingsPage", "pendingSettingsLeave", "apiKeyInput", "topPanelTriggerGroup", "topPanelPopover", "tokenDetails", "activeProjectId", "isChatDrawerOpen", "fileAssociations", "fileAssociationsLoaded", "fileAssociationsError", "promptSettingsState", "fileOpenError", "failedDocument", "activeTopPanel", "isAttachmentDragActive", "pendingAttachmentUploadCount", "customProjectError", "customProjectMode", "customProjectPath", "customProjectInput", "projectPicker", "deletingSessionId", "voiceController", "draftInput", "composerForm", "composerStatusStack", "isComposerExpanded", "fileInput", "editingProjectId", "fileTreeRefreshKey", "isCustomProjectOpen", "isDarkMode", "isCreatingDefaultProject", "isProjectMenuOpen", "isModelDropdownOpen", "isCapabilityQuickOpen", "isCapabilityPickerOpen", "isCapabilitiesLoading", "isRefreshingAll", "refreshAllDone", "gitReviewSummary", "gitReviewError", "isGitReviewLoading", "isRightPanelVisible", "rightPanelTab", "isMobileLayout", "isMobilePlatform", "composerPopoverAnchor", "isSidebarVisible", "isThinkingDropdownOpen", "imageViewer", "imageViewerViewport", "imageViewerImage", "deletingProjectId", "projectNameDraft", "projects", "renamingSessionId", "sendModelId", "sendThinkingLevel", "selectedFetchedModelIds", "sessionNameDraft", "executionMode", "approvalMode", "approvalTimeoutMs", "compressOldToolResults", "isSavingExecutionPolicy", "executionPolicyDirty", "tools", "forkMessages", "settingsNav", "newProjectName"]),
stateFields(workspace, ["uiTheme", "uiThemeGlobalId", "uiThemeProjectId", "uiThemeGlobalCatalog", "uiThemeProjectCatalog", "uiThemeLoading", "uiThemeSaving", "uiThemeError", "uiThemeRevision", "settingsSaveError"]),
stateFields(identity, ["authStatus", "isAuthChecking", "isLoggingIn", "authSetupCode", "authUsername", "authPassword", "authError"]),
stateFields(modelSettings, ["capabilitySearch", "fetchedProviderModelIds", "hasFetchedProviderModels", "isFetchingProviderModels", "isSavingModelProvider", "isDeletingModelProvider", "isSavingCapabilityModels", "models", "activeModelManagerTab", "showModelDefaults", "modelManagerFilter", "modelManagerSearch", "modelConfigScope", "defaultChatModelDraft", "providerModelSearch", "providerCatalogStatus", "capabilityModelSearch", "capabilityCatalogStatus", "modelTestKind", "capabilityModelDrafts", "selectedCapabilityModelIndex", "providerProfileDraft", "capabilityFetchingKey", "activeCapabilityPickerKey", "modelDrafts", "modelSaveStatus", "pendingModelNavigation", "modelAuthOperation", "modelAuthPromptValue", "modelAuthBusy", "modelAuthError", "modelTestResult", "providerApiKey", "providerApiType", "providerAuthHeader", "providerBaseUrl", "providerDeveloperRoleMode", "providerDisplayNameDraft", "providerNameDraft", "selectedModelIndex", "selectedProviderName", "showApiKey", "testingModelKey"]),
computedFields({visibleAppFields, selectedAppFields, hiddenAppFieldCount, hasAppDraftChanges, selectedApp, isAppDrawerMode, isMobileAppImmersive, isImmersiveAppOverlayOpen, secretApprovalPluginLabel, securityApprovalNotice, hasWorkspacePage, settingsReturnLabel, settingsPageBusy, authRequired, authAuthenticated, authSetup, authModeLabel, turnPlanProgressLabel, turnPlanCurrentLabel, activeProject, activeAppSharePrompt, fileAssociationsDirty, promptSettingsDirty, isUploadingAttachments, availableSendThinkingLevels, visibleCapabilities, selectedCapabilityIds, selectedCapabilityButtonLabel, speechInputAvailable, speechOutputAvailable, canAutoVoiceSend, latestAssistantSpeech, activeSpeechKey, composerStatusClearance, hasEarlierConversationMessages, isBlankSessionStart, isChatModelConfigDirty, isCapabilityModelConfigDirty, gitReviewChangeCount, gitReviewAdditions, gitReviewDeletions, rightExtensionPanels, activeRightExtensionPanel, extensionPanelSourceUrl, isRightPanelBackdropVisible, isSidebarBackdropVisible, isStandaloneNavigationVisible, isComposerPopoverOpen, routedModelLabel, isSidebarOpen, messageWindowSummary, visibleProviderTreeItems, canEditGlobalModels, canManageProjects, modelConfigReadOnly, selectedModelProviderSource, standaloneCapabilityNodes, defaultChatModelOptions, filteredFetchedProviderModels, selectedModelConnection, selectedModelCapabilityState, selectedModelAvailability, activeChatProviderKey, activeCapabilityGroup, activeCapabilityKind, activeCapabilityLabel, activeCapabilityDescription, selectedCapabilityModel, providerSupportsChat, capabilityProviderOptions, capabilityQuickItems, modelSetupHint, modelSaveFeedback, selectedProviderAuth, modelAuthProviderId, modelAuthEvents, extensionResources, branchRows, branchEmptyText, imageViewerStyle, imageViewerZoomLabel, imageViewerMeta, rightPanelToggleTitle, sendModel, selectedModelDraft, selectedModelInputCounting, selectedModelUsesOpenAICompat, selectedModelUsesOpenAICompletions, selectedModelThinkingSummary, selectedFetchedModelCount, selectedProviderDisplayName, sidebarToggleTitle, selectedSkill, thinkingLabel, contextPruningTooltip, topbarStats, tokenBreakdownRows, conversationMessageViews, visibleStreamingMessage, visibleMessages, visibleSessions, workspaceStyle, securityPendingCount, securityPlugins, hasExtensionDraftChanges, selectedExtension, visibleExtensionFields, hiddenExtensionFieldCount, selectedExtensionHasConfig, selectedSkillUninstallResource, streamElapsedSeconds, liveStreamStatusLabel, streamingTokenStats, activeBackgroundMediaTask, activeBackgroundMediaTaskLabel, themeToggleTitle}),
{openCollaborationOrigin,
openCollaborationApp,
continueCollaboration,
cooperationDeleted,
uninstallApp,
appDraft,
appSettingEnabled,
appBackgroundEnabled,
toggleAppBackground,
toggleAppEnabled,
appConfigPanelUrl,
updateAppConfigFieldValue,
saveAppChanges,
selectExtensionTab,
selectApp,
setAppDirty:appWorkspace.setAppDirty,
get closeConfirmAppKey(){return appWorkspaceState.snapshot.closeConfirmAppKey;},
set closeConfirmAppKey(_value: typeof appWorkspaceState.snapshot.closeConfirmAppKey) {appWorkspace.dismissCloseConfirmation();},
get appDetails(){return appWorkspaceState.snapshot.appDetails;},
set appDetails(_value: typeof appWorkspaceState.snapshot.appDetails) {appWorkspace.dismissDetails();},
navigateApp,
changeAppView:appWorkspace.changeAppView,
confirmAppAction:appWorkspace.confirmAppAction,
showAppDetails:appWorkspace.showAppDetails,
showAppErrorDetails:appWorkspace.showAppErrorDetails,
isExclusiveApp,
exclusiveAgentPanel,
clearAppSession,
loadBootstrap,
handleAppDisplayModeRequest,
openImmersiveAppChat,
setImmersiveAppMenuOpen,
handleImmersiveAppBack,
dismissSecretApprovalNotice,
submitSecretApproval,
approveSecret,
openSettingsPage,
selectUiTheme,
setThemeMode,
closeSettingsPage,
closeStandalonePage,
settleSettingsLeave,
ownerPasswordMinLength,
get activeAppKey(){return appWorkspaceState.snapshot.activeAppKey;},
set activeAppKey(value: typeof appWorkspaceState.snapshot.activeAppKey) {appWorkspace.setActiveAppKey(value);},
toggleAppListView:appWorkspace.toggleAppListView,
reorderApps:appWorkspace.reorderApps,
get isAppsExpanded(){return appWorkspaceState.snapshot.isAppsExpanded;},
set isAppsExpanded(value: typeof appWorkspaceState.snapshot.isAppsExpanded) {appWorkspace.setAppsExpanded(value);},
get isAllAppsOpen(){return appWorkspaceState.snapshot.isAllAppsOpen;},
set isAllAppsOpen(value: typeof appWorkspaceState.snapshot.isAllAppsOpen) {appWorkspace.setAllAppsOpen(value);},
togglePinnedApp:appWorkspace.togglePinnedApp,
appIsPinned:appWorkspace.appIsPinned,
openApp,
openAppFileHandoff,
openChatFile,
removeFileAssociation,
associationApps,
promptSettings,
reloadPromptSettings,
chooseDocumentApp,
openDocument,
enqueueAppShare,
cancelAppShareRequest,
selectAppShareTarget,
closeAppShare,
closeApp:appWorkspace.closeApp,
handleAppInvalidated:appWorkspace.handleAppInvalidated,
replaceAppConnection:appWorkspace.replaceAppConnection,
openPlatformApp,
openPlatformAgent,
openPlatformActivity,
platformMenuAction,
handleAppAgentWork,
closeChatDrawer,
addManualModel,
apiOptions,
attachmentImageSrc,
thinkingCompatOptions,
sessionAffinityOptions,
cancelDeleteSession,
cancelRenameProject,
cancelRenameSession,
closeComposerPopovers,
confirmDeleteSession,
closeSidebarDrawer,
closeRightPanel,
refreshGitReview,
updateGitReviewSummary,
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
get showJumpToBottom(){return !scrollState.following;},
changeModelConfigScope,
providerCapabilityNodes,
matchesModelFilter,
selectProviderCapability,
handleAddProviderCapability,
openModelDefaults,
selectFilteredFetchedModels,
applyFetchedModelSelection,
catalogStatusLabel,
capabilityConnection,
capabilityStateLabel,
resetChatConnection,
resetCapabilityConnection,
get capabilityTimeoutSeconds(){return capabilityTimeoutSeconds.get();},
set capabilityTimeoutSeconds(value: number|string|null){capabilityTimeoutSeconds.set(value);},
isExecutableCapabilityKind,
isCapabilityToolEnabled,
handleCapabilityToolEnabledChange,
capabilityManagerTabs,
providerProfiles,
applyProviderProfile,
capabilityProtocolRecommendation,
capabilityProtocolTitle,
changeCapabilityProtocol,
capabilityProvider,
capabilityVisibleProtocolOptions,
capabilityFetchedModels,
showCapabilityModelPicker,
hideCapabilityModelPickerSoon,
openChatModelManager,
selectChatProviderTreeItem,
startNewProviderDraft,
openCapabilityModelManager,
selectCapabilityModel,
cancelModelProviderNavigation,
confirmModelProviderNavigation,
startModelOAuthLogin,
submitModelAuthPrompt,
logoutModelOAuth,
abortBranchSummary,
importSession,
selectBranchLeaf,
skillCanToggleModelInvocation,
skillToggleTitle,
thinkingLevels,
executionModes,
handleSettingsTabsKeydown,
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
get securitySessions(){return workspace.sessions;},
set securitySessions(value: typeof workspace.sessions) {workspace.sessions=value;},
markExecutionPolicyDirty,
toggleModelDropdown,
toggleThinkingDropdown,
toggleCapabilityQuickPanel,
toggleCapabilityPicker,
toggleModelDropdownAt,
toggleThinkingDropdownAt,
toggleCapabilityQuickPanelAt,
toggleCapabilityPickerAt,
selectModelFromComposerPopover,
setCapabilityQuickToolEnabled,
setCapabilityQuickDefaultModel,
selectCapability,
removeSelectedCapability,
cloneSession,
copyMessage,
copyCodeBlock,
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
extensionHasBackground,
extensionSettingEnabled,
extensionBackgroundEnabled,
toggleExtensionBackground,
saveExtensionChanges,
extensionLevelLabel,
mcpServerSummary,
mcpServerRuntimeLabel,
mcpServerRuntimeTitle,
uninstallExtensionResource,
handleUninstallCompleted,
selectExtensionResource,
extensionConfigPanelUrl,
extensionConfigPanelHeight,
updateExtensionConfigFieldValue,
pluginModelOptionsForField:pluginModelOptionsForSelectedField,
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
toggleSkillModelInvocation,
testSelectedModel,
addCapabilityModel,
removeCapabilityModel,
setCapabilityDefaultModel,
openCapabilityQuickManager,
openCapabilityQuickSettings,
handleCapabilityProviderChange,
resetCapabilityModelDetails,
fetchCapabilityModels,
capabilityFetchKey,
capabilityModelKey,
capabilityModelTitle,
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
securityQueue,
get securitySnapshot(){return securityState.snapshot;}}
);
return {view, lifecycle};
}

export type WorkspaceView = ReturnType<typeof createWorkspaceController>['view'];
