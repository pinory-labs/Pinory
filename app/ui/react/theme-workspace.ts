import type { WorkspaceTheme } from "../../../resources/extension-runtime/workspace-theme";
import { maxBotContextBudget, minBotContextBudget } from "../../shared/bots";
import { agentPickerKey, botPickerKey } from "../app/agent-picker-entries";
import type { WorkspaceView } from "../app/workspace-controller";
import type { useUiText } from "../app/interface-messages";
import type { WorkspaceNavigationModel } from "./WorkspaceFrontend";
import type { useThemeSessions } from "./theme-sessions";
import type { useThemeActions } from "./ThemeActions";
import type { useThemeCapabilities } from "./theme-capabilities";
import type { ThemeProcesses } from "./theme-processes";
import { ThemeLauncher } from "./theme-launcher";

type Scopes = NonNullable<WorkspaceTheme["frontend"]["navigation"]>;
type Options = Record<string,unknown>;
function field(value:unknown, max=100) {
  return typeof value === "string" && value.length <= max && !/[\u0000-\u001f]/.test(value) ? value.trim() : "";
}

/** Projects host records into display data. Never send a controller, a raw error or a backend object. */
export class ThemeWorkspace {
  readonly brandIcon?:string;
  private readonly project:string;
  private readonly management:boolean;
  private readonly owner:string;
  private readonly v:WorkspaceView;
  private readonly nav:WorkspaceNavigationModel;
  private readonly scopes:Scopes;
  private readonly actions:ReturnType<typeof useThemeActions>;
  private readonly text:ReturnType<typeof useUiText>;
  private readonly brand:string;
  readonly sessions:ReturnType<typeof useThemeSessions>;
  private readonly capabilities:ReturnType<typeof useThemeCapabilities>;
  private readonly processes?:ThemeProcesses;
  readonly launcher:ThemeLauncher;

  constructor(v:WorkspaceView, nav:WorkspaceNavigationModel, scopes:Scopes, sessions:ReturnType<typeof useThemeSessions>,
    capabilities:ReturnType<typeof useThemeCapabilities>, actions:ReturnType<typeof useThemeActions>,
    text:ReturnType<typeof useUiText>, brand:string, logo?:string, processes?:ThemeProcesses) {
    this.v=v; this.nav=nav; this.scopes=scopes; this.sessions=sessions;
    this.actions=actions; this.text=text; this.brand=brand;
    this.project=v.activeProjectId;
    this.owner=nav.activeAgent;
    this.management=scopes.includes("management");
    this.capabilities=capabilities;
    this.processes=processes;
    this.launcher=new ThemeLauncher(v,nav,scopes.includes("apps"));
    if (scopes.includes("system")) this.brandIcon=logo || "/icons/pinory.svg";
  }

  get blocked() {
    const v=this.v;
    return !this.actions.workspace.current || !!this.actions.pending.current || this.actions.guide || v.activeProjectId!==this.project || v.isAuthChecking ||
      v.authRequired && !v.authAuthenticated || v.isExclusiveApp || !!v.secretApprovalRequest || this.nav.showApproval ||
      !!v.activeDialog || !!v.closeConfirmAppKey || !!v.clearAppSessionConfirm ||
      !!v.pendingSettingsLeave || !!v.pendingModelNavigation;
  }

  release(domain?:string) {
    if (!domain || domain==="sessions") this.sessions.release();
    if (!domain || domain==="capabilities") this.capabilities.release();
    if (!domain || domain==="processes") this.processes?.release();
  }

  private get isAgent() { return this.owner===agentPickerKey(this.v.agentWorkspace.activeId); }
  private get localProjects() { return this.v.agentWorkspace.shellPolicy.projectNavigation==="local-picker"; }
  private get canManageProjects() { return this.management && this.scopes.includes("projects") && this.localProjects && this.v.canManageProjects; }
  private get canManageAgents() {
    return this.management && this.scopes.includes("agents") && !!this.project &&
      this.v.agentWorkspace.projectId===this.project && !this.v.agentWorkspace.loading;
  }
  private get bots() { return [...this.nav.botDirectory.own,...this.nav.botDirectory.external]; }
  private canHost(id:string) {
    const bots=this.nav.botDirectory;
    return this.canManageAgents && bots.canCreate && bots.ownLoaded && !bots.own.some(bot=>bot.agentId===id);
  }
  private get panels() {
    const {nav,scopes,text}=this;
    if (!scopes.includes("panels")) return [];
    return [
      ...(nav.reviewOpened ? [{id:"review",name:text("reviewLabel"),kind:"review",closable:true}] : []),
      ...nav.inspectorTabs.filter(panel=>!panel.kind || scopes.includes("previews")).map(panel=>({
        id:panel.key,name:panel.label,kind:panel.kind??"extension",closable:panel.kind==="preview",
      })),
    ].map(item=>({...item,active:nav.inspectorTab===item.id}));
  }

