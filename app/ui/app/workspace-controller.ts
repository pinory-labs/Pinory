import { cloneConfig, sameJsonObject, setNestedConfigValue } from "./extension-config-values.ts";
import { computed,configure,observable,observableRef,runInAction } from 'mobx';
import type { ActivityItem,AppLaunch,AppOpenTarget } from "../../../resources/extension-runtime/platform-contract";
import { redactMcpValue } from "../../core/mcp-security";
import { agentAllowsCapability } from "../../shared/agents.ts";
import { readAppLaunchOptions } from "../../shared/app-launch";
import type { AppUiNavigationEvent } from "../../shared/app-ui-navigation.ts";
import type { AppSharePrompt } from "../../shared/apps";
import { aggregateCacheCoverage,cacheStatus,coverageStatus,formatCacheRate } from "../../shared/cache-usage";
import type { ContextPruningStats } from "../../shared/context-pruning";
import { executionModes,type ExecutionMode } from "../../shared/execution-mode.ts";
import type { ExtensionUninstallRequest } from "../../shared/extension-uninstall";
import { ownerPasswordMinLength } from "../../shared/identity.ts";
import { displayModelError,displayModelProvider } from "../../shared/model-display.ts";
import { providerProfiles } from "../../shared/provider-profiles";
import { parseTurnPlanResult,turnPlanToolName } from "../../shared/turn-plan";
import { AgentAppNavigation } from "./agent-app-navigation.ts";
import { pendingToolActivity,transitionAgentPhase,type AgentPhase } from "./agent-phase";
import { currentInterfaceText, type InterfaceNotice } from "./interface-messages";
import { currentInterfaceLanguage, refreshAccountInterfaceLanguage, setWorkspaceLocaleScope } from "./interface-language";
import { extensionLanguage } from "./extension-language";
import { presentApps, presentResource } from "./extension-display";
import { mcpDisplayNames } from "./mcp-display";
import { AgentWorkspaceController, type AgentSettingsTarget } from "./agent-workspace-controller.ts";
import { currentLaunchId,requestAppBack,setLaunchDialog } from "./app-platform";
import { AppWorkspaceController } from './app-workspace-controller';
import { AssistantLiveBlocks } from "./assistant-live-blocks";
import { AssistantDeltaDelivery } from "./assistant-delta-delivery";
import { assistantOutputStatus } from "./assistant-output-status";
import { uploadPreparedAttachment } from "./attachment-upload";
import { readAuthStatus,type AuthStatus } from "./auth-status";
import { createClientId } from "./client-id";
import { mutateAgentSession } from "./agent-session-mutation";
import { writeClipboardText } from "./clipboard";
import { cloneComposerDraft,hasComposerDraft,mergeRejectedComposerDraft,type ComposerDraftSnapshot } from "./composer-draft";
import { shouldExpandComposer } from "./composer-layout";
import { thinkingLevels } from "./constants";
import { ConversationEventsController } from "./conversation-events-controller.ts";
import { captureConversationAnchor, createConversationScroll } from './conversation-scroll';
import { assistantSnapshotIdentity,buildAssistantRenderProjection,buildConversationTurnProjection,formatTurnDuration,isSettledMessagePageReady,persistedUserEntryId,projectLiveAssistant,reconcileConversationTurnKeys,unpersistedUserClientMessageIds,type AssistantRenderProjection,type ConversationTurnMeta } from "./conversation-turn";
import { userMessageBlockViews, type ConversationBlockView, type ConversationItemView, type ConversationMessageView } from "./conversation-view";
import { conversationPartPageSize,fullConversationPartBudget,fullyRenderedRecentTurnCount,idsOutsideRecentTurns,selectRecentConversationTurns } from "./conversation-window";
import { mergeConfigPanelPatch,type ExtensionConfigField as PluginSchemaField } from "./extension-config";
import { refreshExtensionDrafts,type ExtensionDraft } from "./extension-drafts";
import { ExtensionSettingsController } from "./extension-settings-controller.ts";
import { readLocalStorage } from "./local-storage";
import { isImageMediaPath,isVideoMediaPath } from "./markdown-media";
import { attachmentFileReference,attachmentImageUrl,chatImageUrl,mediaProjectRelativePath,resolveMediaUrl,type AttachmentScope } from "./media-url";
import { isChatFileHref } from "../../shared/chat-file-link.ts";
import { reconcileRecentHistory, restoreConversationPage, type ClientTurnIds } from "./message-flow";
import { activeMediaTasks,appendRuntimeMessageToList,applyMessagePageToList,createClientTurnIds as createMessageFlowClientTurnIds,filterResolvedPendingMessages,hasMatchingPendingMessage as hasMatchingPendingMessageInQueue,hasMatchingRealMessageFrom as hasMatchingRealMessageFromList,mediaTaskCustomType,mergeDisplayAndPendingMessages,mergeToolResultMediaBlocks,messageKey } from "./message-flow";
import { createMobileAppNavigation } from "./mobile-app-navigation";
import { capabilityManagerTabs } from "./model-capabilities";
import { attachPromptModelSelection,reconcileRuntimeModelSelection,snapshotPromptModelSelection,type PromptModelSelection } from "./model-selection";
import { createModelSettingsController } from './model-settings-controller';
import { observeLayout } from "./observe-layout";
import { WorkspaceActivity } from "./workspace-activity";
import { notifyPermissionChange } from "./permission-changes";
import { ProjectRequests } from "./project-requests";
import { stripPromptMetadataBlocks } from "./prompt-metadata";
import { PromptSettingsController,promptDraftChanged } from "./prompt-settings";
import { PromptSubmissionController } from "./prompt-submission-controller.ts";
import { messageCanProvideRecentMedia,recentMediaReferenceMaxItems,recentMediaReferenceMaxTurns } from "./recent-media";
import { activeRightPanelTab,buildExtensionPanelUrl,collectRightExtensionPanels,type RightExtensionPanel,type RightPanelTab } from "./right-panel";
import type { PendingSecretRequest,SecretApprovalStatus } from "./secret-approval";
import { SecurityApprovalsController } from './security-approvals-controller';
import { resolveSessionComposerContext,type SessionComposerContext } from "./session-composer";
import { contextPruningTitle,writeSessionContextPruningPreference as persistSessionContextPruningPreference,readContextPruningStats,readSessionContextPruningPreference } from "./session-context-pruning";
import { createSettingsPageNavigation } from "./settings-page-navigation";
import { assistantSpeechText as extractAssistantSpeechText } from "./speech-text";
import { StreamingTextProjection } from "./streaming-text-projection";
import { estimateTokenBreakdown } from "./token-breakdown";
import { assistantConversationPartCount,assistantFinalReplyBlocks,buildAssistantTurnProcessLayout,collaborationActivity,displayToolActivityName,groupAssistantDisplayBlocks,shouldShowAssistantReplyDivider as shouldShowAssistantReplyDividerForItems,toolActivityPreview,toolActivityStatus,type AssistantDisplayItem,type AssistantProcessViewEntry,type AssistantTurnProcessLayout,type ToolActivityItem,type ToolActivityState } from "./tool-activity";
import { externalBotActivity, toolResultState } from "./tool-activity";
import type { AgentHealth,AgentState,AppDefinition,Attachment,BootstrapData,CapabilityItem,ChatMessage,ChatMessageBlock,ChatMessageContent,ChatMessageUsage,ConfigSummary,DialogKey,ForkMessage,TurnReviewSummary,McpServerConfig,MessagePage,Model,PreparedCapability,Project,ResourceImportKind,ResourceImportPreview,ResourceImportScope,ResourceItem,Session,SessionStats,SessionTreeNode,SettingsPageKey,SkillItem,ThinkingLevelId,ThinkingLevelMap,ToolEntry,TopPanelKey } from "./types";
import { ComposerUploadQueue, hasDraggedFiles, openAttachmentPicker, readAttachmentUploadError } from './workspace-attachments';
import { downloadBlob,readDownloadFileName } from './workspace-downloads';
import { createCapabilityModelPatternOptions,createModelPatternOptions,pluginConfigGroups,pluginFieldRoot,pluginModelOptionsForField,pluginSchemaFields } from './workspace-extension-fields';
import { WorkspaceLifecycle } from './workspace-lifecycle';
import { basenameForDisplay,blocksToMessageText,capabilityDisplayPrefix,clampImageViewerZoom,codeBlockId,codeBlockLanguage,contentToMessageBlocks,createDisplayBlocks,displayPromptFileBlocks,extractRecentMediaReferencesFromText,formatAttachmentsForPrompt,formatEventTime,isAssistantAbortMessage,isRecord,isTextMessageBlock,isThinkingLevelId,mediaReferencePathForBlock,messageDisplayBlocks,messageImageMimeType,messageImageSrc,messageVideoSrc,normalizeEventMessage,normalizeLiveAssistantBlocks,normalizeModelInput,normalizeToolEntries,promptImageReferencePaths,readInlineAttachmentTextSnippet,stripMediaUrlSuffix } from './workspace-message-format';
import { activeProjectStorageKey,clampNumber,formatBytes,readStoredNumber,storeActiveProjectId } from './workspace-preferences';
import { buildActivePath,flattenBranchRows } from './workspace-session-tree';
import { type ExecutableCapabilityKind,type ImageMessageBlock,type ImageViewerState,type PluginTransactionSummary,type PreparedPromptMessage,type ProjectDeleteMode,type RecentMediaReference,type RuntimeEventPayload,type SendThinkingLevelId,type SendThinkingLevelOption,type StreamAction,type StreamingState,type ToolCallMessageBlock,type TurnPlanView,type VoiceControlsHandle } from './workspace-types';
import { composeView,computedFields,readFields,stateFields } from './workspace-view';

configure({ enforceActions: 'never' });

const maxComposerCapabilities = 8;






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

function eventStreamUrl(sessionId: string, projectId?: string, afterSeq = 0, streamId?: string, agentId?: string, uiClientId?: string): string {
  const params = (afterSeq > 0 ? `?after=${encodeURIComponent(String(afterSeq))}` : "?replay=active") +
    (streamId ? `&stream=${encodeURIComponent(streamId)}` : "");
  return apiUrl(`/api/agent/${encodeURIComponent(sessionId)}/events${params}${agentId ? `&agentId=${encodeURIComponent(agentId)}` : ""}${uiClientId ? `&uiClientId=${encodeURIComponent(uiClientId)}` : ""}`, projectId);
}

export function createWorkspaceController(props: {
  initialAuthStatus: AuthStatus;
  workspaceDevice?: string;
  onInitialPresentation?: (projectId: string, selection: import("../../shared/workspace-presentation").WorkspaceBoot | null) => void;
  settingsShareWorkspace?: (narrow: boolean) => boolean;
}) {
const lifecycle = new WorkspaceLifecycle();
const activity = new WorkspaceActivity();
lifecycle.cleanup(() => activity.dispose());
const uiClientId = createClientId();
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
    headers: { "Content-Type": "application/json", "x-pinory-ui-client": uiClientId },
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
bootstrapState: { status: "loading" } as { status: "loading" | "ready" } | { status: "failed"; message: string },
projects: ([]) as Project[],
sessions: ([]) as Session[],
isChatDrawerOpen: (false) as boolean,
intendedAppLaunch: (undefined) as AppLaunch | undefined,
appLaunchLoading: (Boolean(currentLaunchId())),
appLaunchError: ("") as string,
chatEventsReconnecting: false,
modelLoadState: "loading" as "loading" | "ready" | "failed",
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
gitReviewSummary: (null) as TurnReviewSummary | null,
isGitReviewLoading: (false) as boolean,
gitReviewError: ("") as string,
forkMessages: ([]) as ForkMessage[],
secretApprovalRequest: (null) as PendingSecretRequest | null,
secretApprovalStatus: ({ requiresUnlock: false }) as SecretApprovalStatus,
secretApprovalBusy: (false) as boolean,
secretApprovalError: ("") as string,
secretApprovalNotice: ("") as string,
configSummary: (null) as ConfigSummary | null,
tools: ([]) as ToolEntry[],
activeModelId: ("") as string,
projectDefaultModelId: ("") as string,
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
settingsRequest: 0,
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
fileTreeRefreshKey: (0),
isRefreshingAll: (false) as boolean,
refreshAllDone: (false) as boolean,
isMobileLayout: (mobileLayoutMediaQuery?.matches ?? window.innerWidth <= 980),
isStandaloneMode: (readStandaloneMode()),
isSidebarVisible: (true) as boolean,
isSidebarDrawerOpen: (false) as boolean,
isRightPanelVisible: (false) as boolean,
rightPanelTab: ("") as RightPanelTab,
reviewTabDismissed: false,
sidebarWidth: (readStoredNumber("pinory.sidebarWidth", 260)),
rightPanelWidth: (readStoredNumber("pinory.rightPanelWidth", 320)),
activeColumnResize: (null) as "sidebar" | "right" | null,
isDarkMode: false,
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
notice: (currentInterfaceText()("workspaceConnecting")) as string
}, {appShareRequests: observableRef,failedDocument: observableRef,pendingSettingsLeave: observableRef,promptSettingsState: observableRef,settingsNav: observableRef,composerPopoverAnchor: observableRef,imageViewerViewport: observableRef,imageViewerImage: observableRef,draftInput: observableRef,voiceController: observableRef,composerForm: observableRef,composerStatusStack: observableRef,apiKeyInput: observableRef,fileInput: observableRef,customProjectInput: observableRef,projectPicker: observableRef,topPanelTriggerGroup: observableRef,topPanelPopover: observableRef,tokenDetails: observableRef});
const agentViewState = new Map<string, { sessionId: string; draft: ComposerDraftSnapshot; modelId: string; thinking: SendThinkingLevelId; scroll: { top: number; following: boolean } }>();
const agentWorkspace = new AgentWorkspaceController(fetch, selectProjectAgent);
const extensionSettingsController = new ExtensionSettingsController(fetch);
const extensionSettings = extensionSettingsController.state;
lifecycle.cleanup(extensionSettingsController.dispose);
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
pendingEditTargetId: undefined as string | null | undefined,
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
expandedAssistantProcessGroups: ({}) as Record<string, boolean>,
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
compactStatus: undefined as InterfaceNotice | undefined,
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
conversationPartBudget: (fullConversationPartBudget),
draft: ("") as string,
isDraftComposing: (false) as boolean,
lastDraftCompositionEndAt: (0),
agentHealth: (null) as AgentHealth | null
}, {streamState: observableRef,eventSource: observableRef,messageList: observableRef,messageContent: observableRef});
const modelController = createModelSettingsController({lifecycle,workspace,canEditGlobalModels:()=>canEditGlobalModels.get(),canLeaveSettingsPage,loadModels,loadRuntimeState,loadConfigSummary,wait});
const {modelSettings, isChatModelConfigDirty, isCapabilityModelConfigDirty, cancelModelProviderNavigation, isThinkingLevelAvailable, loadModelsConfig, resetModelSettingsDrafts, openCapabilityModelManager, activeCapabilityKind, isExecutableCapabilityKind, setCapabilityToolEnabled, saveCapabilityModels, setCapabilityDefaultModel, visibleProviderTreeItems, modelConfigReadOnly, selectedModelProviderSource, standaloneCapabilityNodes, defaultChatModelOptions, fetchedProviderModelIds, filteredFetchedProviderModels, selectedModelConnection, selectedModelCapabilityState, selectedModelAvailability, activeChatProviderKey, activeCapabilityGroup, activeCapabilityLabel, activeCapabilityDescription, selectedCapabilityModel, providerSupportsChat, capabilityProviderOptions, capabilityQuickItems, modelSaveFeedback, selectedProviderAuth, modelAuthProviderId, modelAuthEvents, selectedModelDraft, selectedModelInputCounting, selectedModelUsesOpenAICompat, selectedModelUsesOpenAICompletions, selectedModelThinkingSummary, selectedFetchedModelCount, editingModelTypes, selectedProviderDisplayName, addManualModel, changeModelConfigScope, providerCapabilityNodes, matchesModelFilter, selectProviderCapability, openModelDefaults, selectFilteredFetchedModels, changeCatalogModelType, editModelType, saveTypedModels, catalogStatusLabel, capabilityConnection, capabilityStateLabel, resetChatConnection, resetCapabilityConnection, capabilityTimeoutSeconds, isCapabilityToolEnabled, handleCapabilityToolEnabledChange, applyProviderProfile, capabilityProtocolRecommendation, capabilityProtocolTitle, changeCapabilityProtocol, capabilityProvider, capabilityVisibleProtocolOptions, capabilityFetchedModels, showCapabilityModelPicker, hideCapabilityModelPickerSoon, openChatModelManager, selectChatProviderTreeItem, startNewProviderDraft, selectCapabilityModel, confirmModelProviderNavigation, startModelOAuthLogin, submitModelAuthPrompt, logoutModelOAuth, fetchProviderModels, saveModelProvider, deleteModelProvider, setFetchedModelSelected, handleThinkingLevelModeChange, handleThinkingLevelValueInput, selectModelDraft, removeManualModel, testSelectedModel, addCapabilityModel, removeCapabilityModel, handleCapabilityProviderChange, resetCapabilityModelDetails, fetchCapabilityModels, capabilityFetchKey, capabilityModelKey, capabilityModelTitle, thinkingLevelMode, thinkingLevelValue}=modelController;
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
const previews=createDocumentPreviews(fetch);
lifecycle.cleanup(previews.reset);
lifecycle.react(()=>JSON.stringify([workspace.activeProjectId,identity.authStatus?.session?.id,identity.authStatus?.authenticated]),()=>{
  previews.reset(); resetSessionReviewTab();
},false);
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
        previews.workspace="";
        // An open App owns the main workspace. Keep its chat companion in the
        // right column on desktop, while mobile continues to use the App's
        // own immersive navigation.
        workspace.rightPanelTab = "chat";
        previews.auxiliary = "";
        workspace.isRightPanelVisible = false;
        workspace.isChatDrawerOpen = !workspace.isMobileLayout && !isMobileAppImmersive.get() && (!isExclusiveApp || exclusiveAgentPanel);
        if (workspace.isMobileLayout) closeSidebarDrawer();
        else {
          workspace.isSidebarVisible = false;
          appWorkspace.setAllAppsOpen(true);
          appWorkspace.setAppsExpanded(true);
        }
      },
      onEmpty: () => {
        if(!previews.workspace){
          const remaining=previews.tabs.filter(tab=>tab.placement==="workspace").at(-1);
          if(remaining)previews.focus(remaining.id);
        }
        if(!previews.workspace){
          workspace.isChatDrawerOpen = !!workspace.activeSettingsPage && !workspace.isMobileLayout;
          if(!previews.auxiliary)workspace.isRightPanelVisible = false;
        }
        if (workspace.isMobileLayout) {
          workspace.isSidebarDrawerOpen = false;
          if (!conversation.messages.length && conversation.activeSessionId && !conversation.isBlankSession) {
            loadMessagesInBackground(workspace.sessions.find(session => session.id === conversation.activeSessionId));
          }
        } else workspace.isSidebarVisible = true;
      },
    }, fetch, (input, init) => globalThis.fetch(input, init));
const rawAppSnapshot = observable.box(appWorkspace.getSnapshot(),{deep:false});
lifecycle.cleanup(appWorkspace.subscribe(() => runInAction(() => { rawAppSnapshot.set(appWorkspace.getSnapshot()); })));
const presentedApps = computed(() => presentApps(rawAppSnapshot.get(), currentInterfaceLanguage()));
const appWorkspaceState = { get snapshot() { return presentedApps.get(); } };
lifecycle.cleanup(appWorkspace.dispose);
const { loadApps, setMobileDisplayMode, openApp: openWorkspaceApp, navigateApp: navigateWorkspaceApp, deliverFile: deliverWorkspaceFile, changeAppView, showAppDetails, closeApp } = appWorkspace;
lifecycle.react(() => workspace.activeProjectId, projectId => {
  appWorkspace.setProject(projectId);
  void appWorkspace.loadApps(projectId);
  const sessionId = props.initialAuthStatus.session?.id;
  setWorkspaceLocaleScope(projectId && sessionId ? {projectId, sessionId} : undefined);
}, false);
lifecycle.cleanup(() => setWorkspaceLocaleScope());
const fileAssociationsDirty = computed(() => JSON.stringify(workspace.fileAssociations) !== JSON.stringify(workspace.savedFileAssociations));
lifecycle.react(() => workspace.activeProjectId, () => {
      workspace.fileAssociations = {};
      workspace.savedFileAssociations = {};
      workspace.fileAssociationCandidates = {};
      workspace.fileAssociationsLoaded = false;
      workspace.fileAssociationsError = "";
      applicationSettingsInitialized = false;
      if (workspace.activeSettingsPage === "applications" && workspace.activeProjectId) {
        applicationSettingsInitialized = true;
        void loadFileAssociationSettings();
      }
    }, false);
