import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {createPortal} from 'react-dom';
import {HostApprovalDialog, ApprovalReminder} from './HostApprovalDialog';
import {clsx as cx} from 'clsx';
import {workspaceRef} from './workspace-bindings';
import {ConnectedSecurityApprovalPanel,ConnectedUserInputDialog,ConnectedPlatformCenter,SecretApprovalDialog,RightPanelTabs,StandaloneBottomBar,DialogFrame,AppDetailsDialog,AppShareSheet,ExtensionUninstallDialog,ComposerPopover} from './workspace-components';
import {WorkspaceSidebar,type WorkspaceSidebarProps} from './WorkspaceSidebar';
import {ProjectPicker,type ProjectPickerProps} from './ProjectPicker';
import {WorkspaceChat} from './WorkspaceChat';
import {AuthBrand} from './AuthBrand';
import {workspaceChatVisible} from '../app/workspace-view';
import {lazy,Suspense,useCallback,useEffect,useEffectEvent,useLayoutEffect,useMemo,useRef,useState} from 'react';
const WorkspaceSettings=lazy(()=>import('./WorkspaceSettings').then(module=>({default:module.WorkspaceSettings})));
import {WorkspaceApps} from './WorkspaceApps';
import {PreviewFrame,PreviewSlot,PreviewSlots,PreviewSlotContext} from './DocumentPreview';
import {projectLocationLabel} from '../app/project-location.ts';
import {defaultExecutionMode} from '../../shared/execution-mode.ts';
import type {BotCard} from '../../shared/bots';
import {BotConversation,type BotComposerHandle} from './BotConversation';
import {useBotDirectory} from './useBotDirectory';
import {useBotSessions} from './useBotSessions';
import {builtinWorkspaceThemes,resolveWorkspaceThemeVariant,type WorkspacePreset} from '../../shared/workspace-presentation';
import {workspaceInteractionActions,workspaceRegionHasBlock,type WorkspaceTheme,type WorkspaceThemePreferences} from '../../../resources/extension-runtime/workspace-theme';
import {defaultUiTheme} from '../../shared/ui-theme';
import {applyDocumentTheme} from '../app/theme-preference';
import {SettingsErrorBoundary} from './SettingsErrorBoundary';
import {readable,resolveWorkspaceAppearance,WorkspaceAppAppearance} from './workspace-appearance';
import {WorkspaceLayoutNavigation,type WorkspaceNavigationModel,type WorkspaceSelectionRoute} from './WorkspaceLayoutNavigation';
import {useWorkspaceGrid,WorkspaceCanvasContent,WorkspaceGridContent,WorkspaceGridHeading,WorkspaceSurfaceSlot} from './WorkspaceGrid';
import {WorkspaceDesktopWindow} from './WorkspaceDesktopWindow';
import {WorkspaceDesktopStatus,WorkspaceDesktopHome,WorkspaceDesktopDock} from './WorkspaceDesktop';
import {WorkspaceDesktopAgentRail} from './WorkspaceDesktopAgentRail';
import {WorkspaceDesktopAuxiliary} from './WorkspaceDesktopAuxiliary';
import {WorkspaceInspectorLayout} from './WorkspacePanelNavigation';
import {WorkspaceInspectorContent} from './WorkspaceInspectorContent';
import {useWorkspaceAuxiliary} from './useWorkspaceAuxiliary';
import {agentWindowId,auxiliarySurfaceId,settingsWindowId,useWorkspaceSurfaces} from './useWorkspaceSurfaces';
import {useWorkspaceThemeResources,type LoadWorkspaceResource} from './useWorkspaceThemeResources';
import {WorkspaceThemeDataProvider} from './useWorkspaceThemeData';
import {WorkspaceThemeTextProvider} from './workspace-theme-text';
import {AppArtworkProvider} from './WorkspaceIcon';
import type {WorkspaceThemeDataTransport} from '../app/workspace-presentation';
import {agentPickerEntries,agentPickerKey,botPickerKey,type AgentPickerEntry} from '../app/agent-picker-entries';
import {createClientId} from '../app/client-id';
import {usePinnedWorkspaceSessions,useWorkspacePersonalLayout,WorkspacePersonalMenu} from './WorkspacePersonalMenu';
import {changePin} from '../app/workspace-personal-layout';
import {useUiText} from '../app/interface-messages';
import './workspace-desktop.css';
import './workspace-grid.css';

