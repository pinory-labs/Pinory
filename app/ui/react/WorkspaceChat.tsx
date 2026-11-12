import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {workspaceChatVisible} from '../app/workspace-view';
import {clsx as cx} from 'clsx';
import {workspaceRef} from './workspace-bindings';
import {RightPanelTabs,WorkspaceTopBar,ConversationMessages,ConnectedSecurityApprovalPanel,ComposerDraftInput,VoiceControls,ComposerToolStrip} from './workspace-components';
import {CollaborationActivityProvider} from './CollaborationActivityProvider';

export const WorkspaceChat=observer(function WorkspaceChat({v}:{v:WorkspaceView}) {

return (<CollaborationActivityProvider agentId={v.agentWorkspace.activeId} agents={v.agentWorkspace.agents} projectId={v.activeProjectId}
sessionId={v.activeSessionId}
agentRunning={v.isStreaming || v.isSubmittingPrompt}
hasActivities={v.conversationMessageViews.some(row => row.items.some(item => item.kind === 'toolGroup' ? item.items.some(tool => tool.collaboration) : item.kind === 'processGroup' && item.entries.some(entry => entry.kind === 'toolGroup' && entry.items.some(tool => tool.collaboration))))}>
<section className={cx("chat-panel",{ 'blank-session-start': v.isBlankSessionStart, 'app-chat-drawer': v.activeAppTab && v.isAppDrawerMode })}
style={{...({ display: workspaceChatVisible(v) ? undefined : 'none' }),...({ '--composer-status-clearance': v.composerStatusClearance })}}>{(v.activeAppTab && v.isExclusiveApp) ? (<div className={cx("exclusive-agent-header")}><strong >{"Agent 会话"}
</strong>
<button type="button"
aria-label="关闭会话"
onClick={() => { v.closeRightPanel(); }}
className={cx("topbar-icon-button")}>{"×"}
</button>
</div>) : ((v.activeAppTab) ? (<RightPanelTabs activeTab={v.rightPanelTab}
showChat={true}
panels={v.rightExtensionPanels}
onSelect={v.selectRightPanelTab}
onClose={v.closeRightPanel} />) : (null))}
<WorkspaceTopBar hasActiveApp={Boolean(v.activeAppTab)}
isSidebarOpen={v.isSidebarOpen}
isDarkMode={v.isDarkMode}
activeTopPanel={v.activeTopPanel}
isRightPanelVisible={v.isRightPanelVisible}
sidebarToggleTitle={v.sidebarToggleTitle}
themeToggleTitle={v.themeToggleTitle}
rightPanelToggleTitle={v.rightPanelToggleTitle}
isBlankSession={v.isBlankSession}
isMobileLayout={v.isMobileLayout}
topbarStats={v.topbarStats}
tokenBreakdownRows={v.tokenBreakdownRows}
onToggleSidebar={v.toggleSidebar}
onToggleTheme={v.toggleTheme}
onToggleTopPanel={v.toggleTopPanel}
onToggleRightPanel={v.toggleRightPanel}
onExportSession={v.exportHtml}
onImportSession={v.importSession}
onTopPanelTriggerGroup={workspaceRef(v,"topPanelTriggerGroup")}
onTokenDetails={workspaceRef(v,"tokenDetails")} />
<div className="chat-header-content">
{(v.activeTopPanel) ? (<div ref={workspaceRef(v,"topPanelPopover")}
className={cx("topbar-popover")}>{(v.activeTopPanel === 'branches') ? (<><label ><input type="checkbox"
disabled={v.navigatingBranch}
checked={Boolean(v.carryBranchSummary)}
onChange={event => {const currentValue=v.carryBranchSummary;v.carryBranchSummary=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.checked)) as typeof currentValue;}} />
{"携带离开分支的结论（会调用一次模型总结）"}
</label>
{(v.navigatingBranch) ? (<button type="button"
onClick={() => { v.abortBranchSummary(); }}>{"取消切换"}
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
</div>) : ((v.systemPrompt === '') ? (<div className={cx("prompt-empty")}><span >{"提示词为空。"}
</span>
</div>) : (<div className={cx("prompt-empty")}><span >{"发送消息后加载提示词。"}
</span>
</div>))}
</>)}
</div>) : (null)}
</div>

<div ref={workspaceRef(v,"messageList")}
className={cx("message-list",{ 'reading-history': v.showJumpToBottom })}><div ref={workspaceRef(v,"messageContent")}
className={cx("message-list-content")}><ConversationMessages rows={v.conversationMessageViews}
hasEarlier={v.hasEarlierConversationMessages}
loadingEarlier={v.isLoadingEarlierMessages}
summary={v.messageWindowSummary}
empty={v.visibleMessages.length === 0}
loading={v.isLoadingMessages}
blankSession={v.isBlankSessionStart}
onEarlier={v.showEarlierConversationMessages}
onFile={v.openChatFile}
onImage={event => { v.openMessageImage(event, v.activeProjectId, v.activeProject.path); }}
onReference={v.referenceMediaBlock}
onCopyCode={v.copyCodeBlock}
onCopy={v.copyMessage}
onEdit={v.editFromMessage}
onFork={v.forkFromMessage}
onExpandUser={v.toggleUserMessageExpansion}
onExpandProcess={v.toggleCompletedAssistantProcess}
onExpandProcessGroup={v.setAssistantProcessGroupExpanded}
onSpeech={v.toggleMessageSpeech}
onToggleTool={v.toggleToolActivity} />
</div>
</div>
<div className={cx("composer-shell")}>{(v.showJumpToBottom) ? (<button type="button"
title="回到底部"
aria-label="回到底部"
onClick={() => { v.scrollMessagesToBottom('smooth'); }}
className={cx("conversation-jump-button")}><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="M12 5v14" />
<path d="m6 13 6 6 6-6" />
</svg>
{(v.isStreaming) ? (<span aria-hidden="true" />) : (null)}
</button>) : (null)}
{(v.isBlankSessionStart) ? (<div aria-label="新会话"
className={cx("blank-session-brand")}><div ><span className={cx("blank-session-mark")}>{"π"}
</span>
<strong >{"Pinory｜元栖"}
</strong>
<em >{"新会话"}
</em>
</div>
</div>) : (null)}
{(v.securityPendingCount || v.securityApprovalNotice || v.secretApprovalNotice || v.turnPlan || v.isSubmittingPrompt || v.isStreaming || v.activeBackgroundMediaTask) ? (<div ref={workspaceRef(v,"composerStatusStack")}
aria-live="polite"
className={cx("composer-status-stack",{ muted: v.showJumpToBottom && !v.securityPendingCount && !v.secretApprovalNotice, 'with-approvals': v.securityPendingCount > 0 })}><ConnectedSecurityApprovalPanel pendingOnly={true}
activeSessionId={v.activeSessionId}
sessions={v.securitySessions}
plugins={v.securityPlugins}
controller={v.securityQueue} />
{(v.secretApprovalNotice) ? (<section role="status"
className={cx("composer-approval-expired")}><span >{v.secretApprovalNotice}
</span>
<button type="button"
aria-label="关闭审批提示"
onClick={() => { v.dismissSecretApprovalNotice(); }}
className={cx("security-text-button")}>{"关闭"}
</button>
</section>) : (null)}
{(v.turnPlan) ? (<section className={cx("composer-turn-plan",{ expanded: v.isTurnPlanExpanded, finished: v.turnPlan.finished })}><button type="button"
aria-expanded={v.isTurnPlanExpanded}
title="展开或收起本轮计划"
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
<strong >{"本轮计划 "}
{v.turnPlanProgressLabel}
</strong>
<span >{v.turnPlanCurrentLabel}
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
<em >{v.turnPlanItemStateLabel(item.status)}
</em>
</li>))}
</ol>) : (null)}
</section>) : (null)}
{(v.activeBackgroundMediaTask) ? (<div className={cx("composer-live-status composer-media-status")}><span aria-hidden="true"
className={cx("composer-live-spinner")} />
<strong >{v.activeBackgroundMediaTaskLabel}
</strong>
<span >{"完成后自动继续"}
</span>
</div>) : (null)}
{(v.isSubmittingPrompt) ? (<div role="status"
className={cx("composer-live-status composer-submit-status")}><span aria-hidden="true"
className={cx("composer-live-spinner")} />
<strong >{"正在准备发送"}
</strong>
<span >{"正在整理消息和会话上下文"}
</span>
</div>) : (null)}
{(v.isStreaming) ? (<div className={cx("composer-live-status")}><span aria-hidden="true"
className={cx("composer-live-spinner")} />
<strong >{v.liveStreamStatusLabel}
</strong>
<span className={cx("composer-live-elapsed")}>{v.streamElapsedSeconds}
{"s"}
</span>
{(v.streamingTokenStats.tokensPerSecond !== null) ? (<span className={cx("composer-live-speed")}>{v.formatStreamingSpeed(v.streamingTokenStats.tokensPerSecond)}
</span>) : (null)}
{(v.streamingTokenStats.estimatedTokens > 0) ? (<span className={cx("composer-live-tokens")}>{" 约 "}
{v.streamingTokenStats.estimatedTokens}
{" tokens "}
</span>) : (null)}
</div>) : (null)}
</div>) : (null)}
<form ref={workspaceRef(v,"composerForm")}
onDragEnter={event => { event.preventDefault();v.handleAttachmentDragEnter((event as unknown as DragEvent)); }}
onDragOver={event => { event.preventDefault();v.handleAttachmentDragOver((event as unknown as DragEvent)); }}
onDragLeave={event => { v.handleAttachmentDragLeave((event as unknown as DragEvent)); }}
onDrop={event => { event.preventDefault();void v.handleAttachmentDrop((event as unknown as DragEvent)); }}
onSubmit={event => { event.preventDefault();v.submitPrompt(); }}
className={cx("composer",{ expanded: v.isComposerExpanded, 'drag-active': v.isAttachmentDragActive })}>{(v.compactError || v.compactStatus) ? (<div role="status"
className={cx("composer-compact-feedback",`compact-status-${v.compactError ? 'error' : v.compactStatusKind}`)}>{v.compactError || v.compactStatus}
</div>) : (null)}
<input ref={workspaceRef(v,"fileInput")}
type="file"
multiple={true}
onChange={event => { void v.handleAttachmentChange((event as unknown as Event)); }}
className={cx("composer-file-input")} />
{(v.isAttachmentDragActive) ? (<div aria-hidden="true"
className={cx("composer-drop-target")}><strong >{"松开添加附件"}
</strong>
<span >{"文件将上传到当前项目"}
</span>
</div>) : (null)}
<div className={cx("composer-input-row")}><div className={cx("composer-body")}><ComposerDraftInput attachments={v.attachments.map(attachment => ({...attachment, imageUrl:v.attachmentImageSrc(attachment)}))}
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
onValueChange={value => { v.draft=value; }} />
</div>
<div className={cx("composer-submit-column")}><VoiceControls ref={workspaceRef(v,"voiceController")}
projectId={v.activeProjectId}
sessionId={v.activeSessionId}
speechInputAvailable={v.speechInputAvailable}
speechOutputAvailable={v.speechOutputAvailable}
canAutoSend={v.canAutoVoiceSend}
isStreaming={v.isStreaming}
latestReplyId={v.latestAssistantSpeech.id}
latestReplyText={v.latestAssistantSpeech.text}
onTranscript={v.handleVoiceTranscript}
onConfigure={v.openVoiceModelSettings} />
{(v.isStreaming) ? (<button type="button"
title="停止生成"
disabled={v.isStoppingGeneration}
onClick={() => { v.stopGeneration(); }}
className={cx("stop-inline-button")}><svg viewBox="0 0 10 10"
aria-hidden="true"><rect x="1.5"
y="1.5"
width="7"
height="7"
rx="1.5" />
</svg>
<span >{v.isStoppingGeneration ? '停止中' : '停止'}
</span>
</button>) : (<button type="submit"
disabled={v.isSubmittingPrompt}
className={cx("send-button")}>{v.isSubmittingPrompt ? '准备中' : '发送'}
</button>)}
</div>
</div>
<div className={cx("composer-footer")}><ComposerToolStrip isStreaming={v.isStreaming}
isCompacting={v.isCompacting}
compressOldToolResults={v.compressOldToolResults}
contextPruningTooltip={v.contextPruningTooltip}
gitReviewChangeCount={v.gitReviewChangeCount}
gitReviewAdditions={v.gitReviewAdditions}
gitReviewDeletions={v.gitReviewDeletions}
modelLabel={`${v.sendModel.label || '未配置模型'}${v.routedModelLabel ? ` · 实际 ${v.routedModelLabel}` : ''}`}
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
onOpenReview={() => { v.selectRightPanelTab('review'); }}
onCompact={v.compactSession} />
</div>
</form>
</div>
</section></CollaborationActivityProvider>);
});