async function loadFileAssociationSettings() {
      const request = projectRequests.begin("loadFileAssociationSettings");
      workspace.fileAssociationsLoaded = false;
      workspace.fileAssociationsError = "";
      try {
        const response = await fetch("/api/file-associations?" + new URLSearchParams({ projectId: request.projectId }), { signal: AbortSignal.timeout(20_000) });
        const data = await response.json();
        if (!request.current()) return;
        if (!response.ok) throw new Error(data.error ?? currentInterfaceText()("associationsReadFailed"));
        workspace.fileAssociations = { ...data.associations }; workspace.savedFileAssociations = { ...data.associations }; workspace.fileAssociationCandidates = data.candidates ?? {}; workspace.fileAssociationsLoaded = true;
      } catch (error) { if (request.current()) workspace.fileAssociationsError = String(error); }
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
function openChatFile(href: string) {
      return openChatFileReference(workspace.activeProjectId, { href });
    }
async function openChatFileReference(projectId: string, reference: { href: string } | { path: string; scope: AttachmentScope }) {
      if (!projectId || projectId !== workspace.activeProjectId) return;
      const request = projectRequests.begin("openChatFile");
      workspace.fileOpenError = ""; workspace.failedDocument = undefined;
      let address = "path" in reference ? reference.path : reference.href.replace(/^@/, "");
      if ("href" in reference && (!reference.href.startsWith("@") || /^pinory-share:/i.test(address))) {
        try { address = decodeURI(address); } catch { /* Display the address as written. */ }
      }
      try {
        const response = await fetch("/api/attachments?" + new URLSearchParams({ operation: "inspect", projectId, ...reference }), { signal: AbortSignal.timeout(20_000) });
        if (response.status === 404) throw new Error(currentInterfaceText()("chatFileMissing"));
        const file = await response.json();
        if (!request.current() || projectId !== workspace.activeProjectId) return;
        if (response.status === 403 && file.code === "outside-project") throw new Error(currentInterfaceText()("chatFileOutsideProject"));
        if (!response.ok) throw new Error(file.error ?? currentInterfaceText()("chatFileMissing"));
        if (file.type === "file" && isImageMediaPath(file.path) && file.mimeType.startsWith("image/")
          && !file.targets.some((target: { key: string }) => target.key === file.defaultKey)) {
          const src = attachmentImageUrl(projectId, file.path, file.scope);
          openImageViewer({ src, downloadUrl: src, name: file.name, path: file.path, size: file.size, mimeType: file.mimeType });
        } else await openDocument({ ...file, intent:"preview" });
      } catch (error) {
        if (request.current() && projectId === workspace.activeProjectId) workspace.fileOpenError = currentInterfaceText()("chatFileOpenDetail", {
          detail: error instanceof Error ? error.message : String(error), address
        });
      }
    }
async function openDocument(file: import("../../shared/apps").AppDocumentOpen, signal = AbortSignal.timeout(120_000), ownPreviewKey?:string) {
      const projectId = workspace.activeProjectId;
      if (!projectId) throw new Error(currentInterfaceText()("chooseProjectFirst"));
      if (!appWorkspaceState.snapshot.apps.length) await loadApps(projectId);
      signal.throwIfAborted();
      const preferred=ownPreviewKey ?? file.defaultKey;
      let key = !file.chooseApp && file.targets.some(target => target.key === preferred) ? preferred : undefined;
      if(ownPreviewKey && !key)throw new Error(currentInterfaceText()("previewUnsupported"));
      let remember = false;
      if (!key) {
        const requestId = createClientId();
        const cancel = () => cancelAppShareRequest(requestId);
        signal.addEventListener("abort", cancel, { once: true });
        try {
          key = await new Promise<string | null>(resolve => enqueueAppShare({ requestId, sourceKey: "workspace", title: currentInterfaceText()("chooseApp"), remember: true,
            file, targets: file.targets, onRemember: () => { remember = true; },
            ...(file.type === "file" ? { downloadUrl: "/api/attachments?" + new URLSearchParams({ operation: "download", projectId, path: file.path }) } : {}), resolve })) ?? undefined;
        } finally { signal.removeEventListener("abort", cancel); }
      }
      signal.throwIfAborted();
      if (!key) return { cancelled: true };
      if (projectId !== workspace.activeProjectId) throw new Error(currentInterfaceText()("openCancelledProjectChanged"));
      const target = appWorkspaceState.snapshot.apps.find(app => app.key === key && app.enabled && app.available);
      if (!target) throw new Error(currentInterfaceText()("chooseReplacementApp"));
      if (isExclusiveApp && target.key !== appWorkspaceState.snapshot.activeAppTab?.definition.key) throw new Error(currentInterfaceText()("workspaceFileOnly"));
      try {
        if (!isExclusiveApp && file.intent==="preview" && !/^pinory-(?:data|share):\/\//i.test(file.path) && appPreviewsFile(target,file)) {
          if(inlineSettingsOpen() && !await closeSettingsPage())return {cancelled:true};
          signal.throwIfAborted();if(projectId!==workspace.activeProjectId)throw new Error("Project changed");
          previews.open(projectId,key,file,file.placement??target.preview!.placement,target.preview!.icon);
        } else await deliverFile(target, "document:" + createClientId(), signal, { path: file.path, type: file.type, fragment: file.fragment, line: file.line });
      }
      catch (error) { if (projectId === workspace.activeProjectId) { workspace.failedDocument = file; workspace.fileOpenError = error instanceof Error ? error.message : String(error); } throw error; }
      if (remember && projectId === workspace.activeProjectId) {
        try {
          const response = await fetch("/api/file-associations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, patch: { [file.associationType]: key } }) });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error ?? currentInterfaceText()("saveFailed"));
          if (projectId === workspace.activeProjectId) {
            applicationSettingsInitialized = false;
            if (workspace.activeSettingsPage === "applications" && !fileAssociationsDirty.get()) void loadFileAssociationSettings();
          }
        } catch (error) {
          if (projectId === workspace.activeProjectId) workspace.fileOpenError = currentInterfaceText()("fileAssociationSaveFailed", { detail: String(error) });
        }
      }
      return { cancelled: false, targetKey: key };
    }
async function chooseDocumentApp() {
      const file = workspace.failedDocument; workspace.fileOpenError = ""; workspace.failedDocument = undefined;
      if (file) try { await openDocument({ ...file, chooseApp: true }); } catch { /* Shown by openDocument. */ }
    }
const isMobileAppImmersive = computed(() => {
      const tab = appWorkspaceState.snapshot.activeAppTab;
      if (!workspace.isMobilePlatform || !tab) return false;
      if (isExclusiveApp) return true;
      if (previews.workspace || (previews.auxiliary && workspace.isRightPanelVisible)) return false;
      // The tab stores only an explicit user choice, not a copy of the manifest default.
      return tab.definition.presentation?.mobile === "mobile-immersive" && tab.mobileDisplayMode !== "inline";
    });
async function openPlatformApp(target: AppOpenTarget, signal?: AbortSignal) {
      const locked = workspace.intendedAppLaunch;
      if (isExclusiveApp && locked && (target.projectId && target.projectId !== locked.projectId || target.packageId !== locked.packageId || target.viewId !== locked.viewId)) throw new Error(currentInterfaceText()("workspaceOtherAppOnly"));
      if (!target || typeof target.packageId !== "string" || typeof target.viewId !== "string"
        || target.data !== undefined && (!target.data || typeof target.data !== "object" || Array.isArray(target.data)
        || new TextEncoder().encode(JSON.stringify(target.data)).length > 8192)) throw new Error(currentInterfaceText()("invalidAppArguments"));
      const projectId = target.projectId ?? workspace.activeProjectId;
      if (!workspace.projects.some(project => project.id === projectId)) throw new Error(currentInterfaceText()("deliveryProjectUnavailable"));
      if (projectId !== workspace.activeProjectId) {
        if (Object.values(appWorkspaceState.snapshot.appDirty).some(Boolean) && !window.confirm(currentInterfaceText()("confirmSwitchAppProject"))) throw new Error(currentInterfaceText()("projectSwitchCancelled"));
        await selectProject(projectId);
        await loadApps(projectId);
      }
      const findTarget = () => appWorkspaceState.snapshot.apps.find(item => item.packageId === target.packageId && item.id === target.viewId);
      if (!findTarget()) await loadApps(projectId);
      const app = findTarget();
      if (!app || app.available === false) throw new Error(currentInterfaceText()("appUnavailable"));
      signal?.throwIfAborted();
      if (!await (target.data ? navigateApp(app, target.data, signal) : openApp(app, signal))) throw new Error(currentInterfaceText()("targetOpenFailed"));
    }
const agentAppNavigation = new AgentAppNavigation({
      open: async (target, signal) => {
        if (target.projectId !== workspace.activeProjectId) throw new Error(currentInterfaceText()("otherProjectOpen"));
        await openPlatformApp(target, signal);
        signal.throwIfAborted();
        return appWorkspace.waitForAppReady(`${target.packageId}:${target.viewId}`, signal);
      },
      close: async (target, signal) => {
        if (target.projectId !== workspace.activeProjectId) throw new Error(currentInterfaceText()("otherProjectOpen"));
        if (isExclusiveApp) throw new Error(currentInterfaceText()("exclusiveCloseUnavailable"));
        signal.throwIfAborted();
        const key = `${target.packageId}:${target.viewId}`;
        if (appWorkspaceState.snapshot.openingAppKey === key) throw new Error(currentInterfaceText()("waitForAppOpen"));
        return closeApp(key);
      },
      reply: async (reply, event) => {
        await fetch("/api/apps/ui-navigation", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...reply, projectId: event.target.projectId, agentId: event.agentId, sessionId: event.sessionId, clientId: uiClientId }),
          signal: AbortSignal.timeout(10_000) });
      },
    });