  snapshot() {
    const {v,nav,scopes,owner}=this;
    const chat=scopes.includes("chat") && this.isAgent;
    const models=scopes.includes("models") && this.isAgent;
    const previews=scopes.includes("previews");
    const projectList=this.localProjects ? nav.projects : nav.projects.filter(row=>row.id===this.project);
    const agents=scopes.includes("agents") ? nav.agents.map(({key,name,bot,description,agent})=>({
      id:key,name,description,active:key===owner,kind:bot?.kind??"agent",state:bot?.state,
      invitation:!!bot?.invitationPending,detached:!!bot?.sourceDetached,
      canCreateBot:!!agent && this.canHost(agent.id), canRename:this.canManageAgents,
      removal:!this.canManageAgents ? undefined : bot ? bot.kind==="external" ? "remove" : bot.hosted ? "archive" : "delete"
        : v.agentWorkspace.agents.length>1 ? "delete" : undefined,
    })) : [];
    return {
      ...this.launcher.snapshot(),
      sessions:scopes.includes("sessions") ? nav.sessions.slice(0,100).map(({id,title})=>({id,name:title,active:id===nav.activeSession})) : [],
      models:models ? v.models.map(model=>({id:model.id,name:model.label,provider:model.providerLabel || model.provider,
        active:model.id===v.sendModel.id})) : [],
      toolModels:models ? v.capabilityQuickItems.map(item=>({id:item.kind,name:item.label,enabled:item.enabled,
        configured:item.configured,status:item.statusLabel})) : [],
      capabilities:this.capabilities.snapshot,
      projects:scopes.includes("projects") ? projectList.map(row=>({
        id:row.id,name:row.name,active:row.id===this.project,mode:row.executionMode,selectable:this.localProjects,
        canRename:this.canManageProjects,canRemove:this.canManageProjects&&!row.managedStorage,
      })) : [],
      agents, directory:this.sessions.directory,
      management:this.management ? {
        createProject:this.canManageProjects,createAgent:this.canManageAgents,
        archived:this.canManageAgents ? this.bots.filter(bot=>!bot.shortcut).map(bot=>({id:botPickerKey(bot),name:bot.name,kind:bot.kind})) : [],
        botBudget:this.canManageAgents && nav.botDirectory.hostingEnabled ? {min:minBotContextBudget,max:maxBotContextBudget} : undefined,
        agentsLoading:v.agentWorkspace.loading,botUnavailable:this.canManageAgents && !!nav.botDirectory.errors.length,
      } : undefined,
      panels:this.panels,
      previews:previews ? v.previews.tabs.map(tab=>({
        id:tab.id,name:tab.file.name,placement:tab.placement,active:v.previews[tab.placement]===tab.id,
        loading:!tab.lease && !tab.error,failed:!!tab.error,
      })) : [],
      system:scopes.includes("system") ? {
        brand:this.brand,logo:"brand",canRefresh:v.canRefreshWorkspace,refreshing:v.isRefreshingAll,refreshed:v.refreshAllDone,approvals:v.securityPendingCount,
        localPicker:this.localProjects, mobile:v.isMobilePlatform, bot:!this.isAgent,
        appError:!!(v.appCatalogError||v.appError||v.appPreferencesError),
      } : undefined,
      chat:chat ? {
        streaming:v.isStreaming,stopping:v.isStoppingGeneration,submitting:v.isSubmittingPrompt,blank:v.isBlankSession,
        loading:v.isLoadingMessages,compacting:v.isCompacting,navigating:v.navigatingBranch,
        uploading:v.isUploadingAttachments,voiceInput:v.speechInputAvailable,voiceOutput:v.speechOutputAvailable,
        earlier:v.hasEarlierConversationMessages,loadingEarlier:v.isLoadingEarlierMessages,showLatest:v.showJumpToBottom,
        plan:v.turnPlan ? {done:v.turnPlanCompletedCount,total:v.turnPlan.items.length,finished:v.turnPlan.finished} : undefined,
        stream:v.isStreaming ? {seconds:v.streamElapsedSeconds,tokens:v.streamingTokenStats.estimatedTokens,
          tokensPerSecond:v.streamingTokenStats.tokensPerSecond} : undefined,
        thinking:v.availableSendThinkingLevels.map(level=>({id:level.id,name:level.label,active:level.id===v.sendThinkingLevel})),
        stats:v.topbarStats.map(({label,value})=>({label,value})),panel:v.activeTopPanel,
        branches:v.activeTopPanel==="branches" ? v.branchRows.map(row=>({id:row.id,role:row.role,active:row.isActive,onPath:row.isOnPath,depth:row.parentLines.length})) : [],
        changes:v.gitReviewChangeCount,additions:v.gitReviewChangeCount?v.gitReviewAdditions:0,
        deletions:v.gitReviewChangeCount?v.gitReviewDeletions:0,pruning:v.compressOldToolResults,
      } : undefined,
      processes:scopes.includes("processes") ? this.processes?.snapshot() : undefined,
    };
  }

