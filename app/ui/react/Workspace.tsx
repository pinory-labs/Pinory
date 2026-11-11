import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {createPortal} from 'react-dom';
import {clsx as cx} from 'clsx';
import {workspaceRef} from './workspace-bindings';
import {ConnectedSecurityApprovalPanel,ConnectedUserInputDialog,ConnectedPlatformCenter,SecretApprovalDialog,WorkspaceSidebar,RightPanelTabs,ReviewPanel,StandaloneBottomBar,DialogFrame,AppDetailsDialog,AppShareSheet,ExtensionUninstallDialog,ComposerPopover} from './workspace-components';
import {WorkspaceChat} from './WorkspaceChat';
import {workspaceChatVisible} from '../app/workspace-view';
import {lazy,Suspense} from 'react';
const WorkspaceSettings=lazy(()=>import('./WorkspaceSettings').then(module=>({default:module.WorkspaceSettings})));
import {WorkspaceApps} from './WorkspaceApps';
import {projectLocationLabel} from '../app/project-location.ts';

export const Workspace=observer(function Workspace({v}:{v:WorkspaceView}) {
const {imageViewer}=v;
return <><div onPointerDownCapture={event => { v.handlePointerDown((event as unknown as PointerEvent)); }}
className={cx("app-shell",{ dark: v.isDarkMode, 'web-app-mode': v.isStandaloneNavigationVisible, 'mobile-app-immersive': !v.activeSettingsPage && v.isMobileAppImmersive, 'exclusive-app-mode': v.isExclusiveApp })}><ConnectedUserInputDialog projectId={v.activeProjectId}
enabled={!v.isAuthChecking && (!v.authRequired || v.authAuthenticated)}
blocked={Boolean(v.secretApprovalRequest)} />
{v.securityPendingCount > 0 && v.activeSettingsPage !== 'permissions' && !workspaceChatVisible(v) && (v.activeAppTab || v.activeSettingsPage) && !v.secretApprovalRequest &&
  <div className="workspace-approval-overlay"><ConnectedSecurityApprovalPanel pendingOnly activeSessionId={v.activeSessionId}
    sessions={v.securitySessions} plugins={v.securityPlugins} controller={v.securityQueue} /></div>}
{(!v.isAuthChecking && (!v.authRequired || v.authAuthenticated)) ? (<ConnectedPlatformCenter dark={v.isDarkMode} />) : (null)}
{(v.secretApprovalRequest && (!v.authRequired || v.authAuthenticated)) ? (<SecretApprovalDialog key={v.secretApprovalRequest.id}
request={v.secretApprovalRequest}
status={v.secretApprovalStatus}
pluginLabel={v.secretApprovalPluginLabel}
busy={v.secretApprovalBusy}
error={v.secretApprovalError}
dark={v.isDarkMode}
onApprove={v.approveSecret}
onDeny={() => { v.submitSecretApproval(false); }} />) : (null)}
{(v.isAuthChecking || !v.authStatus) ? (<section className={cx("auth-screen")}><div className={cx("auth-card")}><strong >{"Pinory｜元栖"}
</strong>
{(v.isAuthChecking) ? (<span >{"正在检查登录状态..."}
</span>) : (<><p className={cx("auth-error")}>{v.authError || '暂时无法连接服务器，请重试。'}
</p>
<button type="button"
onClick={() => { void v.initializeApp(); }}
className={cx("primary")}>{"重试连接"}
</button>
</>)}
</div>
</section>) : ((v.authRequired && !v.authAuthenticated) ? (<section className={cx("auth-screen")}><form onSubmit={event => { event.preventDefault();void v.submitLogin(); }}
className={cx("auth-card")}><div className={cx("auth-head")}><strong >{"Pinory｜元栖"}
</strong>
<span >{v.authModeLabel}
</span>
</div>
<><label >{" 账号 "}
<input autoComplete="username"
type="text"
value={typeof v.authUsername==='boolean'?String(v.authUsername):v.authUsername ?? ''}
onChange={event => {const currentValue=v.authUsername;v.authUsername=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<label >{" 密码 "}
<input autoComplete={v.authSetup ? 'new-password' : 'current-password'}
type="password"
required={true}
minLength={v.authSetup ? v.ownerPasswordMinLength : undefined}
value={typeof v.authPassword==='boolean'?String(v.authPassword):v.authPassword ?? ''}
onChange={event => {const currentValue=v.authPassword;v.authPassword=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
</>
{(v.authSetup && v.authStatus.setupCodeRequired) ? (<><label >{" 初始化码（在 Pinory 所在机器获取） "}
<input autoComplete="off"
type="password"
required={true}
value={typeof v.authSetupCode==='boolean'?String(v.authSetupCode):v.authSetupCode ?? ''}
onChange={event => {const currentValue=v.authSetupCode;v.authSetupCode=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
</>) : (null)}
{(v.authError) ? (<p className={cx("auth-error")}>{v.authError}
</p>) : (null)}
<button type="submit"
disabled={v.isLoggingIn}
className={cx("primary")}>{v.isLoggingIn ? '处理中' : v.authSetup ? '创建所有者' : '登录'}
</button>
</form>
</section>) : (<main className={cx("workspace",{ 'sidebar-hidden': !v.isSidebarOpen, 'right-panel-hidden': !v.isRightPanelVisible, 'app-open': v.hasWorkspacePage, 'app-drawer-mode': !v.activeSettingsPage && Boolean(v.activeAppTab) && v.isAppDrawerMode, 'chat-drawer-open': !v.activeSettingsPage && v.isChatDrawerOpen, 'mobile-app-immersive': !v.activeSettingsPage && v.isMobileAppImmersive })}
style={v.workspaceStyle}><WorkspaceSidebar open={v.isSidebarOpen}
backdropVisible={v.isSidebarBackdropVisible}
mobile={v.isMobileLayout}
refreshing={v.isRefreshingAll}
refreshDone={v.refreshAllDone}
securityPendingCount={v.securityPendingCount}
workSessionCount={v.collaborationRecords}
onOpenWorkSessions={anchor => { v.closeSidebarDrawer(); v.collaborationTrigger = anchor; v.collaborationView = 'tasks'; }}
project={{ agentWorkspace: v.agentWorkspace, activeProject: v.activeProject, activeProjectId: v.activeProjectId, activeExecutionMode: v.executionMode, projects: v.projects, canManageProjects: v.canManageProjects, isProjectMenuOpen: v.isProjectMenuOpen, isCustomProjectOpen: v.isCustomProjectOpen, editingProjectId: v.editingProjectId, deletingProjectId: v.deletingProjectId, projectNameDraft: v.projectNameDraft, newProjectName: v.newProjectName, customProjectPath: v.customProjectPath, customProjectMode: v.customProjectMode, customProjectError: v.customProjectError, isCreatingDefaultProject: v.isCreatingDefaultProject }}
sessions={{ sessions: v.visibleSessions, activeSessionId: v.activeSessionId, collapsedSessionIds: v.collapsedSessionIds, deletingSessionId: v.deletingSessionId, renamingSessionId: v.renamingSessionId, sessionNameDraft: v.sessionNameDraft, hasSessionChildren: v.hasSessionChildren }}
apps={{ apps: v.isAllAppsOpen ? v.availableApps : v.pinnedApps, pinnedKeys: v.pinnedAppKeys, activeKey: v.activeSettingsPage ? '' : v.activeAppKey, openingKey: v.openingAppKey, view: v.appListView, expanded: v.isAppsExpanded, all: v.isAllAppsOpen, error: v.appCatalogError || v.appPreferencesError || v.appError, catalogError: Boolean(v.appCatalogError), preferencesError: Boolean(v.appPreferencesError) }}
onBrandSettings={v.openSettings}
onCreateSession={v.createNewSession}
onRefresh={v.refreshAll}
onCloseSidebar={v.closeSidebarDrawer}
onOpenSettings={v.openSettings}
onOpenModelManager={() => { v.openDialog('modelManager'); }}
onOpenExtensionManager={() => { v.openDialog('skillManager'); }}
onSettingsNav={workspaceRef(v,"settingsNav")}
onProjectPicker={workspaceRef(v,"projectPicker")}
onCustomProjectInput={workspaceRef(v,"customProjectInput")}
onToggleProjectMenu={v.toggleProjectMenu}
onSelectProject={v.selectProject}
onStartRenameProject={v.startRenameProject}
onProjectNameDraftChange={event => { v.projectNameDraft = event; }}
onApplyRenameProject={() => { void v.applyRenameProject(); }}
onCancelRenameProject={v.cancelRenameProject}
onStartDeleteProject={v.startDeleteProject}
onConfirmDeleteProject={v.confirmDeleteProject}
onCancelDeleteProject={v.cancelDeleteProject}
onOpenDefaultProject={v.openDefaultProject}
onOpenCustomProject={v.openCustomProject}
onNewProjectNameChange={event => { v.newProjectName = event; }}
onCustomProjectPathChange={event => { v.customProjectPath = event; }}
onApplyCustomProject={() => { void v.applyCustomProject(); }}
onCancelCustomProject={v.cancelCustomProject}
onSelectSession={v.selectSession}
onToggleSessionCollapsed={v.toggleSessionCollapsed}
onStartRenameSession={v.startRenameSession}
onStartDeleteSession={v.startDeleteSession}
onConfirmDeleteSession={v.confirmDeleteSession}
onCancelDeleteSession={v.cancelDeleteSession}
onSessionNameDraftChange={event => { v.sessionNameDraft = event; }}
onApplyRenameSession={() => { void v.applyRenameSession(); }}
onCancelRenameSession={v.cancelRenameSession}
onOpenApp={event => { void v.openApp(event); }}
onTogglePinApp={v.togglePinnedApp}
onReorderApps={v.reorderApps}
onToggleAppsExpanded={() => { v.isAppsExpanded = !v.isAppsExpanded; }}
onExpandApps={() => { v.isAppsExpanded = true; }}
onToggleAppsView={v.toggleAppListView}
onToggleAllApps={() => { v.isAllAppsOpen = !v.isAllAppsOpen;
v.isAppsExpanded = true; }}
onAppErrorDetails={v.showAppErrorDetails} />
{(v.isSidebarVisible && !v.isMobileLayout) ? (<div role="separator"
aria-label="调整左侧栏宽度"
onPointerDown={event => { event.stopPropagation();v.startColumnResize('sidebar', (event as unknown as PointerEvent)); }}
className={cx("column-resizer sidebar-resizer")} />) : (null)}
<WorkspaceChat v={v}/>
{(v.activeSettingsPage) ? (<Suspense fallback={null}><WorkspaceSettings v={v}/></Suspense>) : (null)}
{(v.activeAppTab) ? (<WorkspaceApps v={v}/>) : (null)}
{(v.isExclusiveApp && !v.activeAppTab) ? (<section role="status"
className={cx("exclusive-app-start")}><p >{v.appLaunchError || (v.appLaunchLoading ? '正在打开应用…' : '应用暂时不可用')}
</p>
{(!v.appLaunchLoading) ? (<button type="button"
onClick={() => { void v.loadBootstrap(); }}>{"重新打开"}
</button>) : (null)}
</section>) : (null)}
{(!v.activeSettingsPage && !v.isMobileLayout && (v.activeAppTab ? !v.isAppDrawerMode && (v.isChatDrawerOpen || v.isRightPanelVisible) : v.isRightPanelVisible)) ? (<div role="separator"
aria-label="调整右侧栏宽度"
onPointerDown={event => { event.stopPropagation();v.startColumnResize('right', (event as unknown as PointerEvent)); }}
className={cx("column-resizer right-panel-resizer")} />) : (null)}
{(v.isRightPanelBackdropVisible) ? (<button type="button"
aria-label="隐藏右侧栏"
onClick={() => { v.closeRightPanel(); }}
className={cx("right-panel-backdrop")} />) : (null)}
{(!v.activeSettingsPage && v.activeAppTab && v.isAppDrawerMode && v.isChatDrawerOpen) ? (<button type="button"
aria-label="隐藏会话"
onClick={() => { v.closeChatDrawer(); }}
className={cx("chat-drawer-backdrop")} />) : (null)}
<aside aria-label="右侧面板"
className={cx("right-panel with-tabs",{ 'app-aux-drawer': v.activeAppTab && v.isAppDrawerMode })}
style={{ display: (!v.activeSettingsPage && v.isRightPanelVisible && (!v.activeAppTab || v.rightPanelTab !== 'chat')) ? undefined : 'none' }}><RightPanelTabs activeTab={v.rightPanelTab}
showChat={Boolean(v.activeAppTab)}
panels={v.rightExtensionPanels}
onSelect={v.selectRightPanelTab}
onClose={v.closeRightPanel} />
<div className={cx("right-panel-body",{ 'extension-active': v.activeRightExtensionPanel })}>{(v.isRightPanelVisible && v.rightPanelTab === 'review') ? (<ReviewPanel projectId={v.activeProjectId}
summary={v.gitReviewSummary}
loading={v.isGitReviewLoading}
error={v.gitReviewError}
onRefresh={() => { void v.refreshGitReview(); }}
onUpdated={v.updateGitReviewSummary} />) : ((v.isRightPanelVisible && v.activeRightExtensionPanel) ? (<div className={cx("extension-panel-host")}>{(v.extensionPanelSourceUrl) ? (<iframe key={v.extensionPanelSourceUrl}
src={v.extensionPanelSourceUrl}
title={v.activeRightExtensionPanel.label}
sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
referrerPolicy="no-referrer" />) : (<div className={cx("right-panel-empty")}><strong >{v.activeRightExtensionPanel.label}
</strong>
<span >{"当前没有可加载的持久会话。"}
</span>
</div>)}
</div>) : (<div className={cx("right-panel-empty")}><strong >{"选择右侧视图"}
</strong>
<span >{"查看文件改动或扩展面板。"}
</span>
</div>))}
</div>
</aside>
</main>))}
{(v.isStandaloneNavigationVisible) ? (<StandaloneBottomBar apps={v.pinnedApps}
activeApp={v.activeSettingsPage ? undefined : v.activeAppTab?.definition}
activeKey={v.activeSettingsPage ? '' : v.activeAppKey}
sidebarOpen={v.isSidebarOpen}
dark={v.isDarkMode}
showClose={v.hasWorkspacePage}
closeLabel={v.activeSettingsPage ? '关闭设置' : '关闭当前应用'}
showChat={!v.activeSettingsPage && Boolean(v.activeAppTab)}
chatOpen={v.isChatDrawerOpen}
onOpenSidebar={v.openStandaloneSidebar}
onOpenApp={event => { void v.openApp(event); }}
onCloseApp={v.closeStandalonePage}
onToggleTheme={v.toggleTheme}
onOpenChat={v.openStandaloneChat} />) : (null)}
{(v.closeConfirmAppKey) ? (<DialogFrame footer={<><button type="button"
onClick={() => { v.closeConfirmAppKey = ''; }}>{"返回应用"}
</button>
<button type="button"
disabled={v.appBusy}
onClick={() => { void v.confirmAppAction(); }}
className={cx("manager-danger")}>{"放弃并"}
{v.appConfirmAction === 'close' ? '关闭' : v.appConfirmAction === 'refresh' ? '刷新' : '重载'}
</button>
</>}
title="应用有未保存的修改"
onClose={() => { v.closeConfirmAppKey = ''; }}>{" 可以返回应用保存，或放弃修改并"}
{v.appConfirmAction === 'close' ? '关闭标签' : v.appConfirmAction === 'refresh' ? '刷新界面' : '重载应用'}
{"。 "}
</DialogFrame>) : (null)}
{(v.clearAppSessionConfirm) ? (<DialogFrame footer={<><button type="button"
onClick={() => { v.clearAppSessionConfirm = false; }}>{"取消"}
</button>
<button type="button"
disabled={v.clearingAppSession || v.isStreaming || v.isSubmittingPrompt}
onClick={() => { void v.clearAppSession(); }}
className={cx("manager-danger")}>{v.clearingAppSession ? '正在清空…' : '清空会话'}
</button>
</>}
title="清空当前会话？"
onClose={() => { v.clearAppSessionConfirm = false; }}>{" 将永久删除当前会话的全部消息和历史分支，继续使用这条空会话。应用数据不会删除。 "}
</DialogFrame>) : (null)}
{(v.appDetails) ? (<AppDetailsDialog details={v.appDetails}
onClose={() => { v.appDetails = null; }} />) : (null)}
{(v.activeAppSharePrompt) ? (<AppShareSheet prompt={v.activeAppSharePrompt}
onSelect={v.selectAppShareTarget}
onClose={v.closeAppShare} />) : (null)}
{(v.fileOpenError) ? (<DialogFrame footer={<>{(v.failedDocument) ? (<button type="button"
onClick={() => { void v.chooseDocumentApp(); }}>{"选择其他应用"}
</button>) : (null)}
<button type="button"
onClick={() => { v.fileOpenError = '';
v.failedDocument = undefined; }}>{"关闭"}
</button>
</>}
title="文件操作未完成"
onClose={() => { v.fileOpenError = '';
v.failedDocument = undefined; }}><p role="alert">{v.fileOpenError}
</p>
</DialogFrame>) : (null)}
{(v.activeDialog) ? (<DialogFrame footer={<><><button type="button"
onClick={() => { v.closeDialog(); }}>{"取消"}
</button>
{(v.activeDialog === 'newSession') ? (<button type="button"
onClick={() => { void v.createNewSession(); }}
className={cx("primary")}>{"新建"}
</button>) : ((v.activeDialog === 'compact') ? (<button type="button"
onClick={() => { void v.compactSession(); }}
className={cx("primary")}>{"总结"}
</button>) : ((v.activeDialog === 'fork') ? (<button type="button"
onClick={() => { void v.cloneSession(); }}
className={cx("primary")}>{"克隆当前"}
</button>) : (<button type="button"
onClick={() => { v.closeDialog(); }}
className={cx("primary")}>{"确认"}
</button>)))}
</>
</>}
key={v.activeDialog}
title={v.activeDialog === 'fork' ? '从当前消息分叉' : v.activeDialog === 'newSession' ? '新建空白会话' : '总结会话'}
onClose={v.closeDialog}>{(v.activeDialog === 'fork') ? (<>{(v.forkMessages.length > 0) ? (<div className={cx("fork-list")}>{(v.forkMessages).map((message) => (<button key={message.entryId}
type="button"
onClick={() => { void v.forkFromMessage(message.entryId); }}
className={cx("fork-list-item")}><strong >{"从这里分叉"}
</strong>
<span >{message.text}
</span>
</button>))}
</div>) : (<div className={cx("dialog-empty")}><strong >{"没有可分叉的用户消息"}
</strong>
<span >{"发送过至少一条用户消息后，PiAgent 才能从指定消息分叉。"}
</span>
</div>)}
</>) : ((v.activeDialog === 'compact') ? (<p >{"总结对应 compact，可以减少长会话上下文占用。"}
</p>) : (<p >{"新会话对应 new_session，会继承当前项目配置。"}
</p>))}
<><div className={cx("list-row")}><strong >{"项目"}
</strong>
<span >{v.activeProject.name}
</span>
</div>
<div className={cx("list-row")}><strong >{"路径"}
</strong>
<span >{projectLocationLabel(v.activeProject, v.executionMode)}
</span>
</div>
</>
</DialogFrame>) : (null)}
{(v.pendingSettingsLeave) ? (<DialogFrame footer={<><button type="button"
onClick={() => { v.settleSettingsLeave(false); }}>{"继续编辑"}
</button>
<button type="button"
onClick={() => { v.settleSettingsLeave(true); }}
className={cx("manager-danger")}>{"放弃并离开"}
</button>
</>}
title="有未保存的设置"
onClose={() => { v.settleSettingsLeave(false); }}><p >{"离开前请保存修改，或放弃尚未保存的修改。"}
</p>
</DialogFrame>) : (null)}
{(v.pendingModelNavigation) ? (<DialogFrame footer={<><button type="button"
disabled={v.isSavingModelProvider}
onClick={() => { v.cancelModelProviderNavigation(); }}>{"继续编辑"}
</button>
<button type="button"
disabled={v.isSavingModelProvider}
onClick={() => { void v.confirmModelProviderNavigation(false); }}>{"放弃修改并继续"}
</button>
<button type="button"
disabled={v.isSavingModelProvider}
onClick={() => { void v.confirmModelProviderNavigation(true); }}
className={cx("primary")}>{v.isSavingModelProvider ? '保存中' : '保存并继续'}
</button>
</>}
title="有未保存的模型修改"
panelClass="model-navigation-confirm-dialog"
onClose={v.cancelModelProviderNavigation}><p >{"当前供应商或聊天模型有修改。保存或放弃这些修改后，就可以继续切换或新增供应商。"}
</p>
{(v.modelSaveStatus.includes('保存失败')) ? (<p role="alert"
className={cx("dialog-status error")}>{v.modelSaveStatus}
</p>) : (null)}
</DialogFrame>) : (null)}
{(v.uninstallRequest) ? (<ExtensionUninstallDialog request={v.uninstallRequest}
onClose={() => { v.uninstallRequest = null; }}
onCompleted={v.handleUninstallCompleted} />) : (null)}
{(v.isComposerPopoverOpen) ? (<ComposerPopover anchor={v.composerPopoverAnchor}
mobile={v.isMobileLayout}
dark={v.isDarkMode}
label={v.isModelDropdownOpen ? '切换模型' : v.isThinkingDropdownOpen ? '思考等级' : v.isCapabilityQuickOpen ? '功能模型' : '选择 Skill 或能力'}
width={v.isCapabilityPickerOpen || v.isCapabilityQuickOpen ? 420 : 360}
mode={v.isModelDropdownOpen ? 'model' : v.isThinkingDropdownOpen ? 'thinking' : v.isCapabilityQuickOpen ? 'capability-quick' : 'capability-picker'}
models={v.models}
sendModelId={v.sendModelId}
thinkingOptions={v.availableSendThinkingLevels}
sendThinkingLevel={v.sendThinkingLevel}
capabilityQuickItems={v.capabilityQuickItems}
isSavingCapabilityModels={v.isSavingCapabilityModels}
capabilitySearch={v.capabilitySearch}
visibleCapabilities={v.visibleCapabilities}
selectedCapabilityIds={v.selectedCapabilityIds}
isCapabilitiesLoading={v.isCapabilitiesLoading}
onClose={v.closeComposerPopovers}
onSelectModel={v.selectModelFromComposerPopover}
onSelectThinking={v.applyThinkingInline}
onOpenCapabilitySettings={v.openCapabilityQuickSettings}
onSetToolEnabled={v.setCapabilityQuickToolEnabled}
onSetDefaultModel={v.setCapabilityQuickDefaultModel}
onManageCapability={v.openCapabilityQuickManager}
onSearchChange={event => { v.capabilitySearch = event; }}
onSelectCapability={v.selectCapability} />) : (null)}
{createPortal(<>{(imageViewer) ? (<div role="dialog"
aria-modal="true"
aria-label="图片查看器"
onClick={event => { if(event.target!==event.currentTarget)return;v.closeImageViewer(); }}
className={cx("image-viewer",{ dark: v.isDarkMode })}><header className={cx("image-viewer-toolbar")}><div className={cx("image-viewer-info")}><strong title={imageViewer.name}>{imageViewer.name}
</strong>
{(v.imageViewerMeta) ? (<span >{v.imageViewerMeta}
</span>) : (null)}
{(imageViewer.path) ? (<span title={imageViewer.path}
className={cx("image-viewer-path")}>{imageViewer.path}
</span>) : (null)}
</div>
<div className={cx("image-viewer-actions")}><button type="button"
title="缩小"
aria-label="缩小"
onClick={() => { v.zoomImageViewer(1 / 1.2); }}><svg viewBox="0 0 24 24"
aria-hidden="true"><circle cx="11"
cy="11"
r="7" />
<path d="m20 20-4-4M8 11h6" />
</svg>
</button>
<output className={cx("image-viewer-zoom")}>{v.imageViewerZoomLabel}
</output>
<button type="button"
title="放大"
aria-label="放大"
onClick={() => { v.zoomImageViewer(1.2); }}><svg viewBox="0 0 24 24"
aria-hidden="true"><circle cx="11"
cy="11"
r="7" />
<path d="m20 20-4-4M11 8v6M8 11h6" />
</svg>
</button>
<button type="button"
title="适应窗口"
aria-label="适应窗口"
onClick={() => { v.fitImageViewer(); }}><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5" />
</svg>
</button>
<button type="button"
title="原始大小"
aria-label="原始大小"
onClick={() => { v.showImageAtActualSize(); }}
className={cx("image-viewer-actual")}>{"1:1"}
</button>
<a href={imageViewer.downloadUrl}
download={imageViewer.name}
title="下载"
aria-label="下载"><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
</svg>
</a>
<button type="button"
title="关闭"
aria-label="关闭"
onClick={() => { v.closeImageViewer(); }}><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" />
</svg>
</button>
</div>
</header>
<div ref={workspaceRef(v,"imageViewerViewport")}
tabIndex={0}
onWheel={event => { event.preventDefault();v.handleImageViewerWheel((event as unknown as WheelEvent)); }}
onDoubleClick={() => { v.fitImageViewer(); }}
className={cx("image-viewer-viewport")}><div className={cx("image-viewer-canvas")}><img key={imageViewer.src}
ref={workspaceRef(v,"imageViewerImage")}
src={imageViewer.src}
alt={imageViewer.name}
draggable="false"
onLoad={event => { v.handleImageViewerLoad((event as unknown as Event)); }}
style={v.imageViewerStyle} />
</div>
</div>
</div>) : (null)}
</>, document.body)}
</div>
</>;
});