lifecycle.cleanup(agentAppNavigation.cancel);
async function openPlatformAgent(sessionId?: string, agentId?: string) {
      if (isExclusiveApp && !exclusiveAgentPanel) throw new Error(currentInterfaceText()("exclusiveUseAppChat"));
      if (isExclusiveApp && sessionId && sessionId !== conversation.activeSessionId) throw new Error(currentInterfaceText()("exclusiveBoundSession"));
      if (agentId && agentWorkspace.activeId !== agentId) await selectProjectAgent(agentId);
      if (agentId && agentWorkspace.activeId !== agentId) return;
      if (sessionId) {
        await loadProjectSessions(workspace.activeProjectId, false);
        if (!workspace.sessions.some(session => session.id === sessionId)) throw new Error(currentInterfaceText()("targetSessionMissing"));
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
          if (!app) throw new Error(currentInterfaceText()("sourceAppMissing"));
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
        if (!token) throw new Error(currentInterfaceText()("openAppFirst"));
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
        workspace.notice = currentInterfaceText()("conversationCleared");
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
const extensionPanelReloadPaths = extensionSettingsController.reloadPaths;
lifecycle.react(()=>workspace.activeProjectId, extensionSettingsController.setProject, true);
let secretConfirmationTimer: number | null = null;
let secretConfirmationPollBusy = false;
let secretApprovalRevision = 0;
let secretApprovalNoticeTimer: number | null = null;
const secretApprovalPluginLabel = computed(() => extensionResources.get().find((resource) => resource.pluginId === workspace.secretApprovalRequest?.pluginId)?.manifest?.name ?? workspace.secretApprovalRequest?.pluginId ?? currentInterfaceText()("plugin"));
const canManageHost = computed(() => identity.authStatus?.user?.provider === "local-owner");
const canEditGlobalSettings = computed(() => canManageHost.get() && activeProject.get().executionMode === "host-unrestricted");
const canEditGlobalModels = computed(() => modelSettings.modelsConfig?.canEditGlobalModels ?? canEditGlobalSettings.get());
const canManageProjects = computed(() => canManageHost.get() && agentWorkspace.shellPolicy.projectNavigation === "local-picker");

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
const hasWorkspaceContent = computed(() => Boolean(appWorkspaceState.snapshot.activeAppTab || previews.workspace));
const hasWorkspacePage = computed(() => hasWorkspaceContent.get() || Boolean(workspace.activeSettingsPage));
const settingsReturnLabel = computed(() => appWorkspaceState.snapshot.activeAppTab?.definition.label);
const settingsPageBusy = computed(() => isPreferencesPage(workspace.activeSettingsPage) ? workspace.isSavingExecutionPolicy || agentWorkspace.saving || agentWorkspace.loading
      : workspace.activeSettingsPage === "modelManager" ? modelSettings.isLoadingModelScope || modelSettings.isSavingModelProvider || modelSettings.isSavingCapabilityModels || modelSettings.isDeletingModelProvider
      : workspace.activeSettingsPage === "skillManager" && (extensionSettings.isSavingExtensions || extensionSettings.appAvailabilityBusy || extensionSettings.isApplyingResourceImport));
const settingsPageDirty = computed(() => workspace.activeSettingsPage === "agent" ? promptSettingsDirty.get()
      : workspace.activeSettingsPage === "applications" ? fileAssociationsDirty.get()
      : workspace.activeSettingsPage === "permissions" ? workspace.executionPolicyDirty
      : workspace.activeSettingsPage === "modelManager" ? isChatModelConfigDirty.get() || isCapabilityModelConfigDirty.get()
        || !!modelSettings.modelsConfig?.activeScope && modelSettings.modelsConfig.activeScope !== modelSettings.modelConfigScope
      : workspace.activeSettingsPage === "skillManager" && (hasAppDraftChanges.get() || hasExtensionDraftChanges.get()));
const canRefreshWorkspace = computed(() => !workspace.isRefreshingAll && !settingsPageBusy.get() && !settingsPageDirty.get());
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
let catalogObservers = 0;
let liveAssistantMessage: ChatMessage | null = null;
const liveAssistantBlocks = new AssistantLiveBlocks();
const liveAssistantText = new StreamingTextProjection();
const liveDeltas = new AssistantDeltaDelivery(event => runInAction(() => {
      const updated = applyLiveAssistantDelta(event);
      if (!updated) return;
      if ((event.type === "text_delta" || event.type === "thinking_delta") && typeof event.delta === "string") {
        recordStreamDelta(event.delta);
      }
      updateStreamingMessage(updated);
    }));
lifecycle.cleanup(() => liveDeltas.reset());
let turnPlanClearTimer: number | null = null;
let backgroundMessageLoadToken = 0;
let backgroundMessageLoadController: AbortController | null = null;
let composerModelSelectionRevision = 0;
let contextLoadRevision = 0;

let compactionOperation: { sessionId: string; viewRevision: number; cancelled: boolean } | null = null;
let turnReviewRequest: { key: string; promise: Promise<void>; controller: AbortController } | undefined;




let lastEventReceivedAt = Date.now(), lastRuntimeProgressAt = Date.now();
let nextRuntimeReconcileAt = 0;
let reconcilingEvents: string | null = null;


let runtimeViewRevision = 0;
let earlierMessageRequest: AbortController | undefined;
let restoreReadingPosition: (() => void) | undefined;
let stopGenerationTimer: number | null = null;
let stopGenerationRevision = 0;
const submissionView = () => ({ projectId: workspace.activeProjectId, agentId: agentWorkspace.activeId, sessionId: conversation.activeSessionId, revision: runtimeViewRevision });
const promptSubmissions = new PromptSubmissionController(submissionView);
const conversationEvents = new ConversationEventsController({
  view: () => ({ key: sessionViewKey(conversation.activeSessionId), sessionId: conversation.activeSessionId, revision: runtimeViewRevision, blank: conversation.isBlankSession, streaming: conversation.isStreaming }),
  url: (view, seq, stream) => eventStreamUrl(view.sessionId, projectIdForSession(view.sessionId), seq, stream, agentWorkspace.activeId, uiClientId),
  message: (event, view) => handlePiAgentEvent(event, view.sessionId, view.revision),
  received: () => { lastEventReceivedAt = Date.now(); },
  opened: () => { lastEventReceivedAt = Date.now(); lastRuntimeProgressAt = Date.now(); },
  sourceChanged: source => { conversation.eventSource = source; },
  reconnecting: value => { workspace.chatEventsReconnecting = value; },
  disconnected: () => { agentAppNavigation.cancel(); }
});
lifecycle.cleanup(() => { conversationEvents.dispose(); promptSubmissions.dispose(); });
const conversationScroll = createConversationScroll(() => {
  if (conversation.initialMessageScrollDone && !conversation.isLoadingMessages) showEarlierConversationMessages();
});
const scrollState = observable({ following: conversationScroll.getSnapshot() });
lifecycle.cleanup(conversationScroll.subscribe(() => { scrollState.following = conversationScroll.getSnapshot(); }));
lifecycle.cleanup(conversationScroll.dispose);
const { pauseFollowing:pauseMessageFollowing, requestFollow:requestMessageFollow, settleToBottom:settleConversationToBottom, scrollToBottom:scrollConversationToBottom } = conversationScroll;
lifecycle.react(() => [conversation.messageList,conversation.messageContent] as const, ([viewport,content]) => conversationScroll.attach(viewport,content), true);
const composerStatusClearance = computed(() => `${workspace.composerStatusHeight}px`);
let stopComposerLayout: (() => void) | null = null;
let stopComposerStatusLayout: (() => void) | null = null;
const isUploadingAttachments = computed(() => workspace.pendingAttachmentUploadCount > 0);
const attachmentUploadQueue = new ComposerUploadQueue(count => { workspace.pendingAttachmentUploadCount = count; });
lifecycle.cleanup(attachmentUploadQueue.reset);
const sessionComposerDrafts = new Map<string,ComposerDraftSnapshot>();
lifecycle.react(()=>sessionViewKey(conversation.activeSessionId||"draft"), (key,previous)=>{
      attachmentUploadQueue.reset();
      if(previous) {const snapshot=captureComposerDraft(false);if(hasComposerDraft(snapshot))sessionComposerDrafts.set(previous,snapshot);else sessionComposerDrafts.delete(previous);}
      let next=sessionComposerDrafts.get(key)??{text:"",attachments:[],capabilities:[]};
      const rejected=deferredComposerDrafts.get(key);if(rejected){next=mergeRejectedComposerDraft(rejected,next);deferredComposerDrafts.delete(key);}
      applyComposerDraft(next);
      while(sessionComposerDrafts.size>64)sessionComposerDrafts.delete(sessionComposerDrafts.keys().next().value!);
      void lifecycle.afterRender(resizeDraftInput);
    }, false);
const deferredComposerDrafts = new Map<string, ComposerDraftSnapshot>();
const fallbackProject: Project = { id: "", get name() { return currentInterfaceText()("noProjectSelected"); }, path: "", summary: "" };
const fallbackModel: Model = { id: "", get label() {
  return currentInterfaceText()(workspace.modelLoadState === "loading" ? "workspaceModelsLoading"
    : workspace.modelLoadState === "failed" ? "workspaceModelsUnavailable" : "noModelConfigured");
}, provider: "", providerLabel: "", modelId: "", api: "", note: "", reasoning: false, thinkingLevelMap: {}, input: ["text"] };
const apiOptions = [
      { id: "openai-completions", label: "OpenAI Chat Completions" },
      { id: "openai-responses", label: "OpenAI Responses" },
      { id: "anthropic-messages", label: "Anthropic Messages" },
      { id: "google-generative-ai", label: "Google Generative AI" }
    ];
const thinkingCompatOptions = [
      { id: "", get label() { return currentInterfaceText()("automaticByApiModel"); } },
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
      { id: "", get label() { return currentInterfaceText()("automaticByApiModel"); } },
      { id: "openai", label: "OpenAI" },
      { id: "openai-nosession", get label() { return currentInterfaceText()("openAiWithoutSession"); } },
      { id: "openrouter", label: "OpenRouter" }
    ];
const activeProject = computed(() => workspace.projects.find((project) => project.id === workspace.activeProjectId) ?? workspace.projects[0] ?? fallbackProject);
const speechInputAvailable = computed(() => Boolean(modelSettings.modelsConfig?.capabilityModels.speechToText.models.some(model => model.id.trim())));
const speechOutputAvailable = computed(() => Boolean(modelSettings.modelsConfig?.capabilityModels.textToSpeech.models.some(model => model.id.trim())));
const canAutoVoiceSend = computed(() => Boolean(workspace.activeProjectId)
      && !isUploadingAttachments.get()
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
const extensionResources = computed(() => extensionSettings.resources.filter((resource) => resource.type === "extension").map(r=>presentResource(r,currentInterfaceLanguage())));
const mcpActivityNames = computed(() => mcpDisplayNames([
  ...appWorkspaceState.snapshot.apps.map(app => ({ kind: "app" as const, id: app.packageId, name: app.packageName,
    servers: app.mcpServerNames ?? [], tools: app.toolDisplayLocales })),
  ...extensionResources.get().flatMap(({ manifest, name }) => manifest?.mcp ? [{ kind: "plugin" as const, id: manifest.id,
    name, servers: Object.keys(manifest.mcp.servers), tools: manifest.toolDisplayLocales }] : []),
], currentInterfaceLanguage(), workspace.tools));
const hasExtensionDraftChanges = computed(() =>
      extensionSettings.extensionPanelNeedsReload || extensionResources.get().some((resource) => extensionDraftChanged(resource))
    );
const selectedExtension = computed(() => extensionResources.get().find((resource) => resource.path === extensionSettings.selectedExtensionPath) ?? extensionResources.get()[0] ?? null);
const selectedExtensionDraft = computed(() => selectedExtension.get() ? extensionDraft(selectedExtension.get()) : null);
const selectedExtensionConfig = computed(() => {
      const draft = selectedExtensionDraft.get();
      return draft?.config ?? {};
    });
const selectedPluginLanguage = computed(() => {
  const manifest = selectedExtension.get()?.manifest;
  return manifest ? extensionLanguage("plugin", manifest.id, manifest.languages) : currentInterfaceLanguage();
});
const selectedExtensionFields = computed(() => selectedExtension.get() ? pluginSchemaFields(selectedExtension.get(), selectedExtensionConfig.get(), selectedPluginLanguage.get()) : []);
const extensionConfigGroups = computed(() => selectedExtension.get() ? pluginConfigGroups(selectedExtension.get(), selectedExtensionFields.get(), selectedPluginLanguage.get()) : []);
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
const authModeLabel = computed(() => currentInterfaceText()(authSetup.get() ? "setOwner" : "passwordSignIn"));
const activeBranchPathIds = computed(() => buildActivePath(conversation.sessionTree, conversation.activeLeafId));
const branchRows = computed(() => {
      if (!conversation.sessionTree.length) return [];
      return flattenBranchRows(conversation.sessionTree, activeBranchPathIds.get());
    });
const branchEmptyText = computed(() => {
      if (conversation.isBlankSession || !conversation.activeSessionId) return currentInterfaceText()("noActiveSession");
      if (branchRows.get().length === 0) return currentInterfaceText()("noSessionBranches");
      return "";
    });
const projectSessionsDirectory = computed(() => workspace.sessions.filter((session) => session.projectId === workspace.activeProjectId));
const visibleSessions = computed(() => {
      const projectSessions = projectSessionsDirectory.get();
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
const projectDefaultModel = computed(() => modelSettings.models.find(model => model.id === workspace.projectDefaultModelId));
const agentDefaultModel = computed(() => {
      const preference = agentWorkspace.active?.model;
      return preference?.mode === "select"
        ? modelSettings.models.find(model => model.provider === preference.provider && model.modelId === preference.modelId)
        : projectDefaultModel.get();
    });
const sendModel = computed(() => modelSettings.models.find(model => model.id === workspace.sendModelId) ?? agentDefaultModel.get() ?? fallbackModel);
const activeModel = computed(() => modelSettings.models.find(model => model.id === workspace.activeModelId) ?? sendModel.get());
const routedModelLabel = computed(() => {
      const routed = conversation.agentState?.routedModel?.model;
      return routed?.id && conversation.agentState?.model?.id === sendModel.get().modelId
        ? `${displayModelProvider(routed.provider ?? '')} / ${routed.name || routed.id}` : '';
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
      activeBackgroundMediaTask.get()?.kind === "video" ? "videoGeneratingInBackground" as const : "imageGeneratingInBackground" as const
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
        ? currentInterfaceText()("messageWindowCount", { shown: conversation.messages.length, total: conversation.messageWindowTotal })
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
const streamingRenderId = computed(() => streamingRenderMessage.get()?.id);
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
const liveDelegationTurnKey = computed(() => {
      if (!conversation.isStreaming) return null;
      const last = conversation.messages.at(-1), key = last ? conversationTurnMeta(last)?.key : null;
      if (!key) return null;
      const entries = assistantTurnProcessEntries.get().get(key) ?? [];
      return entries.some(entry => entry.items.some(item => item.kind === "processGroup" && item.entries.some(part => part.kind === "toolGroup"
        && part.blocks.some(block => block.toolName === "collaborate" && block.input.action === "dispatch")))) ? key : null;
    });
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
        return assistantConversationPartCount(assistantDisplayItems(message, true));
      }
    ));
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
const liveStreamStatusLabel = computed((): InterfaceNotice => {
      conversation.streamStatsUpdatedAt;
      if (conversation.agentPhase?.kind === "running_tools" || conversation.agentPhase?.kind === "retrying") return phaseNotice(conversation.agentPhase);
      const message = visibleStreamingMessage.get();
      const blocks = message ? assistantOrderedBlocks(message) : [];
      const lastBlock = blocks.at(-1);
      const outputStatus = assistantOutputStatus(lastBlock?.type, blocks.some((block) => block.type === "text" && block.text.trim().length > 0));
      return outputStatus ? { key: outputStatus } : phaseNotice(conversation.agentPhase);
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
      return plan.items.find((item) => item.status === "in_progress")?.title
        ?? plan.items.find((item) => item.status === "pending")?.title
        ?? "";
    });
const availableThinkingLevels = computed(() => {
      if (!sendModel.get().reasoning) return thinkingLevels.filter((level) => level.id === "off");
      return thinkingLevels.filter((level) => isThinkingLevelAvailable(sendModel.get().thinkingLevelMap, level.id));
    });
const availableSendThinkingLevels = computed<SendThinkingLevelOption[]>(() => {
      const text = currentInterfaceText();
      const levels = availableThinkingLevels.get();
      const singleEnabledLevel = levels.filter(item => item.id !== "off").length === 1;
      return [{ id: "auto" as const, label: text("automatic"), description: text("thinkingInherit") },
      ...levels.map((level) => ({
        id: level.id,
        label: text(singleEnabledLevel && level.id !== "off" ? "thinkingOn" : level.labelKey),
        description: singleEnabledLevel && level.id !== "off" ? text("thinkingEnable") : ""
      }))];
    });

















































const availableCapabilities = computed(() => {
      const skillPlugins = new Set(workspace.capabilities.filter((item) => item.kind === "skill" && item.pluginId).map((item) => item.pluginId));
      const skillToolSets = new Set(workspace.capabilities.filter((item) => item.kind === "skill").flatMap((item) => item.toolSets));
      const setPlugins = new Set(workspace.capabilities.filter((item) => item.kind === "tool-set").map((item) => item.pluginId).filter(Boolean));
      return workspace.capabilities.filter((item) => {
        if (!agentAllowsCapability(agentWorkspace.active?.extensions, item)) return false;
        if (item.kind === "plugin" && (skillPlugins.has(item.pluginId) || setPlugins.has(item.pluginId))) return false;
        if (item.kind === "tool-set" && item.toolSets.some((set) => skillToolSets.has(set))) return false;
        return true;
      });
    });
const visibleCapabilities = computed(() => {
      const query = modelSettings.capabilitySearch.trim().toLocaleLowerCase();
      const items = availableCapabilities.get();
      return query ? items.filter(item =>
        `${item.label} ${item.description} ${item.pluginId ?? ""}`.toLocaleLowerCase().includes(query)) : items;
    });
const selectedCapabilityIds = computed(() => new Set(conversation.selectedCapabilities.map((item) => item.id)));
const selectedCapabilityButtonLabel = computed(() => {
      if (conversation.selectedCapabilities.length === 0) return "Skill";
      if (conversation.selectedCapabilities.length === 1) return conversation.selectedCapabilities[0]?.label ?? "Skill";
      return currentInterfaceText()("selectedCapabilityCount", { count: conversation.selectedCapabilities.length });
    });
const rightExtensionPanels = computed(() => {
      return collectRightExtensionPanels(extensionResources.get(), appWorkspaceState.snapshot.apps);
    });
const activeRightExtensionPanel = computed<RightExtensionPanel | null>(() => {
      const tab = activeRightPanelTab(workspace.rightPanelTab, rightExtensionPanels.get());
      if (tab === "chat" || tab === "review") return null;
      return rightExtensionPanels.get().find((panel) => panel.key === tab) ?? null;
    });
const gitReviewChangeCount = computed(() => !conversation.isBlankSession && workspace.gitReviewSummary?.sessionId === conversation.activeSessionId
  ? workspace.gitReviewSummary?.files.length ?? 0 : 0);
const gitReviewAdditions = computed(() => workspace.gitReviewSummary?.additions ?? 0);
const gitReviewDeletions = computed(() => workspace.gitReviewSummary?.deletions ?? 0);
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
const isRightPanelBackdropVisible = computed(() => !workspace.activeSettingsPage && (workspace.isMobileLayout || (hasWorkspaceContent.get() && isAppDrawerMode.get())) && workspace.isRightPanelVisible);
const isComposerPopoverOpen = computed(() =>
        workspace.isModelDropdownOpen ||
        workspace.isThinkingDropdownOpen ||
        workspace.isCapabilityQuickOpen ||
        workspace.isCapabilityPickerOpen
    );
const workspaceStyle = computed(() => ({
  "--workbench-directory-width": `${workspace.sidebarWidth}px`,
  "--workbench-inspector-width": `${workspace.rightPanelWidth}px`,
}));
const thinkingLabel = computed(
      () => availableSendThinkingLevels.get().find((level) => level.id === workspace.sendThinkingLevel)?.label
        ?? currentInterfaceText()("thinkingMedium")
    );
const sidebarToggleLabelKey = computed(() => isSidebarOpen.get() ? "hideSidebar" : "showSidebar");
const rightPanelToggleLabelKey = computed(() => (workspace.isRightPanelVisible || (hasWorkspacePage.get() && workspace.isChatDrawerOpen)) ? "hideRightPanel" : "showRightPanel");
const isAppDrawerMode = computed(() => workspace.isMobileLayout || (workspace.isMobilePlatform && isMobileAppImmersive.get())
      || workspace.workspaceWidth - (workspace.isSidebarVisible ? workspace.sidebarWidth + 6 : 0) - workspace.rightPanelWidth - 6 < 400);
const selectedApp = computed(() => appWorkspaceState.snapshot.apps.find(item => item.key === extensionSettings.selectedAppKey) ?? appWorkspaceState.snapshot.apps[0] ?? null);
const selectedAppConfig = computed(() => {
      const app = selectedApp.get();
      if (!app) return {};
      return appDraft(app).config;
    });
const selectedAppFields = computed(() => {
  const app = selectedApp.get();
  return app ? pluginSchemaFields({ manifest: app }, selectedAppConfig.get(), extensionLanguage("app", app.packageId, app.languages)) : [];
});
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
      extensionSettings.appPanelNeedsReload = false; extensionSettings.appSaveStatus = undefined;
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
      extensionSettings.appSaveStatus = { key: "pendingSave" };
    }
function toggleAppEnabled(app: AppDefinition) {
      const draft = appDraft(app);
      extensionSettings.appDrafts = { ...extensionSettings.appDrafts, [app.packageId]: { ...draft, enabled: !draft.enabled } };
      extensionSettings.appSaveStatus = { key: "pendingSaveAndReload" };
    }
function updateAppConfigFieldValue(field: PluginSchemaField, value: unknown) {
      const app = selectedApp.get();
      if (!app) return;
      const draft = appDraft(app);
      extensionSettings.appDrafts = { ...extensionSettings.appDrafts, [app.packageId]: { ...draft, config: setNestedConfigValue(draft.config, field.path, value) } };
      extensionSettings.appSaveStatus = { key: "pendingSaveAndReload" };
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
        extensionSettings.appSaveStatus = { key: "savedAndReloaded", tone: "success" };
      } catch (error) { if (projectId === workspace.activeProjectId) extensionSettings.appSaveStatus = { key: "saveFailedDetails", tone: "error", args: { detail: error instanceof Error ? error.message : String(error) } }; }
      finally { extensionSettings.appAvailabilityBusy = false; }
    }
function selectExtensionTab(tab: "apps" | "plugins" | "skills") {
      extensionSettings.extensionTab = tab;
      extensionSettings.extensionDetailTab = "settings";
      extensionSettings.skillAddMode = false;
      extensionSettings.skillPluginMode = tab === "plugins";
      if (tab === "skills" && workspace.activeProjectId && !extensionSettings.skills.length) void loadSkills();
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
const topbarStats = computed(() => {
      const text = currentInterfaceText();
      const stats = reportedSessionStats.get();
      return [
      { label: text("statMessages"), value: formatStat(stats.totalMessages) },
      { label: text("tokenInput"), value: formatStat(stats.tokens.input) },
      { label: text("tokenOutput"), value: formatStat(stats.tokens.output) },
      {
        label: text("statCacheHitRate"),
        value: formatCacheRate({ ...stats.tokens, cacheStatus: stats.cacheStatus, cacheCoverage: stats.cacheCoverage })
      },
      { label: text("statContext"), value: formatContextPercent(currentSessionContextPercent.get()) }
      ];
    });
const tokenBreakdown = computed(() => estimateTokenBreakdown({
      systemPrompt: conversation.systemPrompt,
      messages: conversation.messages,
      tools: workspace.tools
    }));
const tokenBreakdownRows = computed(() => {
      const breakdown = tokenBreakdown.get();
      const text = currentInterfaceText();
      const missing = reportedSessionStats.get().cacheCoverage?.missing;
      return [
        { label: text("systemPrompt"), value: formatStat(breakdown.systemPrompt) },
        { label: "Skill", value: formatStat(breakdown.skills) },
        { label: text("statToolSchemas"), value: formatStat(breakdown.toolSchemas) },
        { label: text("statRecentHistory"), value: formatStat(breakdown.recentHistory) },
        { label: text("statToolResults"), value: formatStat(breakdown.toolResults) },
        { label: text("statThinking"), value: formatStat(breakdown.thinking) },
        { label: text("statAttachments"), value: formatStat(breakdown.attachments) },
        { label: text("statTotal"), value: formatStat(breakdown.total) },
        ...(missing ? [{ label: text("statCacheMissing"), value: text("statCacheMissingHint", { count: missing }) }] : [])
      ];
    });
const modelSetupHint = computed(() => {
      const text = currentInterfaceText();
      if (workspace.modelLoadState === "loading") return text("workspaceModelsLoading");
      if (workspace.modelLoadState === "failed") return text("workspaceModelsUnavailable");
      if (modelSettings.models.length > 0) return "";
      const providers = modelSettings.modelsConfig?.providers ?? [];
      if (providers.length === 0) return text("noProvidersConfiguredHint");
      const unresolvedEnvKeys = providers
        .map((provider) => provider.apiKey.trim())
        .filter((apiKey) => apiKey.startsWith("$"));
      if (unresolvedEnvKeys.length > 0) {
        return text("modelEnvKeysUnresolved", { names: Array.from(new Set(unresolvedEnvKeys)).join(", ") });
      }
      return text("modelProviderAuthMissing");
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
        identity.authError = currentInterfaceText()("authReadFailed") + (error instanceof Error ? error.message : String(error));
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
          ? currentInterfaceText()("workspaceConnected", { version: data.piVersion ?? "", directory: data.agentDir })
          : currentInterfaceText()("workspaceStatus", { status: data.status });
      } catch (error) {
        workspace.notice = currentInterfaceText()("workspaceDisconnected", { detail: error instanceof Error ? error.message : String(error) });
      }
    }
async function refreshAll() {
      if (!canRefreshWorkspace.get()) return;
      const request = projectRequests.begin("refreshAll");
      const { projectId } = request;
      clearRefreshFeedback();
      workspace.isRefreshingAll = true;
      workspace.notice = currentInterfaceText()("workspaceRefreshing");
      try {
        const projectsResponse = await fetch("/api/projects");
        if (!request.current()) return;
        if (projectsResponse.ok) {
          const data = (await projectsResponse.json()) as { projects: Project[] };
          if (!request.current()) return;
          workspace.projects = data.projects;
          if (!workspace.projects.some(project => project.id === projectId)) {
            const fallback = workspace.projects[0]?.id;
            if (fallback) await selectProject(fallback);
            else await loadBootstrap();
            return;
          }
        }
        // Project IDs can remain unchanged during a manual refresh, so the
        // project watcher is not guaranteed to reload the App catalog.
        if (!request.current()) return;
        await Promise.all([loadApps(projectId), refreshHealth(), loadProjectDetails(projectId)]);
        if (!request.current() || settingsPageDirty.get() || settingsPageBusy.get()) return;
        await Promise.all([
          loadModels().then(async () => { if (request.current()) await loadRuntimeState(); }),
          loadModelsConfig(),
          loadResources(),
          loadSkills(),
          loadTools(),
          loadConfigSummary(),
          loadSessionTree()
        ]);
        if (!request.current()) return;
        workspace.notice = currentInterfaceText()("workspaceRefreshed");
        markRefreshDone();
      } catch (error) {
        if (request.current()) workspace.notice = currentInterfaceText()("workspaceRefreshFailed", { detail: error instanceof Error ? error.message : String(error) });
      } finally {
        workspace.isRefreshingAll = false;
      }
    }
async function loadBootstrap() {
      workspace.bootstrapState = { status: "loading" };
      workspace.appLaunchError = "";
      workspace.appLaunchLoading = Boolean(currentLaunchId());
      try {
        let intendedLaunch: AppLaunch | undefined;
        const launchId = currentLaunchId();
        if (launchId) {
          const target = await fetch(`/api/apps/launch-resolve?id=${encodeURIComponent(launchId)}`, { signal: AbortSignal.timeout(30_000) });
          const value = await target.json();
          if (!target.ok) throw new Error(value.error ?? currentInterfaceText()("appUnavailable"));
          intendedLaunch = value;
          workspace.intendedAppLaunch = value;
        }
        const linkedProject = new URLSearchParams(window.location.search).get("projectId") || undefined;
        const requestedProjectId = intendedLaunch?.projectId ?? linkedProject ?? readLocalStorage(activeProjectStorageKey);
        const rememberedAgent = intendedLaunch?.agentId ?? (requestedProjectId ? readLocalStorage(`pinory.agent.${requestedProjectId}`) : null);
        const params = new URLSearchParams();
        if (requestedProjectId) params.set("projectId", requestedProjectId);
        if (rememberedAgent) {
          params.set("agentId", rememberedAgent);
          if (!intendedLaunch) params.set("rememberedAgent", "1");
        }
        const authSessionId = props.initialAuthStatus.session?.id;
        const load = (query = "") => fetch(`/api/bootstrap${query ? `?${query}` : ""}`, {
          signal: AbortSignal.timeout(15_000), cache: "no-store",
          headers: {
            ...(props.workspaceDevice && !isExclusiveApp && { "X-Pinory-Workspace-Device": props.workspaceDevice }),
            ...(authSessionId && { "X-Pinory-Session": authSessionId }),
          },
        });
        let response = await load(params.toString());
        if (response.status === 404 && requestedProjectId && !intendedLaunch && !linkedProject) response = await load();
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as BootstrapData;
        conversation.agentHealth = data.health;
        workspace.projects = data.projects;
        // Use the project bound to this bootstrap response. Re-reading local
        // storage here lets another tab change the selection mid-request.
        const initialProjectId = intendedLaunch?.projectId ?? data.projectId;
        if (data.presentation !== undefined && initialProjectId === data.projectId)
          props.onInitialPresentation?.(initialProjectId, data.presentation);
        if (initialProjectId && authSessionId && data.interfacePreference?.projectId === initialProjectId)
          setWorkspaceLocaleScope({ projectId: initialProjectId, sessionId: authSessionId }, data.interfacePreference);
        workspace.activeProjectId = initialProjectId;
        agentWorkspace.adopt(initialProjectId, data.agents ?? [], data.agentId, data.shellPolicy);
        storeActiveProjectId(initialProjectId);
        const bootstrapMatchesProject = Boolean(initialProjectId && initialProjectId === data.projectId);
        workspace.sessions = bootstrapMatchesProject ? data.sessions : [];
        workspace.bootstrapState = { status: "ready" };
        if (!initialProjectId) { refreshAccountInterfaceLanguage(data.interfacePreference); return; }
        conversation.activeSessionId = intendedLaunch?.sessionId ?? (bootstrapMatchesProject ? data.sessions[0]?.id ?? "" : "");
        applyMessagePage({ messages: [], total: 0, limit: 0, hasMoreBefore: false });
        const catalog = intendedLaunch ? loadApps(initialProjectId) : undefined;
        // Menus and Apps do not depend on the selected conversation. Start
        // their requests before reading history or preparing an Agent runtime.
        const modelsReady = loadModels();
        void Promise.allSettled([loadResources(), loadConfigSummary(), loadModelsConfig(false)]);
        if (intendedLaunch) {
          if (!bootstrapMatchesProject) {
            const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(initialProjectId)}`);
            const value = await response.json(); if (!response.ok) throw new Error(value.error ?? currentInterfaceText()("appSessionLoadFailed"));
            workspace.sessions = value.sessions;
          }
          const selected = workspace.sessions.find(session => session.id === intendedLaunch!.sessionId);
          if (!selected && !intendedLaunch.sessionPending) throw new Error(currentInterfaceText()("appSessionMissing"));
          conversation.isBlankSession = !selected;
          conversation.blankSessionId = selected ? "" : intendedLaunch.sessionId;
          if (selected) { loadMessagesInBackground(selected); connectEvents(selected.id); }
          await catalog; await openPlatformApp(intendedLaunch);
        } else await loadInitialProjectDetails(initialProjectId, bootstrapMatchesProject);
        if (workspace.activeProjectId !== initialProjectId) return;
        enterBlankSessionIfEmptyProject();
        workspace.notice = data.health.ok
          ? currentInterfaceText()("workspaceConnected", { version: data.health.piVersion ?? "", directory: data.health.agentDir })
          : currentInterfaceText()("workspaceStatus", { status: data.health.status });
        const sessionId = conversation.activeSessionId, viewRevision = runtimeViewRevision;
        void modelsReady.then(async () => {
          if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
          const state = await loadRuntimeState({ sessionId, viewRevision });
          if (state && isCurrentRuntimeView(sessionId, viewRevision)) await loadTools();
        }).catch(() => {});
      } catch (error) {
        workspace.notice = currentInterfaceText()("workspaceStartupFailed", { detail: error instanceof Error ? error.message : String(error) });
        workspace.bootstrapState = { status: "failed", message: workspace.notice };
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
      const targetSession = await loadProjectSessions(projectId, false);
      if (runtimeViewRevision !== requestViewRevision || workspace.activeProjectId !== projectId) return;
      if (!targetSession) {
        enterBlankSession();
      }
      if (!conversation.isBlankSession) {
        if (backgroundMessages) loadMessagesInBackground(targetSession);
        else await loadMessages(targetSession, { viewRevision: requestViewRevision });
      }
    }
function refreshGitReview() {
  const projectId = workspace.activeProjectId, agentId = agentWorkspace.activeId;
  const sessionId = conversation.isBlankSession ? "" : conversation.activeSessionId;
  const key = sessionViewKey(sessionId, projectId, agentId);
  if (turnReviewRequest?.key === key) return turnReviewRequest.promise;
  turnReviewRequest?.controller.abort();
  if (workspace.gitReviewSummary?.sessionId !== sessionId || !sessionId) workspace.gitReviewSummary = null;
  workspace.gitReviewError = "";
  workspace.isGitReviewLoading = Boolean(projectId && agentId && sessionId);
  if (!workspace.isGitReviewLoading) { turnReviewRequest = undefined; return; }
  const controller = new AbortController();
  const current = () => !controller.signal.aborted && key === sessionViewKey(conversation.activeSessionId);
  const params = new URLSearchParams({ projectId, agentId, sessionId });
  const promise = (async () => {
      try {
        const response = await fetch(`/api/review?${params}`, { signal: controller.signal });
        const data = await response.json() as TurnReviewSummary;
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
        if (current()) workspace.gitReviewSummary = data;
      } catch (error) {
        if (current()) {
          workspace.gitReviewSummary = null;
          workspace.gitReviewError = error instanceof Error ? error.message : String(error);
        }
      } finally {
        if (turnReviewRequest?.controller === controller) {
          turnReviewRequest = undefined;
          workspace.isGitReviewLoading = false;
        }
      }
  })();
  turnReviewRequest = { key, promise, controller };
  return promise;
}
function markRefreshDone() {
      workspace.refreshAllDone = true;
      if (workspace.refreshFeedbackTimer !== null) {
        window.clearTimeout(workspace.refreshFeedbackTimer);
      }
      workspace.refreshFeedbackTimer = window.setTimeout(() => {
        workspace.refreshAllDone = false;
        workspace.refreshFeedbackTimer = null;
      }, 1500);
    }
function clearRefreshFeedback() {
      workspace.refreshAllDone = false;
      if (workspace.refreshFeedbackTimer !== null) {
        window.clearTimeout(workspace.refreshFeedbackTimer);
        workspace.refreshFeedbackTimer = null;
      }
    }
async function loadProjectSessions(projectId: string, loadMessagesAfter = true, activateSession = true): Promise<Session | undefined> {
      if (!projectId) return undefined;
      const requestViewRevision = runtimeViewRevision;
      const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return undefined;
      const data = (await response.json()) as { sessions: Session[] };
      if (runtimeViewRevision !== requestViewRevision || workspace.activeProjectId !== projectId) return undefined;
      const mergedSessions = mergeSessionLists(workspace.sessions, data.sessions, projectId);
      workspace.sessions = mergedSessions;
      if (!activateSession) return mergedSessions[0];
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
      restoreView?: boolean;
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
      const requestContextRevision = contextLoadRevision;
      const editTarget = conversation.pendingEditTargetId;
      const url = editTarget === undefined
        ? apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}?view=chat&limit=${messagePageLimit()}&tree=0`, requestProjectId)
        : buildContextUrl(sessionId, editTarget, undefined, messagePageLimit());
      const response = await fetch(url, { signal: options.signal });
      if (!response.ok) {
        if (!options.deferApply && !options.signal?.aborted && (!options.guard || options.guard())
          && isCurrentRuntimeView(sessionId, requestViewRevision) && workspace.activeProjectId === requestProjectId) {
          const text = currentInterfaceText();
          workspace.notice = response.status === 503 ? text("chatHistoryBusy") : text("chatMessagesFailed", { detail: `HTTP ${response.status}` });
        }
        return null;
      }
      const data = (await response.json()) as {
        leafId?: string | null;
        context?: SessionComposerContext & { systemPrompt?: string | null };
        messagePage?: MessagePage;
      };
      if (options.guard && !options.guard()) return null;
      if (
        runtimeViewRevision !== requestViewRevision
        || conversation.activeSessionId !== sessionId
        || workspace.activeProjectId !== requestProjectId
        || contextLoadRevision !== requestContextRevision
        || conversation.pendingEditTargetId !== editTarget
        || conversation.navigatingBranch
      ) return null;
      if (data.leafId !== undefined) conversation.activeLeafId = data.leafId;
      conversation.systemPrompt = data.context?.systemPrompt ?? null;
      if (workspace.activeTopPanel === "branches") void loadSessionTree(sessionId, requestViewRevision);
      else conversation.sessionTree = [];
      if (canRestoreComposerSelection(requestModelSelectionRevision)) {
        pendingSessionComposerContext = { sessionId, context: data.context ?? {}, selectionRevision: requestModelSelectionRevision };
        syncModelSelectionFromSessionContext(data.context);
      }
      const history = data.messagePage ?? { messages: [], total: 0, limit: 0, hasMoreBefore: false };
      const restoring = options.restoreView && conversation.isStreaming;
      const page = restoring ? restoreConversationPage(history, conversation.messages) : history;
      if (!options.deferApply) {
        applyMessagePage(page, "refresh");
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
function canRestoreComposerSelection(revision: number) {
      return composerModelSelectionRevision === revision && conversation.pendingEditTargetId === undefined;
    }
function restorePendingSessionComposerContext() {
      const pending = pendingSessionComposerContext;
      if (!pending || pending.sessionId !== conversation.activeSessionId || conversation.navigatingBranch
        || !canRestoreComposerSelection(pending.selectionRevision)) return;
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
        restoreView: true,
        guard: () =>
          backgroundMessageLoadToken === loadToken &&
          conversation.pendingMessages.length === 0 &&
          (conversation.messages.length === 0 || conversation.isStreaming)
      })
        .catch((error: unknown) => {
          if (!controller.signal.aborted && backgroundMessageLoadToken === loadToken && conversation.activeSessionId === sessionId) {
            workspace.notice = currentInterfaceText()("chatMessagesFailed", { detail: error instanceof Error ? error.message : String(error) });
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
      const data = (await response.json()) as { context?: SessionComposerContext & { systemPrompt?: string | null }; messagePage?: MessagePage };
      if (
        runtimeViewRevision !== requestViewRevision
        || conversation.activeSessionId !== sessionId
        || contextLoadRevision !== requestRevision
      ) return;
      conversation.activeLeafId = leafId;
      conversation.systemPrompt = data.context?.systemPrompt ?? null;
      if (options.syncModelSelection !== false && canRestoreComposerSelection(requestModelSelectionRevision)) {
        pendingSessionComposerContext = { sessionId, context: data.context ?? {}, selectionRevision: requestModelSelectionRevision };
        syncModelSelectionFromSessionContext(data.context);
      }
      applyMessagePage(data.messagePage ?? { messages: [], total: 0, limit: 0, hasMoreBefore: false });
      clearResolvedPendingMessages();
    }
async function loadEarlierMessages() {
      const cursor = conversation.messageWindowCursor;
      if (!cursor || conversation.isLoadingEarlierMessages || !hasEarlierMessages.get()) return;
      const requestSessionId = conversation.activeSessionId;
      const requestViewRevision = runtimeViewRevision;
      const requestContextRevision = contextLoadRevision;
      const controller = earlierMessageRequest = new AbortController();
      conversation.isLoadingEarlierMessages = true;
      try {
        const response = await fetch(buildContextUrl(requestSessionId, conversation.activeLeafId, cursor, messagePageLimit()), { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as { messagePage?: MessagePage };
        if (!isCurrentRuntimeView(requestSessionId, requestViewRevision) || contextLoadRevision !== requestContextRevision || conversation.messageWindowCursor !== cursor) return;
        const page = data.messagePage;
        if (!page || page.hasMoreBefore && (!page.nextCursor || page.nextCursor === cursor)) throw new Error("Invalid history page");
        updateHistoryAtReadingPosition(() => {
          conversation.conversationPartBudget += conversationPartPageSize;
          applyMessagePage(page, "prepend");
        });
      } catch (error) {
        if (controller.signal.aborted || !isCurrentRuntimeView(requestSessionId, requestViewRevision)) return;
        workspace.notice = currentInterfaceText()("earlierMessagesFailed", { detail: error instanceof Error ? error.message : String(error) });
      } finally {
        if (earlierMessageRequest === controller) {
          earlierMessageRequest = undefined;
          conversation.isLoadingEarlierMessages = false;
        }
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
      if (conversation.isLoadingEarlierMessages || restoreReadingPosition) return;
      if (!hasBudgetedEarlierMessages.get()) {
        void loadEarlierMessages();
        return;
      }
      updateHistoryAtReadingPosition(() => { conversation.conversationPartBudget += conversationPartPageSize; });
    }
function updateHistoryAtReadingPosition(update: () => void, mode: "prepend" | "refresh" = "prepend") {
      const container = conversation.messageList;
      pauseMessageFollowing();
      if (!restoreReadingPosition && container?.clientHeight) {
        const restore = captureConversationAnchor(container, mode);
        restoreReadingPosition = () => {
          if (container === conversation.messageList) restore();
        };
      }
      update();
    }
function restoreHistoryAfterCommit() {
      const restore = restoreReadingPosition;
      restoreReadingPosition = undefined;
      restore?.();
    }
function buildContextUrl(sessionId: string | undefined, leafId: string | null | undefined, cursor: string | undefined, limit: number) {
      if (!sessionId) return apiUrl("/api/sessions//context", workspace.activeProjectId);
      const params = new URLSearchParams({ limit: String(limit) });
      params.set("view", "chat");
      if (leafId !== undefined) params.set("leafId", leafId ?? "");
      if (cursor !== undefined) params.set("cursor", cursor);
      return apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/context?${params.toString()}`, projectIdForSession(sessionId));
    }
function applyMessagePage(page: MessagePage, mode: "replace" | "prepend" | "refresh" = "replace") {
      if (mode === "refresh") {
        page = reconcileRecentHistory(conversation.messages, page, {
          hasMoreBefore: conversation.messageWindowHasMoreBefore, nextCursor: conversation.messageWindowCursor ?? undefined,
        });
      }
      const update = () => commitMessagePage(page, mode);
      if (mode === "refresh" && !scrollState.following && conversation.messages.length) updateHistoryAtReadingPosition(update, mode);
      else update();
    }
function commitMessagePage(page: MessagePage, mode: "replace" | "prepend" | "refresh") {
      const stateKeys = Object.keys(conversation.expandedCompletedProcessTurns);
      const previous = stateKeys.length > 0 ? { messages: conversation.messages, turns: conversationTurnProjection.get() } : null;
      conversation.messages = applyMessagePageToList(conversation.messages, page, mode === "prepend" ? mode : "replace", mode === "refresh");
      if (previous) {
        const aliases = reconcileConversationTurnKeys(previous.messages, conversation.messages, previous.turns, conversationTurnProjection.get(), stateKeys);
        for (const [before, after] of aliases) {
          conversation.expandedCompletedProcessTurns[after] = conversation.expandedCompletedProcessTurns[before]!;
          delete conversation.expandedCompletedProcessTurns[before];
        }
        if (aliases.size > 0) {
          for (const [key, expanded] of Object.entries(conversation.expandedAssistantProcessGroups)) {
            const [turnKey, index] = JSON.parse(key) as [string, number];
            const nextKey = aliases.get(turnKey);
            if (!nextKey) continue;
            conversation.expandedAssistantProcessGroups[JSON.stringify([nextKey, index])] = expanded;
            delete conversation.expandedAssistantProcessGroups[key];
          }
        }
      }
      conversation.messageWindowTotal = mode === "prepend" ? Math.max(conversation.messageWindowTotal, page.total) : page.total;
      conversation.messageWindowCursor = page.nextCursor ?? null;
      conversation.messageWindowHasMoreBefore = page.hasMoreBefore;
      if (mode === "replace") conversation.conversationPartBudget = fullConversationPartBudget;
    }
function resetMessageWindow() {
      conversation.messageWindowTotal = 0;
      conversation.messageWindowCursor = null;
      conversation.messageWindowHasMoreBefore = false;
      conversation.conversationPartBudget = fullConversationPartBudget;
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
function createPendingMessage(text: string, anchorKey?: string, clientIds?: ClientTurnIds): ChatMessage {
      const displayText = displayPromptFileBlocks(text);
      const displayBlocks = createDisplayBlocks(text);
      const timestamp = new Date().toISOString();
      return {
        id: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        timestamp,
        role: "user",
        text: displayText,
        blocks: displayBlocks,
        displayBlocks,
        time: currentInterfaceText()("sending"),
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
function createLocalUserMessage(text: string, clientIds?: ClientTurnIds): ChatMessage {
      const displayText = displayPromptFileBlocks(text);
      const displayBlocks = createDisplayBlocks(text);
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
function resetComposerModelSelection() {
      ++composerModelSelectionRevision;
      pendingSessionComposerContext = null;
      workspace.activeModelId = "";
      workspace.sendModelId = "";
      const preference = agentWorkspace.active?.model;
      workspace.sendThinkingLevel = preference?.mode === "select"
        ? (preference.thinking as SendThinkingLevelId | undefined) ?? "auto" : "auto";
    }
function enterBlankSession() {
      resetRuntimeView();
      resetComposerModelSelection();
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
          ? { ...message, time: currentInterfaceText()("messageSendFailed"), status: "failed", error }
          : message
      ));
    }
function failLocalMessage(id: string, error: string) {
      conversation.messages = conversation.messages.map((message) => (
        message.id === id
          ? { ...message, time: currentInterfaceText()("messageSendFailed"), status: "failed", error }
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
      return message.text.trim().length > 0 || messageDisplayBlocks(message).some((block) =>
        block.type === "thinking" || block.type === "toolCall" || block.type === "image" || block.type === "video");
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
      if (conversation.isStreaming && conversation.streamStartedAt !== null) return;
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
      liveDeltas.reset();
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
      if (status === "completed") return "activityCompleted" as const;
      if (status === "cancelled") return "cancelled" as const;
      if (status === "in_progress") return "activityRunning" as const;
      return "turnPlanPending" as const;
    }
function phaseNotice(phase: AgentPhase): InterfaceNotice {
      if (phase?.kind === "retrying") {
        conversation.streamStatsUpdatedAt;
        const seconds = Math.max(0, Math.ceil((phase.waitUntil - Date.now()) / 1000));
        return { key: seconds ? "modelRetryIn" : "modelRetryNow", args: { count: seconds, attempt: phase.attempt, maximum: phase.maxAttempts } };
      }
      if (phase?.kind === "running_tools") {
        conversation.streamStatsUpdatedAt;
        const active = phase.tools.at(-1);
        if (active) {
          const elapsed = Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000));
          const progress = typeof active.progress === "number"
            ? ` · ${formatMcpProgress(active.progress, active.total)}`
            : "";
          const message = active.message && active.message !== "Running" && active.message !== "Cancelling"
            ? ` · ${active.message}`
            : "";
          return { key: active.status === "cancelling" ? "cancellingTool" : "runningTool",
            args: { tool: displayToolName(active.name), elapsed, details: progress + message } };
        }
        return { key: "runningTools" };
      }
      if (phase?.kind === "waiting_model") {
        if (phase.stage === "payload_ready") return { key: "waitingForModelResponse" };
        if (phase.stage === "response_headers") return { key: "waitingForModelContent" };
        if (phase.stage === "provider_first_event") return { key: "modelPreparingReply" };
        if (phase.stage === "first_thinking_delta") return { key: "modelOrganizingReply" };
        if (phase.stage === "first_toolcall_delta") return { key: "modelGeneratingCall" };
        return { key: "waitingForModelReply" };
      }
      return { key: "thinkingInProgress" };
    }
function formatMcpProgress(progress: number, total?: number) {
      if (typeof total === "number" && total > 0) return `${progress}/${total}`;
      return String(progress);
    }
function displayToolName(name: string) {
      return (name.startsWith("mcp__") ? mcpActivityNames.get()(name) : undefined) ?? displayToolActivityName(name, currentInterfaceText());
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
      return displayToolName(block.toolName);
    }
function toolCallPreview(block: ToolCallMessageBlock) {
      const result = toolResultForCall(block.toolCallId);
      if (isActiveMediaTaskResult(result)) return currentInterfaceText()("toolResumeAfterMedia");
      return toolActivityPreview(redactMcpValue(block.input));
    }
function toolCallStatus(block: ToolCallMessageBlock) {
      const result = toolResultForCall(block.toolCallId);
      if (isActiveMediaTaskResult(result)) return currentInterfaceText()("toolMediaGenerating");
      if (!result) {
        conversation.streamStatsUpdatedAt;
        return pendingToolActivity(conversation.agentPhase, block.toolCallId, conversation.isStreaming, Date.now(), currentInterfaceText()).status;
      }
      return toolActivityStatus(toolResultText(result), isToolMessageError(result), currentInterfaceText());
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
      // An async dispatch tool can finish while its work is still running.
      // Keep this live turn's process available until Pi actually settles.
      if (liveDelegationTurnKey.get() === conversationTurnMeta(message)?.key) return false;
      const layout = assistantTurnProcessLayout(message);
      if (layout?.latestTool && isLiveAssistantTurn(message)) return false;
      return (layout?.finalIndex ?? -1) > 0;
    }
function isLiveAssistantTurn(message: ChatMessage): boolean {
      return conversation.isStreaming && completedAssistantProcessKey(message) ===
        (streamingAssistantTurnKey.get() ?? activeSettledTurnMeta.get()?.key);
    }
function shouldShowCompletedAssistantProcess(message: ChatMessage): boolean {
      const layout = assistantTurnProcessLayout(message);
      return hasCompletedAssistantProcess(message) && Boolean(layout && layout.finalIndex > 0 && layout.firstMessageId === message.id);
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
function assistantProcessGroupKey(message: ChatMessage, index: number): string {
      const turnIndex = assistantTurnProcessLayout(message)?.itemIndexesByMessageId.get(message.id)?.[index] ?? index;
      return JSON.stringify([completedAssistantProcessKey(message), turnIndex]);
    }
function setAssistantProcessGroupExpanded(message: ChatMessage, index: number, expanded: boolean): void {
      conversation.expandedAssistantProcessGroups[assistantProcessGroupKey(message, index)] = expanded;
      // A user's open process must also remain visible when the final reply
      // arrives and the turn gains its enclosing completed-process disclosure.
      const turnKey = completedAssistantProcessKey(message);
      if (expanded || conversation.expandedCompletedProcessTurns[turnKey] === undefined) {
        conversation.expandedCompletedProcessTurns[turnKey] = expanded;
      }
    }
function shouldShowAssistantDisplayItem(message: ChatMessage, index: number): boolean {
      if (!hasCompletedAssistantProcess(message)) return true;
      const layout = assistantTurnProcessLayout(message);
      if (!layout || layout.finalIndex < 0 || isCompletedAssistantProcessExpanded(message)) return true;
      const turnItemIndex = layout.itemIndexesByMessageId.get(message.id)?.[index];
      return turnItemIndex === undefined || turnItemIndex >= layout.finalIndex;
    }
function shouldHideAssistantProcessMessage(message: ChatMessage): boolean {
      if (!hasCompletedAssistantProcess(message)) return false;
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
      const text = currentInterfaceText();
      return duration ? text("turnProcessedDuration", { duration }) : text("turnProcessed");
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
      if (!result) return pendingToolActivity(conversation.agentPhase, block.toolCallId, conversation.isStreaming).state;
      return toolResultState(toolResultText(result), isToolMessageError(result));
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
          result: result ? limitToolPanelText(toolResultText(result), result.originalToolChars) : "",
          hasResult: result !== null,
          resultEmpty: result ? isToolResultEmpty(result) : false,
          expanded: isToolCallBlockExpanded(message, block),
          collaboration: collaborationActivity(block, result ? toolResultText(result) : ""),
          externalBot: externalBotActivity(block, result ? toolResultText(result) : "", workspace.activeProjectId),
        };
      });
    }
function isActiveMediaTaskResult(message: ChatMessage | null): boolean {
      const taskId = message?.mediaTask?.taskId;
      return Boolean(taskId && activeBackgroundMediaTaskIds.get().has(taskId));
    }
function conversationBlockView(message: ChatMessage, block: ChatMessageBlock, index: number): ConversationBlockView {
      const project = activeProject.get();
      const mediaUrl = block.type === "image" ? chatImageUrl(messageImageSrc(block, workspace.activeProjectId, project.path, project.executionMode))
        : block.type === "video" ? messageVideoSrc(block, workspace.activeProjectId, project.path, project.executionMode) : "";
      const href = !mediaUrl && block.type === "image" && block.source?.type === "url" && block.source.url;
      const imagePath = block.type === "image" && block.source?.type === "url" && block.source.url;
      return {
        block, index, mediaUrl,
        ...(imagePath && !/^(?:data:|blob:|\/api\/)/i.test(imagePath) ? { imageAlt: basenameForDisplay(stripMediaUrlSuffix(imagePath)) } : {}),
        ...(href && isChatFileHref(href) ? { imageFileHref: href } : {}),
        referenceable: (block.type === "image" || block.type === "video") && canReferenceMediaBlock(block),
        language: block.type === "code" ? codeBlockLanguage(block) : "",
        copied: block.type === "code" && conversation.copiedCodeBlockId === codeBlockId(message, index)
      };
    }
// Bound row projections to the visible window. Only the live bubble and rows
// whose own state changes (e.g. a disclosure) need a new presentation snapshot.
const windowRows = computed(() => conversationWindow.get().items.map(message => ({
      id: message.id, view: computed(() => conversationMessageView(message))
    })));
const conversationMessageViews = computed<ConversationMessageView[]>(() => {
      const streaming = streamingRenderMessage.get();
      let replaced = false;
      const rows = windowRows.get().map(row => {
        if (!streaming || streaming.id !== row.id) return row.view.get();
        replaced = true;
        return conversationMessageView(streaming);
      });
      if (streaming && !replaced) rows.push(conversationMessageView(streaming));
      return rows;
    });
function conversationMessageView(message: ChatMessage): ConversationMessageView {
      const items = message.role === "assistant" ? assistantDisplayItems(message) : [];
      const completed = shouldShowCompletedAssistantProcess(message);
      const assistantItems: ConversationItemView[] = items.map((item, index) => {
        const common = { key: item.key, visible: shouldShowAssistantDisplayItem(message, index),
          divider: !hasCompletedAssistantProcess(message) && shouldShowAssistantReplyDividerForItems(items, index) };
        if (item.kind === "toolGroup") return { ...common, kind: "toolGroup", items: toolActivityItems(message, item.blocks) };
        if (item.kind === "processGroup") {
          const active = isStreamingConversationMessage(message) && items.at(-1)?.key === item.key;
          const latestTool = isLiveAssistantTurn(message) ? assistantTurnProcessLayout(message)?.latestTool : null;
          const liveToolEntryKey = latestTool?.messageId === message.id && latestTool.itemKey === item.key
            ? latestTool.entryKey ?? undefined : undefined;
          return { ...common, kind: "processGroup", active,
            expanded: conversation.expandedAssistantProcessGroups[assistantProcessGroupKey(message, index)],
            entries: assistantProcessEntries(message, item, active), liveToolEntryKey };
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
      const timestamp = message.status !== "pending" && message.timestamp ? Date.parse(message.timestamp) : NaN;
      return {
        message: { ...message, time: Number.isFinite(timestamp) ? formatEventTime(timestamp) : message.time },
        className: ["message", ...Object.entries(flags).filter(([, enabled]) => enabled).map(([name]) => name)].join(" "),
        blocks: message.role === "user"
          ? userMessageBlockViews(messageDisplayBlocks(message).map((block, index) => conversationBlockView(message, block, index)))
          : [],
        items: assistantItems,
        compact: isCompactMarker(message), compactText: isCompactMarker(message) ? compactMarkerText(message) : "",
        header: message.role === "tool" ? currentInterfaceText()(isToolMessageError(message) ? "chatToolFailed" : "chatToolResult")
          : message.role === "system" ? systemMetaLabel(message) : shouldShowAssistantHeader(message) ? assistantTurnMetaLabel(message) : null,
        toolItems: message.role === "tool" ? toolMessageActivityItems(message) : [],
        completedProcess: completed ? { expanded: isCompletedAssistantProcessExpanded(message), label: completedAssistantProcessLabel(message) } : null,
        error: isAssistantMessageError(message) ? { title: assistantErrorTitle(message), detail: displayModelError(message.errorMessage || currentInterfaceText()("chatErrorMissingDetail")) } : null,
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
    }
function toolMessageActivityItems(message: ChatMessage): ToolActivityItem[] {
      const status = toolMessageStatus(message);
      const state = toolResultState(message.text, isToolMessageError(message));
      const item: ToolActivityItem = {
        id: message.id,
        title: message.toolName ? displayToolName(message.toolName) : currentInterfaceText()("toolExecution"),
        preview: toolMessagePreview(message),
        status,
        state,
        input: currentInterfaceText()("toolWithoutArguments"),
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
function limitToolPanelText(value: string, originalLength?: number) {
      if (originalLength === undefined && value.length <= maxToolPanelTextLength) return value;
      return `${value.slice(0, maxToolPanelTextLength)}\n\n... ${currentInterfaceText()("toolResultTruncated", {
        count: (originalLength ?? value.length).toLocaleString(currentInterfaceLanguage())
      })}`;
    }
async function loadModels() {
      const projectId = workspace.activeProjectId;
      const request = projectRequests.begin("loadModels");
      const current = () => workspace.activeProjectId === projectId && request.current();
      if (!modelSettings.models.length) workspace.modelLoadState = "loading";
      try {
      const response = await fetch(`/api/models?projectId=${encodeURIComponent(projectId)}`, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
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
          providerLabel: displayModelProvider(model.provider, model.providerDisplayName),
          modelId: model.id,
          label: compactModelLabel(model.provider, model.name, model.id),
          api: "",
          note: displayModelProvider(model.provider, model.providerDisplayName),
          reasoning,
          thinkingLevelMap,
          input: normalizeModelInput(model.input)
        };
      });
      if (!current()) return;
      modelSettings.models = nextModels;
      workspace.projectDefaultModelId = data.defaultModel
        ? `${data.defaultModel.provider}:${data.defaultModel.modelId}`
        : "";
      clampActiveThinkingLevel();
      clampSendThinkingLevel();
      restorePendingSessionComposerContext();
      workspace.modelLoadState = "ready";
      } catch {
        if (current()) workspace.modelLoadState = "failed";
      }
    }
async function refreshServiceModels() {
      await Promise.allSettled([loadModels(), loadModelsConfig()]);
    }
async function loadResources() {
      const request = projectRequests.begin("loadResources");
      if (!workspace.activeProjectId) return;
      const projectId = workspace.activeProjectId;
      const response = await fetch(`/api/resources?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { resources?: ResourceItem[]; projectServiceStatus?: typeof extensionSettings.projectServiceStatus };
      if (!request.current()) return;
      invalidateCapabilityCatalogCache();
      const previous = Object.fromEntries(extensionResources.get().map(resource => [resource.path, initialExtensionDraft(resource)]));
      extensionSettings.resources = data.resources ?? [];
      extensionSettings.projectServiceStatus = data.projectServiceStatus;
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
function applyExecutionPolicy(policy: Pick<ConfigSummary, "executionMode" | "approvalMode" | "approvalTimeoutMs">) {
      const project = activeProject.get();
      if (project.id !== workspace.activeProjectId) return;
      project.executionMode = policy.executionMode;
      if (!workspace.executionPolicyDirty) {
        workspace.executionMode = policy.executionMode;
        workspace.approvalMode = policy.approvalMode;
        workspace.approvalTimeoutMs = policy.approvalTimeoutMs;
      }
    }
async function loadConfigSummary() {
      const request = projectRequests.begin("loadConfigSummary");
      if (!workspace.activeProjectId) return;
      const projectId = workspace.activeProjectId, policyRevision = executionPolicyRevision;
      const response = await fetch(`/api/config-summary?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return;
      const data = (await response.json()) as ConfigSummary;
      if (!request.current() || projectId !== workspace.activeProjectId || policyRevision !== executionPolicyRevision) return;
      runInAction(() => {
        workspace.configSummary = data;
        applyExecutionPolicy(data);
      });
    }








async function loadRuntimeState(options: {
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
          endStreamingDisplay();
          conversation.isCompacting = false;
        }
        return null;
      }
      const requestModelSelectionRevision = composerModelSelectionRevision;
      const requestContextRevision = contextLoadRevision;
      const requestedLiveContext = !conversation.navigatingBranch && conversation.pendingEditTargetId === undefined;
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
          if (!options.deferStreamingState) { endStreamingDisplay(); conversation.isCompacting = false; }
        }
        return null;
      }
      const data = agent.state;
      conversation.agentState = data;
      const liveContext = requestedLiveContext && contextLoadRevision === requestContextRevision
        && !conversation.navigatingBranch && conversation.pendingEditTargetId === undefined;
      if (data.leafId !== undefined && liveContext) conversation.activeLeafId = data.leafId;
      workspace.contextPruningStats = workspace.compressOldToolResults ? readContextPruningStats(data.contextPruning) : null;
      conversation.sessionStats = data.sessionStats ?? null;
      const preserveSendModel = conversation.isStreaming || data.isStreaming;
      const restoreSelection = liveContext && canRestoreComposerSelection(requestModelSelectionRevision);
      if (!options.deferStreamingState) {
        conversation.isStreaming = data.isStreaming;
        conversation.isCompacting = data.isCompacting;
      }
      if (isThinkingLevelId(data.thinkingLevel)) {
        workspace.activeThinkingLevel = data.thinkingLevel;
        if (restoreSelection && !preserveSendModel) {
          workspace.sendThinkingLevel = data.thinkingLevel;
        }
      }
      if (data.model?.id) {
        const model = modelSettings.models.find((item) => item.provider === data.model?.provider && item.modelId === data.model?.id);
        if (model && restoreSelection) {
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
      agentAppNavigation.cancel();
      earlierMessageRequest?.abort();
      earlierMessageRequest = undefined;
      compactionOperation = null;
      clearCompactError();
      setCompactStatus(undefined, "success");
      workspace.contextPruningStats = null;
      runtimeViewRevision += 1;
      stopGenerationRevision += 1;
      contextLoadRevision += 1;
      cancelBackgroundMessageLoad();
      conversationEvents.disconnect();
      if (workspace.refreshTimer !== null) {
        window.clearTimeout(workspace.refreshTimer);
        workspace.refreshTimer = null;
      }
      conversation.agentState = null;
      conversation.sessionStats = null;
      conversation.sessionTree = [];
      conversation.activeLeafId = null;
      conversation.pendingEditTargetId = undefined;
      conversation.navigatingBranch = false;
      conversation.carryBranchSummary = false;
      conversation.systemPrompt = null;
      conversation.agentPhase = null;
      endStreamingDisplay();
      settleGenerationStop();
      conversation.isSubmittingPrompt = false;
      conversation.isStreaming = false;
      conversation.isCompacting = false;
      conversation.isLoadingEarlierMessages = false;
      restoreReadingPosition = undefined;
      conversation.expandedCompletedProcessTurns = {};
      conversation.expandedAssistantProcessGroups = {};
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
let pendingTree: { key: string; load: Promise<void> } | undefined;
async function loadSessionTree(sessionId = conversation.activeSessionId, viewRevision = runtimeViewRevision) {
      if (!sessionId || !isCurrentRuntimeView(sessionId, viewRevision) || workspace.activeTopPanel !== "branches") return;
      const key = `${viewRevision}:${sessionId}`;
      if (pendingTree?.key === key) return pendingTree.load;
      const load = (async () => {
        const current = () => isCurrentRuntimeView(sessionId, viewRevision) && workspace.activeTopPanel === "branches";
        try {
          const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}?view=tree`, projectIdForSession(sessionId)),
            { signal: AbortSignal.timeout(30_000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = (await response.json()) as { tree?: SessionTreeNode[] };
          if (current()) conversation.sessionTree = data.tree ?? [];
        } catch { if (current()) conversation.sessionTree = []; }
      })().finally(() => { if (pendingTree?.load === load) pendingTree = undefined; });
      pendingTree = { key, load };
      return load;
    }
function connectEvents(sessionId = conversation.activeSessionId, force = false) { conversationEvents.connect(sessionId, force); }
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
        await promptSubmissions.pending(viewRevision);
        if (!isCurrentRuntimeView(sessionId, viewRevision) || conversation.isSubmittingPrompt) return;
        const unchanged = conversationEvents.checkpoint(sessionViewKey(sessionId));
        const current = () => isCurrentRuntimeView(sessionId, viewRevision) && !conversation.isSubmittingPrompt && unchanged();
        const state = await loadRuntimeState({ sessionId, viewRevision, preserveTransientState: true, deferStreamingState: true, guard: current });
        if (!current() || state?.isStreaming || state?.isCompacting) return;
        const page = await loadMessages(workspace.sessions.find(session => session.id === sessionId), {
          deferApply: true, viewRevision, guard: current, signal: AbortSignal.timeout(15_000)
        });
        if (!current()) return;
        if (!page) { cooldownMs = 2000; return; }
        applyMessagePage(page, "refresh"); clearResolvedPendingMessages();
        const lifecycleKey = conversationEvents.lifecycle(sessionViewKey(sessionId));
        if (lifecycleKey) conversationEvents.finalize(sessionViewKey(sessionId), lifecycleKey);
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
      if (data.type === "app_ui_open" || data.type === "app_ui_close" || data.type === "app_ui_cancel") {
        const request = data as unknown as AppUiNavigationEvent;
        if (request.agentId === agentWorkspace.activeId) {
          if (request.type === "app_ui_cancel") agentAppNavigation.cancelRequest(request.requestId);
          else if (request.target?.projectId === workspace.activeProjectId) void agentAppNavigation.handle(request);
        }
        return;
      }
      const processEvent = shouldProcessSessionEvent(sessionId, data);
      if (data.type === "connected" && data.replayReset === true) void reconcileChatEvents(sessionId, viewRevision, true);
      if (!processEvent) return;
      lastRuntimeProgressAt = Date.now();
      nextRuntimeReconcileAt = 0;
      if (data.type !== "message_update" || !data.assistantDelta) liveDeltas.boundary();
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
          conversationEvents.beginTurn(sessionViewKey(sessionId), `${sessionId}:${typeof data.eventSeq === "number" ? data.eventSeq : Date.now()}`);
          resetTurnPlanDisplay();
          startStreamingDisplay();
          break;
        case "agent_end": {
          appendLatestAgentEndMessage(data.messages, conversationEvents.messageId(sessionViewKey(sessionId), data.eventSeq));
          break;
        }
        case "agent_settled": {
          const lifecycleKey = conversationEvents.lifecycle(sessionViewKey(sessionId)) ?? `${sessionId}:terminal`;
          if (!conversationEvents.finalize(sessionViewKey(sessionId), lifecycleKey)) break;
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
          void refreshGitReview();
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
            liveDeltas.push(assistantEvent);
            break;
          }
          const msg = partial ?? data.message;
          if (isRecord(msg) && msg.role === "assistant") {
            // A fresh replay can start at a checkpoint after agent_start aged out.
            if (data.replayed) startStreamingDisplay();
            resetStreamMessageSample();
            const updated = resetLiveAssistantMessage(msg);
            if (updated) updateStreamingMessage(updated);
          }
          break;
        }
        case "message_end": {
          if (isRecord(data.message) && data.message.role === "system") break;
          const completed = normalizeEventMessage(data.message, conversationEvents.messageId(sessionViewKey(sessionId), data.eventSeq));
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
          setCompactStatus("summarizing", "working");
          break;
        case "summarization_retry_scheduled": {
          if (!conversation.isCompacting) break;
          const attempt = typeof data.attempt === "number" ? data.attempt : undefined;
          const maxAttempts = typeof data.maxAttempts === "number" ? data.maxAttempts : undefined;
          if (attempt !== undefined && maxAttempts !== undefined)
            setCompactStatus("summaryRetryCount", "working", false, { attempt, maximum: maxAttempts });
          else setCompactStatus("summaryRetryPending", "working");
          break;
        }
        case "summarization_retry_attempt_start":
          if (data.source !== "compaction" || !conversation.isCompacting) break;
          setCompactStatus("summaryRetrying", "working");
          break;
        case "summarization_retry_finished":
          break;
        case "compaction_end":
        case "auto_compaction_end":
          conversation.isCompacting = false;
          if (typeof data.errorMessage === "string" && data.errorMessage.trim()) {
            showCompactError(data.errorMessage);
            setCompactStatus("summaryFailed", "error");
          } else if (data.aborted) {
            setCompactStatus("summaryStopped", "success", true);
          } else {
            clearCompactError();
            setCompactStatus("contextSummarized", "success", true);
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
  return !sessionId || conversationEvents.accept(sessionViewKey(sessionId), data);
}
function appendLatestAgentEndMessage(value: unknown, eventId: string): boolean {
      if (!Array.isArray(value)) return false;
      for (let index = value.length - 1; index >= 0; index -= 1) {
        const message = normalizeEventMessage(value[index], `${eventId}:${index}`);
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
      const unchanged = conversationEvents.checkpoint(sessionViewKey(sessionId));
      const current = () => isCurrentRuntimeView(sessionId, viewRevision) && unchanged()
        && !conversation.isSubmittingPrompt && !conversation.isStreaming;
      const expectedPersistedUserClientIds = unpersistedUserClientMessageIds(fallbackMessages);
      const preserveTransientState =
        conversation.messages.length > 0 ||
        conversation.pendingMessages.length > 0 ||
        conversation.isStreaming ||
        conversation.streamState.streamingMessage !== null;
      await loadRuntimeState({
        preserveTransientState,
        sessionId,
        viewRevision,
        guard: current
      });
      if (!current()) return;
      const targetSession = workspace.sessions.find((session) => session.id === sessionId);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const page = await loadMessages(targetSession, {
          deferApply: true,
          viewRevision,
          guard: current
        });
        if (!current()) return;
        if (isSettledMessagePageReady(page, minimumMessageCount, expectedPersistedUserClientIds, fallbackMessages)) {
          applyMessagePage(page, "refresh");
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
      resetComposerModelSelection();
      conversation.pendingEditTargetId = undefined;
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
      workspace.configSummary = null;
      workspace.projectDefaultModelId = "";
      modelSettings.models = [];
      workspace.modelLoadState = "loading";
      resetComposerModelSelection();
      conversation.selectedCapabilities = [];
      workspace.capabilities = [];
      modelSettings.capabilityCatalogProjectId = "";
      capabilityCatalogRevision += 1;
      modelSettings.capabilitySearch = "";
      workspace.fileTreeRefreshKey += 1;
      storeActiveProjectId(projectId);
      workspace.gitReviewSummary = null;
      workspace.gitReviewError = "";
      conversation.isBlankSession = false;
      conversation.blankSessionId = "";
      conversation.activeSessionId = "";
      conversation.pendingMessages = [];
      workspace.sessions = [];
      conversation.messages = [];
      resetMessageWindow();
      workspace.expandedProjectFilePaths = {};
      workspace.isProjectMenuOpen = false;
      workspace.isCustomProjectOpen = false;
      workspace.editingProjectId = null;
      workspace.notice = currentInterfaceText()("workspaceSwitchingProject");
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
        resetComposerModelSelection();
        const targetSession = await loadProjectSessions(projectId, false);
        if (!isCurrentProjectView(projectId, viewRevision)) return;
        if (!targetSession) {
          enterBlankSession();
        }
        await Promise.all([
          refreshHealth(),
          loadModels().then(async () => { if (isCurrentProjectView(projectId, viewRevision)) await loadRuntimeState(); }),
          loadModelsConfig(false),
          loadResources(),
          loadSkills(),
          loadTools(),
          loadConfigSummary(),
          targetSession && !conversation.isBlankSession ? loadMessages(targetSession) : Promise.resolve()
        ]);
        if (workspace.activeProjectId !== projectId) return;
        workspace.notice = currentInterfaceText()("workspaceProjectChanged");
      } catch (error) {
        workspace.notice = currentInterfaceText()("workspaceSwitchFailed", { detail: error instanceof Error ? error.message : String(error) });
      }
    }
async function selectProjectAgent(id: string, session?: string | null): Promise<void> {
      if (workspace.activeSettingsPage && !await closeSettingsPage()) return;
      const projectId = workspace.activeProjectId;
      const oldKey = `${projectId}:${agentWorkspace.activeId}`;
      agentViewState.set(oldKey, { sessionId: conversation.activeSessionId, draft: captureComposerDraft(false), modelId: workspace.sendModelId, thinking: workspace.sendThinkingLevel, scroll: conversationScroll.capturePosition() });
      while (agentViewState.size > 100) agentViewState.delete(agentViewState.keys().next().value!);
      resetRuntimeView();
      agentWorkspace.remember(id);
      resetComposerModelSelection();
      conversation.activeSessionId = ""; conversation.isBlankSession = false; conversation.blankSessionId = "";
      workspace.sessions = []; conversation.messages = []; conversation.pendingMessages = []; resetMessageWindow();
      conversation.draft = ""; conversation.attachments = []; conversation.selectedCapabilities = [];
      workspace.isProjectMenuOpen = false; closeSidebarDrawer();
      const state = agentViewState.get(`${projectId}:${id}`), revision = runtimeViewRevision;
      try {
        const target = await loadProjectSessions(projectId, false, session === undefined);
        if (!isCurrentProjectView(projectId, revision) || agentWorkspace.activeId !== id) return;
        const previous = state && workspace.sessions.find(item => item.id === state.sessionId);
        const preferred = session === undefined ? previous ?? target : workspace.sessions.find(item => item.id === session);
        if (preferred) await selectSession(preferred.id);
        else enterBlankSession();
        if (agentWorkspace.activeId !== id || workspace.activeProjectId !== projectId) return;
        if (preferred && conversation.activeSessionId !== preferred.id) return;
        const restore = state && (session === undefined || preferred?.id === state.sessionId) ? state : undefined;
        if (restore) applyComposerDraft(restore.draft);
        if (preferred && restore && preferred === previous) {
          const restoredRevision = runtimeViewRevision;
          scrollAfterRender(() => {
            if (runtimeViewRevision === restoredRevision && agentWorkspace.activeId === id && workspace.activeProjectId === projectId) conversationScroll.restorePosition(restore.scroll);
          });
        }
        if (restore && (preferred === previous || !target)) { workspace.sendModelId = restore.modelId; workspace.sendThinkingLevel = restore.thinking; }
      } catch (error) { if (agentWorkspace.activeId === id) workspace.notice = currentInterfaceText()("agentSwitchFailed", { detail: error instanceof Error ? error.message : String(error) }); }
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
async function prepareProjectDirectory(permissionProjectId:string) {
      const response = await fetch("/api/default-cwd", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permissionProjectId })
      });
      const data = (await response.json()) as { cwd?: string; error?: string };
      if (!response.ok || !data.cwd) throw new Error(data.error ?? `HTTP ${response.status}`);
      return data.cwd;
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
      workspace.notice = currentInterfaceText()("preparingDirectory");
      try {
        const owner=workspace.activeProjectId;
        const path=await prepareProjectDirectory(owner);
        if (owner!==workspace.activeProjectId || workspace.customProjectMode!=="default") return;
        workspace.customProjectPath = path;
        workspace.notice = currentInterfaceText()("directoryReady");
      } catch (error) {
        workspace.customProjectError = currentInterfaceText()("prepareDirectoryFailed", { detail: error instanceof Error ? error.message : String(error) });
        workspace.notice = workspace.customProjectError;
      } finally {
        workspace.isCreatingDefaultProject = false;
        void lifecycle.afterRender(() => {
          workspace.customProjectInput?.focus();
          workspace.customProjectInput?.select();
        });
      }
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
        workspace.customProjectError = currentInterfaceText()("enterAssistantName");
        workspace.notice = workspace.customProjectError;
        return;
      }
      if (!path) {
        workspace.customProjectError = currentInterfaceText()("enterWorkingDirectory");
        workspace.notice = workspace.customProjectError;
        return;
      }

      try {
        if (await createProject(name,path)) cancelCustomProject();
      } catch (error) {
        workspace.customProjectError=error instanceof Error ? error.message : String(error);
        workspace.notice=workspace.customProjectError;
      }
    }
async function createProject(name:string, folder?:string) {
      if (!canManageProjects.get() || !name.trim()) return false;
      const permissionProjectId=workspace.activeProjectId;
      const path=folder ?? await prepareProjectDirectory(permissionProjectId);
      if (!path || workspace.activeProjectId!==permissionProjectId) return false;
      const validateResponse = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path })
      });
      const validateData = (await validateResponse.json()) as { cwd?: string; error?: string };
      if (!validateResponse.ok || !validateData.cwd) {
        throw new Error(validateData.error ?? currentInterfaceText()("checkDirectoryFailed"));
      }
      if (!canManageProjects.get() || workspace.activeProjectId!==permissionProjectId) return false;
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: validateData.cwd, name, permissionProjectId })
      });
      const projectData = (await response.json().catch(() => ({}))) as { project?: Project; error?: string };
      if (!response.ok || !projectData.project) throw new Error(projectData.error ?? currentInterfaceText()("createAssistantFailed"));
      if (workspace.activeProjectId!==permissionProjectId) return false;
      const project = projectData.project;
      workspace.projects = [project, ...workspace.projects.filter((item) => item.id !== project.id)];
      workspace.isProjectMenuOpen = false;
      await selectProject(project.id);
      workspace.notice = currentInterfaceText()("assistantAdded", { mode: project.executionMode === "project-isolated" ? currentInterfaceText()("projectIsolation") : currentInterfaceText()("fullLocalAccess") });
      return true;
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
        if (!activeProjectStillExists) {
          const nextProjectId = workspace.projects[0]?.id ?? "";
          if (nextProjectId) {
            await selectProject(nextProjectId);
          } else {
            workspace.activeProjectId = "";
            storeActiveProjectId("");
            resetRuntimeView();
            conversation.activeSessionId = "";
            workspace.sessions = [];
            conversation.messages = [];
            resetMessageWindow();
          }
        }

        workspace.notice = mode === "deleteData" ? currentInterfaceText()("projectDataRemoved") : currentInterfaceText()("projectDataRetained");
      } catch (error) {
        workspace.notice = currentInterfaceText()("workspaceDeleteFailed", { detail: error instanceof Error ? error.message : String(error) });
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
      await renameProject(projectId,name);
    }
