import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {clsx as cx} from 'clsx';
import {WorkspaceIcon,AppActionsMenu,WorkspaceAppView} from './workspace-components';
import {useUiText} from '../app/interface-messages';
import {PreviewSlot} from './DocumentPreview';
import {AppIconGlyph} from './WorkspaceIcon';
import {useState,type ReactNode} from "react";
import { WorkspaceTabs as TabStrip } from "../../../sdk/theme/@pinory/theme-ui/WorkspaceTabs";
import {WorkspaceWindowAppControls} from "./WorkspaceWindowAppControls";

const AppSurface=observer(function AppSurface({id,app,v,children}:{id:string;app:string;v:WorkspaceView;children:ReactNode}){
  const [controls,attach]=useState<HTMLDivElement|null>(null);
  return <>
    <div data-app-controls={"controls:"+id} ref={attach}>
      <AppActionsMenu busy={v.appBusy} dark={v.isDarkMode} onAction={event=>{
        if(v.activeAppKey!==app)v.activeAppKey=app;
        void v.platformMenuAction(event);
      }}/>
    </div>
    <div data-app-surface={id}><WorkspaceWindowAppControls.Provider value={controls}>{children}</WorkspaceWindowAppControls.Provider></div>
  </>;
});
type TabsProps = {
  v:WorkspaceView; onShowDirectory?:()=>void; onShowInspector?:()=>void;
  selected?: "settings" | "applications"; show?:(id:string)=>void;
};
export const WorkspaceTabs=observer(function WorkspaceTabs({v,onShowDirectory,onShowInspector,selected,show}:TabsProps) {
const text=useUiText();
const previews=v.previews.tabs.filter(t=>t.placement==="workspace");
const settingsActive=selected==="settings";
const previewActive=!settingsActive&&Boolean(v.previews.workspace);
const appMenu=settingsActive||previewActive||!v.activeAppTab?null:<AppActionsMenu busy={v.appBusy} dark={v.isDarkMode} onAction={event => { void v.platformMenuAction(event); }} />;
const tabs = [
  ...v.appTabs.map(tab => ({
    id:`app:${tab.id}`, name:tab.definition.label, dirty:!!v.appDirty[tab.id],
    active:!settingsActive && !previewActive && v.activeAppKey === tab.definition.key,
    select:()=>{ v.activeAppKey=tab.definition.key; show?.("applications"); },
    closeLabel:text("closeAppName",{name:tab.definition.label}), close:()=>void v.closeApp(tab.definition.key),
  })),
  ...previews.map(tab => ({
    id:`preview:${tab.id}`, name:tab.file.name, icon:<AppIconGlyph icon={tab.icon}/>,
    active:previewActive && v.previews.workspace === tab.id,
    select:()=>{ v.previews.focus(tab.id); show?.("applications"); },
    closeLabel:text("closeNamedWindow",{v1:tab.file.name}), close:()=>v.previews.close(tab.id),
  })),
  ...(selected && v.activeSettingsPage ? [{
    id:"settings", kind:"settings" as const, name:text("settings"), active:settingsActive, dirty:!!v.settingsDirty,
    busy:!!v.settingsPageBusy, select:()=>show?.("settings"), closeLabel:text("close"), close:()=>void v.closeSettingsPage(),
  }] : []),
];
return <TabStrip label={text("openApps")} dirtyLabel={text("hasUnsavedChanges")} tabs={tabs}
before={!selected && <button type="button"
aria-label={text(v.sidebarToggleLabelKey)}
title={text(v.sidebarToggleLabelKey)}
onClick={onShowDirectory ?? v.toggleSidebar}
className={cx("app-nav-action topbar-icon-button",{ active: !v.isSidebarOpen })}><WorkspaceIcon kind="left-panel" />
</button>}
after={<>{appMenu}
{!selected && <button type="button"
aria-label={text(v.rightPanelToggleLabelKey)}
title={text(v.rightPanelToggleLabelKey)}
onClick={onShowInspector ?? v.toggleRightPanel}
className={cx("app-nav-action topbar-icon-button right-panel-toggle",{ active: !v.isRightPanelVisible && !v.isChatDrawerOpen })}><WorkspaceIcon kind="right-panel" />
</button>}
</>}/>;
});

export const WorkspaceApps=observer(function WorkspaceApps({v,onCompose,onShowChat,onShowDirectory,onShowInspector,frontend,visible}:TabsProps & {
frontend?:boolean;visible:ReadonlySet<string>;
onCompose:(text:string)=>void;onShowChat?:()=>void;
}) {
const text=useUiText();
const covered=!frontend&&Boolean(v.activeSettingsPage);
const previews=v.previews.tabs.filter(t=>t.placement==="workspace");
const previewActive=Boolean(v.previews.workspace);
const detached=frontend&&(visible.has("tabs")||visible.has("applications-content"));
return (<section aria-label={text("appArea")} className={cx("app-workspace-panel",{"detached-tabs":detached})}
style={{ display: covered ? 'none' : undefined }}>
{!v.isExclusiveApp && !detached && <WorkspaceTabs v={v} onShowDirectory={onShowDirectory} onShowInspector={onShowInspector}/>}
{previews.filter(t=>v.previews.workspace===t.id).map(t=><PreviewSlot key={t.id} model={v.previews} tab={t}/>)}
{v.appTabs.map(tab => {
const id="app:"+tab.id;
return <AppSurface key={tab.id} id={id} v={v} app={tab.definition.key}>
<WorkspaceAppView
tab={tab}
active={!covered && !previewActive && (frontend ? visible.has(id) || (visible.has('applications') || visible.has("applications-content")) && tab.definition.key === v.activeAppKey : tab.definition.key === v.activeAppKey)}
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
mobileImmersive={v.isExclusiveApp || v.isMobileAppImmersive && tab.definition.key === v.activeAppKey}
overlayOpen={v.isImmersiveAppOverlayOpen}
menuOpen={v.isImmersiveAppMenuOpen}
requestDisplayMode={(mode: 'inline' | 'fullscreen') => v.handleAppDisplayModeRequest(tab.definition.key, mode)}
openFileHandoff={v.openAppFileHandoff}
openDocument={v.openDocument}
openTarget={v.openPlatformApp}
openAgent={onShowChat ? async (sessionId, agentId)=>{await v.openPlatformAgent(sessionId,agentId);onShowChat();} : v.openPlatformAgent}
onClose={() => { void v.closeApp(tab.definition.key); }}
onReady={() => { tab.connection && v.markAppReady(tab.connection.token, tab.viewRevision ?? 0); }}
onStartupError={message => { tab.connection && v.markAppReady(tab.connection.token, tab.viewRevision ?? 0, message); }}
onDirty={event => { v.setAppDirty(tab.id, event); }}
onDraft={(token, state, view) => v.setAppDraft(token, tab.viewRevision ?? 0, state, view)}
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
style={{ display: !previewActive && (visible.has(id) || tab.definition.key === v.activeAppKey) ? undefined : 'none' }} />
</AppSurface>;
})}
</section>);
});