  async invoke(command:string,id:string,options:Options) {
    if (this.blocked || typeof options!=="object" || Array.isArray(options)) return false;
    const {v,nav,scopes}=this;
    if (command.startsWith("processes.") && scopes.includes("processes") && this.processes) {
      if (command==="processes.open") return this.processes.open(options.presentation==="host"?"host":"theme");
      if (command==="processes.close") return this.processes.close();
      if (command==="processes.toggle") return this.processes.toggle(id);
      if (command==="processes.stop") return this.processes.stop(id);
      if (command==="processes.next") return this.processes.next();
      if (command==="processes.first") return this.processes.first();
      return false;
    }
    if (command==="app" || command==="pin" || command.startsWith("app.")) return this.launcher.invoke(command,id,options);
    if (command==="agent" && scopes.includes("agents")) {
      const entry=nav.agents.find(row=>row.key===id);
      return entry ? nav.openAgent(entry) : false;
    }
    if (command==="project" && scopes.includes("projects") && this.localProjects && nav.projects.some(row=>row.id===id)) return nav.openProject(id);
    if ((command==="session" || command==="new") && scopes.includes("sessions")) {
      const owner=nav.agents.find(row=>row.key===this.owner);
      if (!owner || owner.bot?.invitationPending || owner.bot?.sourceDetached ||
        command==="session" && !nav.sessions.slice(0,100).some(row=>row.id===id)) return false;
      return nav.openAgent(owner,command==="new"?null:id);
    }
    if (command==="model" && this.isAgent && scopes.includes("models") && v.models.some(row=>row.id===id)) {
      v.selectModelFromComposerPopover(id);
      return true;
    }
    if (command==="model.manage" && this.isAgent && scopes.includes("models") && !v.activeSettingsPage) {
      const tool=v.capabilityQuickItems.find(row=>row.kind===id);
      if (tool) v.openCapabilityQuickManager(tool.kind);
      else if (!id) v.openCapabilityQuickSettings();
      else return false;
      return true;
    }
    if (this.isAgent && scopes.includes("capabilities")) {
      if (command==="capabilities.browse") return this.capabilities.browse();
      if (command==="capabilities.toggle") return this.capabilities.toggle(id);
    }
    if (command.startsWith("sessions.")) return this.session(command,id,options);
    if (command.startsWith("agent.") && this.canManageAgents) return this.agent(command,id,options);
    if (command.startsWith("project.") && this.canManageProjects) return this.manageProject(command,id,options);
    if (command.startsWith("chat.") && scopes.includes("chat") && this.isAgent)
      return this.chat(command,id,options);
    if (command.startsWith("panel.") && scopes.includes("panels")) {
      const panel=this.panels.find(item=>item.id===id);
      if (!panel) return false;
      if (command==="panel.select") nav.selectInspectorTab(id);
      else if (command==="panel.close" && panel.closable) nav.closeInspectorTab(id);
      else return false;
    } else if (command.startsWith("preview.") && scopes.includes("previews")) {
      const tab=v.previews.tabs.find(item=>item.id===id);
      if (!tab) return false;
      if (command==="preview.select") v.previews.focus(id);
      else if (command==="preview.move" && (options.placement==="workspace" || options.placement==="auxiliary")) v.previews.move(id,options.placement);
      else if (command==="preview.retry" && tab.error) v.previews.load(id);
      else if (command==="preview.close") {
        if (tab.placement==="auxiliary") nav.closeInspectorTab(id);
        else v.previews.close(id);
      } else return false;
    } else if (command==="system.refresh" && scopes.includes("system")) return nav.refreshWorkspace();
    else if (command==="system.approvals" && scopes.includes("system") && v.securityPendingCount) nav.openApprovals();
    else if (command==="system.homeScreen" && scopes.includes("system")) this.actions.homeScreen();
    else return false;
    return true;
  }