async function renameProject(projectId:string,name:string) {
      if (!canManageProjects.get() || !name.trim() || !workspace.projects.some(item=>item.id===projectId)) return false;
      const permissionProjectId=workspace.activeProjectId;
      const response = await fetch("/api/project-name", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, name, permissionProjectId })
      });
      if (response.ok) {
        const data = (await response.json()) as { projects: Project[] };
        if (workspace.activeProjectId!==permissionProjectId) return false;
        workspace.projects = data.projects;
        if (projectId === workspace.activeProjectId) {
          await Promise.all([loadConfigSummary(), loadRuntimeState()]);
        }
        workspace.notice = currentInterfaceText()("assistantRenamed");
        return true;
      }
      workspace.notice = currentInterfaceText()("assistantRenameFailed");
      return false;
    }










async function refreshRuntimeAfterFileReload() {
      await Promise.all([
        loadModels(),
        loadResources(),
        loadSkills(),
        loadConfigSummary()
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
async function selectSession(sessionId: string, onSelected?: () => void) {
      if (inlineSettingsOpen() && !await closeSettingsPage()) return;
      if (isExclusiveApp && workspace.intendedAppLaunch && sessionId !== workspace.intendedAppLaunch.sessionId) { workspace.notice = currentInterfaceText()("exclusiveBoundSession"); return; }
      const session = workspace.sessions.find((item) => item.id === sessionId);
      if (!session) return;
      closeMobileDrawers();
      cancelBackgroundMessageLoad();
      resetRuntimeView();
      resetComposerModelSelection();
      conversation.systemPrompt = null;
      conversation.isBlankSession = false;
      conversation.blankSessionId = "";
      conversation.activeSessionId = sessionId;
      conversation.pendingEditTargetId = undefined;
      conversation.pendingMessages = [];
      conversation.messages = [];
      resetMessageWindow();
      workspace.renamingSessionId = null;
      workspace.deletingSessionId = null;
      const viewRevision = runtimeViewRevision;
      conversation.isLoadingMessages = true;
      connectEvents(sessionId);
      try {
        onSelected?.();
        const page = await loadMessages(session, { viewRevision, restoreView: true });
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        await loadRuntimeState({ sessionId, viewRevision });
        if (!isCurrentRuntimeView(sessionId, viewRevision)) return;
        if (page) workspace.notice = currentInterfaceText()("chatSwitched");
      } finally {
        if (isCurrentRuntimeView(sessionId, viewRevision)) conversation.isLoadingMessages = false;
      }
    }
function startRenameSession(session: Session) {
      workspace.renamingSessionId = session.id;
      workspace.deletingSessionId = null;
      workspace.sessionNameDraft = session.title;
    }
function cancelRenameSession() {
      workspace.renamingSessionId = null;
      workspace.sessionNameDraft = "";
    }
async function renameSession(session: Session, name: string) {
      await mutateAgentSession(session, { name });
      if (workspace.activeProjectId !== session.projectId || session.agentId && session.agentId !== agentWorkspace.activeId) return;
      workspace.sessions = workspace.sessions.map((item) => (item.id === session.id ? { ...item, title: name } : item));
      workspace.notice = currentInterfaceText()("chatRenamed");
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
        if (!session) throw new Error(currentInterfaceText()("chatMissing"));
        await renameSession(session, name);
      } catch (error) {
        workspace.renamingSessionId = sessionId;
        workspace.sessionNameDraft = name;
        workspace.notice = currentInterfaceText()("chatRenameFailed", { detail: error instanceof Error ? error.message : String(error) });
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
        workspace.notice = currentInterfaceText()("chatMissing");
        workspace.deletingSessionId = null;
        return false;
      }
      const projectId = session.projectId;
      const owner = agentWorkspace.activeId;
      const position = workspace.sessions.indexOf(session);
      const wasActive = conversation.activeSessionId === sessionId;
      const nextSessions = workspace.sessions.filter((item) => item.id !== sessionId);

      // Remove it from the visible list before waiting on disk cleanup. This
      // keeps the sidebar and active view responsive even when the trash
      // directory contains many old archives.
      workspace.sessions = nextSessions;
      workspace.deletingSessionId = null;
      if (wasActive) {
        conversation.activeSessionId = nextSessions[0]?.id ?? "";
        const nextSession = workspace.sessions.find((item) => item.id === conversation.activeSessionId);
        if (nextSession) {
          conversation.messages = [];
          resetMessageWindow();
          void loadMessages(nextSession).catch((error) => {
            if (conversation.activeSessionId === nextSession.id) workspace.notice = currentInterfaceText()("chatLoadFailed", { detail: error instanceof Error ? error.message : String(error) });
          });
        } else {
          conversation.messages = [];
          resetMessageWindow();
        }
      }
      workspace.notice = currentInterfaceText()("chatDeleting");

      try {
        await mutateAgentSession(session, { delete: true });
        if (workspace.activeProjectId === projectId && agentWorkspace.activeId === owner) workspace.notice = currentInterfaceText()("chatDeleted");
        return true;
      } catch (error) {
        if (workspace.activeProjectId === projectId && agentWorkspace.activeId === owner) {
          // Only undo this removal. The user may have renamed or opened another conversation meanwhile.
          if (!workspace.sessions.some(item => item.id === sessionId)) {
            const restored = [...workspace.sessions];
            restored.splice(position, 0, session);
            workspace.sessions = restored;
          }
          if (wasActive && conversation.activeSessionId === (nextSessions[0]?.id ?? "") && !conversation.isBlankSession) {
            conversation.activeSessionId = sessionId;
            void loadMessages(session).catch(() => undefined);
          }
          workspace.notice = currentInterfaceText()("chatDeleteFailed", { detail: error instanceof Error ? error.message : String(error) });
        }
        return false;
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
        workspace.notice = workspace.isSidebarDrawerOpen ? currentInterfaceText()("sidebarShown") : currentInterfaceText()("sidebarHidden");
        return;
      }
      workspace.isSidebarVisible = !workspace.isSidebarVisible;
      workspace.notice = workspace.isSidebarVisible ? currentInterfaceText()("sidebarShown") : currentInterfaceText()("sidebarHidden");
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
      if (!hasWorkspaceContent.get()) return;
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
      if (hasWorkspacePage.get()) {
        if (workspace.isRightPanelVisible || workspace.isChatDrawerOpen) closeRightPanel();
        else if(previews.auxiliary)selectRightPanelTab("");
        else selectRightPanelTab(workspace.rightPanelTab || "chat");
        return;
      }
      if (workspace.isMobileLayout && !workspace.isRightPanelVisible) {
        closeSidebarDrawer();
        closeChatDrawer();
      }
      workspace.isRightPanelVisible = !workspace.isRightPanelVisible;
      if (workspace.isRightPanelVisible && workspace.rightPanelTab === "chat") workspace.rightPanelTab = "";
      if (workspace.isRightPanelVisible && workspace.rightPanelTab === "review") void refreshGitReview();
      workspace.notice = workspace.isRightPanelVisible ? currentInterfaceText()("rightPanelShown") : currentInterfaceText()("rightPanelHidden");
    }
function applyRightPanelTab(tab: string) {
      workspace.rightPanelTab = activeRightPanelTab(tab, rightExtensionPanels.get());
      if (workspace.rightPanelTab) previews.auxiliary="";
      if (workspace.rightPanelTab === "review") {
        workspace.reviewTabDismissed=false;
        void refreshGitReview();
      }
    }
function dismissReviewTab() {
      workspace.reviewTabDismissed=true;
      if(workspace.rightPanelTab==="review") workspace.rightPanelTab="";
    }
function resetSessionReviewTab() {
      workspace.reviewTabDismissed=false;
      if(workspace.rightPanelTab==="review") workspace.rightPanelTab="";
    }
function selectInspectorTool(tab: string) {
      applyRightPanelTab(tab === "chat" ? "" : tab);
    }
function selectRightPanelTab(tab: string) {
      applyRightPanelTab(tab);
      if (workspace.isMobileLayout || (hasWorkspaceContent.get() && isAppDrawerMode.get())) closeSidebarDrawer();
      workspace.isChatDrawerOpen = workspace.rightPanelTab === "chat" && hasWorkspacePage.get();
      workspace.isRightPanelVisible = workspace.rightPanelTab !== "chat";
    }
function setPresentationMode(mode: "light" | "dark") {
      workspace.isDarkMode = mode === "dark";
    }
function toggleTopPanel(panel: TopPanelKey) {
      workspace.activeTopPanel = workspace.activeTopPanel === panel ? null : panel;
      if (workspace.activeTopPanel === "branches") {
        void loadSessionTree();
        workspace.notice = currentInterfaceText()("branchesOpened");
      } else if (workspace.activeTopPanel === "system") {
        workspace.notice = currentInterfaceText()("promptsOpened");
      }
    }
function closeTopPanelIfOutside(target: EventTarget | null) {
      if (!workspace.activeTopPanel || !(target instanceof Node)) return;
      const trigger = workspace.topPanelTriggerGroup;
      const themedTrigger = (target instanceof Element ? target : target.parentElement)
        ?.closest('.topbar-session-tools, [data-view-command="branches"], [data-view-command="system"]');
      if (workspace.topPanelPopover?.contains(target) || (trigger?.dataset.workspaceView === "chat"
        ? Boolean(themedTrigger && trigger.contains(themedTrigger))
        : trigger?.contains(target))) return;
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
        workspace.notice = currentInterfaceText()("emptyChatExport");
        return;
      }
      workspace.notice = currentInterfaceText()("chatExporting", { format: format.toUpperCase() });
      try {
        const response = await fetch(apiUrl(`/api/sessions/${encodeURIComponent(conversation.activeSessionId)}/export?format=${format}`, projectIdForSession(conversation.activeSessionId)));
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const blob = await response.blob();
        downloadBlob(blob, readDownloadFileName(response.headers.get("Content-Disposition")));
        workspace.notice = currentInterfaceText()("chatExported", { format: format.toUpperCase() });
      } catch (error) {
        workspace.notice = currentInterfaceText()("chatExportFailed", { detail: error instanceof Error ? error.message : String(error) });
      }
    }
async function openSettings(page: SettingsPageKey = "account") {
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
        if (workspace.configSummary) applyExecutionPolicy(workspace.configSummary);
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
      if (!hasWorkspaceContent.get()) workspace.isChatDrawerOpen = false;
      settingsNavigation.close();
      closeSidebarDrawer();
      return true;
    }
async function openSettingsPage(page: SettingsPageKey, agentTarget?: AgentSettingsTarget) {
      if (isExclusiveApp) return false;
      if (workspace.settingsNav) workspace.settingsNav.open = false;
      closeSidebarDrawer();
      if (workspace.activeSettingsPage === page) {
        if (page === "agent" && agentTarget) {
          if (agentWorkspace.draft?.id !== agentTarget.id && !await canLeaveSettingsPage()) return false;
          agentWorkspace.settingsTab = agentTarget.tab;
          if (agentWorkspace.draft?.id !== agentTarget.id) void agentWorkspace.edit(agentTarget.id);
        }
        workspace.settingsRequest++;
        return true;
      }
      if (settingsPageBusy.get() || workspace.pendingSettingsLeave || extensionSettings.uninstallRequest || modelSettings.pendingModelNavigation) return false;
      const entering = !hasWorkspacePage.get();
      // These pages keep independent drafts while the user moves between them.
      if (!(isPreferencesPage(workspace.activeSettingsPage) && isPreferencesPage(page))) {
        if (workspace.activeSettingsPage && !await canLeaveSettingsPage()) return false;
        resetSettingsPage();
      }
      workspace.activeSettingsPage = page;
      if (entering && !workspace.isMobileLayout && !workspace.isRightPanelVisible) {
        workspace.isChatDrawerOpen = true;
        workspace.rightPanelTab = "chat";
      }
      workspace.settingsRequest++;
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
        if (agentTarget) agentWorkspace.settingsTab = agentTarget.tab;
        const id = agentTarget?.id ?? agentWorkspace.draft?.id ?? agentWorkspace.activeId;
        if (id && agentWorkspace.draft?.id !== id) void agentWorkspace.edit(id);
      } else if (page === "applications" && !applicationSettingsInitialized) {
        applicationSettingsInitialized = true;
        void loadApps(); void loadFileAssociationSettings();
      } else if (page === "permissions" && (!permissionSettingsInitialized || !canManageHost.get())) {
        permissionSettingsInitialized = true;
        void loadConfigSummary(); void loadApps();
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
function inlineSettingsOpen() {
      return Boolean(workspace.activeSettingsPage) && !props.settingsShareWorkspace?.(workspace.isMobileLayout);
    }
async function openApp(...args: Parameters<typeof openWorkspaceApp>) {
      if (inlineSettingsOpen() && !await closeSettingsPage()) return false;
      return openWorkspaceApp(...args);
    }
async function navigateApp(...args: Parameters<typeof navigateWorkspaceApp>) {
      if (inlineSettingsOpen() && !await closeSettingsPage()) return false;
      args[2]?.throwIfAborted();
      return navigateWorkspaceApp(...args);
    }
async function deliverFile(...args: Parameters<typeof deliverWorkspaceFile>) {
      if (inlineSettingsOpen() && !await closeSettingsPage()) throw new Error(currentInterfaceText()("stayInSettings"));
      return deliverWorkspaceFile(...args);
    }
function closeStandalonePage() {
      if (workspace.activeSettingsPage) void closeSettingsPage();
      else if(previews.workspace)previews.close(previews.workspace);
      else void closeApp(appWorkspaceState.snapshot.activeAppKey);
    }
async function handleAppAgentWork(work: Record<string, unknown>) {
      const projectId = work.projectId, sessionId = work.sessionId;
      if (projectId !== workspace.activeProjectId || work.agentId !== agentWorkspace.activeId || typeof sessionId !== "string") return;
      if (work.status === "running" && sessionId === conversation.activeSessionId && conversation.isBlankSession) {
        conversation.isBlankSession = false;
        conversation.blankSessionId = "";
        if (!workspace.sessions.some(session => session.id === sessionId)) {
          workspace.sessions = [{ id: sessionId, projectId: workspace.activeProjectId, title: currentInterfaceText()("newAppSession"), time: new Date().toISOString(), branch: "main", depth: 0 }, ...workspace.sessions];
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
        if (isCurrentRuntimeView(sessionId, viewRevision)) workspace.notice = currentInterfaceText()("appConversationRefreshFailed", { detail: error instanceof Error ? error.message : String(error) });
      }
    }
async function createNewSession() {
      if (inlineSettingsOpen() && !await closeSettingsPage()) return;
      closeMobileDrawers();
      enterBlankSession();
      closeDialog();
      workspace.notice = currentInterfaceText()("chatBlankReady");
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
      workspace.notice = currentInterfaceText()("childCreating");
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
          workspace.notice = currentInterfaceText()("childCancelled");
          return;
        }
        const newSessionId = data.newSessionId ?? data.sessionId;
        if (!newSessionId) throw new Error(currentInterfaceText()("childMissingId"));
        closeDialog();
        await selectRuntimeSession(newSessionId, data.sessionFile);
        workspace.notice = currentInterfaceText()("childCreated");
      } catch (error) {
        workspace.notice = currentInterfaceText()("childCreateFailed", { detail: error instanceof Error ? error.message : String(error) });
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
      workspace.notice = currentInterfaceText()("chatCopying");
      try {
        const sid = conversation.activeSessionId;
        if (!sid) throw new Error("No active session");
        const data = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string; sessionId?: string; sessionFile?: string }>(sid, { type: "clone" });
        if (data.cancelled) {
          workspace.notice = currentInterfaceText()("chatCopyCancelled");
          return;
        }
        const newSessionId = data.newSessionId ?? data.sessionId;
        if (newSessionId) {
          await selectRuntimeSession(newSessionId, data.sessionFile);
        } else {
          await refreshActiveRuntime();
        }
        closeDialog();
        workspace.notice = currentInterfaceText()("chatDuplicated");
      } catch (error) {
        workspace.notice = currentInterfaceText()("chatCopyFailed", { detail: error instanceof Error ? error.message : String(error) });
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
      setCompactStatus("summarizing", "working");
      try {
        await sendAgentCommand(sid, { type: "compact" });
        if (!current() || operation.cancelled) return;
        closeDialog();
        await refreshActiveRuntime();
        if (!current() || operation.cancelled) return;
        setCompactStatus("contextSummarized", "success", true);
      } catch (error) {
        if (!current() || operation.cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        if (/Compaction cancel|cancelled|AbortError/i.test(message)) {
          setCompactStatus("summaryStopped", "success", true);
          return;
        }
        showCompactError(message);
        setCompactStatus("summaryFailed", "error");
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
        setCompactStatus("summaryStopped", "success", true);
      } catch (error) {
        if (!isCurrentRuntimeView(sid, viewRevision)) return;
        if (operation && compactionOperation === operation) operation.cancelled = false;
        const message = error instanceof Error ? error.message : String(error);
        showCompactError(message);
        setCompactStatus("summaryStopFailed", "error");
      }
    }
function setCompactStatus(key: InterfaceNotice["key"] | undefined, kind: "working" | "success" | "error",
  autoClear = false, args?: InterfaceNotice["args"]) {
      if (conversation.compactStatusTimer !== null) {
        window.clearTimeout(conversation.compactStatusTimer);
        conversation.compactStatusTimer = null;
      }
      conversation.compactStatus = key ? { key, args } : undefined;
      if (key) workspace.notice = currentInterfaceText()(key, args);
      conversation.compactStatusKind = kind;
      if (autoClear) {
        conversation.compactStatusTimer = window.setTimeout(() => {
          conversation.compactStatus = undefined;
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
        workspace.notice = currentInterfaceText()("noOtherModel");
        return;
      }
      workspace.notice = currentInterfaceText()("changingChatModel", { model: model.label });
      const sid = conversation.activeSessionId;
      if (!sid) {
        workspace.notice = currentInterfaceText()("noActiveSession");
        return;
      }
      if (conversation.isBlankSession) {
        workspace.notice = currentInterfaceText()("chatModelChanged", { model: model.label });
        return;
      }
      try {
        await sendAgentCommand(sid, { type: "set_model", provider: model.provider, modelId: model.modelId });
      } catch (error) {
        if (selectionRevision !== composerModelSelectionRevision || workspace.sendModelId !== model.id) return;
        workspace.notice = currentInterfaceText()("chatModelChangeFailed", { detail: error instanceof Error ? error.message : String(error) });
        return;
      }
      if (selectionRevision !== composerModelSelectionRevision || workspace.sendModelId !== model.id) return;
      workspace.activeModelId = model.id;
      workspace.notice = currentInterfaceText()("chatModelChanged", { model: model.label });
    }
async function applyThinkingInline(level: SendThinkingLevelId = workspace.sendThinkingLevel) {
      ++composerModelSelectionRevision;
      workspace.sendThinkingLevel = level;
      if (level === "auto") {
        workspace.isThinkingDropdownOpen = false;
        workspace.notice = currentInterfaceText()("inheritedThinking");
        return;
      }
      workspace.activeThinkingLevel = level;
      workspace.notice = currentInterfaceText()("thinkingChanging", { level: thinkingLabel.get() });
      const sid = conversation.activeSessionId;
      if (!sid) {
        workspace.notice = currentInterfaceText()("noActiveSession");
        return;
      }
      try {
        await sendAgentCommand(sid, { type: "set_thinking_level", level });
      } catch (error) {
        workspace.notice = currentInterfaceText()("thinkingChangeFailed", { detail: error instanceof Error ? error.message : String(error) });
        return;
      }
      workspace.isThinkingDropdownOpen = false;
      workspace.notice = currentInterfaceText()("thinkingChanged", { level: thinkingLabel.get() });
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
        workspace.notice = currentInterfaceText()("chatMessageCopied");
      } catch (error) {
        workspace.notice = currentInterfaceText()("chatCopyMessageFailed", { detail: error instanceof Error ? error.message : String(error) });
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
        workspace.notice = currentInterfaceText()("chatCopyCodeFailed", { detail: error instanceof Error ? error.message : String(error) });
      }
    }
async function editFromMessage(message: ChatMessage) {
      if (conversation.navigatingBranch || conversation.isStreaming || conversation.isSubmittingPrompt) return;
      pauseMessageFollowing();
      const editableText = stripPromptMetadataBlocks(message.text);
      const targetId = persistedUserEntryId(message);
      if (!targetId) {
        conversation.draft = editableText;
        workspace.notice = currentInterfaceText()("chatDraftRestored");
        await focusDraftInput();
        return;
      }
      const sid = conversation.activeSessionId;
      if (!sid || conversation.isBlankSession) return;
      const viewRevision = runtimeViewRevision;
      const current = () => isCurrentRuntimeView(sid, viewRevision);
      conversation.navigatingBranch = true;
      ++contextLoadRevision;
      workspace.notice = currentInterfaceText()("chatEditing");
      try {
        const data = await sendAgentCommand<{ cancelled?: boolean; editorText?: string; leafId: string | null }>(sid, { type: "navigate_tree", targetId });
        if (!current()) return;
        if (data.cancelled) {
          workspace.notice = currentInterfaceText()("chatEditCancelled");
          return;
        }
        ++composerModelSelectionRevision;
        pendingSessionComposerContext = null;
        conversation.activeLeafId = data.leafId;
        conversation.pendingEditTargetId = data.leafId;
        conversation.draft = stripPromptMetadataBlocks(data.editorText ?? message.text);
        conversation.pendingMessages = [];
        await loadContext(sid, data.leafId, { syncModelSelection: false });
        if (!current()) return;
        void loadSessionTree(sid, viewRevision);
        await focusDraftInput();
        if (current()) workspace.notice = currentInterfaceText()("chatEditReady");
      } catch (error) {
        if (!current()) return;
        conversation.draft = editableText;
        await focusDraftInput();
        if (current()) workspace.notice = currentInterfaceText()("chatEditFailed", { detail: error instanceof Error ? error.message : String(error) });
      } finally {
        if (current()) conversation.navigatingBranch = false;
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
      if (conversation.navigatingBranch || conversation.isStreaming || conversation.isSubmittingPrompt) return;
      if (leafId === conversation.activeLeafId) {
        workspace.activeTopPanel = null;
        return;
      }
      const sid = conversation.activeSessionId;
      if (!sid || conversation.isBlankSession) return;
      const viewRevision = runtimeViewRevision;
      const current = () => isCurrentRuntimeView(sid, viewRevision);
      workspace.notice = currentInterfaceText()("chatBranchSwitching");
      conversation.navigatingBranch = true;
      ++contextLoadRevision;
      try {
        const data = await sendAgentCommand<{ cancelled?: boolean; leafId?: string | null; editorText?: string }>(sid, { type: "navigate_tree", targetId: leafId, summarize: conversation.carryBranchSummary });
        if (!current()) return;
        if (data.cancelled) {
          workspace.notice = currentInterfaceText()("chatBranchCancelled");
          return;
        }
        workspace.activeTopPanel = null;
        conversation.pendingEditTargetId = undefined;
        conversation.pendingMessages = [];
        conversation.activeLeafId = data.leafId !== undefined ? data.leafId : leafId;
        if (data.editorText !== undefined) conversation.draft = stripPromptMetadataBlocks(data.editorText);
        await loadContext(sid, conversation.activeLeafId);
        if (current()) workspace.notice = currentInterfaceText()("chatBranchChanged");
      } catch (error) {
        if (current()) workspace.notice = currentInterfaceText()("chatBranchFailed", { detail: error instanceof Error ? error.message : String(error) });
      } finally {
        if (current()) conversation.navigatingBranch = false;
      }
    }
async function abortBranchSummary() {
      if (conversation.activeSessionId) await sendAgentCommand(conversation.activeSessionId, { type: "abort_branch_summary" });
    }
async function importSession(file: File) {
      if (file.size > 8 * 1024 * 1024) { workspace.notice = currentInterfaceText()("chatImportLimit"); return; }
      try {
        const response = await fetch(apiUrl("/api/sessions/import", workspace.activeProjectId), { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: workspace.activeProjectId, content: await file.text() }) });
        const data = await response.json() as { sessionId?: string; error?: string };
        if (!response.ok || !data.sessionId) throw new Error(data.error ?? currentInterfaceText()("chatImportFailed"));
        const listed = await fetch(apiUrl(`/api/sessions?projectId=${encodeURIComponent(workspace.activeProjectId)}`));
        if (!listed.ok) throw new Error(currentInterfaceText()("chatListRefreshNeeded"));
        workspace.sessions = ((await listed.json()) as { sessions: Session[] }).sessions;
        await selectSession(data.sessionId);
        workspace.notice = currentInterfaceText()("chatImported");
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
      return message.role === "assistant" && message.id === streamingRenderId.get();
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
      return Boolean(meta.usage || message.timestamp || message.time || message.text.trim() || message.errorMessage);
    }
function assistantTurnHasActiveMediaTask(meta: ConversationTurnMeta | null): boolean {
      return Boolean(meta?.mediaTaskIds.some((taskId) => activeBackgroundMediaTaskIds.get().has(taskId)));
    }
function assistantTurnUsageLabel(message: ChatMessage) {
      const usage = conversationTurnMeta(message)?.usage;
      return usage ? currentInterfaceText()("turnTotalUsage", { usage: formatUsage(usage) }) : "";
    }
async function openAppFileHandoff(value: { targetKey: string; handoffId: string }, signal: AbortSignal) {
      const target = appWorkspaceState.snapshot.apps.find(app => app.key === value.targetKey);
      if (!target?.enabled || !target.available) throw new Error(currentInterfaceText()("chooseReplacementApp"));
      if (isExclusiveApp && target.key !== appWorkspaceState.snapshot.activeAppTab?.definition.key) throw new Error(currentInterfaceText()("workspaceShareOnly"));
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
        workspace.notice = currentInterfaceText()("voiceDraftReady");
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
      if (!firstLine) return currentInterfaceText()("toolNoOutput");
      return firstLine.length > 180 ? `${firstLine.slice(0, 180)}...` : firstLine;
    }
function toolMessageOutput(message: ChatMessage) {
      return limitToolPanelText(message.text || currentInterfaceText()("noToolResult"), message.originalToolChars);
    }
function toolMessageStatus(message: ChatMessage) {
      return toolActivityStatus(message.text, isToolMessageError(message), currentInterfaceText());
    }
function isAssistantMessageError(message: ChatMessage) {
      return message.role === "assistant" && !isAssistantAbortMessage(message) && (message.stopReason === "error" || !!message.errorMessage);
    }
function assistantMetaLabel(message: ChatMessage) {
      if (message.provider && message.model) return `${displayModelProvider(message.provider)} / ${message.model}`;
      if (message.model) return message.model;
      return activeModel.get().label;
    }
function systemMetaLabel(message: ChatMessage) {
      return currentInterfaceText()(isCompactMarker(message) ? "contextSummarized" : "systemPrompt");
    }
function isCompactMarker(message: ChatMessage) {
      return message.role === "system" && Boolean(message.compaction);
    }
function compactMarkerText(message: ChatMessage) {
      const count = message.compaction?.tokensBefore;
      return count === undefined ? "" : currentInterfaceText()("summaryTokensBefore", { count: count.toLocaleString(currentInterfaceLanguage()) });
    }
function formatUsage(usage: ChatMessageUsage) {
      const total = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      const text = currentInterfaceText();
      const parts = [`${formatStat(total)} tokens`];
      if (usage.input > 0) parts.push(text("usageInput", { value: formatStat(usage.input) }));
      if (usage.output > 0) parts.push(text("usageOutput", { value: formatStat(usage.output) }));
      if (usage.cacheRead > 0) parts.push(text("usageCacheRead", { value: formatStat(usage.cacheRead) }));
      if (usage.cacheWrite > 0) parts.push(text("usageCacheWrite", { value: formatStat(usage.cacheWrite) }));
      if (cacheStatus(usage) !== "reported") parts.push(usage.cacheCoverage?.missing
        ? text("statCacheMissingCount", { count: usage.cacheCoverage.missing }) : text("statCacheUnreported"));
      return parts.join(" · ");
    }
function assistantErrorTitle(message: ChatMessage) {
      return currentInterfaceText()(message.errorMessage?.toLowerCase().includes("upstream") ? "chatUpstreamError" : "chatModelError");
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
function observeCapabilityCatalog() {
      catalogObservers++;
      void loadCapabilityCatalog();
      return () => { catalogObservers--; };
    }
function capabilityCatalogInUse() {
      return workspace.isCapabilityPickerOpen || catalogObservers > 0;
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
          workspace.notice = currentInterfaceText()("capabilitiesLoadFailed", { detail: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        workspace.isCapabilitiesLoading = false;
        if (revision !== capabilityCatalogRevision && capabilityCatalogInUse()) void loadCapabilityCatalog(true);
      }
    }
function invalidateCapabilityCatalogCache() {
      capabilityCatalogRevision += 1;
      modelSettings.capabilityCatalogProjectId = "";
      if (capabilityCatalogInUse() && !workspace.isCapabilitiesLoading) void loadCapabilityCatalog(true);
    }
function selectCapability(item: CapabilityItem) {
      if (item.availability === "unavailable") return;
      if (conversation.selectedCapabilities.some((selected) => selected.id === item.id)) {
        removeSelectedCapability(item.id);
        return;
      }
      if (conversation.selectedCapabilities.length >= maxComposerCapabilities) {
        workspace.notice = currentInterfaceText()("capabilitiesLimit", { count: maxComposerCapabilities });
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
      if (workspace.activeSettingsPage === 'modelManager') return;
      setCapabilityToolEnabled(kind, enabled);
      await saveCapabilityModels();
    }
async function setCapabilityQuickDefaultModel(kind: ExecutableCapabilityKind, model: string) {
      if (workspace.activeSettingsPage === 'modelManager' || modelConfigReadOnly.get()) return;
      setCapabilityDefaultModel(kind, model);
      await saveCapabilityModels();
    }
function openFilePicker(accept?: string) {
      openAttachmentPicker(workspace.fileInput, accept);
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
        workspace.notice = currentInterfaceText()("chooseProjectFirst");
        return Promise.resolve();
      }
      return attachmentUploadQueue.enqueue(files.length, signal => processAttachmentFiles(files, projectId, signal));
    }
async function processAttachmentFiles(files: File[], projectId: string, signal: AbortSignal) {
      let uploadedCount = 0;
      const failures: string[] = [];
      for (const file of files) {
        try {
          const response = await uploadPreparedAttachment("/api/attachments?operation=upload", {
            name: file.name, mimeType: file.type || "application/octet-stream", content: file
          }, projectId, signal);
          if (!response.ok) throw new Error(await readAttachmentUploadError(response));
          const data = (await response.json()) as { name?: string; relativePath?: string; mimeType?: string };
          if (!data.name || !data.relativePath || !data.mimeType) throw new Error(currentInterfaceText()("invalidUploadReply"));
          if (signal.aborted) return;
          const inlineText = await readInlineAttachmentTextSnippet(file, data.name, data.mimeType).catch(() => null);
          if (signal.aborted) return;
          uploadedCount += 1;
          conversation.attachments = [
            ...conversation.attachments,
            {
              id: `${Date.now()}-${data.relativePath}`,
              name: data.name,
              path: data.relativePath,
              mimeType: data.mimeType,
              ...(inlineText ? { textContent: inlineText.text, textTruncated: inlineText.truncated } : {})
            }
          ];
        } catch (error) {
          if (signal.aborted) return;
          failures.push(currentInterfaceText()("uploadFileError", { name: file.name || currentInterfaceText()("unnamedUpload"), detail: error instanceof Error ? error.message : String(error) }));
        }
      }
      if (uploadedCount > 0) workspace.fileTreeRefreshKey += 1;
      if (failures.length > 0) {
        const detail = new Intl.ListFormat(currentInterfaceLanguage()).format(failures.slice(0, 3));
        const remaining = failures.length > 3 ? currentInterfaceText()("uploadMoreErrors", { count: failures.length - 3 }) : "";
        workspace.notice = uploadedCount > 0
          ? currentInterfaceText()("uploadPartial", { added: uploadedCount, failed: failures.length, detail, remaining })
          : currentInterfaceText()("uploadFailure", { detail, remaining });
        return;
      }
      workspace.notice = currentInterfaceText()("filesAttached", { count: uploadedCount });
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
      return chatImageUrl(resolveMediaUrl(attachment.path, workspace.activeProjectId, activeProject.get().path));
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
      return `${message}${message ? "\n\n" : ""}${formatAttachmentsForPrompt(conversation.attachments)}`;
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
      const references = promptImageReferencePaths(message);
      if (references.length === 0) {
        const recentMedia = collectRecentMediaReferences();
        return {
          message: appendRecentMediaReferences(message, recentMedia),
          readProjectImages: false,
          recentMediaCount: recentMedia.length
        };
      }
      return { message, readProjectImages: promptModel.input.includes("image") && references.some(isReadableProjectImageReference), recentMediaCount: 0 };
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
function formatPreparedPromptNotice(preparedMessage: PreparedPromptMessage, base: string): string {
      return preparedMessage.recentMediaCount > 0 ? currentInterfaceText()("recentMediaIncluded", { count: preparedMessage.recentMediaCount, base }) : base;
    }
function attachPreparedImages<T extends Record<string, unknown>>(
      command: T,
      preparedMessage: PreparedPromptMessage
    ): T & { readProjectImages?: true } {
      return preparedMessage.readProjectImages ? { ...command, readProjectImages: true } : command;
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
      appendProjectReference(path, currentInterfaceText()("fileReferenced", { name: basenameForDisplay(path) }));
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
function isReadableProjectImageReference(path: string): boolean {
      const normalized = path.replace(/\\/g, "/");
      if (/^(?:https?:|data:|blob:)/i.test(normalized)) return false;
      return isImageMediaPath(normalized);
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
      const src = messageImageSrc(block, projectId, projectPath, activeProject.get().executionMode);
      if (!src) return;
      const file = projectId && attachmentFileReference(src, projectId);
      if (projectId && file) { void openChatFileReference(projectId,file); return; }
      const path = mediaReferencePathForBlock(block, projectPath) || (block.source?.type === "url" ? block.source.url ?? "" : "");
      openImageViewer({
        src,
        downloadUrl: src,
        name: basenameForDisplay(stripMediaUrlSuffix(path)) || currentInterfaceText()("imageAttachment"),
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
          if (promptsChanged) conversation.systemPrompt = null;
          workspace.notice = promptsChanged ? currentInterfaceText()("rulesSaved") : currentInterfaceText()("workspaceSaved");
          return;
        }
        if (workspace.activeSettingsPage === "applications") {
          if (!workspace.fileAssociationsLoaded || !fileAssociationsDirty.get()) return;
          const patch: Record<string, string | null> = {};
          for (const type of new Set([...Object.keys(workspace.savedFileAssociations), ...Object.keys(workspace.fileAssociations)])) {
            if (workspace.savedFileAssociations[type] !== workspace.fileAssociations[type]) patch[type] = workspace.fileAssociations[type] ?? null;
          }
          const saved = await fetch("/api/file-associations", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, patch }) });
          const result = await saved.json();
          if (!saved.ok) throw new Error(result.error ?? currentInterfaceText()("associationsSaveFailed"));
          if (projectId !== workspace.activeProjectId) return;
          workspace.savedFileAssociations = { ...result.associations }; workspace.fileAssociations = { ...result.associations };
          workspace.notice = currentInterfaceText()("workspaceSaved");
          return;
        }
        if (workspace.activeSettingsPage !== "permissions" || !workspace.executionPolicyDirty) return;
        const response = await fetch("/api/project-runtime-settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            ...(canManageHost.get() ? { executionMode: workspace.executionMode } : {}),
            approvalMode: workspace.approvalMode,
            approvalTimeoutMs: workspace.approvalTimeoutMs
          })
        });
        const data = (await response.json().catch(() => ({}))) as Partial<ConfigSummary> & { error?: string };
        if (!response.ok || data.error || !data.executionMode || !data.approvalMode || !data.approvalTimeoutMs) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        if (projectId !== workspace.activeProjectId) return;
        const policy = { executionMode: data.executionMode, approvalMode: data.approvalMode, approvalTimeoutMs: data.approvalTimeoutMs };
        runInAction(() => {
          executionPolicyRevision++;
          workspace.executionPolicyDirty = false;
          if (workspace.configSummary) Object.assign(workspace.configSummary, policy);
          applyExecutionPolicy(policy);
        });
        workspace.notice = currentInterfaceText()("projectSettingsSaved");
      } catch (error) {
        if (projectId === workspace.activeProjectId) {
          const message = currentInterfaceText()("saveFailedDetails", { detail: error instanceof Error ? error.message : String(error) });
          if (workspace.activeSettingsPage === "applications") workspace.fileAssociationsError = message;
          else workspace.settingsSaveError = message;
        }
      } finally {
        workspace.isSavingExecutionPolicy = false;
      }
    }
function markExecutionPolicyDirty() { workspace.executionPolicyDirty = true; }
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
        extensionSettings.skillError = currentInterfaceText()("copyBuiltinSkill");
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
        workspace.notice = nextDisabled ? currentInterfaceText()("skillHiddenFromModel") : currentInterfaceText()("skillShownToModel");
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
        if (extensionSettings.skillSearchResults.length === 0) extensionSettings.skillSearchError = currentInterfaceText()("noSkillsFound");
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
        workspace.notice = currentInterfaceText()("skillInstalled", { name: result.package });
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
        extensionSettings.resourceImportError = currentInterfaceText()("enterLocalPath");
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
      const projectId = workspace.activeProjectId;
      if (!projectId || !extensionSettings.resourceImportPreview) return;
      if (extensionSettings.resourceImportPreview.exists && !extensionSettings.resourceImportOverwrite) {
        extensionSettings.resourceImportError = currentInterfaceText()("confirmImportOverwrite");
        return;
      }
      extensionSettings.isApplyingResourceImport = true;
      extensionSettings.resourceImportError = "";
      try {
        const response = await fetch("/api/resources/import/apply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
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
          appCatalogRevision?: string;
        };
        if (!response.ok || !data.preview) {
          throw new Error(formatPluginTransactionError(data.error ?? `HTTP ${response.status}`, data.transaction));
        }
        if (projectId !== workspace.activeProjectId) return;
        extensionSettings.resources = data.resources ?? extensionSettings.resources;
        extensionSettings.skills = data.skills ?? extensionSettings.skills;
        resetExtensionDrafts();
        if (data.preview.kind === "app") {
          extensionSettings.extensionTab = "apps"; extensionSettings.skillPluginMode = false; extensionSettings.skillAddMode = false;
          await appWorkspace.refreshApps(projectId, data.appCatalogRevision);
          if (projectId !== workspace.activeProjectId) return;
          extensionSettings.selectedAppKey = appWorkspaceState.snapshot.apps.find(app => app.packageId === data.preview?.id)?.key ?? "";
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
        workspace.notice = currentInterfaceText()("resourceImported", { kind: data.preview.kind === "app" ? currentInterfaceText()("app") : data.preview.kind === "plugin" ? currentInterfaceText()("plugin") : "Skill", name: data.preview.name });
      } catch (error) {
        extensionSettings.resourceImportError = error instanceof Error ? error.message : String(error);
      } finally {
        extensionSettings.isApplyingResourceImport = false;
      }
    }
function resetExtensionDrafts() { extensionSettingsController.resetDrafts(); }
function initialExtensionDraft(resource: ResourceItem): ExtensionDraft { return extensionSettingsController.initialDraft(resource); }
function extensionDraft(resource: ResourceItem): ExtensionDraft { return extensionSettingsController.draft(resource); }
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
      extensionSettings.extensionSaveStatus = undefined;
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
            extensionSettings.extensionSaveStatus = { key: "pendingSaveAndReload" };
          } else if (data.kind === "app") {
            const app = selectedApp.get();
            if (!app?.configPanel || data.packageId !== app.packageId) return;
            const draft = appDraft(app);
            extensionSettings.appDrafts = { ...extensionSettings.appDrafts, [app.packageId]: { ...draft, config: mergeConfigPanelPatch(draft.config, data.patch) } };
            extensionSettings.appPanelNeedsReload = true;
            extensionSettings.appSaveStatus = { key: "pendingSaveAndReload" };
          }
        } catch (error) {
          extensionSettings.extensionError = error instanceof Error ? error.message : String(error);
        }
        return;
      }
      if (data.type === "pinory:app-config-dirty") {
        const app = selectedApp.get();
        if (app && data.packageId === app.packageId) { extensionSettings.appPanelNeedsReload = true; extensionSettings.appSaveStatus = { key: "pendingSaveAndReload" }; }
        return;
      }
      if (data.type === "pinory:extension-config-dirty") {
        const resource = selectedExtension.get();
        if (!resource || data.path !== resource.path) return;
        extensionSettings.extensionPanelNeedsReload = true;
        extensionPanelReloadPaths.add(resource.path);
        extensionSettings.extensionSaveStatus = { key: "pendingSaveAndReload" };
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
  const viewRevision = runtimeViewRevision;
  const notice = await extensionSettingsController.save(async current => {
    await Promise.all([loadSkills(), loadTools()]);
    if (!current() || viewRevision !== runtimeViewRevision) return;
    if (conversation.activeSessionId && !conversation.isBlankSession) {
      await sendAgentCommand(conversation.activeSessionId, { type: "get_state" });
      if (!current() || viewRevision !== runtimeViewRevision) return;
      connectEvents(conversation.activeSessionId);
    }
    await loadRuntimeState();
  });
  if (notice) workspace.notice = notice;
}
function skillSourceLabel(skill: SkillItem) {
      if (skill.sourceInfo.scope === "project") return currentInterfaceText()("projectLabel");
      if (skill.sourceInfo.scope === "user") return currentInterfaceText()("globalThemeLayer");
      if (skill.sourceInfo.scope === "builtin") return currentInterfaceText()("builtinSource");
      return currentInterfaceText()("pathSource");
    }
