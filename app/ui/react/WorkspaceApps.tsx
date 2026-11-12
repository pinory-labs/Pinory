import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {clsx as cx} from 'clsx';
import {WorkspaceIcon,AppActionsMenu,WorkspaceAppView} from './workspace-components';

export const WorkspaceApps=observer(function WorkspaceApps({v}:{v:WorkspaceView}) {

return (<section aria-label="应用工作区"
className={cx("app-workspace-panel")}
style={{ display: (!v.activeSettingsPage) ? undefined : 'none' }}>{(!v.isExclusiveApp) ? (<nav aria-label="打开的应用"
className={cx("app-workspace-tabs")}><button type="button"
aria-label={v.sidebarToggleTitle}
title={v.sidebarToggleTitle}
onClick={() => { v.toggleSidebar(); }}
className={cx("app-nav-action topbar-icon-button",{ active: !v.isSidebarOpen })}><WorkspaceIcon kind="left-panel" />
</button>
<div className={cx("app-tab-list")}>{(v.appTabs).map((tab) => (<div key={tab.id}
className={cx("app-tab",{ active: v.activeAppKey === tab.definition.key })}><button type="button"
onClick={() => { v.activeAppKey = tab.definition.key; }}><span >{tab.definition.label}
</span>
{(v.appDirty[tab.id]) ? (<span title="有未保存的修改">{"●"}
</span>) : (null)}
</button>
<button type="button"
aria-label={'关闭 ' + tab.definition.label}
title={'关闭 ' + tab.definition.label}
onClick={() => { void v.closeApp(tab.definition.key); }}
className={cx("app-tab-close")}><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" />
</svg>
</button>
</div>))}
</div>
<AppActionsMenu busy={v.appBusy}
dark={v.isDarkMode}
onAction={event => { void v.platformMenuAction(event); }} />
<button type="button"
aria-label={v.themeToggleTitle}
title={v.themeToggleTitle}
aria-pressed={v.isDarkMode}
onClick={() => { v.toggleTheme(); }}
className={cx("app-nav-action topbar-icon-button",{ active: v.isDarkMode })}><WorkspaceIcon kind="theme"
dark={v.isDarkMode} />
</button>
<button type="button"
aria-label={v.rightPanelToggleTitle}
title={v.rightPanelToggleTitle}
onClick={() => { v.toggleRightPanel(); }}
className={cx("app-nav-action topbar-icon-button right-panel-toggle",{ active: !v.isRightPanelVisible && !v.isChatDrawerOpen })}><WorkspaceIcon kind="right-panel" />
</button>
</nav>) : (null)}
{(v.appTabs).map((tab) => (<WorkspaceAppView key={tab.id}
tab={tab}
active={!v.activeSettingsPage && tab.definition.key === v.activeAppKey}
sessionId={v.activeSessionId}
agentId={v.agentWorkspace.activeId}
sessionPending={v.isBlankSession}
projectId={v.activeProjectId}
projectPath={v.activeProject.path}
refreshKey={v.fileTreeRefreshKey}
dark={v.isDarkMode}
themeRevision={v.uiThemeRevision}
dirty={Boolean(v.appDirty[tab.id])}
mobile={v.isMobilePlatform}
exclusive={v.isExclusiveApp}
agentPanel={!v.isExclusiveApp || v.exclusiveAgentPanel}
mobileImmersive={v.isExclusiveApp || tab.mobileDisplayMode === 'fullscreen'}
overlayOpen={v.isImmersiveAppOverlayOpen}
menuOpen={v.isImmersiveAppMenuOpen}
requestDisplayMode={(mode: 'inline' | 'fullscreen') => v.handleAppDisplayModeRequest(tab.definition.key, mode)}
openFileHandoff={v.openAppFileHandoff}
openDocument={v.openDocument}
openTarget={v.openPlatformApp}
openAgent={v.openPlatformAgent}
onClose={() => { void v.closeApp(tab.definition.key); }}
onReady={() => { tab.connection && v.markAppReady(tab.connection.token, tab.viewRevision ?? 0); }}
onStartupError={message => { tab.connection && v.markAppReady(tab.connection.token, tab.viewRevision ?? 0, message); }}
onDirty={event => { v.setAppDirty(tab.id, event); }}
onInvalidated={event => { tab.connection && v.handleAppInvalidated(tab.connection, event); }}
onConnectionRecovered={v.replaceAppConnection}
onDetails={event => { void v.showAppDetails(event, tab.definition.key); }}
onCompose={v.composeFromApp}
onAgentWork={event => { void v.handleAppAgentWork(event); }}
onShareFile={event => { v.enqueueAppShare(event); }}
onShareFileCancel={event => { v.cancelAppShareRequest(event); }}
onChat={v.openImmersiveAppChat}
onReload={() => { void v.changeAppView('reload'); }}
onRefresh={() => { void v.changeAppView('refresh'); }}
onClearSession={() => { v.clearAppSessionConfirm = true; }}
onMenuOpen={v.setImmersiveAppMenuOpen}
style={{ display: (tab.definition.key === v.activeAppKey) ? undefined : 'none' }} />))}
</section>);
});