  private async chat(command:string,id:string,options:Options) {
    const {v}=this;
    if (command==="chat.thinking") {
      const level=v.availableSendThinkingLevels.find(level=>level.id===id);
      if (!level || v.isStreaming) return false;
      await v.applyThinkingInline(level.id);
    } else if (command==="chat.branch") {
      if (v.activeTopPanel!=="branches" || !v.branchRows.some(row=>row.id===id) || v.navigatingBranch || v.isStreaming) return false;
      v.carryBranchSummary=options.summarize===true;
      await v.selectBranchLeaf(id);
    } else if (command==="chat.action") {
      switch (id) {
        case "transfer": {
          const session=v.activeSessionId;
          const result=await this.actions.ask({title:this.text("importExportConversation"),detail:"",confirm:"",transfer:{blank:v.isBlankSession}});
          if (this.blocked || this.actions.workspace.current?.owner!==this.owner || v.activeSessionId!==session) return false;
          if (result.file) await v.importSession(result.file);
          else if (result.format && !v.isBlankSession) await v.exportHtml(result.format);
          else return false;
          break;
        }
        case "branches": case "system": v.toggleTopPanel(id); break;
        case "review": if (!v.gitReviewChangeCount) return false; this.nav.openReviewTab(); break;
        case "compact":
          if (v.isCompacting) { await v.compactSession(); break; }
          if (v.isStreaming || v.isBlankSession) return false;
          v.openDialog("compact"); break;
        case "fork": if (v.isStreaming || v.isBlankSession) return false; v.openDialog("fork"); break;
        case "image": case "file":
          if (!v.fileInput || v.isSubmittingPrompt) return false;
          v.openFilePicker(id==="image"?"image/*":undefined); break;
        case "earlier": if (!v.hasEarlierConversationMessages || v.isLoadingEarlierMessages) return false; v.showEarlierConversationMessages(); break;
        case "cancelBranch": if (!v.navigatingBranch) return false; await v.abortBranchSummary(); break;
        case "stop": if (!v.isStreaming || v.isStoppingGeneration) return false; await v.stopGeneration(); break;
        case "pruning": await v.toggleSessionContextPruning(); break;
        case "latest": v.scrollMessagesToBottom("smooth"); break;
        default: return false;
      }
    } else return false;
    return true;
  }

  private async session(command:string,id:string,options:Options) {
    const {sessions:s,nav,text,v}=this;
    if (command==="sessions.browse") return typeof options.query==="string" && options.query.length<=200 && s.browse(id,options.query);
    if (command==="sessions.more" || command==="sessions.previous") return s.turn(id,command==="sessions.more");
    const entry=s.entry;
    if (!entry || !s.directory) return false;
    if (command==="sessions.create" && entry.key===id && !entry.bot?.invitationPending && !entry.bot?.sourceDetached)
      return nav.openAgent(entry,null);
    if (entry.key!==options.owner) return false;
    const row=s.directory.items.find(item=>item.id===id);
    if (!row) return false;
    if (command==="sessions.open") return nav.openAgent(entry,id);
    if (command==="sessions.collapse" && row.collapsible) { v.toggleSessionCollapsed(id); return true; }
    if (!row.canEdit) return false;
    if (command==="sessions.pin" && typeof options.pinned==="boolean") return s.pin(id,options.pinned);
    if (command==="sessions.rename") {
      const name=field(options.name,120);
      return !!name && s.mutate(id,name);
    }
    if (command!=="sessions.remove") return false;
    const answer=await this.actions.ask({
      title:text(entry.bot?"deleteSession":"deleteAgentSession",{name:row.name}),
      detail:text(entry.bot?.kind==="external"?"deleteScheduledSessionNote":entry.bot?"deleteBotSessionNote":"deleteSessionNote"),
      confirm:text("delete"),destructive:true,
    });
    const latest=this.actions.workspace.current?.sessions;
    return !!answer && !this.blocked && latest?.entry?.key===entry.key &&
      !!latest.directory?.items.some(item=>item.id===id && item.name===row.name && item.canEdit) && latest.mutate(id);
  }