function skillCanToggleModelInvocation(skill: SkillItem) {
      return skill.sourceInfo.scope !== "builtin";
    }
function skillToggleTitle(skill: SkillItem) {
      if (!skillCanToggleModelInvocation(skill)) return currentInterfaceText()("builtinSkillReadOnly");
      return skill.disableModelInvocation ? currentInterfaceText()("showSkillToModel") : currentInterfaceText()("hideSkillFromModel");
    }
function extensionLevelLabel(resource: ResourceItem) {
      if (resource.extensionLevel === "project") return currentInterfaceText()("projectPlugin");
      if (resource.extensionLevel === "global") return currentInterfaceText()("globalPlugin");
      return currentInterfaceText()("systemPlugin");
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
async function handleUninstallCompleted(request: ExtensionUninstallRequest, warning: string, appCatalogRevision?: string) {
      extensionSettings.uninstallRequest = null;
      workspace.notice = warning || currentInterfaceText()("resourceRemoved", { kind: { app: currentInterfaceText()("app"), plugin: currentInterfaceText()("plugin"), skill: "Skill" }[request.kind], name: request.name });
      if (request.projectId !== workspace.activeProjectId) return;
      await Promise.all([loadResources(), request.kind === "app" && appWorkspace.refreshApps(request.projectId, appCatalogRevision), loadSkills(), loadTools(), loadRuntimeState()]);
      if (request.projectId !== workspace.activeProjectId) return;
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
function sendSteer() { return sendPendingPrompt("steer"); }
function sendFollowUp() { return sendPendingPrompt("followUp"); }
async function sendPendingPrompt(mode: "steer" | "followUp") {
      if (isUploadingAttachments.get()) return;
      if (conversation.selectedCapabilities.length > 0) {
        workspace.notice = currentInterfaceText()("waitForCapabilities");
        return;
      }
      const rawMessage = buildPromptMessage();
      if (!rawMessage) return;
      const submittedDraft = captureComposerDraft();
      cancelBackgroundMessageLoad();
      closeComposerPopovers();
      const { sessionId: sid, projectId, agentId, revision } = submissionView();
      if (!sid) return;
      const owner = sessionViewKey(sid, projectId, agentId);
      const current = () => isCurrentConversationView(sid, revision) && sessionViewKey(conversation.activeSessionId) === owner;
      const steer = mode === "steer";
      const wasStreaming = conversation.isStreaming;
      if (!wasStreaming && !ensureModelReady()) return;
      const promptModel = snapshotPromptModelSelection(wasStreaming ? activeModel.get() : sendModel.get());
      const promptThinkingLevel = workspace.sendThinkingLevel;
      let preparedMessage: PreparedPromptMessage;
      try {
        preparedMessage = await preparePromptMessageForSend(rawMessage, promptModel);
      } catch (error) {
        if (current()) workspace.notice = currentInterfaceText()("prepareMessageFailed", { detail: error instanceof Error ? error.message : String(error) });
        return;
      }
      if (!current()) return;
      const message = preparedMessage.message;
      const clientIds = createClientTurnIds();
      const pendingMessage = createPendingMessage(rawMessage, pendingAnchorKeyForCurrentTurn(), clientIds);
      pendingMessage.time = currentInterfaceText()(steer ? "guidingReply" : "followUpQueued");
      conversation.pendingMessages = [...conversation.pendingMessages, pendingMessage];
      clearSubmittedComposerDraft(submittedDraft);
      workspace.notice = formatPreparedPromptNotice(preparedMessage, currentInterfaceText()(steer ? "sendingSteering" : "sendingFollowUp"));
      try {
        connectEvents(sid);
        const command = wasStreaming
          ? attachPreparedImages({ type: steer ? "steer" : "follow_up", message, ...clientIds }, preparedMessage)
          : attachPromptModelSelection(attachPreparedImages({ type: "prompt", message, streamingBehavior: mode, ...clientIds }, preparedMessage), promptModel, promptThinkingLevel);
        await sendAgentCommand(sid, { ...command, compressOldToolResults: workspace.compressOldToolResults }, projectId, agentId);
        if (!current()) return;
        markPendingMessageSent(pendingMessage.id, currentInterfaceText()(steer ? "steeringSent" : "followUpQueued"));
        workspace.notice = formatPreparedPromptNotice(preparedMessage, currentInterfaceText()(steer ? "steeringSent" : "followUpSent"));
      } catch (error) {
        restoreRejectedDraft(sid, submittedDraft, owner);
        if (!current()) return;
        const errorMessage = error instanceof Error ? error.message : String(error);
        failPendingMessage(pendingMessage.id, errorMessage);
        workspace.notice = currentInterfaceText()(steer ? "steeringFailed" : "followUpFailed", { detail: errorMessage });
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
          workspace.notice = currentInterfaceText()("generationStopped");
        });
      }, 1500);
    }