export const Workspace=observer(function Workspace({v,preset='standard',theme=builtinWorkspaceThemes[preset],preferences,loadResource,themeData,onResourceError,onPresented}:
  {v:WorkspaceView;preset?:WorkspacePreset;theme?:WorkspaceTheme;preferences?:WorkspaceThemePreferences;loadResource?:LoadWorkspaceResource;
    themeData?:WorkspaceThemeDataTransport;onResourceError?:(kind:'wallpaper'|'stylesheet'|'program'|'worker')=>void;onPresented?:()=>void}) {
const text=useUiText();
const surface=useRef<HTMLElement>(null);
const stage=useRef<HTMLDivElement>(null);
const isNarrow=v.isMobileLayout;
const layoutTheme=(isNarrow ? theme.narrow : theme.wide) ? theme : builtinWorkspaceThemes.standard;
const variant=useMemo(()=>resolveWorkspaceThemeVariant(theme,isNarrow,preferences),[theme,isNarrow,preferences]);
const {mode,colors:overrides}=variant;
const baseColors=defaultUiTheme.colors[mode];
const appearance=useMemo(()=>resolveWorkspaceAppearance(mode,baseColors,overrides),[mode,baseColors,overrides]);
const desktop=!v.isExclusiveApp&&variant.layout==='desktop';
const chrome=desktop?variant.composition.chrome:undefined;
const canvas=desktop?variant.composition.canvas:undefined;
const agentRail=chrome?.find(node=>node.view==='agents');
const desktopAgentRail=agentRail?.edge;
const shortcuts=chrome?.find(node=>node.view==='shortcuts');
const tasks=chrome?.find(node=>node.view==='tasks');
const dock=chrome?.find(node=>node.view==='dock');
const rules=desktop?variant.composition.interactions:undefined;
const userId=v.authStatus?.user?.userId;
const workspaceScope=JSON.stringify([userId,v.activeProjectId]);
const auxiliary=useWorkspaceAuxiliary(`${workspaceScope}:${variant.themeId}:${dock?.edge}`,Boolean(dock));
const gridState=useWorkspaceGrid(v.isExclusiveApp?undefined:variant.grid,v.authStatus?.user?.userId??'local');
const grid=!v.isExclusiveApp&&variant.grid?gridState:undefined;
const showGridSurface=grid?.show;
const dismissGridSurface=grid?.dismiss;
useLayoutEffect(()=>{
  v.setPresentationMode(mode);
  applyDocumentTheme(mode,appearance.colors);
},[v,mode,appearance.colors]);
const {windows,agentOpen,showAgent:raiseAgentWindow,closeAgent:closeAgentWindow,openApp:launchApp,openSettings:launchSettings}=useWorkspaceSurfaces(v,desktop,workspaceScope,auxiliary.docked);
const previewSlots=useMemo(()=>new PreviewSlots(),[workspaceScope]);
const previewSelection=v.previews.selection;
const workspacePreviews=v.previews.tabs.filter(t=>t.placement==="workspace");
const auxPreview=v.previews.tabs.find(t=>t.id===v.previews.auxiliary);
const inspectorTabs=[...v.rightExtensionPanels,...v.previews.tabs.filter(t=>t.placement==="auxiliary").map(t=>({key:t.id,label:t.file.name,extensionName:v.apps.find(a=>a.key===t.key)?.label??"",kind:"preview" as const,icon:t.icon}))];
const companion=!desktop&&!grid&&v.hasWorkspaceContent;
const openReviewTab=()=>{
  if(dock){v.selectInspectorTool("review");auxiliary.showTools(true);windows.raise(auxiliarySurfaceId);}
  else {v.selectRightPanelTab("review");showGridSurface?.("inspector");}
};
const closeInspectorTab=(tab:string)=>{
  if(v.previews.tabs.some(item=>item.id===tab)){
    const wasSelected=v.previews.auxiliary===tab;
    v.previews.close(tab);
    if(!wasSelected||v.previews.auxiliary)return;
  }else if(tab==="review"){
    const wasSelected=inspectorTab==="review"&&!auxPreview&&(!dock||!chatInAuxiliary);
    v.dismissReviewTab();
    if(!wasSelected)return;
  }else return;
  if(dock&&auxiliary.docked&&agentOpen){auxiliary.revealChat();windows.raise(auxiliarySurfaceId);return;}
  if(companion){v.selectRightPanelTab("chat");return;}
  const nextPreview=v.previews.tabs.find(item=>item.placement==="auxiliary");
  if(nextPreview){v.previews.focus(nextPreview.id);return;}
  if(tab!=="review"&&reviewOpened){openReviewTab();return;}
  const nextExtension=v.rightExtensionPanels[0]?.key;
  if(nextExtension){
    if(dock){v.selectInspectorTool(nextExtension);auxiliary.showTools(true);windows.raise(auxiliarySurfaceId);}
    else v.selectRightPanelTab(nextExtension);
    return;
  }
  if(dock){auxiliary.hide();return;}
  v.closeRightPanel();
};
const selectInspectorTab=(tab:string)=>{
  if(tab==="review"){openReviewTab();return;}
  if(v.previews.tabs.some(t=>t.id===tab)){v.previews.focus(tab);return;}
  v.previews.auxiliary="";v.selectRightPanelTab(tab);
};
const presentPreview=useEffectEvent(({id,placement}:NonNullable<typeof previewSelection>)=>{
  if(placement==="auxiliary"){
    if(desktop&&!dock){v.previews.move(id,"workspace");return;}
    if(dock){auxiliary.showTools(true);windows.raise(auxiliarySurfaceId);}
    else {v.selectRightPanelTab("");showGridSurface?.("inspector");}
  }else{
    if(desktop){
      const mayDock=workspaceInteractionActions(rules,"window.drop").includes("view.dock");
      if(dock&&mayDock&&agentOpen&&!auxiliary.docked){
        const chat=windows.frame(agentWindowId);
        if(chat.maximized)chat.maximize();
        auxiliary.dock();windows.raise(agentWindowId);windows.raise(auxiliarySurfaceId);
      }
      windows.raise(id);
    }
    else if(grid)showGridSurface?.("applications");
    else {
      v.selectRightPanelTab("chat");
      if(v.isMobileLayout)v.closeRightPanel();
    }
  }
});
useLayoutEffect(()=>{
  if(previewSelection && v.previews[previewSelection.placement]===previewSelection.id)presentPreview(previewSelection);
},[previewSelection,desktop,dock?.edge,showGridSurface]);
const raiseAuxiliary=()=>windows.raise(auxiliarySurfaceId);
const auxiliaryLayer=windows.frame(auxiliarySurfaceId).layer;
const explicitAppLaunch=useRef<{key:string}>(undefined);
const showAgentWindow=(page?:WorkspaceSelectionRoute,sessionOpened=false)=>{
  raiseAgentWindow();
  if(dock&&sessionOpened&&workspaceInteractionActions(rules,'session.opened').includes('view.dock')){
    if(windows.frame(agentWindowId).maximized)windows.frame(agentWindowId).maximize();
    auxiliary.dock();raiseAuxiliary();
  }else if(auxiliary.docked){auxiliary.revealChat();raiseAuxiliary();}
  if(page!==false)showGridSurface?.('conversation',page);
};
const openApp:WorkspaceNavigationModel['openApp']=(app,page)=>{
  const launch={key:app.key};
  explicitAppLaunch.current=launch;
  void launchApp(app).then(opened=>{
    if(explicitAppLaunch.current!==launch)return;
    explicitAppLaunch.current=undefined;
    if(opened&&v.activeAppKey===app.key&&page!==false)showGridSurface?.('applications',page);
  });
};
const openSettings=(page?:Parameters<typeof launchSettings>[0])=>{
  if(grid&&v.activeSettingsPage&&(!page||v.activeSettingsPage===page)){grid.show('settings');return;}
  void launchSettings(page);
};
const [desktopSidebar,setDesktopSidebar]=useState(true);
const sidebarOpen=grid?true:desktop?desktopSidebar:v.isSidebarOpen;
const toggleSidebar=grid?()=>grid.show('directory'):desktop?()=>setDesktopSidebar(open=>!open):v.toggleSidebar;
const showAgentDirectory=()=>{setDesktopSidebar(true);showAgentWindow();};
const showInspector=()=>{
  if(!v.isRightPanelVisible)v.selectRightPanelTab(auxPreview||v.rightPanelTab==="chat"?"":v.rightPanelTab);
  showGridSurface?.("inspector");
};
const inspectorCellVisible=Boolean(grid?.cells.has("inspector"));
useLayoutEffect(()=>{
  if(inspectorCellVisible&&!v.isRightPanelVisible)
    v.selectRightPanelTab(v.previews.auxiliary||v.rightPanelTab==="chat"?"":v.rightPanelTab);
},[inspectorCellVisible,v]);
const chatFrame=windows.frame(agentWindowId);
const settingsFrame=windows.frame(settingsWindowId);
const chatDockable=desktop&&agentOpen&&!chatFrame.minimized;
const chatInAuxiliary=auxiliary.docked&&chatDockable&&!auxiliary.toolsSelected;
const auxiliaryOpen=auxiliary.manual||(auxiliary.docked&&chatDockable);
const hideAuxiliary=()=>{if(auxiliary.docked)chatFrame.minimize();auxiliary.hide();};
const toggleAuxiliary=()=>{
  if(auxiliaryOpen){hideAuxiliary();return;}
  auxiliary.showTools(true);
  raiseAuxiliary();
};
const dockChat=()=>{
  if(!dock||!workspaceInteractionActions(rules,'window.drop').includes('view.dock'))return;
  if(chatFrame.maximized)chatFrame.maximize();
  auxiliary.dock();raiseAgentWindow();raiseAuxiliary();
};
const popChat=()=>{
  const actions=workspaceInteractionActions(rules,'dock.release',{'manually-opened':auxiliary.manual});
  if(!actions.includes('view.undock'))return;
  auxiliary.pop(actions.includes('dock.keep')?'keep':actions.includes('dock.hide')?'hide':'preserve');
  raiseAgentWindow();
};
const closeChat=()=>{if(auxiliary.docked)auxiliary.pop();closeAgentWindow();};
const immersive=v.isMobileAppImmersive&&!v.activeSettingsPage;
const chatVisible=desktop?chatDockable&&(!auxiliary.docked||chatInAuxiliary)&&(!windows.frontMaximized||(!auxiliary.docked&&chatFrame.front))
  :grid?grid.cells.has('conversation')&&!immersive:workspaceChatVisible(v);
const settingsActive=Boolean(v.activeSettingsPage);
const settingsPage=v.activeSettingsPage;
const previousSettingsPage=useRef(settingsPage);
const activeAppKey=v.activeAppKey;
const lastAppKey=useRef('');
useLayoutEffect(()=>{
  if(settingsPage)showGridSurface?.('settings');
  else if(previousSettingsPage.current)dismissGridSurface?.('settings');
  previousSettingsPage.current=settingsPage;
},[settingsPage,showGridSurface,dismissGridSurface]);
useLayoutEffect(()=>{
  if(activeAppKey&&activeAppKey!==lastAppKey.current&&activeAppKey!==explicitAppLaunch.current?.key&&!settingsActive)
    showGridSurface?.('applications');
  lastAppKey.current=activeAppKey;
},[activeAppKey,settingsActive,showGridSurface]);
const hasSignedInWorkspace=!v.isAuthChecking&&!!v.authStatus&&(!v.authRequired||v.authAuthenticated);
const useThemeResources=hasSignedInWorkspace&&!v.isExclusiveApp;
const resources=useWorkspaceThemeResources(useThemeResources?variant.wallpaper:undefined,useThemeResources?variant.stylesheet:undefined,loadResource);
const wallpaperUrl=resources.wallpaper;
const styles=useMemo(()=>{
  if(!resources.styles)return;
  const vars:Record<`--${string}`,string>={...resources.styles};
  for(const part of ['titlebar','dock','launcher','navigation','shortcut','agent-rail','cell','card','list','directory','conversation','inspector']) {
    const background=vars[`--workspace-skin-${part}-background-color`];
    const ink=`--workspace-skin-${part}-ink` as const;
    const defaultInk=part==='dock'||part==='shortcut'||part==='agent-rail'?'#ffffff':overrides?.text??baseColors.text;
    if(background)vars[ink]=readable(vars[ink]??defaultInk,background);
  }
  return vars;
},[baseColors.text,overrides?.text,resources.styles]);
useEffect(()=>{ if(resources.failed) onResourceError?.(resources.failed); },[resources.failed,onResourceError]);
useLayoutEffect(()=>{
  const node=surface.current;
  if(!node||!onPresented||!resources.ready)return;
  let observer: ResizeObserver | undefined;
  const check=()=>{
    const {width,height}=node.getBoundingClientRect();
    if (width<=0||height<=0||getComputedStyle(node).visibility!=='visible') return false;
    observer?.disconnect();
    onPresented();
    return true;
  };
  if(!check()){ observer=new ResizeObserver(check); observer.observe(node); }
  return ()=>observer?.disconnect();
},[hasSignedInWorkspace,theme,v.isMobileLayout,onPresented,resources.ready]);
const {imageViewer}=v;
const [botSelection,setBotSelection]=useState<{projectId:string;userId?:string;bot:BotCard;initialSession?:string}>();
const authenticated=Boolean(!v.isAuthChecking && v.authAuthenticated);
const managedLogin=v.authStatus?.loginMode === "managed";
const policy=v.agentWorkspace.shellPolicy;
useEffect(()=>{
  if (!authenticated || !managedLogin) return;
  return v.agentWorkspace.watchShellPolicy();
},[authenticated,managedLogin,userId,v.agentWorkspace]);
const selected=botSelection?.projectId===v.activeProjectId && botSelection.userId===userId ? botSelection.bot : undefined;
const botDirectory=useBotDirectory(v.activeProjectId,userId,authenticated && !!policy.privateBots,authenticated && !!policy.externalBots,
  authenticated && !!policy.authorBots, selected?.kind === 'external' ? selected.id : undefined);
const listed=selected && (selected.kind==='own' ? botDirectory.own : botDirectory.external).find(entry=>entry.id===selected.id)
  || botDirectory.activeExternal?.bot;
const selectedAllowed=selected?.kind==='own' ? botDirectory.ownEnabled : botDirectory.externalEnabled;
const selectionChecked=selected?.kind==='own' ? botDirectory.ownLoaded : Boolean(botDirectory.activeExternal);
const bot=!selectedAllowed||listed?.shortcut===false ? undefined : listed ?? (selectionChecked ? undefined : selected);
const reviewOpened=!bot&&v.reviewTabOpen;
const selectedTool=v.rightPanelTab==="chat"||v.rightPanelTab==="review"?"":v.rightPanelTab;
const inspectorTab=selectedTool||(reviewOpened?"review":"");
const companionTabs=companion && <RightPanelTabs activeTab="chat" showChat showReview={reviewOpened}
  panels={inspectorTabs} closableTabs={["review",...v.previews.tabs.filter(t=>t.placement==="auxiliary").map(t=>t.id)]}
  onSelect={selectInspectorTab} onCloseTab={closeInspectorTab} onClose={v.closeRightPanel}/>;
const mayReview=!v.isAuthChecking&&(!v.authRequired||v.authAuthenticated);
const pending=v.securitySnapshot.approvals;
const foreground=pending.filter(({deferred,request})=>!deferred&&request.interactive!==false&&
  (!request.principal.sessionId||request.principal.sessionId===v.activeSessionId)).map(item=>item.id);
const [review,setReview]=useState<{scope:string;ids:string[];origin:HTMLElement|null}>();
const [approvalEntry,setApprovalEntry]=useState<HTMLButtonElement|null>(null);
const openApprovals=(origin:HTMLElement|null)=>setReview({scope:workspaceScope,ids:pending.map(item=>item.id),origin});
const reviewing=review?.scope===workspaceScope&&pending.some(item=>review.ids.includes(item.id));
const reviewIds=foreground.length?foreground:reviewing?review!.ids:[];
const showApproval=mayReview&&reviewIds.length>0&&!v.secretApprovalRequest;
const botSessions=useBotSessions(v.activeProjectId,userId,bot,bot?botSelection?.initialSession:undefined);
const focusBotSession=useRef<string>(undefined);
const botComposer=useRef<BotComposerHandle>(null);
const composeFromApp=(text:string)=>{
  showAgentWindow();
  if (!bot) { v.composeFromApp(text); return; }
  if (companion) v.selectRightPanelTab('chat');
  botComposer.current?.append(text);
};
const agentSelection=useRef(0);
const showAgent=()=>{agentSelection.current++;setBotSelection(undefined);};
const openBot=async (target:BotCard,page?:WorkspaceSelectionRoute,initialSession?:string,sessionOpened=false)=>{
  const request=++agentSelection.current, projectId=v.activeProjectId;
  if (!desktop && !grid && v.activeSettingsPage && !await v.closeSettingsPage()) return false;
  if(request!==agentSelection.current||v.activeProjectId!==projectId||v.authStatus?.user?.userId!==userId)return false;
  setBotSelection({projectId,userId,bot:target,initialSession});
  if(!desktop)v.closeSidebarDrawer();
  showAgentWindow(page,sessionOpened);
  if(companion)v.selectRightPanelTab('chat');
  return true;
};
const [botLinkError, setBotLinkError] = useState("");
useEffect(() => {
  if (!authenticated || !v.activeProjectId || v.agentWorkspace.loading || !v.agentWorkspace.activeId) return;
  const url = new URL(location.href), product = url.searchParams.get("bot");
  if (!product || url.searchParams.get("projectId") !== v.activeProjectId) return;
  const controller = new AbortController(), project = v.activeProjectId;
  const consume = () => {
    const current = new URL(location.href);
    if (current.searchParams.get("projectId") !== project || current.searchParams.get("bot") !== product) return;
    current.searchParams.delete("bot");
    history.replaceState(history.state, "", current);
  };
  void (async () => {
    try {
      const target = policy.externalBots ? await botDirectory.lookupExternal(product, controller.signal) : undefined;
      if (controller.signal.aborted) return;
      consume();
      if (target?.shortcut) await openBot(target);
      else setBotLinkError(target ? text("linkedBotHidden")
        : text("linkedBotAccessMissing"));
    } catch {
      if (!controller.signal.aborted) setBotLinkError(text("linkedBotLoadFailed"));
    }
  })();
  return () => controller.abort();
}, [authenticated, userId, v.activeProjectId, v.agentWorkspace.loading, v.agentWorkspace.activeId, policy.externalBots]);
const openBotSession=async (id?:string,page?:WorkspaceSelectionRoute)=>{
  if (!bot || (!desktop && !grid && v.activeSettingsPage && !await v.closeSettingsPage())) return false;
  if(!desktop)v.closeSidebarDrawer();
  showAgentWindow(page,true);
  if(companion)v.selectRightPanelTab('chat');
  if(id) botSessions.select(id);
  else focusBotSession.current=botSessions.create();
  return true;
};
const selectDirectorySession=async (entry:AgentPickerEntry, id?:string)=>{
  if(entry.bot){
    if(bot&&botPickerKey(entry.bot)===botPickerKey(bot)) return openBotSession(id);
    const session=entry.bot.invitationPending?undefined:id??createClientId();
    if(!id)focusBotSession.current=session;
    return openBot(entry.bot,undefined,session,true);
  }
  const request=++agentSelection.current, project=v.activeProjectId, agent=entry.agent.id;
  const stillSelected=()=>request===agentSelection.current&&v.activeProjectId===project&&
    v.authStatus?.user?.userId===userId&&v.agentWorkspace.activeId===agent;
  if(agent!==v.agentWorkspace.activeId) await v.agentWorkspace.select(agent,id??null);
  else {
    if(id&&v.activeSessionId!==id) await v.selectSession(id);
    if(!id) await v.createNewSession();
  }
  if(stillSelected()){
    setBotSelection(undefined);
    if(id&&v.activeSessionId!==id)return false;
    showAgentWindow(undefined,true);
    return true;
  }
  return false;
};
const personal=useWorkspacePersonalLayout(authenticated&&!v.isExclusiveApp?userId:undefined,v.activeProjectId);
const screen=v.isMobileLayout?'narrow':'wide';
const requestedRegions=(v.isExclusiveApp||(!desktop&&!grid&&v.activeSettingsPage)||immersive) ? undefined
  : variant.regions;
const hidden=personal.value.hidden[screen];
const regions=requestedRegions&&{
  top:hidden.includes('top')?undefined:requestedRegions.top,
  bottom:hidden.includes('bottom')?undefined:requestedRegions.bottom,
};
const ownerKey=bot?botPickerKey(bot):agentPickerKey(v.agentWorkspace.activeId);
const scopeSessions=bot?botSessions.sessions:v.projectSessionsDirectory;
const pinnedSessions=usePinnedWorkspaceSessions(personal.value.pins,ownerKey,scopeSessions);
const currentSession=bot?botSessions.active:v.activeSessionId;
const sessionPins={pinnedSessions,pinError:personal.error,onTogglePin:personal.available?(id:string,pinned:boolean)=>{
  personal.update(value=>{
    const complete=bot?!botSessions.loading&&!botSessions.error&&!botSessions.loadMore
      : v.agentWorkspace.projectId===v.activeProjectId&&!v.agentWorkspace.loading;
    if(complete&&value.pins.some(pin=>pin.owner===ownerKey&&pin.session!==id)){
      const ids=new Set(scopeSessions.map(session=>session.id));
      value={...value,pins:value.pins.filter(pin=>pin.owner!==ownerKey||ids.has(pin.session))};
    }
    return changePin(value,{owner:ownerKey,session:id},pinned);
  });
}:undefined};
const bottomNavigation=variant.ui?.panels.bottom;
const separateNarrowNavigation=v.isMobileLayout&&Boolean(regions?.bottom||grid);
// An installed Web App needs just one navigation surface. Composed pages
// and floating workspaces already provide their own navigation entry points.
const themeOwnsNavigation=Boolean(grid||tasks||separateNarrowNavigation);
const standaloneNavigation=Boolean(variant.ui&&bottomNavigation&&!themeOwnsNavigation&&
  hasSignedInWorkspace&&
  (v.isStandaloneNavigationVisible||bottomNavigation.visibility==='always'&&v.isMobileLayout&&!v.isExclusiveApp));
const directory=grid?.cells.get('directory');
const directorySections=v.isExclusiveApp?undefined:directory?.surface==='directory'?directory.sections:variant.composition.directory;
const showsAgents=desktopAgentRail||workspaceRegionHasBlock(regions?.top,'agents')||workspaceRegionHasBlock(regions?.bottom,'agents')||
  canvas?.cells.some(cell=>workspaceRegionHasBlock(cell.content,'agents'))||
  grid?.page?.cells.some(cell=>'content' in cell&&workspaceRegionHasBlock(cell.content,'agents'))||
  directorySections?.some(section=>'content' in section&&workspaceRegionHasBlock(section.content,'agents'));
const navigationAgents=showsAgents ? agentPickerEntries(v.agentWorkspace.agents,botDirectory.own,botDirectory.external) : [];
const selectChatSession=(id:string,page?:WorkspaceSelectionRoute)=>{
  if(bot) void openBotSession(id,page);
  else {
    if(v.activeSessionId===id) { showAgentWindow(page,true);if(companion)v.selectRightPanelTab('chat');return; }
    const project=v.activeProjectId;
    void v.selectSession(id).then(()=>{
      if(v.activeProjectId!==project||v.activeSessionId!==id)return;
      showAgentWindow(page,true);
      if(companion)v.selectRightPanelTab('chat');
    });
  }
};
const sessionTitle=scopeSessions.find(session=>session.id===currentSession)?.title || text("newConversation");
const chatName=bot?.name??v.agentWorkspace.active?.name??'Agent';
const chatTitle=`${chatName} · ${sessionTitle}`;
const projectId=v.activeProjectId;
const activity=v.activity;
const readActivity=useCallback(async ()=>(await activity.read()).filter(row=>row.projectId===projectId),[activity,projectId]);
const navigationModel:WorkspaceNavigationModel={
  projects:v.projects,activeProject:projectId,applications:{pinned:v.pinnedApps,available:v.availableApps,active:v.activeAppKey},readActivity,
  directoryLabel:desktop?'Agent':text("projectsAndConversations"),sidebarOpen:desktop||grid?undefined:sidebarOpen,
  toggleSidebar:desktop?showAgentDirectory:toggleSidebar,openApp,
  showChat:()=>{showAgentWindow();if(companion)v.selectRightPanelTab('chat');},
  showSettings:()=>openSettings(),showChanges:openReviewTab,goToPage:id=>grid?.go(id),
  activePage:grid?.page?.id,goBack:grid?.canBack?grid.back:undefined,
  agents:navigationAgents,activeAgent:bot?botPickerKey(bot):agentPickerKey(v.agentWorkspace.activeId),
  openAgent:(entry,page)=>{
    if(entry.bot) void openBot(entry.bot,page);
    else {
      const request=++agentSelection.current,project=v.activeProjectId;
      void v.agentWorkspace.select(entry.agent.id).then(()=>{
        if(request===agentSelection.current&&v.activeProjectId===project&&v.authStatus?.user?.userId===userId&&
          v.agentWorkspace.activeId===entry.agent.id){showAgent();showAgentWindow(page);}
      });
    }
  },
  openProject:(id,page)=>{
    if(id===v.activeProjectId){if(page!==false)showGridSurface?.('directory',page);return;}
    void v.selectProject(id).then(()=>{if(v.activeProjectId===id){showAgent();if(page!==false)showGridSurface?.('directory',page);}});
  },
  openActivity:item=>{void v.openPlatformActivity(item).then(()=>{if(item.target?.sessionId)showAgentWindow();});},
  sessions:bot?botSessions.sessions:v.visibleSessions,activeSession:currentSession,openSession:selectChatSession,views:variant.ui,
};
const navigation=(position:'top'|'bottom')=>{
  const views=regions?.[position];
  if(!views)return null;
  return <WorkspaceLayoutNavigation key={`${variant.themeId}:${v.isMobileLayout}:${position}`}
    model={navigationModel} position={position} views={views} returnToChat={!desktop&&!grid&&position===(regions?.bottom?'bottom':'top')}/>;
};
const projectPicker={
  agentWorkspace:v.agentWorkspace,activeProject:v.activeProject,activeProjectId:v.activeProjectId,activeExecutionMode:v.activeProject.executionMode ?? defaultExecutionMode,
  projects:v.projects,canManageProjects:v.canManageProjects,isProjectMenuOpen:v.isProjectMenuOpen,isCustomProjectOpen:v.isCustomProjectOpen,
  editingProjectId:v.editingProjectId,deletingProjectId:v.deletingProjectId,projectNameDraft:v.projectNameDraft,newProjectName:v.newProjectName,
  customProjectPath:v.customProjectPath,customProjectMode:v.customProjectMode,customProjectError:v.customProjectError,
  isCreatingDefaultProject:v.isCreatingDefaultProject,activeBot:bot,botDirectory,onOpenBot:target=>void openBot(target),onOpenAgent:showAgent,
  onProjectPicker:workspaceRef(v,"projectPicker"),onCustomProjectInput:workspaceRef(v,"customProjectInput"),onToggleMenu:v.toggleProjectMenu,
  onSelectProject:id=>{
    if(desktop) {
      if(id===v.activeProjectId) { if(v.isProjectMenuOpen)v.toggleProjectMenu(); }
      else void v.selectProject(id).then(()=>{if(v.activeProjectId===id)showAgent();});
    } else {showAgent();void v.selectProject(id);}
  },
  onStartRename:v.startRenameProject,onProjectNameDraftChange:value=>{v.projectNameDraft=value;},
  onApplyRename:()=>{void v.applyRenameProject();},onCancelRename:v.cancelRenameProject,
  onStartDelete:v.startDeleteProject,onConfirmDelete:v.confirmDeleteProject,onCancelDelete:v.cancelDeleteProject,
  onOpenDefaultProject:v.openDefaultProject,onOpenCustomProject:v.openCustomProject,onCancelCustomProject:v.cancelCustomProject,
  onNewProjectNameChange:value=>{v.newProjectName=value;},onCustomProjectPathChange:value=>{v.customProjectPath=value;},
  onApplyCustomProject:()=>{void v.applyCustomProject();},
} satisfies ProjectPickerProps;
const sidebarProps={
open:sidebarOpen, placement:desktop?'agent-window':grid?'embedded':undefined,
directorySections, views:variant.ui,
renderNavigation:(views)=><WorkspaceLayoutNavigation model={navigationModel} position="cell" views={views}/>,
backdropVisible:!desktop&&!grid&&v.isSidebarBackdropVisible,
mobile:v.isMobileLayout&&!grid,
refreshing:v.isRefreshingAll,
refreshDone:v.refreshAllDone,
securityPendingCount:v.securityPendingCount,
project:projectPicker,
sessions:bot ? {
  sessions: botSessions.sessions, ...sessionPins, activeSessionId: botSessions.active, loading: botSessions.loading, error: botSessions.error, notice: botSessions.notice,
  loadMore: botSessions.loadMore, moreLoading: botSessions.moreLoading, onSelect: id=>void openBotSession(id), editing: botSessions.editing,
} : {
  sessions: v.visibleSessions, ...sessionPins, activeSessionId: v.activeSessionId, collapsedSessionIds: v.collapsedSessionIds,
  hasSessionChildren: v.hasSessionChildren, onSelect: id=>{if(desktop||grid)selectChatSession(id);else void v.selectSession(id);}, onToggleCollapsed: v.toggleSessionCollapsed,
  editing: { deletingSessionId: v.deletingSessionId, renamingSessionId: v.renamingSessionId, sessionNameDraft: v.sessionNameDraft,
    onStartRename: v.startRenameSession, onStartDelete: v.startDeleteSession, onConfirmDelete: v.confirmDeleteSession,
    onCancelDelete: v.cancelDeleteSession, onSessionNameDraftChange: value=>{v.sessionNameDraft=value;},
    onApplyRename: ()=>void v.applyRenameSession(), onCancelRename: v.cancelRenameSession },
},
apps:{ apps: v.isAllAppsOpen ? v.availableApps : v.pinnedApps, pinnedKeys: v.pinnedAppKeys, activeKey: v.activeSettingsPage ? '' : v.activeAppKey, openingKey: v.openingAppKey, view: v.appListView, expanded: v.isAppsExpanded, all: v.isAllAppsOpen, error: v.appCatalogError || v.appPreferencesError || v.appError, catalogError: Boolean(v.appCatalogError), preferencesError: Boolean(v.appPreferencesError) },
onBrandSettings:()=>openSettings(),
onCreateSession:()=>{showAgentWindow();if(bot) void openBotSession();else void v.createNewSession();},
onRefresh:()=>{if(bot) botSessions.refresh();void v.refreshAll();},
onCloseSidebar:v.closeSidebarDrawer,
onOpenSettings:openSettings,
onOpenModelManager:()=>{v.openDialog('modelManager');},
onOpenExtensionManager:()=>{v.openDialog('skillManager');},
onSettingsNav:workspaceRef(v,"settingsNav"),
onOpenApp:openApp,
onTogglePinApp:v.togglePinnedApp,
onReorderApps:v.reorderApps,
onToggleAppsExpanded:()=>{v.isAppsExpanded=!v.isAppsExpanded;},
onExpandApps:()=>{v.isAppsExpanded=true;},
onToggleAppsView:v.toggleAppListView,
onToggleAllApps:()=>{v.isAllAppsOpen=!v.isAllAppsOpen;v.isAppsExpanded=true;},
onAppErrorDetails:v.showAppErrorDetails,
} satisfies WorkspaceSidebarProps;
return <AppArtworkProvider projectId={v.activeProjectId} apps={v.availableApps}><WorkspaceThemeTextProvider theme={layoutTheme}><div onPointerDownCapture={event => { v.handlePointerDown((event as unknown as PointerEvent)); }}
className={cx("app-shell",{ dark: v.isDarkMode, 'web-app-mode': standaloneNavigation, 'mobile-app-immersive': !v.activeSettingsPage && v.isMobileAppImmersive, 'exclusive-app-mode': v.isExclusiveApp })}><ConnectedUserInputDialog projectId={v.activeProjectId}
enabled={!v.isAuthChecking && (!v.authRequired || v.authAuthenticated)}
blocked={Boolean(v.secretApprovalRequest)||showApproval} />
{botLinkError && <div className="workspace-approval-overlay" role="alert">
  <p>{botLinkError}</p><button type="button" onClick={() => setBotLinkError("")}>{text("closeAction")}</button>
</div>}
{showApproval && <HostApprovalDialog key={v.activeProjectId} label={text("approvalWaitingRegion")} returnFocus={reviewing?review?.origin:null}
  onLater={!foreground.length?()=>setReview(undefined):undefined}>
  <ConnectedSecurityApprovalPanel pendingOnly ids={reviewIds} activeSessionId={v.activeSessionId}
    sessions={v.securitySessions} plugins={v.securityPlugins} controller={v.securityQueue} />
  {!foreground.length && <button type="button" className="security-text-button" onClick={()=>setReview(undefined)}>{text("reviewLater")}</button>}</HostApprovalDialog>}
{mayReview && !showApproval && !v.secretApprovalRequest && v.securityPendingCount>0 &&
  <ApprovalReminder label={text("pendingApprovalsCount",{count:v.securityPendingCount})} entry={approvalEntry} onOpen={openApprovals} />}
{mayReview && !showApproval && !v.secretApprovalRequest && !v.securityPendingCount && v.securityApprovalNotice &&
  <div className="workspace-approval-overlay"><ConnectedSecurityApprovalPanel pendingOnly controller={v.securityQueue}/></div>}
{(!v.isAuthChecking && (!v.authRequired || v.authAuthenticated)) ? (<ConnectedPlatformCenter dark={v.isDarkMode} activity={v.activity} />) : (null)}
{(v.secretApprovalRequest && (!v.authRequired || v.authAuthenticated)) ? (<SecretApprovalDialog key={v.secretApprovalRequest.id}
request={v.secretApprovalRequest}
status={v.secretApprovalStatus}
pluginLabel={v.secretApprovalPluginLabel}
busy={v.secretApprovalBusy}
error={v.secretApprovalError}
dark={v.isDarkMode}
onApprove={v.approveSecret}
onDeny={() => { v.submitSecretApproval(false); }} />) : (null)}
{(v.isAuthChecking || !v.authStatus) ? (<section className={cx("auth-screen")}><div className={cx("auth-card")}><AuthBrand />
{(v.isAuthChecking) ? (<span >{text("checking")}
</span>) : (<><p className={cx("auth-error")}>{v.authError || text("serverUnavailableRetry")}
</p>
<button type="button"
onClick={() => { void v.initializeApp(); }}
className={cx("primary")}>{text("retry")}
</button>
</>)}
</div>
</section>) : ((v.authRequired && !v.authAuthenticated) ? (<section className={cx("auth-screen")}><form onSubmit={event => { event.preventDefault();void v.submitLogin(); }}
className={cx("auth-card")}><div className={cx("auth-head")}><AuthBrand />
<span >{v.authModeLabel}
</span>
</div>
<><label >{text("accountField")}
<input autoComplete="username"
type="text"
value={typeof v.authUsername==='boolean'?String(v.authUsername):v.authUsername ?? ''}
onChange={event => {const currentValue=v.authUsername;v.authUsername=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
<label >{text("password")}
<input autoComplete={v.authSetup ? 'new-password' : 'current-password'}
type="password"
required={true}
minLength={v.authSetup ? v.ownerPasswordMinLength : undefined}
value={typeof v.authPassword==='boolean'?String(v.authPassword):v.authPassword ?? ''}
onChange={event => {const currentValue=v.authPassword;v.authPassword=(typeof currentValue==='boolean'?event.currentTarget.value==='true':(event.currentTarget.value)) as typeof currentValue;}} />
</label>
</>
{(v.authSetup && v.authStatus.setupCodeRequired) ? (<><label >{text("ownerSetupCodeOnHost")}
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
className={cx("primary")}>{v.isLoggingIn ? text("processingLabel") : v.authSetup ? text("createOwner") : text("signIn")}
</button>
{!v.authSetup && !managedLogin && <OwnerRecoveryHelp/>}
</form>
</section>) : (<WorkspaceThemeDataProvider projectId={v.activeProjectId} transport={!v.isExclusiveApp&&variant.ui?.state?.length ? themeData : undefined}
  programScope={theme} onProgramError={onResourceError}>
<PreviewSlotContext.Provider value={previewSlots}><main ref={surface} data-workspace-preset={preset} data-workspace-layout={grid?'grid':desktop?'desktop':'workbench'}
data-workspace-density={variant.density} data-workspace-wallpaper={Boolean(wallpaperUrl)||undefined} data-custom-background={Boolean(variant.backgroundColor)||undefined}
data-workspace-narrow={separateNarrowNavigation?'bottom':'menu'} data-workspace-regions={Boolean(regions?.top||regions?.bottom)||undefined}
className={cx("workspace",{ 'sidebar-hidden': !grid && !sidebarOpen, 'right-panel-hidden': !grid && !v.isRightPanelVisible, 'app-open': !desktop && !grid && v.hasWorkspacePage, 'app-drawer-mode': companion && !v.activeSettingsPage && v.isAppDrawerMode, 'chat-drawer-open': companion && !v.activeSettingsPage && v.isChatDrawerOpen, 'mobile-app-immersive': immersive })}
style={{...(!desktop&&!grid ? v.workspaceStyle : {}),...appearance.styles,...styles,
  ...(variant.backgroundColor ? {'--workspace-skin-desktop-background-color':variant.backgroundColor} : {}),
  ...(wallpaperUrl ? {'--workspace-wallpaper':`url("${wallpaperUrl}")`} : variant.hideWallpaper || variant.backgroundColor ? {'--workspace-wallpaper':'none'} : {})}}>
{variant.ui&&chrome?.some(node=>node.view==='status')&&<WorkspaceDesktopStatus views={variant.ui} project={v.activeProject.name}/>}
{navigation('top')}
<div className="workspace-desktop-stage" ref={stage} style={grid?.style} data-theme-layout-scope data-agent-rail={desktopAgentRail} data-dock-edge={dock?.edge}
  data-front-maximized={desktop&&windows.frontMaximized||undefined}>
{grid?.page&&!immersive&&<WorkspaceGridHeading page={grid.page}/>}
{grid?.page&&!immersive&&<WorkspaceGridContent cells={grid.page.cells} scope={grid.page.id} render={cell=>
  <WorkspaceLayoutNavigation model={navigationModel} position="cell" views={cell.content}/>}/>}
{shortcuts && variant.ui && <WorkspaceDesktopHome views={variant.ui} shortcuts={shortcuts.items}
  shortcutLayout={shortcuts.display} avoid={shortcuts.avoid} pinnedApps={v.pinnedApps} openApp={openApp} togglePin={v.togglePinnedApp}
  openChat={showAgentWindow} openAgent={showAgentDirectory} openSettings={openSettings} />}
{canvas&&<WorkspaceCanvasContent canvas={canvas} hidden={windows.frontMaximized} render={cell=>
  <WorkspaceLayoutNavigation model={navigationModel} position="cell" views={cell.content}/>}/>}
{agentRail&&variant.ui&&<WorkspaceDesktopAgentRail views={variant.ui} key={workspaceScope} side={agentRail.edge} panel={agentRail.panel} rules={rules} entries={navigationModel.agents}
  project={v.activeProjectId} user={userId} controller={v.agentWorkspace} live={sidebarProps.sessions}
  active={navigationModel.activeAgent} choose={selectDirectorySession} open={navigationModel.openAgent}
  picker={<ProjectPicker desktop={variant.ui} {...projectPicker}/>} pickerOpen={v.isProjectMenuOpen} syncBotEdit={botSessions.syncEdit}/>}
<WorkspaceSurfaceSlot grid={grid} name="directory">{!desktop && <WorkspaceSidebar {...sidebarProps}/>}</WorkspaceSurfaceSlot>
{(!desktop && !grid && v.isSidebarVisible && !v.isMobileLayout) ? (<div role="separator"
aria-label={text("resizeLeftSidebar")}
onPointerDown={event => { event.stopPropagation();v.startColumnResize('sidebar', (event as unknown as PointerEvent)); }}
className={cx("column-resizer sidebar-resizer")} />) : (null)}
{dock && <WorkspaceDesktopAuxiliary stage={stage} views={variant.ui} edge={dock.edge} resizable={dock.resizable}
  visible={auxiliaryOpen} layer={auxiliaryLayer} title={auxiliary.docked&&chatDockable?chatTitle:text("auxiliary")}
  docked={auxiliary.docked&&chatDockable} activeTab={chatInAuxiliary?'chat':auxPreview?.id??inspectorTab}
  panels={inspectorTabs} showReview={reviewOpened} closeTab={closeInspectorTab}
  raise={raiseAuxiliary} hide={hideAuxiliary} pop={popChat} select={tab=>{
    if(v.previews.tabs.some(t=>t.id===tab)){v.previews.focus(tab);return;}
    v.previews.auxiliary="";
    if(tab==='chat'){auxiliary.revealChat();showAgentWindow();return;}
    if(tab==='review'){openReviewTab();return;}
    v.selectInspectorTool(tab);auxiliary.showTools();
  }}>
  {auxiliaryOpen&&!chatInAuxiliary&&(auxPreview?<PreviewSlot model={v.previews} tab={auxPreview} showClose={false}/>:<WorkspaceInspectorContent v={v} visible activeTab={inspectorTab}/>)}
</WorkspaceDesktopAuxiliary>}
<WorkspaceSurfaceSlot grid={grid} name="conversation">
<WorkspaceDesktopWindow stage={stage} frame={desktop?chatFrame:undefined} hidden={!agentOpen||(auxiliary.docked&&!chatInAuxiliary)}
  views={variant.ui} title={text("chat")} subtitle={chatTitle} kind="agent" focus={showAgentWindow} close={closeChat}
  dockLayer={auxiliary.docked?auxiliaryLayer+1:undefined} dockEdge={dock?.edge} onDock={dock?dockChat:undefined}>
<div className="workspace-agent-surface" data-session-rail={desktop&&!desktopAgentRail&&!auxiliary.docked&&sidebarOpen||undefined}>
{desktop && !desktopAgentRail && !auxiliary.docked && agentOpen && <WorkspaceSidebar {...sidebarProps}/>}
<div className="workspace-agent-conversation">
<WorkspaceChat v={v} views={variant.ui} companionTabs={companionTabs} covered={Boolean(bot)} desktop={desktop?{sidebarOpen,
  toggleSidebar:desktopAgentRail||auxiliary.docked?undefined:toggleSidebar}:undefined} onOpenReview={openReviewTab}
  composed={grid?{directoryVisible:grid.cells.has('directory'),showDirectory:toggleSidebar,showInspector}:undefined}/>
{bot && <BotConversation key={`${v.activeProjectId}:${userId}:${bot.kind}:${bot.id}`} ref={botComposer} projectId={v.activeProjectId} bot={bot} userId={userId} views={variant.ui}
  conversationId={botSessions.active} focusDraft={Boolean(botSessions.active && focusBotSession.current===botSessions.active)}
  onSent={botSessions.refresh} onSaveProfile={patch=>botDirectory.updateProfile(bot,patch)} refreshBot={botDirectory.refresh}
  editSource={target=>void v.openSettingsPage('agent',target)}
  close={showAgent} onAccept={()=>botDirectory.accepted(bot)} hosted={policy.hostedBots} hostingStatus={policy.botHostingStatus}
  visible={chatVisible}
   drawer={companion && v.isAppDrawerMode} sidebarTitle={text(grid?"projectAndConversations":desktop?(sidebarOpen?"hideConversations":"showConversations"):v.sidebarToggleLabelKey)} toggleSidebar={desktopAgentRail||auxiliary.docked?undefined:toggleSidebar}
  mobile={v.isMobilePlatform} speechInputAvailable={v.speechInputAvailable} configureVoice={v.openVoiceModelSettings}
  appTabs={companionTabs}/>}
 </div>
 </div>
 </WorkspaceDesktopWindow>
 </WorkspaceSurfaceSlot>
 <WorkspaceSurfaceSlot grid={grid} name="settings">
 {v.activeSettingsPage && <WorkspaceDesktopWindow stage={stage} frame={desktop?settingsFrame:undefined}
   views={variant.ui} title={text("settings")} subtitle={v.activeProject.name} kind="settings"
   focus={()=>windows.raise(settingsWindowId)} close={()=>void v.closeSettingsPage()} closeLabel={text("close")} closeDisabled={Boolean(v.settingsPageBusy)}>
 <SettingsErrorBoundary key={v.activeSettingsPage} close={()=>void v.closeSettingsPage()}>
  <Suspense fallback={<section className="settings-page" role="status">{text("openingSettings")}</section>}>
     <WorkspaceSettings v={v} inWindow={desktop} composed={Boolean(grid)} views={variant.ui} personalLayout={<WorkspacePersonalMenu model={personal} variant={screen} regions={requestedRegions}/>}/>
  </Suspense>
 </SettingsErrorBoundary></WorkspaceDesktopWindow>}
 {!v.activeSettingsPage && grid?.cells.has('settings') && <div className="workspace-grid-empty"><button type="button" onClick={()=>openSettings()}>{text("openSettings")}</button></div>}
 </WorkspaceSurfaceSlot>
<WorkspaceSurfaceSlot grid={grid} name="applications">
{(v.activeAppTab||workspacePreviews.length>0) ? (<WorkspaceAppAppearance.Provider value={appearance.app}><WorkspaceApps v={v} views={variant.ui} onCompose={composeFromApp}
   desktop={desktop?{stage,windows,showChat:showAgentWindow,views:variant.ui}:undefined}
   composedVisible={grid?grid.cells.has('applications'):undefined}
   onShowChat={grid?()=>showAgentWindow():undefined} onShowDirectory={grid?toggleSidebar:undefined}
   onShowInspector={grid?showInspector:undefined}/></WorkspaceAppAppearance.Provider>) : (null)}
{!v.activeAppTab && !workspacePreviews.length && grid?.cells.has('applications') && <div className="workspace-grid-empty"><p>{text("noOpenApps")}</p><button type="button" onClick={toggleSidebar}>{text("openAppDirectory")}</button></div>}
</WorkspaceSurfaceSlot>
{(v.isExclusiveApp && !v.activeAppTab) ? (<section role="status"
className={cx("exclusive-app-start")}><p >{v.appLaunchError || (v.appLaunchLoading ? text("openingApp") : text("appUnavailable"))}
</p>
{(!v.appLaunchLoading) ? (<button type="button"
onClick={() => { void v.loadBootstrap(); }}>{text("reopenAction")}
</button>) : (null)}
</section>) : (null)}
{(!desktop && !grid && !v.activeSettingsPage && !v.isMobileLayout && (companion ? !v.isAppDrawerMode && (v.isChatDrawerOpen || v.isRightPanelVisible) : v.isRightPanelVisible)) ? (<div role="separator"
aria-label={text("resizeRightSidebar")}
onPointerDown={event => { event.stopPropagation();v.startColumnResize('right', (event as unknown as PointerEvent)); }}
className={cx("column-resizer right-panel-resizer")} />) : (null)}
{(!desktop && !grid && v.isRightPanelBackdropVisible) ? (<button type="button"
aria-label={text("hideRightSidebar")}
onClick={() => { v.closeRightPanel(); }}
className={cx("right-panel-backdrop")} />) : (null)}
{(companion && !v.activeSettingsPage && v.isAppDrawerMode && v.isChatDrawerOpen) ? (<button type="button"
aria-label={text("hideConversation")}
onClick={() => { v.closeChatDrawer(); }}
className={cx("chat-drawer-backdrop")} />) : (null)}
{!desktop&&<WorkspaceSurfaceSlot grid={grid} name="inspector">
{grid?.cells.has('inspector')&&!v.isRightPanelVisible&&<div className="workspace-grid-empty">{text("noContent")}</div>}
<aside aria-label={text("auxiliary")}
className={cx("right-panel with-tabs",{ 'app-aux-drawer': companion && v.isAppDrawerMode })}
style={{ display: ((grid||!v.activeSettingsPage) && v.isRightPanelVisible && (!companion || v.rightPanelTab !== 'chat')) ? undefined : 'none' }}><WorkspaceInspectorLayout views={variant.ui} activeTab={auxPreview?.id??inspectorTab}
showChat={companion} showReview={reviewOpened}
panels={inspectorTabs} onCloseTab={closeInspectorTab}
onSelect={selectInspectorTab}
onClose={v.closeRightPanel}>
{auxPreview?<PreviewSlot model={v.previews} tab={auxPreview} showClose={false}/>:<WorkspaceInspectorContent v={v} visible={v.isRightPanelVisible} activeTab={inspectorTab}/>}
</WorkspaceInspectorLayout>
</aside>
</WorkspaceSurfaceSlot>}
{v.previews.tabs.map(tab=>tab.lease&&<PreviewFrame key={tab.lease.token} model={v.previews} tab={tab}/>)}
{tasks && variant.ui && <WorkspaceDesktopDock views={variant.ui} windows={windows} mode={tasks.display} items={tasks.items} rules={rules} tabs={v.appTabs} apps={v.availableApps} opening={v.openingAppKey}
  previewTasks={workspacePreviews.map(tab=>({key:tab.id,fields:{type:"action",kind:"windows",name:tab.file.name,label:tab.file.name,icon:tab.icon,active:windows.frame(tab.id).front,running:true},invoke:()=>v.previews.focus(tab.id)}))}
  pinnedKeys={v.pinnedAppKeys} togglePin={v.togglePinnedApp} preferencesError={Boolean(v.appPreferencesError)}
  securityPending={v.securityPendingCount} chatTitle={chatTitle} chatName={chatName} agentOpen={agentOpen} chatDocked={auxiliary.docked}
  chatInAuxiliary={chatInAuxiliary} auxiliaryOpen={auxiliaryOpen} toggleAuxiliary={toggleAuxiliary} hasAgentRail={Boolean(desktopAgentRail)}
  settingsOpen={Boolean(v.activeSettingsPage)} openApp={openApp}
  openAgent={showAgentWindow} openSettings={openSettings} approvalEntryRef={setApprovalEntry} openApprovals={()=>openApprovals(approvalEntry)}/>}
</div>
{navigation('bottom')}
</main></PreviewSlotContext.Provider></WorkspaceThemeDataProvider>))}
{standaloneNavigation && variant.ui && bottomNavigation && <StandaloneBottomBar views={variant.ui} panel={bottomNavigation} apps={v.pinnedApps} availableApps={v.availableApps}
pinnedKeys={v.pinnedAppKeys}
onTogglePin={v.togglePinnedApp}
activeApp={v.activeSettingsPage ? undefined : v.activeAppTab?.definition}
activeKey={v.activeSettingsPage ? '' : v.activeAppKey}
sidebarOpen={v.isSidebarOpen}
showClose={v.hasWorkspacePage}
closeLabel={v.activeSettingsPage ? text("close") : text("closeCurrentApp")}
showChat={!v.activeSettingsPage && v.hasWorkspaceContent}
chatOpen={v.isChatDrawerOpen}
onOpenSidebar={v.openStandaloneSidebar}
onOpenSettings={openSettings}
onOpenApp={event => { void v.openApp(event); }}
onCloseApp={v.closeStandalonePage}
onOpenChat={v.openStandaloneChat} />}
{(v.closeConfirmAppKey) ? (<DialogFrame footer={<><button type="button"
onClick={() => { v.closeConfirmAppKey = ''; }}>{text("returnToApp")}
</button>
<button type="button"
disabled={v.appBusy}
onClick={() => { void v.confirmAppAction(); }}
className={cx("manager-danger")}>{text(v.appConfirmAction === 'close' ? "discardAndCloseApp" : v.appConfirmAction === 'refresh' ? "discardAndRefreshApp" : "discardAndReloadApp")}
</button>
</>}
title={text("appHasUnsavedChanges")}
onClose={() => { v.closeConfirmAppKey = ''; }}>{text(v.appConfirmAction === 'close' ? "discardAndCloseAppHint" : v.appConfirmAction === 'refresh' ? "discardAndRefreshAppHint" : "discardAndReloadAppHint")}
</DialogFrame>) : (null)}
{(v.clearAppSessionConfirm) ? (<DialogFrame footer={<><button type="button"
onClick={() => { v.clearAppSessionConfirm = false; }}>{text("cancel")}
</button>
<button type="button"
disabled={v.clearingAppSession || v.isStreaming || v.isSubmittingPrompt}
onClick={() => { void v.clearAppSession(); }}
className={cx("manager-danger")}>{v.clearingAppSession ? text("clearingConversation") : text("clearConversation")}
</button>
</>}
title={text("clearConversationConfirm")}
onClose={() => { v.clearAppSessionConfirm = false; }}>{text("clearConversationHint")}
</DialogFrame>) : (null)}
{(v.appDetails) ? (<AppDetailsDialog details={v.appDetails}
onClose={() => { v.appDetails = null; }} />) : (null)}
{(v.activeAppSharePrompt) ? (<AppShareSheet prompt={v.activeAppSharePrompt}
onSelect={v.selectAppShareTarget}
onClose={v.closeAppShare} />) : (null)}
{(v.fileOpenError) ? (<DialogFrame footer={<>{(v.failedDocument) ? (<button type="button"
onClick={() => { void v.chooseDocumentApp(); }}>{text("chooseAnotherApp")}
</button>) : (null)}
<button type="button"
onClick={() => { v.fileOpenError = '';
v.failedDocument = undefined; }}>{text("closeAction")}
</button>
</>}
title={text("fileOperationIncomplete")}
onClose={() => { v.fileOpenError = '';
v.failedDocument = undefined; }}><p role="alert">{v.fileOpenError}
</p>
</DialogFrame>) : (null)}
{(v.activeDialog) ? (<DialogFrame footer={<><><button type="button"
onClick={() => { v.closeDialog(); }}>{text("cancel")}
</button>
{(v.activeDialog === 'newSession') ? (<button type="button"
onClick={() => { void v.createNewSession(); }}
className={cx("primary")}>{text("newAction")}
</button>) : ((v.activeDialog === 'compact') ? (<button type="button"
onClick={() => { void v.compactSession(); }}
className={cx("primary")}>{text("summarize")}
</button>) : ((v.activeDialog === 'fork') ? (<button type="button"
onClick={() => { void v.cloneSession(); }}
className={cx("primary")}>{text("cloneCurrent")}
</button>) : (<button type="button"
onClick={() => { v.closeDialog(); }}
className={cx("primary")}>{text("confirmAction")}
</button>)))}
</>
</>}
key={v.activeDialog}
title={v.activeDialog === 'fork' ? text("forkFromMessageTitle") : v.activeDialog === 'newSession' ? text("startBlankConversation") : text("summarizeConversation")}
onClose={v.closeDialog}>{(v.activeDialog === 'fork') ? (<>{(v.forkMessages.length > 0) ? (<div className={cx("fork-list")}>{(v.forkMessages).map((message) => (<button key={message.entryId}
type="button"
onClick={() => { void v.forkFromMessage(message.entryId); }}
className={cx("fork-list-item")}><strong >{text("forkFromHere")}
</strong>
<span >{message.text}
</span>
</button>))}
</div>) : (<div className={cx("dialog-empty")}><strong >{text("noMessagesToFork")}
</strong>
<span >{text("branchNeedsUserMessage")}
</span>
</div>)}
</>) : ((v.activeDialog === 'compact') ? (<p >{text("summarizeConversationHint")}
</p>) : (<p >{text("newConversationConfigHint")}
</p>))}
<><div className={cx("list-row")}><strong >{text("projectLabel")}
</strong>
<span >{v.activeProject.name}
</span>
</div>
<div className={cx("list-row")}><strong >{text("filesystemPath")}
</strong>
<span >{projectLocationLabel(v.activeProject, projectPicker.activeExecutionMode)}
</span>
</div>
</>
</DialogFrame>) : (null)}
{(v.pendingSettingsLeave) ? (<DialogFrame footer={<><button type="button"
onClick={() => { v.settleSettingsLeave(false); }}>{text("keepEditing")}
</button>
<button type="button"
onClick={() => { v.settleSettingsLeave(true); }}
className={cx("manager-danger")}>{text("discardAndLeave")}
</button>
</>}
title={text("unsavedSettings")}
onClose={() => { v.settleSettingsLeave(false); }}><p >{text("unsavedSettingsHint")}
</p>
</DialogFrame>) : (null)}
{(v.pendingModelNavigation) ? (<DialogFrame footer={<><button type="button"
disabled={v.isSavingModelProvider}
onClick={() => { v.cancelModelProviderNavigation(); }}>{text("keepEditing")}
</button>
<button type="button"
disabled={v.isSavingModelProvider}
onClick={() => { void v.confirmModelProviderNavigation(false); }}>{text("discardAndContinue")}
</button>
<button type="button"
disabled={v.isSavingModelProvider}
onClick={() => { void v.confirmModelProviderNavigation(true); }}
className={cx("primary")}>{v.isSavingModelProvider ? text("savingLabel") : text("saveAndContinue")}
</button>
</>}
title={text("unsavedModels")}
panelClass="model-navigation-confirm-dialog"
onClose={v.cancelModelProviderNavigation}><p >{text("unsavedModelsHint")}
</p>
{(v.modelSaveStatus?.tone === "error") ? (<p role="alert"
className={cx("dialog-status error")}>{text(v.modelSaveStatus.key, v.modelSaveStatus.args)}
</p>) : (null)}
</DialogFrame>) : (null)}
{(v.uninstallRequest) ? (<ExtensionUninstallDialog request={v.uninstallRequest}
onClose={() => { v.uninstallRequest = null; }}
onCompleted={v.handleUninstallCompleted} />) : (null)}
{(v.isComposerPopoverOpen) ? (<ComposerPopover anchor={v.composerPopoverAnchor}
mobile={v.isMobileLayout}
dark={v.isDarkMode}
label={v.isModelDropdownOpen ? text("switchModel") : v.isThinkingDropdownOpen ? text("thinkingLevelUi") : v.isCapabilityQuickOpen ? text("toolModels") : text("selectSkillOrCapability")}
width={v.isCapabilityPickerOpen || v.isCapabilityQuickOpen ? 420 : 360}
mode={v.isModelDropdownOpen ? 'model' : v.isThinkingDropdownOpen ? 'thinking' : v.isCapabilityQuickOpen ? 'capability-quick' : 'capability-picker'}
models={v.models}
sendModelId={v.sendModel.id}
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
aria-label={text("imageViewer")}
onClick={event => { if(event.target!==event.currentTarget)return;v.closeImageViewer(); }}
className={cx("image-viewer",{ dark: v.isDarkMode })}><header className={cx("image-viewer-toolbar")}><div className={cx("image-viewer-info")}><strong title={imageViewer.name}>{imageViewer.name}
</strong>
{(v.imageViewerMeta) ? (<span >{v.imageViewerMeta}
</span>) : (null)}
{(imageViewer.path) ? (<span title={imageViewer.path}
className={cx("image-viewer-path")}>{imageViewer.path}
</span>) : (null)}
</div>
<div className={cx("image-viewer-actions")}>{!imageViewer.failed && <><button type="button"
title={text("zoomOut")}
aria-label={text("zoomOut")}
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
title={text("zoomIn")}
aria-label={text("zoomIn")}
onClick={() => { v.zoomImageViewer(1.2); }}><svg viewBox="0 0 24 24"
aria-hidden="true"><circle cx="11"
cy="11"
r="7" />
<path d="m20 20-4-4M11 8v6M8 11h6" />
</svg>
</button>
<button type="button"
title={text("fitWindow")}
aria-label={text("fitWindow")}
onClick={() => { v.fitImageViewer(); }}><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5" />
</svg>
</button>
<button type="button"
title={text("actualSize")}
aria-label={text("actualSize")}
onClick={() => { v.showImageAtActualSize(); }}
className={cx("image-viewer-actual")}>{"1:1"}
</button>
<a href={imageViewer.downloadUrl}
download={imageViewer.name}
title={text("download")}
aria-label={text("download")}><svg viewBox="0 0 24 24"
aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
</svg>
</a></>}
<button type="button"
title={text("closeAction")}
aria-label={text("closeAction")}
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
className={cx("image-viewer-viewport")}><div className={cx("image-viewer-canvas")}>{imageViewer.failed
? <span role="status">{text("chatImageUnavailable", { name: imageViewer.name })}</span> : <img key={imageViewer.src}
ref={workspaceRef(v,"imageViewerImage")}
src={imageViewer.src}
alt={imageViewer.name}
draggable="false"
onLoad={event => { v.handleImageViewerLoad((event as unknown as Event)); }}
onError={() => { if (v.imageViewer?.src === imageViewer.src) v.imageViewer = { ...imageViewer, failed: true }; }}
style={v.imageViewerStyle} />}
</div>
</div>
</div>) : (null)}
</>, document.body)}
</div>
</WorkspaceThemeTextProvider></AppArtworkProvider>;
});
import { OwnerRecoveryHelp } from './OwnerRecoveryHelp';
