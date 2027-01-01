import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {workspaceChatVisible} from '../app/workspace-view';
import {clsx as cx} from 'clsx';
import {workspaceRef} from './workspace-bindings';
import {ConversationMessages,ComposerDraftInput,VoiceControls,ComposerToolStrip} from './workspace-components';
import {useLayoutEffect,useMemo,type ReactNode} from 'react';
import type {ConversationActions} from '../app/conversation-view';
import {CollaborationActivityProvider} from './CollaborationActivityProvider';
import {BrandMark,useBrandName} from './BrandMark';
import {WorkspaceTopBar,type WorkspaceTopBarProps} from './WorkspaceTopBar';
import {WorkspaceComposerLayout} from './WorkspaceComposerLayout';
import {ComposerQueueButtons} from './ComposerToolStrip';
import {useUiText} from '../app/interface-messages';
import type {ThemeProcesses} from './theme-processes';

export const WorkspaceChat=observer(function WorkspaceChat({v, covered = false, composed, processes, onOpenReview, companionTabs}:{
  v:WorkspaceView; covered?:boolean;
  composed?:{showDirectory:()=>void;showInspector:()=>void;directoryVisible:boolean;customTools:boolean;processManager:boolean};
  processes?:ThemeProcesses;
  onOpenReview:()=>void; companionTabs?:ReactNode;
}) {
const text=useUiText();
const {combined:brandName}=useBrandName();
useLayoutEffect(() => { v.restoreHistoryAfterCommit(); });
const messageActions = useMemo<ConversationActions>(() => ({
  onFile: v.openChatFile,
  onImage: block => v.openMessageImage(block, v.activeProjectId, v.activeProject.path),
  onReference: v.referenceMediaBlock,
  onCopyCode: v.copyCodeBlock,
  onCopy: v.copyMessage,
  onEdit: v.editFromMessage,
  onFork: v.forkFromMessage,
  onExpandUser: v.toggleUserMessageExpansion,
  onExpandProcess: v.toggleCompletedAssistantProcess,
  onExpandProcessGroup: v.setAssistantProcessGroupExpanded,
  onSpeech: v.toggleMessageSpeech,
  onToggleTool: v.toggleToolActivity
}), [v]);
const bar:WorkspaceTopBarProps={
  hasActiveApp:!!companionTabs || !composed && v.hasWorkspaceContent,
  isSidebarOpen:composed?.directoryVisible ?? v.isSidebarOpen,
  isDarkMode:v.isDarkMode, activeTopPanel:v.activeTopPanel, isRightPanelVisible:v.isRightPanelVisible,
  sidebarToggleTitle:text(composed?"projectAndConversations":v.sidebarToggleLabelKey),
  rightPanelToggleTitle:text(composed?"auxiliary":v.rightPanelToggleLabelKey),
  isBlankSession:v.isBlankSession, isMobileLayout:v.isMobileLayout, topbarStats:v.topbarStats, tokenBreakdownRows:v.tokenBreakdownRows,
  onToggleSidebar:composed?.showDirectory ?? v.toggleSidebar,
  onToggleTopPanel:v.toggleTopPanel, onToggleRightPanel:composed?.showInspector ?? v.toggleRightPanel,
  onExportSession:v.exportHtml,onImportSession:v.importSession,
  onTopPanelTriggerGroup:workspaceRef(v,"topPanelTriggerGroup"),onTokenDetails:workspaceRef(v,"tokenDetails"),
  processLauncher: !covered && !composed?.processManager && !v.isExclusiveApp && v.activeProjectId && processes
    ? { processes, projectId: v.activeProjectId } : undefined,
};
const details=<div className="chat-header-content">
{(v.activeTopPanel) ? (<div ref={workspaceRef(v,"topPanelPopover")}
className={cx("topbar-popover")}>{(v.activeTopPanel === 'branches') ? (<><label ><input type="checkbox"
disabled={v.navigatingBranch}
checked={Boolean(v.carryBranchSummary)}
onChange={event => {const currentValue=v.carryBranchSummary;v.carryBranchSummary=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.checked)) as typeof currentValue;}} />
{text("carrySummary")}
</label>
{(v.navigatingBranch) ? (<button type="button"
onClick={() => { v.abortBranchSummary(); }}>{text("cancelSwitch")}
</button>) : (null)}
{(v.branchRows.length > 0) ? (<div className={cx("branch-tree-list")}>{(v.branchRows).map((row) => (<button key={row.id}
disabled={v.navigatingBranch || v.isStreaming}
type="button"
onClick={() => { void v.selectBranchLeaf(row.id); }}
className={cx("branch-tree-row",{ active: row.isActive, path: row.isOnPath })}><span aria-hidden="true"
className={cx("branch-tree-lines")}>{(row.parentLines).map((line,index) => (<i key={index}
className={cx({ active: line })} />))}
<i className={cx("connector",{ last: row.isLast })} />
</span>
<span className={cx("branch-dot")} />
{(row.role) ? (<span className={cx("branch-role",{ user: row.role === 'user' })}>{row.role === 'user' ? 'U' : 'A'}
</span>) : (null)}
{(row.skipped > 0) ? (<span className={cx("branch-skipped")}>{"+"}
{row.skipped}
</span>) : (null)}
<strong >{row.label}
</strong>
</button>))}
</div>) : (<div className={cx("prompt-empty")}><span >{v.branchEmptyText}
</span>
</div>)}
</>) : (<>{(v.systemPrompt) ? (<div className={cx("system-prompt-panel")}><pre >{v.systemPrompt}
</pre>
</div>) : ((v.systemPrompt === '') ? (<div className={cx("prompt-empty")}><span >{text("promptEmpty")}
</span>
</div>) : (<div className={cx("prompt-empty")}><span >{text("promptAfterSend")}
</span>
</div>))}
</>)}
</div>) : (null)}
</div>;
const history=<div data-conversation-part="conversation-history" ref={workspaceRef(v,"messageList")}className={cx("message-list",{ 'reading-history': v.showJumpToBottom })}><div ref={workspaceRef(v,"messageContent")}
className={cx("message-list-content")}><ConversationMessages rows={v.conversationMessageViews}
hasEarlier={v.hasEarlierConversationMessages}
loadingEarlier={v.isLoadingEarlierMessages}
summary={v.messageWindowSummary}
empty={v.visibleMessages.length === 0}
loading={v.isLoadingMessages}
blankSession={v.isBlankSessionStart}
onEarlier={v.showEarlierConversationMessages}
actions={messageActions} />
</div>
</div>;
const input=<div className={cx("composer-body")}><ComposerDraftInput attachments={v.attachments.map(attachment => ({...attachment, imageUrl:v.attachmentImageSrc(attachment)}))}
selectedCapabilities={v.selectedCapabilities}
isUploadingAttachments={v.isUploadingAttachments}
pendingAttachmentUploadCount={v.pendingAttachmentUploadCount}
value={v.draft}
onInput={v.handleDraftInput}
onCompositionStart={v.handleDraftCompositionStart}
onCompositionEnd={v.handleDraftCompositionEnd}
onKeyDown={v.handleDraftKeydown}
onPaste={v.handleAttachmentPaste}
onRemoveCapability={v.removeSelectedCapability}
onRemoveAttachment={v.removeAttachment}
onTextarea={workspaceRef(v,"draftInput")}
onValueChange={v.setComposerInput} />
</div>;
const submit=<div className={cx("composer-submit-column")}>{!covered && <VoiceControls ref={workspaceRef(v,"voiceController")}
projectId={v.activeProjectId}
sessionId={v.activeSessionId}
speechInputAvailable={v.speechInputAvailable}
speechOutputAvailable={v.speechOutputAvailable}
canAutoSend={v.canAutoVoiceSend}
isStreaming={v.isStreaming}
latestReplyId={v.latestAssistantSpeech.id}
latestReplyText={v.latestAssistantSpeech.text}
onTranscript={v.handleVoiceTranscript}
onConfigure={v.openVoiceModelSettings} />}
{(v.isStreaming) ? (<button type="button"
title={text("stopGeneration")}
disabled={v.isStoppingGeneration}
onClick={() => { v.stopGeneration(); }}
className={cx("stop-inline-button")}><svg viewBox="0 0 10 10"
aria-hidden="true"><rect x="1.5"
y="1.5"
width="7"
height="7"
rx="1.5" />
</svg>
<span >{text(v.isStoppingGeneration ? "stopping" : "stop")}
</span>
</button>) : (<button type="submit"
disabled={v.isSubmittingPrompt || v.isUploadingAttachments || v.modelLoadState === "loading"}
className={cx("send-button")}>{text(v.isSubmittingPrompt ? "preparing" : "send")}
</button>)}
</div>;
const tools=composed?.customTools ? v.isStreaming && <div className="composer-footer">
  <ComposerQueueButtons isUploadingAttachments={v.isUploadingAttachments} onSteer={v.sendSteer} onFollowUp={v.sendFollowUp}/>