async function stopGeneration() {
      if (!conversation.activeSessionId || conversation.isStoppingGeneration) return;
      const revision = ++stopGenerationRevision;
      const viewRevision = runtimeViewRevision;
      const submission = promptSubmissions.pending(viewRevision);
      conversation.isStoppingGeneration = true;
      workspace.notice = currentInterfaceText()("generationStopping");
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
        workspace.notice = currentInterfaceText()("generationStopFailed", { detail: message });
      }
    }
async function submitPrompt() {
  if (isUploadingAttachments.get() || conversation.navigatingBranch) return;
  if (conversation.isStreaming) { await sendSteer(); return; }
  if (conversation.isSubmittingPrompt) return;
  const rawMessage = buildPromptMessage();
  if ((!rawMessage && !conversation.selectedCapabilities.length) || !ensureModelReady()) return;
  const view = submissionView(), model = snapshotPromptModelSelection(sendModel.get());
  const editTarget = conversation.pendingEditTargetId;
  const clientIds = createClientTurnIds();
  await promptSubmissions.submit({
    view, rawMessage, model, draft: captureComposerDraft(), thinking: workspace.sendThinkingLevel,
    cwd: activeProject.get().path, blank: conversation.isBlankSession,
    clientSessionId: view.sessionId || conversation.blankSessionId || createClientSessionId(),
    targetId: conversation.isBlankSession ? null : editTarget === undefined ? conversation.activeLeafId : editTarget,
    contextTargetId: editTarget !== undefined && editTarget !== conversation.activeLeafId ? editTarget : null,
    compressOldToolResults: workspace.compressOldToolResults
  }, {
    prepare: { message: preparePromptMessageForSend, capabilities: prepareCapabilitiesForSend,
      context: (sessionId, targetId) => loadContext(sessionId, targetId, { syncModelSelection: false }) },
    transport: {
      async create(request) {
        const response = await fetch(apiUrl(`/api/agent/new?agentId=${encodeURIComponent(request.view.agentId)}`, request.view.projectId), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: request.cwd, createOnly: true, sessionId: request.clientSessionId,
            provider: request.model.provider, modelId: request.model.modelId,
            ...(request.thinking !== "auto" ? { thinkingLevel: request.thinking } : {}) })
        });
        const body = await response.json().catch(() => ({})) as { sessionId?: string; sessionPath?: string; error?: string };
        if (!response.ok || body.error || !body.sessionId) throw new Error(body.error ?? `HTTP ${response.status}`);
        return { sessionId: body.sessionId, sessionPath: body.sessionPath };
      },
      send: (request, sessionId, prepared, capabilities) => sendAgentCommand(sessionId, {
        ...attachPreparedCapabilities(attachPromptModelSelection(attachPreparedImages({ type: "prompt", message: prepared.message,
          ...(!request.blank ? { targetId: request.targetId } : {}), ...clientIds }, prepared), request.model, request.thinking), capabilities),
        compressOldToolResults: request.compressOldToolResults
      }, request.view.projectId, request.view.agentId)
    },
    display: {
      preparing() { cancelBackgroundMessageLoad(); conversation.isSubmittingPrompt = true; workspace.notice = currentInterfaceText()("preparingMessage"); closeComposerPopovers(); },
      preparationFailed(stage, error) {
        conversation.isSubmittingPrompt = false;
        const keys = { message: "prepareMessageFailed", capabilities: "prepareCapabilitiesFailed", context: "prepareContextFailed" } as const;
        workspace.notice = currentInterfaceText()(keys[stage], { detail: error instanceof Error ? error.message : String(error) });
      },
      optimistic(request, prepared) {
        const display = request.draft.capabilities.length
          ? request.draft.capabilities.map(item => `${capabilityDisplayPrefix(item.kind)} · ${item.label}`).join(" + ") + (rawMessage ? "\n\n" + rawMessage : "") : rawMessage;
        const local = createLocalUserMessage(display, clientIds);
        appendRuntimeMessage(local); clearSubmittedComposerDraft(request.draft); startStreamingDisplay();
        conversation.agentPhase = { kind: "waiting_model" };
        workspace.notice = formatPreparedPromptNotice(prepared, currentInterfaceText()("sendingViaModel", { name: model.label || currentInterfaceText()("notConfigured") }));
        scheduleMessagesBottomScroll("instant"); return local.id;
      },
      created(request, created, prepared, current) {
        persistSessionContextPruningPreference(view.projectId, created.sessionId, request.compressOldToolResults);
        const local: Session = { id: created.sessionId, projectId: view.projectId, agentId: view.agentId,
          title: trimSessionTitle(prepared.message), time: new Date().toISOString(), branch: "main", depth: 0,
          ...(created.sessionPath ? { path: created.sessionPath } : {}) };
        if (workspace.activeProjectId === view.projectId && agentWorkspace.activeId === view.agentId) {
          workspace.sessions = workspace.sessions.some(item => item.id === local.id)
            ? workspace.sessions.map(item => item.id === local.id ? { ...item, ...local } : item) : [local, ...workspace.sessions];
        }
        if (current) { conversation.isBlankSession = false; conversation.blankSessionId = ""; conversation.activeSessionId = created.sessionId; }
      },
      connect: connectEvents,
      sent(prepared) {
        conversation.pendingEditTargetId = undefined; conversation.isSubmittingPrompt = false;
        if (!conversation.isStoppingGeneration) workspace.notice = formatPreparedPromptNotice(prepared, currentInterfaceText()("sentViaModel", { name: model.label || currentInterfaceText()("notConfigured") }));
      },
      failed(request, sessionId, optimisticId, error, current) {
        if (!current) { restoreRejectedDraft(sessionId, request.draft, sessionViewKey(sessionId, view.projectId, view.agentId)); return; }
        conversation.isSubmittingPrompt = false; endStreamingDisplay(); conversation.agentPhase = null; finishStreamingMessage(null);
        const message = error instanceof Error ? error.message : String(error);
        failLocalMessage(optimisticId, message); restoreRejectedDraft(sessionId, request.draft); workspace.notice = currentInterfaceText()("sendingError", { detail: message });
      }
    }
  });
}
function ensureModelReady() {
      if (workspace.modelLoadState === "loading") return false;
      if (!sendModel.get().modelId && workspace.modelLoadState === "failed") { void loadModels(); return false; }
      if (sendModel.get().provider && sendModel.get().modelId) return true;
      workspace.notice = modelSetupHint.get() || currentInterfaceText()("configureModelFirst");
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
      if (nextSessionId !== previousSessionId) {
        resetSessionReviewTab();
        if (workspace.activeProjectId) void refreshGitReview();
      }
      conversation.initialMessageScrollDone = false;
      conversation.expandedToolMessageId = null;
      conversation.expandedUserMessageId = null;
      scrollAfterRender(() => {
        conversation.initialMessageScrollDone = true;
        settleConversationToBottom();
      });
    }, false);
