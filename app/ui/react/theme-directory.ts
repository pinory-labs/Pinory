import type { InterfaceMessage, UiText } from "../app/interface-messages";
import type { ThemeScope } from "../../../sdk/theme/theme-sdk-v1";
import type { WorkspaceView } from "../app/workspace-controller";
import { sessionDescription } from "../app/workspace-message-format";
import type { WorkspaceNavigationModel } from "./WorkspaceFrontend";
import type { WorkspaceSidebarProps } from "./WorkspaceSidebar";

const labels = [
  "hideSidebar", "newConversation", "newConversationButton", "refresh", "refreshed", "settings", "settingsCategories",
  "models", "extensions", "projectAndConversations", "addToHomeScreen", "agentsAndProjects", "switchAgent", "switchNamedAgent",
  "externalBot", "ownedBot", "agentsLoading", "agentMenu", "projectMenu", "projectMenuPrefix", "sessionList",
  "pinnedSessions", "pinned", "untitledSession", "expandSubsessions", "collapseSubsessions", "pinSession", "unpinSession",
  "rename", "delete", "readingSessions", "reading", "moreSessions", "iconView", "listView", "favoriteApps", "sortApps",
  "favorites", "allApps", "sortAppsHint", "appList", "appIcons", "openingAppName", "openAppName", "moveAppUp",
  "moveAppDown", "up", "down", "unpinAppName", "pinAppName", "unpinApp", "pinApp", "noApps", "noFavorites", "addAppsHint",
  "pinAppsHint", "appCatalogUnavailable", "appPreferencesUnavailable", "appOpenFailed", "details", "botSessionsFailed",
  "botSessionCleanupPending", "personalLayoutSaveFailed",
] as const satisfies readonly InterfaceMessage[];

const directoryLabels = (text: UiText) => Object.fromEntries(labels.map(key => [key,
  text(key, { name: "{name}", v1: "{v1}", v2: "{v2}" })]));

/** Connect the sidebar to the same authorized operations used by the fallback workbench. */
export class ThemeDirectory {
  private readonly view: WorkspaceView;
  private readonly navigation: WorkspaceNavigationModel;
  private readonly context: { controls: WorkspaceSidebarProps; menu: "agents" | "projects";
    setMenu: (menu: "agents" | "projects") => void; compact: boolean };
  private readonly text: UiText;
  private readonly scopes: readonly ThemeScope[];
  private readonly inlineEditors: boolean;

  constructor(view: WorkspaceView, navigation: WorkspaceNavigationModel, context: ThemeDirectory["context"], text: UiText,
    scopes: readonly ThemeScope[], inlineEditors: boolean) {
    this.view = view;
    this.navigation = navigation;
    this.context = context;
    this.text = text;
    this.scopes = scopes;
    this.inlineEditors = inlineEditors;
  }

  private get controls() { return this.context.controls; }
  private get localPicker() {
    return this.scopes.includes("projects") && this.view.agentWorkspace.shellPolicy.projectNavigation === "local-picker";
  }
  private get canEditSessions() { return this.scopes.includes("sessions") && this.scopes.includes("management"); }
  private canOpenMenu(menu: string) {
    return this.inlineEditors && this.scopes.includes("management") &&
      (menu === "agents" ? this.scopes.includes("agents") : menu === "projects" && this.localPicker);
  }