</div> : <div className={cx("composer-footer")}><ComposerToolStrip isStreaming={v.isStreaming}
isUploadingAttachments={v.isUploadingAttachments}
isCompacting={v.isCompacting}
compressOldToolResults={v.compressOldToolResults}
contextPruningTooltip={v.contextPruningTooltip}
gitReviewChangeCount={v.gitReviewChangeCount}
gitReviewAdditions={v.gitReviewAdditions}
gitReviewDeletions={v.gitReviewDeletions}
modelLabel={`${v.sendModel.label || text("noModelConfigured")}${v.routedModelLabel ? ` · ${text("routedModel", {name:v.routedModelLabel})}` : ''}`}
thinkingLabel={v.thinkingLabel}
capabilityLabel={v.selectedCapabilityButtonLabel}
onSteer={v.sendSteer}
onFollowUp={v.sendFollowUp}
onOpenImage={() => { v.openFilePicker('image/*'); }}
onOpenFile={() => { v.openFilePicker(); }}
onSelectCapability={v.toggleCapabilityPickerAt}
onToggleModel={v.toggleModelDropdownAt}
onToggleThinking={v.toggleThinkingDropdownAt}
onToggleCapabilityQuick={v.toggleCapabilityQuickPanelAt}
onToggleContextPruning={v.toggleSessionContextPruning}
onOpenReview={onOpenReview}
onCompact={v.compactSession} />
</div>;
const composer=<div className={cx("composer-shell")} data-conversation-part="conversation-composer">{(v.showJumpToBottom) ? (<button type="button"
title={text("jumpToLatest")}
aria-label={text("jumpToLatest")}
onClick={() => { v.scrollMessagesToBottom('smooth'); }}
className={cx("conversation-jump-button")}><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="M12 5v14" />
<path d="m6 13 6 6 6-6" />
</svg>
{(v.isStreaming) ? (<span aria-hidden="true" />) : (null)}
</button>) : (null)}
{(v.isBlankSessionStart) ? (<div aria-label={text("newConversation")}
className={cx("blank-session-brand")}><div ><BrandMark className="blank-session-mark" size={36} />
<strong >{brandName}
</strong>
<em >{text("newConversation")}
</em>
</div>
</div>) : (null)}
{(v.secretApprovalNotice || v.turnPlan || v.isSubmittingPrompt || v.isStreaming || v.activeBackgroundMediaTask) ? (<div ref={workspaceRef(v,"composerStatusStack")}
aria-live="polite"
className={cx("composer-status-stack",{ muted: v.showJumpToBottom && !v.secretApprovalNotice })}>
{(v.secretApprovalNotice) ? (<section role="status"
className={cx("composer-approval-expired")}><span >{v.secretApprovalNotice}
</span>
<button type="button"
aria-label={text("dismissApprovalNotice")}
onClick={() => { v.dismissSecretApprovalNotice(); }}
className={cx("security-text-button")}>{text("stopApprovalNotice")}
</button>
</section>) : (null)}
{(v.turnPlan) ? (<section className={cx("composer-turn-plan",{ expanded: v.isTurnPlanExpanded, finished: v.turnPlan.finished })}><button type="button"
aria-expanded={v.isTurnPlanExpanded}
title={text("toggleTurnPlan")}
onClick={() => { v.toggleTurnPlanExpanded(); }}
className={cx("composer-turn-plan-summary")}><svg viewBox="0 0 24 24"
aria-hidden="true"
className={cx("composer-turn-plan-icon")}><path d="M9 6h11" />
<path d="M9 12h11" />
<path d="M9 18h11" />
<path d="M4 6h.01" />
<path d="M4 12h.01" />
<path d="M4 18h.01" />
</svg>
<strong >{text("turnPlanProgress", {progress:v.turnPlanProgressLabel})}
</strong>
<span >{v.turnPlan.finished ? text(v.turnPlan.items.every(item => item.status === "completed") ? "activityCompleted" : "turnPlanEnded")
  : v.turnPlanCurrentLabel || text("turnPlanFinishing")}
</span>
<svg viewBox="0 0 10 10"
aria-hidden="true"
className={cx("composer-turn-plan-chevron")}><path d="M2 3.5 5 6.5 8 3.5" />
</svg>
</button>
{(v.isTurnPlanExpanded) ? (<ol className={cx("composer-turn-plan-items")}>{(v.turnPlan.items).map((item) => (<li key={item.id}
className={cx(`status-${item.status}`)}><span aria-hidden="true"
className={cx("composer-turn-plan-state")} />
<span >{item.title}
</span>
<em >{text(v.turnPlanItemStateLabel(item.status))}
</em>
</li>))}
</ol>) : (null)}
</section>) : (null)}
{(v.activeBackgroundMediaTask) ? (<div className={cx("composer-live-status composer-media-status")}><span aria-hidden="true"
className={cx("composer-live-spinner")} />
<strong >{text(v.activeBackgroundMediaTaskLabel)}
</strong>
<span >{text("continueOnCompletion")}
</span>
</div>) : (null)}
{(v.isSubmittingPrompt) ? (<div role="status"
className={cx("composer-live-status composer-submit-status")}><span aria-hidden="true"
className={cx("composer-live-spinner")} />
<strong >{text("preparingSend")}
</strong>
<span >{text("preparingConversation")}
</span>
</div>) : (null)}
{(v.isStreaming) ? (<div className={cx("composer-live-status")}><span aria-hidden="true"
className={cx("composer-live-spinner")} />
<strong >{text(v.liveStreamStatusLabel.key, v.liveStreamStatusLabel.args)}
</strong>
<span className={cx("composer-live-elapsed")}>{v.streamElapsedSeconds}
{"s"}
</span>
{(v.streamingTokenStats.tokensPerSecond !== null) ? (<span className={cx("composer-live-speed")}>{v.formatStreamingSpeed(v.streamingTokenStats.tokensPerSecond)}
</span>) : (null)}
{(v.streamingTokenStats.estimatedTokens > 0) ? (<span className={cx("composer-live-tokens")}>{text("approximateTokens", {count:v.streamingTokenStats.estimatedTokens})}
</span>) : (null)}
</div>) : (null)}
</div>) : (null)}
<form ref={workspaceRef(v,"composerForm")}
onDragEnter={event => { event.preventDefault();v.handleAttachmentDragEnter((event as unknown as DragEvent)); }}
onDragOver={event => { event.preventDefault();v.handleAttachmentDragOver((event as unknown as DragEvent)); }}
onDragLeave={event => { v.handleAttachmentDragLeave((event as unknown as DragEvent)); }}
onDrop={event => { event.preventDefault();void v.handleAttachmentDrop((event as unknown as DragEvent)); }}
onSubmit={event => { event.preventDefault();void v.submitPrompt(event.nativeEvent.isTrusted); }}
className={cx("composer",{ expanded: v.isComposerExpanded, 'drag-active': v.isAttachmentDragActive })}>{(v.compactError || v.compactStatus && !(v.isStreaming && v.compactStatusKind === "working")) ? (<div role="status"
className={cx("composer-compact-feedback",`compact-status-${v.compactError ? 'error' : v.compactStatusKind}`)}>{v.compactError || (v.compactStatus && text(v.compactStatus.key, v.compactStatus.args))}
</div>) : (null)}
<input ref={workspaceRef(v,"fileInput")}
type="file"
multiple={true}
onChange={event => { void v.handleAttachmentChange((event as unknown as Event)); }}
className={cx("composer-file-input")} />
{(v.isAttachmentDragActive) ? (<div aria-hidden="true"
className={cx("composer-drop-target")}><strong >{text("dropAttachment")}
</strong>
<span >{text("attachmentDropHint")}
</span>
</div>) : (null)}
<WorkspaceComposerLayout input={input} submit={submit} tools={tools}/>
</form>
</div>;
return (<CollaborationActivityProvider agentId={v.agentWorkspace.activeId} agents={v.agentWorkspace.agents} projectId={v.activeProjectId}
sessionId={v.activeSessionId}
agentRunning={v.isStreaming || v.isSubmittingPrompt}
hasActivities={v.conversationMessageViews.some(row => row.items.some(item => item.kind === 'toolGroup' ? item.items.some(tool => tool.collaboration) : item.kind === 'processGroup' && item.entries.some(entry => entry.kind === 'toolGroup' && entry.items.some(tool => tool.collaboration))))}>
<section data-chat-hidden={covered || undefined} className={cx("chat-panel",{ 'with-companion':!!companionTabs, 'blank-session-start': v.isBlankSessionStart, 'app-chat-drawer': !composed && v.hasWorkspaceContent && v.isAppDrawerMode })}
style={{...({ display: !covered && (composed || workspaceChatVisible(v)) ? undefined : 'none' }),...({ '--composer-status-clearance': v.composerStatusClearance })}}>
<div data-conversation-part="conversation-tools">{(v.activeAppTab && (v.isExclusiveApp || composed && v.isMobileAppImmersive)) ? (<div className={cx("exclusive-agent-header")}><strong >{text("agentConversation")}
</strong>
<button type="button"
aria-label={text("closeConversation")}
onClick={() => { v.closeRightPanel(); }}
className={cx("topbar-icon-button")}>{"×"}
</button>
</div>) : companionTabs}
{!(composed && v.isMobileAppImmersive) && <WorkspaceTopBar {...bar}/>}{details}</div>{history}{composer}
</section></CollaborationActivityProvider>);
});
