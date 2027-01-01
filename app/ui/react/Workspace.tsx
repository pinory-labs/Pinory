import {observer} from 'mobx-react-lite';
import type {WorkspaceView} from '../app/workspace-controller';
import {createPortal} from 'react-dom';
import {HostApprovalDialog, ApprovalReminder} from './HostApprovalDialog';
import {clsx as cx} from 'clsx';
import {workspaceRef} from './workspace-bindings';
import {ConnectedSecurityApprovalPanel,ConnectedUserInputDialog,ConnectedPlatformCenter,SecretApprovalDialog,RightPanelTabs,DialogFrame,AppDetailsDialog,AppShareSheet,ExtensionUninstallDialog,ComposerPopover} from './workspace-components';
import {WorkspaceSidebar,WorkspaceSessionEditor,type WorkspaceSidebarProps} from './WorkspaceSidebar';
import {ProjectPicker,type ProjectPickerProps} from './ProjectPicker';
import {WorkspaceChat} from './WorkspaceChat';
import {ThemeProcesses} from './theme-processes';
import {AuthBrand} from './AuthBrand';
import {workspaceChatVisible} from '../app/workspace-view';
import {watchWorkspaceUpdates} from '../app/workspace-updates';
import {lazy,Suspense,useEffect,useEffectEvent,useLayoutEffect,useMemo,useRef,useState} from 'react';
const WorkspaceSettings=lazy(()=>import('./WorkspaceSettings').then(module=>({default:module.WorkspaceSettings})));
import {WorkspaceApps,WorkspaceTabs} from './WorkspaceApps';
import {WorkspaceFrontend,hasTrustedChrome} from './WorkspaceFrontend';
import {PreviewFrame,PreviewSlot,PreviewSlots,PreviewSlotContext} from './DocumentPreview';
import {projectLocationLabel} from '../app/project-location.ts';
import {defaultExecutionMode,type ExecutionMode} from '../../shared/execution-mode.ts';
import type {BotCard} from '../../shared/bots';
import {BotConversation,type BotComposerHandle} from './BotConversation';
import {useBotDirectory} from './useBotDirectory';
import {useBotSessions} from './useBotSessions';
import {builtinWorkspaceThemes,resolveWorkspaceThemeVariant,type WorkspacePreset} from '../../shared/workspace-presentation';
import {type WorkspaceTheme,type WorkspaceThemePreferences} from '../../../resources/extension-runtime/workspace-theme';
import {fallbackUiColors} from '../../shared/ui-theme';
import {applyDocumentTheme} from '../app/theme-preference';
import {SettingsErrorBoundary} from './SettingsErrorBoundary';
import {resolveWorkspaceAppearance,WorkspaceAppAppearance} from './workspace-appearance';
import type {WorkspaceNavigationModel} from './WorkspaceFrontend';
import {WorkspaceInspectorLayout} from './WorkspacePanelNavigation';
import {WorkspaceInspectorContent} from './WorkspaceInspectorContent';
import {useWorkspaceThemeImage,type LoadWorkspaceResource,type WorkspaceResourceError} from './useWorkspaceThemeResources';
import {WorkspaceThemeDataProvider} from './useWorkspaceThemeData';
import {WorkspaceThemeTextProvider} from './workspace-theme-text';
import {AppArtworkProvider} from './WorkspaceIcon';
import type {WorkspaceThemeDataTransport} from '../app/workspace-presentation';
import {BootScreen,StartupError} from './BootScreen';
import {agentPickerEntries,agentPickerKey,botPickerKey} from '../app/agent-picker-entries';
import {createClientId} from '../app/client-id';
import {usePinnedWorkspaceSessions,useWorkspacePersonalLayout} from './WorkspacePersonalMenu';
import {useTrustedUiText,useUiText} from '../app/interface-messages';
import {settingsContentView, themeSurfaceOwner} from './workspace-theme-surfaces';