  private async agent(command:string,id:string,options:Options) {
    const {v,nav,text}=this, controller=v.agentWorkspace, bots=nav.botDirectory;
    const name=field(options.name);
    if (command==="agent.create") {
      const description=field(options.description,200);
      if (!name || !description || controller.loading || controller.saving) return false;
      await controller.create(name,description);
      if (!this.blocked) nav.showAgent();
      return true;
    }
    if (command==="agent.restore") {
      const archived=this.bots.find(bot=>!bot.shortcut && botPickerKey(bot)===id);
      if (!archived) return false;
      const restored=await bots.restore(archived);
      return !!restored && !this.blocked && nav.openBot(restored);
    }
    const entry=nav.agents.find(row=>row.key===id);
    if (!entry) return false;
    const {agent,bot}=entry;
    if (command==="agent.rename" && (name || bot && options.name==="")) {
      if (bot) await bots.rename(bot,name);
      else await controller.rename(agent.id,name);
      return true;
    }
    if (command==="agent.bot" && agent && this.canHost(agent.id)) {
      const budget=options.budget;
      if (budget!==undefined && (typeof budget!=="number" || !Number.isInteger(budget) || budget<minBotContextBudget || budget>maxBotContextBudget)) return false;
      if (!await this.actions.ask({title:text("createBot"),detail:`${entry.name} · ${text("botAuthorDataAfterCreate")}`,confirm:text("createOwnedBot")})
        || this.blocked) return false;
      const latest=this.actions.workspace.current;
      if (!latest?.canHost(agent.id) || !latest.nav.agents.some(row=>row.key===id && row.name===entry.name)) return false;
      const created=await latest.nav.botDirectory.create(agent.id,budget);
      return !this.blocked && nav.openBot(created);
    }
    if (command!=="agent.remove" || agent && controller.agents.length<=1) return false;
    const archive=bot?.kind==="own" && bot.hosted, external=bot?.kind==="external";
    const answer=await this.actions.ask({
      title:text(!bot?"deleteAgentConfirm":archive?"archiveBotConfirm":external?"removeExternalBotConfirm":"deleteBotConfirm"),
      detail:!bot?text("removeNamedAgentHint",{name:entry.name}):external && bot.state==="retired"?text("removeRetiredBotHint"):
        text(archive?"archiveNamedBotHint":external?"hideNamedBotHint":"deleteNamedBotHint",{v1:entry.name}),
      confirm:text(archive?"confirmArchive":external?"confirmRemove":"confirmDelete"),destructive:true,
    });
    const latest=this.actions.workspace.current;
    const current=latest?.nav.agents.find(row=>row.key===id);
    if (!answer || this.blocked || !latest?.canManageAgents || !current || current.name!==entry.name ||
      current.bot?.hosted!==bot?.hosted || current.bot?.state!==bot?.state) return false;
    return latest.nav.removeEntry(current);
  }

  private async manageProject(command:string,id:string,options:Options) {
    const {v,text}=this;
    const name=field(options.name);
    if (command==="project.folder" || command==="project.create" && name) {
      const folder=command==="project.folder";
      const answer=await this.actions.ask({title:text(folder?"addProjectFromFolder":"addProject"),detail:name,folder,confirm:text("addAction")});
      if (!answer || this.blocked || !this.canManageProjects) return false;
      if (folder && (!answer.path || !answer.name)) return false;
      return v.createProject(answer.name || name, folder ? answer.path : undefined);
    }
    const project=v.projects.find(item=>item.id===id);
    if (!project) return false;
    if (command==="project.rename" && name) return v.renameProject(id,name);
    if (command!=="project.remove" || project.managedStorage) return false;
    const answer=await this.actions.ask({title:text("deleteProjectConfirm"),detail:project.name,project:true,confirm:text("keepProjectData")});
    if (!answer || this.blocked || !this.canManageProjects || !v.projects.some(item=>item.id===id && item.name===project.name && !item.managedStorage)) return false;
    await v.confirmDeleteProject(id,answer.deleteData?"deleteData":"keepData");
    return !v.projects.some(item=>item.id===id);
  }
}