lifecycle.react(() => visibleMessages.get().length, () => {
        if (restoreReadingPosition) return;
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
      workspace.secretApprovalNotice = currentInterfaceText()("approvalRequestExpired");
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
async function submitSecretApproval(approved: boolean, password = "", scope = "once", automatic = false) {
      const pending = workspace.secretApprovalRequest;
      if (!pending || pending.projectId !== workspace.activeProjectId || workspace.secretApprovalBusy) return;
      workspace.secretApprovalBusy = true;
      secretApprovalRevision += 1;
      workspace.secretApprovalError = "";
      try {
        const body = JSON.stringify({ projectId: pending.projectId, ...(pending.kind === "use" ? { scope, fields: pending.approvalFields, ...(automatic ? { automatic: true } : {}) } : {}), ...(approved && password ? { password } : {}) });
        password = "";
        const response = await fetch(apiUrl(`/api/secrets/pending/${encodeURIComponent(pending.id)}/${approved ? "confirm" : "deny"}`), {
          method: "POST", headers: { "Content-Type": "application/json" }, body
        });
        if (workspace.secretApprovalRequest?.id !== pending.id) return;
        if (response.ok || response.status === 404) {clearSecretApproval();if(response.ok)notifyPermissionChange(pending.projectId);}
        else if (response.status === 410) clearSecretApproval(isSecretApprovalExpired(pending));
        else {
          const payload = await response.json() as { error?: string };
          workspace.secretApprovalError = payload.error || currentInterfaceText()("approvalRequestFailed");
          if (response.status === 401) clearSecretApproval();
        }
      } catch {
        if (workspace.secretApprovalRequest?.id === pending.id) workspace.secretApprovalError = currentInterfaceText()("serverRetry");
      } finally {
        password = "";
        workspace.secretApprovalBusy = false;
        scheduleSecretConfirmationPolling(300);
      }
    }
function approveSecret(password: string, scope: string, automatic: boolean) { return submitSecretApproval(true, password, scope, automatic); }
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
const securityPlugins = computed(() => Object.fromEntries(extensionResources.get().flatMap(resource => {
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
      conversationEvents.disconnect();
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
{ agentWorkspace, previews, dismissReviewTab, get reviewTabOpen(){return !workspace.reviewTabDismissed && gitReviewChangeCount.get()>0;}, get hasWorkspaceContent(){return hasWorkspaceContent.get();} },
{ observeAppCatalog: appWorkspace.observeCatalogRevision },
computedFields({ canEditGlobalSettings, canManageHost, projectDefaultModel, projectSessionsDirectory, availableCapabilities, turnPlanCompletedCount, canRefreshWorkspace }),
stateFields(conversation, ["turnPlan", "isTurnPlanExpanded", "attachments", "collapsedSessionIds", "compactError", "compactStatus", "compactStatusKind", "selectedCapabilities", "activeSessionId", "draft", "isBlankSession", "isCompacting", "copiedMessageId", "isLoadingMessages", "isStreaming", "isSubmittingPrompt", "isStoppingGeneration", "messages", "isLoadingEarlierMessages", "messageList", "messageContent", "carryBranchSummary", "navigatingBranch", "systemPrompt", "copiedCodeBlockId"]),
stateFields(extensionSettings, ["appAdvancedOpen", "appSaveStatus", "extensionTab", "extensionDetailTab", "appAvailabilityBusy", "isLoadingSkills", "skills", "selectedSkillPath", "skillPluginMode", "skillError", "skillTogglePath", "skillAddMode", "skillAddSource", "skillInstallScope", "skillSearchQuery", "skillSearchResults", "skillSearchError", "resourceImportKind", "resourceImportScope", "resourceImportPath", "resourceImportPreview", "resourceImportOverwrite", "resourceImportError", "isPreviewingResourceImport", "isApplyingResourceImport", "isSearchingSkills", "installingSkillPackage", "isSavingExtensions", "extensionError", "extensionSaveStatus", "selectedExtensionPath", "extensionAdvancedOpen", "uninstallRequest", "projectServiceStatus"]),
readFields(() => appWorkspaceState.snapshot, ["appDirty", "appConfirmAction", "appBusy", "openingAppKey", "apps", "appTabs", "activeAppTab", "appListView", "availableApps", "pinnedApps", "pinnedAppKeys", "appError", "appCatalogError", "appPreferencesError"]),
stateFields(workspace, ["appLaunchLoading", "appLaunchError", "clearAppSessionConfirm", "clearingAppSession", "isImmersiveAppMenuOpen", "secretApprovalRequest", "secretApprovalStatus", "secretApprovalBusy", "secretApprovalError", "secretApprovalNotice", "activeDialog", "activeSettingsPage", "pendingSettingsLeave", "apiKeyInput", "topPanelTriggerGroup", "topPanelPopover", "tokenDetails", "activeProjectId", "isChatDrawerOpen", "fileAssociations", "fileAssociationsLoaded", "fileAssociationsError", "promptSettingsState", "fileOpenError", "failedDocument", "activeTopPanel", "isAttachmentDragActive", "pendingAttachmentUploadCount", "customProjectError", "customProjectMode", "customProjectPath", "customProjectInput", "projectPicker", "deletingSessionId", "voiceController", "draftInput", "composerForm", "composerStatusStack", "isComposerExpanded", "fileInput", "editingProjectId", "fileTreeRefreshKey", "isCustomProjectOpen", "isDarkMode", "isCreatingDefaultProject", "isProjectMenuOpen", "isModelDropdownOpen", "isCapabilityQuickOpen", "isCapabilityPickerOpen", "isCapabilitiesLoading", "isRefreshingAll", "refreshAllDone", "gitReviewSummary", "gitReviewError", "isGitReviewLoading", "isRightPanelVisible", "rightPanelTab", "isMobileLayout", "isMobilePlatform", "composerPopoverAnchor", "isSidebarVisible", "isThinkingDropdownOpen", "imageViewer", "imageViewerViewport", "imageViewerImage", "deletingProjectId", "projectNameDraft", "projects", "renamingSessionId", "sendModelId", "sendThinkingLevel", "sessionNameDraft", "executionMode", "approvalMode", "approvalTimeoutMs", "compressOldToolResults", "isSavingExecutionPolicy", "executionPolicyDirty", "tools", "forkMessages", "settingsNav", "newProjectName"]),
stateFields(workspace, ["settingsSaveError", "bootstrapState", "chatEventsReconnecting", "modelLoadState"]),
stateFields(identity, ["authStatus", "isAuthChecking", "isLoggingIn", "authSetupCode", "authUsername", "authPassword", "authError"]),
stateFields(modelSettings, ["modelsConfig", "isLoadingModelScope", "capabilitySearch", "providerCatalogError", "hasFetchedProviderModels", "isFetchingProviderModels", "isSavingModelProvider", "isDeletingModelProvider", "isSavingCapabilityModels", "models", "activeModelManagerTab", "showModelDefaults", "modelManagerFilter", "modelConfigScope", "defaultChatModelDraft", "providerModelSearch", "providerCatalogStatus", "capabilityModelSearch", "capabilityCatalogStatus", "modelTestKind", "capabilityModelDrafts", "selectedCapabilityModelIndex", "providerProfileDraft", "capabilityFetchingKey", "activeCapabilityPickerKey", "modelDrafts", "modelSaveStatus", "pendingModelNavigation", "modelAuthOperation", "modelAuthPromptValue", "modelAuthBusy", "modelAuthError", "modelTestResult", "providerApiKey", "providerApiType", "providerAuthHeader", "providerBaseUrl", "providerDeveloperRoleMode", "providerDisplayNameDraft", "providerNameDraft", "selectedModelIndex", "selectedProviderName", "showApiKey", "testingModelKey"]),
computedFields({visibleAppFields, selectedAppFields, hiddenAppFieldCount, hasAppDraftChanges, selectedApp, isAppDrawerMode, isMobileAppImmersive, isImmersiveAppOverlayOpen, secretApprovalPluginLabel, securityApprovalNotice, hasWorkspacePage, settingsReturnLabel, settingsPageBusy, authRequired, authAuthenticated, authSetup, authModeLabel, turnPlanProgressLabel, turnPlanCurrentLabel, activeProject, activeAppSharePrompt, fileAssociationsDirty, promptSettingsDirty, isUploadingAttachments, availableSendThinkingLevels, visibleCapabilities, selectedCapabilityIds, selectedCapabilityButtonLabel, speechInputAvailable, speechOutputAvailable, canAutoVoiceSend, latestAssistantSpeech, activeSpeechKey, composerStatusClearance, hasEarlierConversationMessages, isBlankSessionStart, isChatModelConfigDirty, isCapabilityModelConfigDirty, gitReviewChangeCount, gitReviewAdditions, gitReviewDeletions, rightExtensionPanels, activeRightExtensionPanel, extensionPanelSourceUrl, isRightPanelBackdropVisible, isSidebarBackdropVisible, isStandaloneNavigationVisible, isComposerPopoverOpen, routedModelLabel, isSidebarOpen, messageWindowSummary, visibleProviderTreeItems, canEditGlobalModels, canManageProjects, modelConfigReadOnly, selectedModelProviderSource, standaloneCapabilityNodes, defaultChatModelOptions, fetchedProviderModelIds, filteredFetchedProviderModels, selectedModelConnection, selectedModelCapabilityState, selectedModelAvailability, activeChatProviderKey, activeCapabilityGroup, activeCapabilityKind, activeCapabilityLabel, activeCapabilityDescription, selectedCapabilityModel, providerSupportsChat, capabilityProviderOptions, capabilityQuickItems, modelSetupHint, modelSaveFeedback, selectedProviderAuth, modelAuthProviderId, modelAuthEvents, extensionResources, branchRows, branchEmptyText, imageViewerStyle, imageViewerZoomLabel, imageViewerMeta, rightPanelToggleLabelKey, sendModel, selectedModelDraft, selectedModelInputCounting, selectedModelUsesOpenAICompat, selectedModelUsesOpenAICompletions, selectedModelThinkingSummary, selectedFetchedModelCount, editingModelTypes, selectedProviderDisplayName, sidebarToggleLabelKey, selectedSkill, thinkingLabel, contextPruningTooltip, topbarStats, tokenBreakdownRows, conversationMessageViews, visibleStreamingMessage, visibleMessages, visibleSessions, workspaceStyle, securityPendingCount, securityPlugins, hasExtensionDraftChanges, selectedExtension, visibleExtensionFields, hiddenExtensionFieldCount, selectedExtensionHasConfig, selectedSkillUninstallResource, streamElapsedSeconds, liveStreamStatusLabel, streamingTokenStats, activeBackgroundMediaTask, activeBackgroundMediaTaskLabel}),
{uninstallApp,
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
setPresentationMode,
closeSettingsPage,
closeStandalonePage,
settleSettingsLeave,
ownerPasswordMinLength,
get activeAppKey(){return appWorkspaceState.snapshot.activeAppKey;},
get settingsRequest(){return workspace.settingsRequest;},
get settingsDirty(){return settingsPageDirty.get();},
set activeAppKey(value: typeof appWorkspaceState.snapshot.activeAppKey) {previews.workspace="";appWorkspace.setActiveAppKey(value);},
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
markAppReady:appWorkspace.markAppReady,
replaceAppConnection:appWorkspace.replaceAppConnection,
openPlatformApp,
openPlatformAgent,
openPlatformActivity,
activity,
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
assistantSpeechText,
toggleMessageSpeech,
handleVoiceTranscript,
openVoiceModelSettings,
isActiveUserMessage,
isCollapsibleUserMessage,
isUserMessageExpanded,
showEarlierConversationMessages,
restoreHistoryAfterCommit,
handleFileWorkspaceChanged,
openImageViewer,
get showJumpToBottom(){return !scrollState.following;},
get capabilityCatalogReady(){return !!workspace.activeProjectId && modelSettings.capabilityCatalogProjectId===workspace.activeProjectId;},
observeCapabilityCatalog,
changeModelConfigScope,
providerCapabilityNodes,
matchesModelFilter,
selectProviderCapability,
openModelDefaults,
selectFilteredFetchedModels,
changeCatalogModelType, editModelType, saveTypedModels,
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
renameProject,
createProject,
applyRenameSession, renameSession,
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
refreshServiceModels,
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
selectInspectorTool,
toggleSidebar,
openStandaloneSidebar,
openStandaloneChat,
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
setAssistantProcessGroupExpanded,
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
import { createDocumentPreviews } from "./document-previews";
import { appPreviewsFile } from "../../shared/file-associations";