  snapshot() {
    const { view: v, navigation: nav, controls, text } = this;
    const { compact, menu } = this.context;
    const { project, sessions, apps } = controls;
    const readSessions = this.scopes.includes("sessions");
    const readApps = this.scopes.includes("apps");
    const editing = this.inlineEditors && this.canEditSessions ? sessions.editing : undefined;
    const describe = (row: (typeof sessions.sessions)[number]) => ({
      id: row.id, title: row.title, depth: row.depth, description: sessionDescription(row),
      collapsible: !!sessions.hasSessionChildren?.(row), collapsed: !!sessions.collapsedSessionIds?.[row.id],
    });
    return {
      compact, labels: directoryLabels(text), project: this.scopes.includes("projects") ? project.activeProject.name : "",
      localPicker: this.localPicker, canOpenAgentMenu: this.canOpenMenu("agents"), canOpenProjectMenu: this.canOpenMenu("projects"),
      menu: v.isSidebarOpen && project.isProjectMenuOpen && this.canOpenMenu(menu) ? menu : undefined,
      agentsLoading: this.scopes.includes("agents") && v.agentWorkspace.loading,
      apps: readApps ? apps.apps.map(app => ({ key: app.key, label: app.label, packageId: app.packageId, packageName: app.packageName })) : [],
      activeApp: readApps ? apps.activeKey : undefined, openingApp: readApps ? apps.openingKey : undefined,
      sessions: readSessions ? {
        items: sessions.sessions.map(describe), pinned: (sessions.pinnedSessions ?? []).map(({ id, title, depth }) => ({ id, title, depth })),
        active: nav.activeSession, loading: !!sessions.loading, failed: !!sessions.error, pinFailed: !!sessions.pinError,
        cleanupPending: !!sessions.notice, more: !!sessions.loadMore, loadingMore: !!sessions.moreLoading,
        canPin: this.canEditSessions && !!sessions.onTogglePin, canRename: !!editing?.onStartRename, canDelete: !!editing,
        renaming: editing?.renamingSessionId, deleting: editing?.deletingSessionId,
      } : undefined,
    };
  }

  selectSession(id: string) {
    const { sessions } = this.controls;
    if (!this.scopes.includes("sessions") || !this.view.isSidebarOpen ||
        ![sessions.sessions, sessions.pinnedSessions].some(rows => rows?.some(row => row.id === id))) return false;
    sessions.onSelect(id);
    return true;
  }

  createSession() {
    if (!this.scopes.includes("sessions") || !this.view.isSidebarOpen) return false;
    this.controls.onCreateSession();
    return true;
  }

  async append() {
    const { sessions } = this.controls;
    if (!this.scopes.includes("sessions") || !this.view.isSidebarOpen || !sessions.loadMore || sessions.moreLoading) return false;
    await sessions.loadMore();
    return true;
  }

  dismiss() {
    if (this.canOpenMenu(this.context.menu) && this.view.isProjectMenuOpen) this.controls.project.onToggleMenu();
  }

  async invoke(command: string, id: string, options?: Record<string, unknown>) {
    const { view: v, navigation: nav, controls: { project, sessions } } = this;
    if (!v.isSidebarOpen) return false;
    if (command === "directory.menu") {
      if ((id !== "agents" && id !== "projects") || !this.canOpenMenu(id)) return false;
      const same = project.isProjectMenuOpen && this.context.menu === id;
      if (id === "agents" && !same) nav.botDirectory.refresh();
      this.context.setMenu(id);
      if (same || !project.isProjectMenuOpen) project.onToggleMenu();
      return true;
    }
    if (command === "directory.agent") {
      if (!this.scopes.includes("agents")) return false;
      const entry = nav.agents.find(item => item.key === id);
      if (!entry) return false;
      if (!this.inlineEditors) return nav.openAgent(entry);
      if (entry.bot) {
        if (project.isProjectMenuOpen) project.onToggleMenu();
        project.onOpenBot?.(entry.bot);
      } else {
        if (entry.agent.id !== v.agentWorkspace.activeId) await v.agentWorkspace.select(entry.agent.id);
        project.onOpenAgent?.();
      }
      return true;
    }
    if (!this.scopes.includes("sessions")) return false;
    const row = sessions.sessions.find(item => item.id === id);
    if (command === "directory.session.pin" && this.canEditSessions && (row || sessions.pinnedSessions?.some(item => item.id === id)) &&
        sessions.onTogglePin && typeof options?.pinned === "boolean") {
      sessions.onTogglePin(id, options.pinned);
      return true;
    }
    if (!row) return false;
    if (command === "directory.session.collapse" && sessions.hasSessionChildren?.(row) && sessions.onToggleCollapsed) {
      sessions.onToggleCollapsed(id);
      return true;
    }
    if (command !== "directory.session.edit" || !this.inlineEditors || !this.canEditSessions || !sessions.editing) return false;
    if (options?.action === "rename" && sessions.editing.onStartRename) sessions.editing.onStartRename(row);
    else if (options?.action === "delete") sessions.editing.onStartDelete(id);
    else return false;
    return true;
  }
}
