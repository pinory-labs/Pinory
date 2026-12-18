import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {clsx as cx} from 'clsx';
import {WorkspaceIcon,AppActionsMenu,WorkspaceAppView} from './workspace-components';
import {useEffect,useEffectEvent,type RefObject} from 'react';
import {WorkspaceDesktopWindow} from './WorkspaceDesktopWindow';
import type {WorkspaceDesktopWindows} from './useWorkspaceDesktopWindows';
import {appWindowId} from './useWorkspaceSurfaces';
import type {WorkspaceViews} from '../../../resources/extension-runtime/workspace-theme-views';
import {WorkspaceThemeView,type ThemeViewRecord} from './WorkspaceThemeView';
import {useUiText} from '../app/interface-messages';
import {PreviewSlot} from './DocumentPreview';
import {AppIconGlyph} from './WorkspaceIcon';
export const WorkspaceApps=observer(function WorkspaceApps({v,onCompose,desktop,views,composedVisible,onShowChat,onShowDirectory,onShowInspector}:{
v:WorkspaceView;onCompose:(text:string)=>void;views?:WorkspaceViews;
desktop?:{stage:RefObject<HTMLDivElement|null>;windows:WorkspaceDesktopWindows;showChat:()=>void;views?:WorkspaceViews};
composedVisible?:boolean;onShowChat?:()=>void;onShowDirectory?:()=>void;onShowInspector?:()=>void;
}) {
const text=useUiText();
const focusTab=useEffectEvent((key:string)=>{
  const tab=v.appTabs.find(item=>item.definition.key===key);
  if(!desktop||!tab)return;
  desktop.windows.raise(appWindowId(tab));
  if(v.activeAppKey!==key)v.activeAppKey=key;
});
const floating=Boolean(desktop);
const covered=composedVisible!==undefined?!composedVisible:!floating&&Boolean(v.activeSettingsPage);
useEffect(()=>{
  if(!floating)return;
  const enterApp=()=>{
    // A sandboxed App's pointer events do not bubble into the host.
    const active=document.activeElement;
    if(active instanceof HTMLIFrameElement && active.dataset.previewId && !active.hidden){v.previews.focus(active.dataset.previewId);return;}
    const key=active instanceof HTMLIFrameElement?active.closest<HTMLElement>('[data-window-app]:not([hidden])')?.dataset.windowApp:undefined;
    if(key)focusTab(key);
  };
  let timer:number|undefined;
  const blur=()=>{window.clearTimeout(timer);timer=window.setTimeout(enterApp,0);};
  window.addEventListener('blur',blur);
  return ()=>{window.removeEventListener('blur',blur);window.clearTimeout(timer);};
},[floating]);

const panel=views?.panels['app-navigation'];
const previews=v.previews.tabs.filter(t=>t.placement==="workspace");
const previewActive=Boolean(v.previews.workspace)&&!desktop;
const previewNav:ThemeViewRecord[]=previews.map(t=>({key:t.id,fields:{type:"preview",name:t.file.name,label:t.file.name,icon:t.icon,active:v.previews.workspace===t.id},
  invoke:()=>v.previews.focus(t.id),actions:{close:()=>v.previews.close(t.id)},actionLabels:{close:text("closeNamedWindow",{v1:t.file.name})}}));
const showDirectory=onShowDirectory ?? v.toggleSidebar;
const showInspector=onShowInspector ?? v.toggleRightPanel;
const appMenu=previewActive?null:<AppActionsMenu busy={v.appBusy} dark={v.isDarkMode} onAction={event => { void v.platformMenuAction(event); }} />;
const commands:ThemeViewRecord[]=panel ? [
  {key:"directory",fields:{type:"directory",icon:"directory",name:text("projectAndConversations"),label:text(v.sidebarToggleLabelKey),expanded:v.isSidebarOpen},invoke:showDirectory},
  {key:"inspector",fields:{type:"inspector",icon:"auxiliary",name:text("auxiliary"),label:text(v.rightPanelToggleLabelKey),expanded:v.isRightPanelVisible},invoke:showInspector},
]:[];
return (<section aria-label={text("appArea")}
className={cx("app-workspace-panel")}
style={{ display: covered ? 'none' : undefined }}>{(!v.isExclusiveApp && !desktop) ? (<nav aria-label={text("openApps")}
className={cx("app-workspace-tabs")} data-themed-app-navigation={Boolean(panel)||undefined}>
{views && panel ? <WorkspaceThemeView views={views} panel={panel} area="app-navigation" model={{ slots:{"app-menu": appMenu}, sources:{
  commands, windows:[...v.appTabs.map(tab=>({
    key:tab.id, appKey:tab.definition.key, fields:{type:"app", name:tab.definition.label,label:text("openAppName",{name:tab.definition.label}),icon:"app",
      active:!previewActive&&v.activeAppKey===tab.definition.key,dirty:Boolean(v.appDirty[tab.id])},
    invoke:()=>{v.activeAppKey=tab.definition.key;},
    actions:{close:()=>{void v.closeApp(tab.definition.key);}},
    actionLabels:{close:text("closeAppName",{name:tab.definition.label})},
  })),...previewNav],
} }} /> : <><button type="button"
aria-label={text(v.sidebarToggleLabelKey)}
title={text(v.sidebarToggleLabelKey)}
onClick={showDirectory}
className={cx("app-nav-action topbar-icon-button",{ active: !v.isSidebarOpen })}><WorkspaceIcon kind="left-panel" />
</button>
<div className={cx("app-tab-list")}>{(v.appTabs).map((tab) => (<div key={tab.id}
className={cx("app-tab",{ active: !previewActive && v.activeAppKey === tab.definition.key })}><button type="button"
onClick={() => { v.activeAppKey = tab.definition.key; }}><span >{tab.definition.label}
</span>
{(v.appDirty[tab.id]) ? (<span title={text("hasUnsavedChanges")}>{"●"}
</span>) : (null)}
</button>
<button type="button"
aria-label={text("closeAppName",{name:tab.definition.label})}
title={text("closeAppName",{name:tab.definition.label})}
onClick={() => { void v.closeApp(tab.definition.key); }}
className={cx("app-tab-close")}><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" />
</svg>
</button>
</div>))}
{previews.map(t=><div key={t.id} className={cx("app-tab",{active:v.previews.workspace===t.id})}><button onClick={()=>v.previews.focus(t.id)}><AppIconGlyph icon={t.icon}/>{t.file.name}</button><button className="app-tab-close" aria-label={text("closeNamedWindow",{v1:t.file.name})} onClick={()=>v.previews.close(t.id)}>×</button></div>)}
</div>
{appMenu}
<button type="button"
aria-label={text(v.rightPanelToggleLabelKey)}
title={text(v.rightPanelToggleLabelKey)}
onClick={showInspector}
className={cx("app-nav-action topbar-icon-button right-panel-toggle",{ active: !v.isRightPanelVisible && !v.isChatDrawerOpen })}><WorkspaceIcon kind="right-panel" />
</button></>}
</nav>) : (null)}
{previews.filter(t=>desktop||v.previews.workspace===t.id).map((t,index)=><WorkspaceDesktopWindow key={t.id} stage={desktop?.stage} frame={desktop?.windows.frame(t.id)}
  views={desktop?.views} title={t.file.name} kind="app" index={v.appTabs.length+index} focus={()=>desktop?.windows.raise(t.id)} close={()=>v.previews.close(t.id)}>
  <PreviewSlot model={v.previews} tab={t}/></WorkspaceDesktopWindow>)}
{v.appTabs.map((tab,index) => {
const id=appWindowId(tab), frame=desktop?.windows.frame(id);
const select=()=>{if(v.activeAppKey!==tab.definition.key)v.activeAppKey=tab.definition.key;};
return <WorkspaceDesktopWindow key={tab.id} stage={desktop?.stage} frame={frame} views={desktop?.views} title={tab.definition.label} dirty={Boolean(v.appDirty[tab.id])}
kind="app" appKey={tab.definition.key} index={index} focus={()=>{desktop?.windows.raise(id);select();}} close={()=>void v.closeApp(tab.definition.key)}
actions={frame && <AppActionsMenu busy={v.appBusy} dark={v.isDarkMode} onAction={event=>{select();void v.platformMenuAction(event);}} />}>
<WorkspaceAppView
tab={tab}
active={!covered && !previewActive && (frame ? !frame.minimized : tab.definition.key === v.activeAppKey)}
sessionId={v.activeSessionId}
agentId={v.agentWorkspace.activeId}
sessionPending={v.isBlankSession}
projectId={v.activeProjectId}
projectPath={v.activeProject.path}
refreshKey={v.fileTreeRefreshKey}
dark={v.isDarkMode}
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
openAgent={desktop || onShowChat ? async (sessionId, agentId)=>{await v.openPlatformAgent(sessionId,agentId);(onShowChat ?? desktop?.showChat)?.();} : v.openPlatformAgent}
onClose={() => { void v.closeApp(tab.definition.key); }}
onReady={() => { tab.connection && v.markAppReady(tab.connection.token, tab.viewRevision ?? 0); }}
onStartupError={message => { tab.connection && v.markAppReady(tab.connection.token, tab.viewRevision ?? 0, message); }}
onDirty={event => { v.setAppDirty(tab.id, event); }}
onInvalidated={event => { tab.connection && v.handleAppInvalidated(tab.connection, event); }}
onConnectionRecovered={v.replaceAppConnection}
onDetails={event => { void v.showAppDetails(event, tab.definition.key); }}
onCompose={onCompose}
onAgentWork={event => { void v.handleAppAgentWork(event); }}
onShareFile={event => { v.enqueueAppShare(event); }}
onShareFileCancel={event => { v.cancelAppShareRequest(event); }}
onChat={v.openImmersiveAppChat}
onReload={() => { void v.changeAppView('reload'); }}
onRefresh={() => { void v.changeAppView('refresh'); }}
onClearSession={() => { v.clearAppSessionConfirm = true; }}
onMenuOpen={v.setImmersiveAppMenuOpen}
style={{ display: !previewActive && (frame || tab.definition.key === v.activeAppKey) ? undefined : 'none' }} />
</WorkspaceDesktopWindow>;
})}
</section>);
});