export const Workspace=observer(function Workspace({v,preset='standard',theme=builtinWorkspaceThemes[preset],preferences,presentationProject,loadResource,themeData,onResourceError,onPresented,onActiveProjectChange,hostReachable=true}:
  {v:WorkspaceView;preset?:WorkspacePreset;theme?:WorkspaceTheme;preferences?:WorkspaceThemePreferences;loadResource?:LoadWorkspaceResource;
    themeData?:WorkspaceThemeDataTransport;presentationProject?:string;onResourceError?:(kind:WorkspaceResourceError)=>void;onPresented?:()=>void;
    onActiveProjectChange?:(projectId:string,mode:ExecutionMode)=>void;hostReachable?:boolean}) {
const text=useUiText();
const trustedText=useTrustedUiText();
const surface=useRef<HTMLElement>(null);
const isNarrow=v.isMobileLayout;
const [directoryMenu,setDirectoryMenu]=useState<'agents'|'projects'>('agents');
const requestView=useRef<((id:string,action?:"show"|"dismiss")=>void) | undefined>(undefined);
const variant=useMemo(()=>resolveWorkspaceThemeVariant(theme,isNarrow,preferences),[theme,isNarrow,preferences]);
const {mode,colors:overrides}=variant;
const baseColors=fallbackUiColors[mode];
const appearance=useMemo(()=>resolveWorkspaceAppearance(mode,baseColors,overrides),[mode,baseColors,overrides]);
const userId=v.authStatus?.user?.userId;
const presentationReady=v.isExclusiveApp || presentationProject===v.activeProjectId;
const activeMode=v.activeProject.executionMode ?? defaultExecutionMode;
const processes=useMemo(()=>new ThemeProcesses(v.activeProjectId),[v.activeProjectId]);
useEffect(()=>()=>processes.dispose(),[processes]);
useEffect(()=>{
  if(!v.isExclusiveApp && (v.activeProjectId || v.bootstrapState.status==="ready"))onActiveProjectChange?.(v.activeProjectId,activeMode);
},[v.activeProjectId,activeMode,v.bootstrapState.status,v.isExclusiveApp,onActiveProjectChange]);
const workspaceScope=JSON.stringify([userId,v.activeProjectId]);
const frontendScope=useMemo(()=>({workspaceScope,loadResource}),[workspaceScope,loadResource]);
const [readyFrontend,setReadyFrontend]=useState<typeof frontendScope>();
const [frontendFailure,setFrontendFailure]=useState<{scope:typeof frontendScope;transient:boolean}>();
const [visible,setVisible]=useState<ReadonlySet<string>>(()=>new Set());
const frontendFailed=frontendFailure?.scope===frontendScope;
const web=Boolean(!v.isExclusiveApp&&loadResource&&!frontendFailed);
const themeDirectory=web&&theme.frontend.navigation?.includes('directory')&&(theme!==builtinWorkspaceThemes.desktop||isNarrow);
useEffect(()=>{
  if(hostReachable)setFrontendFailure(failure=>failure?.transient?undefined:failure);
},[hostReachable]);
useLayoutEffect(()=>{
  v.setPresentationMode(mode);
  applyDocumentTheme(mode,appearance.colors);
},[v,mode,appearance.colors]);
const previewSlots=useMemo(()=>new PreviewSlots(),[workspaceScope]);
const previewSelection=v.previews.selection;
const workspacePreviews=v.previews.tabs.filter(t=>t.placement==="workspace");
const auxPreview=v.previews.tabs.find(t=>t.id===v.previews.auxiliary);
const inspectorTabs=[...v.rightExtensionPanels,...v.previews.tabs.filter(t=>t.placement==="auxiliary").map(t=>({key:t.id,label:t.file.name,extensionName:v.apps.find(a=>a.key===t.key)?.label??"",kind:"preview" as const,icon:t.icon}))];
const tabbed=web&&visible.has("tabs");
// The built-in phone drawers pair chat with the inspector even without a host App tab strip.
const phoneCompanion=web&&isNarrow&&!v.isMobileAppImmersive&&hasTrustedChrome(theme)
  &&(v.isStandaloneNavigationVisible||theme===builtinWorkspaceThemes.desktop)
  &&(visible.has("applications")||[...visible].some(id=>id.startsWith("app:")));
const companion=web?tabbed||phoneCompanion:v.hasWorkspaceContent;
const dockedInspector=!web&&!v.activeSettingsPage&&!isNarrow&&(companion
  ? !v.isAppDrawerMode&&(v.isChatDrawerOpen||v.isRightPanelVisible) : v.isRightPanelVisible);
const openReviewTab=()=>{v.selectRightPanelTab("review");requestView.current?.("inspector");};
const closeInspectorTab=(tab:string)=>{
  if(v.previews.tabs.some(item=>item.id===tab)){
    const wasSelected=v.previews.auxiliary===tab;
    v.previews.close(tab);
    if(!wasSelected||v.previews.auxiliary)return;
  }else if(tab==="review"){
    const wasSelected=inspectorTab==="review"&&!auxPreview;
    v.dismissReviewTab();
    if(!wasSelected)return;
  }else return;
  if(companion){v.selectRightPanelTab("chat");return;}
  const nextPreview=v.previews.tabs.find(item=>item.placement==="auxiliary");
  if(nextPreview){v.previews.focus(nextPreview.id);return;}
  if(tab!=="review"&&reviewOpened){openReviewTab();return;}
  const nextExtension=v.rightExtensionPanels[0]?.key;
  if(nextExtension){
    v.selectRightPanelTab(nextExtension);
    return;
  }
  v.closeRightPanel();
};
const selectInspectorTab=(tab:string)=>{
  if(tab==="review"){openReviewTab();return;}
  if(v.previews.tabs.some(t=>t.id===tab)){v.previews.focus(tab);return;}
  v.previews.auxiliary="";v.selectRightPanelTab(tab);
};
const presentPreview=useEffectEvent(({placement}:NonNullable<typeof previewSelection>)=>{
  if(placement==="auxiliary")v.selectRightPanelTab("");
  else {
    // The first workspace preview creates the tab strip. Its old visibility
    // cannot determine which panel should replace the auxiliary preview.
    v.selectRightPanelTab("chat");
    if(v.isMobileLayout)v.closeRightPanel();
  }
  requestView.current?.(placement==="auxiliary"?"inspector":"applications");
});
useLayoutEffect(()=>{
  if(previewSelection && v.previews[previewSelection.placement]===previewSelection.id)presentPreview(previewSelection);
},[previewSelection]);
const showAgentWindow=()=>{
  if(v.isMobileLayout)v.closeSidebarDrawer();
  if(v.isMobileAppImmersive)v.openImmersiveAppChat();
  else {
    if(companion || v.isMobileLayout && v.hasWorkspaceContent)v.selectRightPanelTab("chat");
    requestView.current?.("conversation");
  }
};
const openApp:WorkspaceNavigationModel['openApp']=async app=>{
  const project=v.activeProjectId;
  if(!await v.openApp(app)||v.activeProjectId!==project||v.activeAppKey!==app.key)return false;
  requestView.current?.("applications");
  return true;
};
const openSettings=(page?:Parameters<typeof v.openSettingsPage>[0])=>{void (page?v.openSettingsPage(page):v.openSettings());};
const sidebarOpen=web?visible.has("directory"):v.isSidebarOpen;
const toggleSidebar=()=>{v.toggleSidebar();requestView.current?.("directory");};
const openInspector=()=>{
  if(auxPreview){v.selectRightPanelTab("");return;}
  const tool=v.rightExtensionPanels.find(panel=>panel.key===v.rightPanelTab);
  if(tool){v.selectRightPanelTab(tool.key);return;}
  if(v.reviewTabOpen){v.selectRightPanelTab("review");return;}
  const preview=v.previews.tabs.find(tab=>tab.placement==="auxiliary");
  if(preview){v.previews.focus(preview.id);v.selectRightPanelTab("");return;}
  v.selectRightPanelTab(v.rightExtensionPanels[0]?.key??"");
};
const showInspector=()=>{
  if(v.isRightPanelVisible)v.closeRightPanel();
  else openInspector();
};
const immersive=v.isMobileAppImmersive&&!v.activeSettingsPage;
const chatVisible=web?[...visible].some(id=>themeSurfaceOwner(id)==="conversation"):workspaceChatVisible(v);
const drawerOpen=web&&(visible.has("directory-backdrop")||visible.has("inspector-backdrop"));
const themedSettings=web&&visible.has(settingsContentView);
const settingsVisible=web?themedSettings||visible.has("settings"):Boolean(v.activeSettingsPage);
const hasSignedInWorkspace=!v.isAuthChecking&&!!v.authStatus&&(!v.authRequired||v.authAuthenticated);
const useThemeResources=presentationReady&&hasSignedInWorkspace&&!v.isExclusiveApp;
const resources=useWorkspaceThemeImage(useThemeResources?variant.wallpaper:undefined,loadResource);
const wallpaperUrl=resources.value;
useEffect(()=>{
  if(resources.failed!==undefined)onResourceError?.(resources.failed?"wallpaper":"temporary");
},[resources.failed,onResourceError]);
useLayoutEffect(()=>{
  const node=surface.current;
  if(!presentationReady||!node||!onPresented||!resources.ready||frontendFailed||web&&readyFrontend!==frontendScope)return;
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
},[hasSignedInWorkspace,frontendScope,frontendFailed,preferences,presentationReady,v.isMobileLayout,onPresented,resources.ready,web,readyFrontend]);
const {imageViewer}=v;
const [botSelection,setBotSelection]=useState<{projectId:string;userId?:string;bot:BotCard;initialSession?:string}>();
const authenticated=Boolean(!v.isAuthChecking && v.authAuthenticated);
const managedLogin=v.authStatus?.loginMode === "managed";
const policy=v.agentWorkspace.shellPolicy;
useEffect(()=>{
  const catalogProject = v.isExclusiveApp ? "" : v.activeProjectId;
  if (!authenticated || !catalogProject && !managedLogin) return;
  return watchWorkspaceUpdates(catalogProject, {
    policy: managedLogin ? v.agentWorkspace.receiveShellPolicy : undefined,
    appCatalog: v.observeAppCatalog,
  });
},[authenticated,managedLogin,userId,v.activeProjectId,v.isExclusiveApp,v.agentWorkspace,v.observeAppCatalog]);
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
const companionTabs=companion && (!phoneCompanion||inspectorTabs.length>0||reviewOpened) && <RightPanelTabs activeTab="chat" showChat showReview={reviewOpened}
  panels={inspectorTabs} closableTabs={["review",...v.previews.tabs.filter(t=>t.placement==="auxiliary").map(t=>t.id)]}
  onSelect={selectInspectorTab} onCloseTab={closeInspectorTab} onClose={v.closeRightPanel}/>;
const mayReview=!v.isAuthChecking&&(!v.authRequired||v.authAuthenticated);
const pending=v.securitySnapshot.approvals;
const foreground=pending.filter(({deferred,request})=>!deferred&&request.interactive!==false&&
  (!request.principal.sessionId||request.principal.sessionId===v.activeSessionId)).map(item=>item.id);
const [review,setReview]=useState<{scope:string;ids:string[];origin:HTMLElement|null}>();

const openApprovals=(origin:HTMLElement|null)=>setReview({scope:workspaceScope,ids:pending.map(item=>item.id),origin});
const reviewing=review?.scope===workspaceScope&&pending.some(item=>review.ids.includes(item.id));
const reviewIds=foreground.length?foreground:reviewing?review!.ids:[];
const showApproval=mayReview&&reviewIds.length>0&&!v.secretApprovalRequest;
const personal=useWorkspacePersonalLayout(authenticated&&!v.isExclusiveApp?userId:undefined,v.activeProjectId);
const ownerKey=bot?botPickerKey(bot):agentPickerKey(v.agentWorkspace.activeId);
const botSessions=useBotSessions(v.activeProjectId,userId,bot,bot?botSelection?.initialSession:undefined,"",
  (id,title)=>{if(title===undefined)personal.pin(ownerKey,id,false);});
const focusBotSession=useRef<string>(undefined);
const botComposer=useRef<BotComposerHandle>(null);
const composeFromApp=(text:string)=>{
  showAgentWindow();
  if (!bot) { v.composeFromApp(text); return; }
  botComposer.current?.append(text);
};
const agentSelection=useRef(0);
const showAgent=()=>{agentSelection.current++;setBotSelection(undefined);};
const openBot=async (target:BotCard, session?:string|null)=>{
  const request=++agentSelection.current, projectId=v.activeProjectId;
  if (v.activeSettingsPage && !await v.closeSettingsPage()) return false;
  if(request!==agentSelection.current||v.activeProjectId!==projectId||v.authStatus?.user?.userId!==userId)return false;
  const initialSession=session===null?createClientId():session;
  if(session===null)focusBotSession.current=initialSession;
  setBotSelection({projectId,userId,bot:target,initialSession});
  v.closeSidebarDrawer();
  showAgentWindow();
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
const openBotSession=async (id?:string)=>{
  if (!bot || (v.activeSettingsPage && !await v.closeSettingsPage())) return false;
  v.closeSidebarDrawer();
  showAgentWindow();
  if(id) botSessions.select(id);
  else focusBotSession.current=botSessions.create();
  return true;
};
const scopeSessions=bot?botSessions.sessions:v.projectSessionsDirectory;
const pinnedSessions=usePinnedWorkspaceSessions(personal.value.pins,ownerKey,scopeSessions);
const currentSession=bot?botSessions.active:v.activeSessionId;
const sessionPins={pinnedSessions,pinError:personal.error,onTogglePin:personal.available?(id:string,pinned:boolean)=>{
  const complete=bot?!botSessions.loading&&!botSessions.error&&!botSessions.loadMore
    : v.agentWorkspace.projectId===v.activeProjectId&&!v.agentWorkspace.loading;
  personal.pin(ownerKey,id,pinned,complete?scopeSessions:undefined);
}:undefined};
const navigationAgents=web ? agentPickerEntries(v.agentWorkspace.agents,botDirectory.own,botDirectory.external) : [];
const removeEntry:WorkspaceNavigationModel["removeEntry"]=async entry=>{
  const projectId=v.activeProjectId;
  if (entry.bot) {
    const result=await botDirectory.remove(entry.bot);
    // A shortcut can be restored with its pins. Only a permanent removal forgets them.
    if (result.deleted) personal.forget(entry.key);
    setBotSelection(current=>current && current.projectId===projectId && current.userId===userId &&
      botPickerKey(current.bot)===entry.key ? undefined : current);
  } else {
    const controller=v.agentWorkspace;
    if (controller.agents.length<=1 || !controller.agents.some(item=>item.id===entry.agent.id)) return false;
    await controller.remove(entry.agent.id);
    personal.forget(entry.key);
  }
  return true;
};
const refreshWorkspace=async ()=>{
  if (!v.canRefreshWorkspace) return false;
  botDirectory.refresh();
  if (bot) botSessions.refresh();
  await v.refreshAll();
  return true;
};
const navigationModel:WorkspaceNavigationModel={
  inspectorAvailable:inspectorTabs.length>0||reviewOpened,openInspector,
  inspectorTabs,inspectorTab:auxPreview?.id??inspectorTab,reviewOpened,selectInspectorTab,closeInspectorTab,
  openApprovals:()=>openApprovals(null),openReviewTab,showApproval,
  personal,botDirectory,botSessions,openBot,showAgent,removeEntry,refreshWorkspace,
  projects:v.projects,activeProject:v.activeProjectId,applications:{available:v.availableApps},openApp,
  showChat:showAgentWindow,
  showSettings:()=>openSettings(),
  agents:navigationAgents,activeAgent:bot?botPickerKey(bot):agentPickerKey(v.agentWorkspace.activeId),
  openAgent:async (entry,session)=>{
    if(entry.bot) return entry.key===ownerKey && session!==undefined ? openBotSession(session??undefined) : openBot(entry.bot,session);
    else {
      const request=++agentSelection.current,project=v.activeProjectId;
      if(v.activeSettingsPage && !await v.closeSettingsPage())return false;
      if(request!==agentSelection.current||v.activeProjectId!==project||v.authStatus?.user?.userId!==userId)return false;
      const present=()=>{
        if(request!==agentSelection.current||v.activeProjectId!==project||v.authStatus?.user?.userId!==userId||
           v.agentWorkspace.activeId!==entry.agent.id || session && v.activeSessionId!==session)return false;
        showAgent();showAgentWindow();
        return true;
      };
      if(entry.agent.id!==v.agentWorkspace.activeId)await v.agentWorkspace.select(entry.agent.id,session);
      else if(session===null)await v.createNewSession();
      else if(session && session!==v.activeSessionId && v.projectSessionsDirectory.some(item=>item.id===session)) {
        let opened=false;
        await v.selectSession(session,isNarrow?()=>{opened=present();}:undefined);
        if(opened)return true;
      }
      return present();
    }
  },
  openProject:async id=>{
    if(id===v.activeProjectId)return true;
    await v.selectProject(id);
    if(v.activeProjectId!==id)return false;
    showAgent();
    return true;
  },
  sessions:bot?botSessions.sessions:v.visibleSessions,activeSession:currentSession,
};
const projectPicker={
  agentWorkspace:v.agentWorkspace,activeProject:v.activeProject,activeProjectId:v.activeProjectId,activeExecutionMode:activeMode,
  projects:v.projects,canManageProjects:v.canManageProjects,isProjectMenuOpen:v.isProjectMenuOpen,isCustomProjectOpen:v.isCustomProjectOpen,
  editingProjectId:v.editingProjectId,deletingProjectId:v.deletingProjectId,projectNameDraft:v.projectNameDraft,newProjectName:v.newProjectName,
  customProjectPath:v.customProjectPath,customProjectMode:v.customProjectMode,customProjectError:v.customProjectError,
  isCreatingDefaultProject:v.isCreatingDefaultProject,activeBot:bot,botDirectory,onOpenBot:target=>void openBot(target),onOpenAgent:showAgent,
  removeEntry,
  onProjectPicker:workspaceRef(v,"projectPicker"),onCustomProjectInput:workspaceRef(v,"customProjectInput"),onToggleMenu:v.toggleProjectMenu,
  onSelectProject:id=>{showAgent();void v.selectProject(id);},
  onStartRename:v.startRenameProject,onProjectNameDraftChange:value=>{v.projectNameDraft=value;},
  onApplyRename:()=>{void v.applyRenameProject();},onCancelRename:v.cancelRenameProject,
  onStartDelete:v.startDeleteProject,onConfirmDelete:v.confirmDeleteProject,onCancelDelete:v.cancelDeleteProject,
  onOpenDefaultProject:v.openDefaultProject,onOpenCustomProject:v.openCustomProject,onCancelCustomProject:v.cancelCustomProject,
  onNewProjectNameChange:value=>{v.newProjectName=value;},onCustomProjectPathChange:value=>{v.customProjectPath=value;},
  onApplyCustomProject:()=>{void v.applyCustomProject();},
} satisfies ProjectPickerProps;
const sidebarProps={
open:sidebarOpen,
backdropVisible:!web&&v.isSidebarBackdropVisible,
mobile:v.isMobileLayout,
refreshing:v.isRefreshingAll,
canRefresh:v.canRefreshWorkspace,
refreshDone:v.refreshAllDone,
securityPendingCount:v.securityPendingCount,
project:projectPicker,
sessions:bot ? {
  sessions: botSessions.sessions, ...sessionPins, activeSessionId: botSessions.active, loading: botSessions.loading, error: botSessions.error, notice: botSessions.notice,
  loadMore: botSessions.loadMore, moreLoading: botSessions.moreLoading, onSelect: id=>void openBotSession(id), editing: botSessions.editing,
} : {
  sessions: v.visibleSessions, ...sessionPins, activeSessionId: v.activeSessionId, collapsedSessionIds: v.collapsedSessionIds,
  hasSessionChildren: v.hasSessionChildren, onSelect: id=>{
    const entry=navigationAgents.find(item=>item.key===ownerKey);
    if(entry)void navigationModel.openAgent(entry,id);
    else void v.selectSession(id,isNarrow?showAgentWindow:undefined);
  }, onToggleCollapsed: v.toggleSessionCollapsed,
  editing: { deletingSessionId: v.deletingSessionId, renamingSessionId: v.renamingSessionId, sessionNameDraft: v.sessionNameDraft,
    onStartRename: v.startRenameSession, onStartDelete: v.startDeleteSession,
    onConfirmDelete: async id=>{if(await v.confirmDeleteSession(id))personal.pin(ownerKey,id,false);},
    onCancelDelete: v.cancelDeleteSession, onSessionNameDraftChange: value=>{v.sessionNameDraft=value;},
    onApplyRename: ()=>void v.applyRenameSession(), onCancelRename: v.cancelRenameSession },
},
apps:{ apps: v.isAllAppsOpen ? v.availableApps : v.pinnedApps, pinnedKeys: v.pinnedAppKeys, activeKey: settingsVisible ? '' : v.activeAppKey, openingKey: v.openingAppKey, view: v.appListView, expanded: v.isAppsExpanded, all: v.isAllAppsOpen, error: v.appCatalogError || v.appPreferencesError || v.appError, catalogError: Boolean(v.appCatalogError), preferencesError: Boolean(v.appPreferencesError) },
onBrandSettings:()=>openSettings(),
onCreateSession:()=>{showAgentWindow();if(bot) void openBotSession();else void v.createNewSession();},
onRefresh:()=>void refreshWorkspace(),
onCloseSidebar:()=>{v.closeSidebarDrawer();requestView.current?.("directory","dismiss");},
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
if(hasSignedInWorkspace && !v.activeProjectId) {
  if(v.bootstrapState.status==="failed")return <StartupError message={v.bootstrapState.message} retry={()=>void v.loadBootstrap()}
    returnToWorkspace={!v.isExclusiveApp&&new URLSearchParams(location.search).has("projectId")}/>;
  if(v.bootstrapState.status==="loading")return <BootScreen messageKey="workspaceOpeningProject" />;
  if(!v.canManageProjects)return <StartupError message={text("noProjects")} retry={()=>void v.loadBootstrap()}/>;
}
if(!presentationReady && hasSignedInWorkspace)return <BootScreen messageKey="workspaceOpeningProject" />;
return <AppArtworkProvider projectId={v.activeProjectId} apps={v.availableApps}><WorkspaceThemeTextProvider theme={theme} language={preferences?.language}><div onPointerDownCapture={event => { v.handlePointerDown((event as unknown as PointerEvent)); }}
className={cx("app-shell",{ dark: v.isDarkMode, 'theme-web-app':web&&isNarrow&&v.isStandaloneNavigationVisible&&!immersive, 'mobile-app-immersive': !v.activeSettingsPage && v.isMobileAppImmersive, 'exclusive-app-mode': v.isExclusiveApp })}><ConnectedUserInputDialog projectId={v.activeProjectId}
enabled={!v.isAuthChecking && (!v.authRequired || v.authAuthenticated)}
blocked={Boolean(v.secretApprovalRequest)||showApproval} />
{(!hostReachable || v.chatEventsReconnecting) && <div className="workspace-connection-notice" role="status">
  {trustedText(hostReachable ? "workspaceChatReconnecting" : "workspaceHostReconnecting")}
</div>}
{botLinkError && <div className="workspace-approval-overlay" role="alert">
  <p>{botLinkError}</p><button type="button" onClick={() => setBotLinkError("")}>{text("closeAction")}</button>
</div>}
{showApproval && <HostApprovalDialog key={v.activeProjectId} label={text("approvalWaitingRegion")} returnFocus={reviewing?review?.origin:null}
  onLater={!foreground.length?()=>setReview(undefined):undefined}>
  <ConnectedSecurityApprovalPanel pendingOnly ids={reviewIds} activeSessionId={v.activeSessionId}
    sessions={v.securitySessions} plugins={v.securityPlugins} controller={v.securityQueue} />
  {!foreground.length && <button type="button" className="security-text-button" onClick={()=>setReview(undefined)}>{text("reviewLater")}</button>}</HostApprovalDialog>}
{mayReview && !showApproval && !v.secretApprovalRequest && v.securityPendingCount>0 &&
  <ApprovalReminder label={text("pendingApprovalsCount",{count:v.securityPendingCount})} entry={null} onOpen={openApprovals} />}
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
</section>) : (<WorkspaceThemeDataProvider projectId={v.activeProjectId} themeId={theme.id} transport={web&&theme.frontend.state?.length ? themeData : undefined}>
<PreviewSlotContext.Provider value={previewSlots}><main ref={surface} data-workspace-preset={preset} data-workspace-layout={web?'frontend':'workbench'}
data-workspace-density={variant.density} data-workspace-wallpaper={Boolean(wallpaperUrl)||undefined} data-custom-background={Boolean(variant.backgroundColor)||undefined}
className={cx("workspace",{ 'sidebar-hidden': !web && !sidebarOpen, 'docked-inspector': dockedInspector, 'app-open': !web && v.hasWorkspacePage, 'app-drawer-mode': companion && !v.activeSettingsPage && v.isAppDrawerMode, 'chat-drawer-open': companion && v.isChatDrawerOpen, 'mobile-app-immersive': immersive })}
style={{...(!web ? v.workspaceStyle : {}),...appearance.styles,
  ...(variant.backgroundColor ? {'--workspace-skin-desktop-background-color':variant.backgroundColor} : {}),
  ...(wallpaperUrl ? {'--workspace-wallpaper':`url("${wallpaperUrl}")`} : variant.hideWallpaper || variant.backgroundColor ? {'--workspace-wallpaper':'none'} : {})}}>
<div className="workspace-desktop-stage">
{web&&presentationReady&&loadResource&&<WorkspaceFrontend key={JSON.stringify([workspaceScope,theme.id])} dispatch={requestView} v={v} navigation={navigationModel}
  directory={themeDirectory?{controls:sidebarProps,compact:variant.density==='compact',menu:directoryMenu,setMenu:setDirectoryMenu}:undefined}
  load={loadResource} theme={theme} preferences={preferences} colors={appearance.colors} processes={processes}
  visible={setVisible} ready={()=>setReadyFrontend(frontendScope)} fail={transient=>{
    setReadyFrontend(undefined);
    setVisible(new Set());
    setFrontendFailure({scope:frontendScope,transient});
    onResourceError?.(transient?"temporary":"program");
  }}/>}
{themeDirectory && hasTrustedChrome(theme) && v.isProjectMenuOpen && v.isSidebarOpen && <div className="workspace-surface-slot workspace-directory-menu" data-surface="directory-menu">
  <ProjectPicker {...projectPicker} menuOnly={directoryMenu} mobile={isNarrow}/>
</div>}
{(!themeDirectory || !hasTrustedChrome(theme)) && <WorkspaceSidebar key={frontendScope.workspaceScope} {...sidebarProps}/>}
{themeDirectory && hasTrustedChrome(theme) && v.isSidebarOpen && <WorkspaceSessionEditor {...sidebarProps.sessions}/>}
{web&&<><button type="button" data-surface="directory-backdrop" className="workspace-surface-slot workspace-drawer-backdrop"
  aria-label={text("hideSidebar")} onClick={()=>{if(v.isSidebarOpen)v.toggleSidebar();}}/>
<button type="button" data-surface="inspector-backdrop" className="workspace-surface-slot workspace-drawer-backdrop"
  aria-label={text("hideRightSidebar")} onClick={v.closeRightPanel}/></>}
<div className="workspace-surface-slot" data-surface="conversation" inert={drawerOpen && !v.isChatDrawerOpen}>
<WorkspaceChat v={v} companionTabs={companionTabs} covered={Boolean(bot)} processes={processes} onOpenReview={openReviewTab}
  composed={web?{directoryVisible:v.isSidebarOpen,showDirectory:toggleSidebar,showInspector,customTools:visible.has("conversation-editor"),
    processManager:theme.id==="desktop"&&!isNarrow&&(theme.frontend.navigation?.includes("processes")??false)}:undefined}/>
{bot && <BotConversation key={`${v.activeProjectId}:${userId}:${bot.kind}:${bot.id}`} ref={botComposer} projectId={v.activeProjectId} bot={bot} userId={userId}
  conversationId={botSessions.active} focusDraft={Boolean(botSessions.active && focusBotSession.current===botSessions.active)}
  onSent={botSessions.refresh} onSaveProfile={patch=>botDirectory.updateProfile(bot,patch)} refreshBot={botDirectory.refresh}
  editSource={target=>void v.openSettingsPage('agent',target)}
  close={showAgent} onAccept={()=>botDirectory.accepted(bot)} hosted={policy.hostedBots} hostingStatus={policy.botHostingStatus}
  visible={chatVisible}
  drawer={!web && companion && v.isAppDrawerMode} sidebarTitle={text(web?"projectAndConversations":v.sidebarToggleLabelKey)} toggleSidebar={toggleSidebar}
  mobile={v.isMobilePlatform} speechInputAvailable={v.speechInputAvailable} configureVoice={v.openVoiceModelSettings}
  appTabs={companionTabs}/>}
</div>
{web && <div className="workspace-surface-slot" data-surface="tabs">
  {tabbed && <WorkspaceTabs v={v} selected={settingsVisible?"settings":"applications"} show={id=>requestView.current?.(id)}/>}
</div>}
<div className="workspace-surface-slot" data-surface="settings" inert={drawerOpen}>
{v.activeSettingsPage &&
 <SettingsErrorBoundary resetKey={v.activeSettingsPage} close={()=>void v.closeSettingsPage()}>
  <Suspense fallback={<section className="settings-page" role="status">{text("openingSettings")}</section>}>
     <WorkspaceSettings v={v} composed={web} customNavigation={themedSettings} inWindow={web&&!isNarrow&&hasTrustedChrome(theme)}/>
  </Suspense>
 </SettingsErrorBoundary>}
</div>
<div className="workspace-surface-slot" data-surface="applications" inert={drawerOpen}>
{(v.activeAppTab||workspacePreviews.length>0) && <WorkspaceAppAppearance.Provider value={appearance.app}><WorkspaceApps v={v} onCompose={composeFromApp} frontend={web} visible={visible}
   onShowChat={web?showAgentWindow:undefined} onShowDirectory={web?toggleSidebar:undefined}
   onShowInspector={web?showInspector:undefined}/></WorkspaceAppAppearance.Provider>}
</div>
{(v.isExclusiveApp && !v.activeAppTab) ? (<section role="status"
className={cx("exclusive-app-start")}><p >{v.appLaunchError || (v.appLaunchLoading ? text("openingApp") : text("appUnavailable"))}
</p>
{(!v.appLaunchLoading) ? (<button type="button"
onClick={() => { void v.loadBootstrap(); }}>{text("reopenAction")}
</button>) : (null)}
</section>) : (null)}
{dockedInspector ? (<div role="separator"
aria-label={text("resizeRightSidebar")}
onPointerDown={event => { event.stopPropagation();v.startColumnResize('right', (event as unknown as PointerEvent)); }}
className={cx("column-resizer right-panel-resizer")} />) : (null)}
{(!web && v.isRightPanelBackdropVisible) ? (<button type="button"
aria-label={text("hideRightSidebar")}
onClick={() => { v.closeRightPanel(); }}
className={cx("right-panel-backdrop")} />) : (null)}
{(!web && companion && !v.activeSettingsPage && v.isAppDrawerMode && v.isChatDrawerOpen) ? (<button type="button"
aria-label={text("hideConversation")}
onClick={() => { v.closeChatDrawer(); }}
className={cx("chat-drawer-backdrop")} />) : (null)}
<div className="workspace-surface-slot" data-surface="inspector">
<aside aria-label={text("auxiliary")}
className={cx("right-panel",{ 'with-tabs': !web||!visible.has("inspector-content"), 'app-aux-drawer': companion && v.isAppDrawerMode })}
style={{ display: ((web||!v.activeSettingsPage) && v.isRightPanelVisible && (!companion || v.rightPanelTab !== 'chat')) ? undefined : 'none' }}><WorkspaceInspectorLayout activeTab={auxPreview?.id??inspectorTab}
contentOnly={web&&visible.has("inspector-content")} showChat={companion} showReview={reviewOpened}
panels={inspectorTabs} onCloseTab={closeInspectorTab}
onSelect={selectInspectorTab}
onClose={v.closeRightPanel}>
{auxPreview?<PreviewSlot model={v.previews} tab={auxPreview} showClose={false}/>:<WorkspaceInspectorContent v={v} visible={v.isRightPanelVisible} activeTab={inspectorTab}/>}
</WorkspaceInspectorLayout>
</aside>
</div>
{v.previews.tabs.map(tab=>tab.lease&&<PreviewFrame key={tab.lease.token} model={v.previews} tab={tab}/>)}
</div>
{web && readyFrontend!==frontendScope && <div className="workspace-startup-cover">
  <BootScreen as="div" messageKey="workspaceOpeningProject" />
</div>}
</main></PreviewSlotContext.Provider></WorkspaceThemeDataProvider>))}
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
