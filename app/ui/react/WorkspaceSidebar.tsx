import { useCallback, useRef } from "react";
import type { AppDefinition } from "../../shared/apps";
import type { Project, Session } from "../app/types";
import type { SettingsPageKey } from "../app/types";
import { AppsLauncher, type AppsLauncherProps } from "./AppsLauncher";
import { HomeScreenGuide } from "./HomeScreenGuide";
import { ProjectPicker, type ProjectPickerProps } from "./ProjectPicker";
import { SessionList, type SessionListProps } from "./SessionList";

export type ProjectPickerState = Pick<ProjectPickerProps,
  "agentWorkspace" | "activeProject" | "activeProjectId" | "activeExecutionMode" | "projects" | "canManageProjects" | "isProjectMenuOpen" | "isCustomProjectOpen"
  | "editingProjectId" | "deletingProjectId" | "projectNameDraft" | "newProjectName" | "customProjectPath"
  | "customProjectMode" | "customProjectError" | "isCreatingDefaultProject">;
export type SessionListState = Pick<SessionListProps,
  "sessions" | "activeSessionId" | "collapsedSessionIds" | "deletingSessionId" | "renamingSessionId" | "sessionNameDraft" | "hasSessionChildren">;
export type AppsLauncherState = Pick<AppsLauncherProps<AppDefinition>,
  "apps" | "pinnedKeys" | "activeKey" | "openingKey" | "view" | "expanded" | "all" | "error" | "catalogError" | "preferencesError">;

export type WorkspaceSidebarProps = {
  open: boolean;
  backdropVisible: boolean;
  mobile: boolean;
  refreshing: boolean;
  refreshDone: boolean;
  project: ProjectPickerState;
  sessions: SessionListState;
  apps: AppsLauncherState;
  securityPendingCount: number;
  workSessionCount: number;
  onOpenWorkSessions: (anchor: HTMLButtonElement) => void;
  onBrandSettings: () => void;
  onCreateSession: () => void;
  onRefresh: () => void;
  onCloseSidebar: () => void;
  onOpenSettings: (page: SettingsPageKey) => void;
  onOpenModelManager: () => void;
  onOpenExtensionManager: () => void;
  onSettingsNav: (element: HTMLDetailsElement | null) => void;
  onProjectPicker: (element: HTMLElement | null) => void;
  onCustomProjectInput: (element: HTMLInputElement | null) => void;
  onToggleProjectMenu: () => void;
  onSelectProject: (id: string) => void;
  onStartRenameProject: (project: Project) => void;
  onProjectNameDraftChange: (value: string) => void;
  onApplyRenameProject: () => void;
  onCancelRenameProject: () => void;
  onStartDeleteProject: (project: Project) => void;
  onConfirmDeleteProject: (id: string, mode: "keepData" | "deleteData") => void;
  onCancelDeleteProject: () => void;
  onOpenDefaultProject: () => void;
  onOpenCustomProject: () => void;
  onNewProjectNameChange: (value: string) => void;
  onCustomProjectPathChange: (value: string) => void;
  onApplyCustomProject: () => void;
  onCancelCustomProject: () => void;
  onSelectSession: (id: string) => void;
  onToggleSessionCollapsed: (id: string) => void;
  onStartRenameSession: (session: Session) => void;
  onStartDeleteSession: (id: string) => void;
  onConfirmDeleteSession: (id: string) => void;
  onCancelDeleteSession: () => void;
  onSessionNameDraftChange: (value: string) => void;
  onApplyRenameSession: () => void;
  onCancelRenameSession: () => void;
  onOpenApp: (app: AppDefinition) => void;
  onTogglePinApp: (app: AppDefinition) => void;
  onReorderApps: (key: string, targetKey: string) => void;
  onToggleAppsExpanded: () => void;
  onExpandApps: () => void;
  onToggleAppsView: () => void;
  onToggleAllApps: () => void;
  onAppErrorDetails: () => void;
};

function RefreshIcon({ done }: { done: boolean }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    {done ? <path d="M20 6 9 17l-5-5" /> : <><path d="M21 12a9 9 0 0 1-15.4 6.4" /><path d="M3 12A9 9 0 0 1 18.4 5.6" /><path d="M18 2v4h-4" /><path d="M6 22v-4h4" /></>}
  </svg>;
}

export function WorkspaceSidebar(props: WorkspaceSidebarProps) {
  const settingsNav = useRef<HTMLDetailsElement>(null);
  const setSettingsNav = useCallback((element: HTMLDetailsElement | null) => {
    settingsNav.current = element;
    props.onSettingsNav(element);
  }, [props.onSettingsNav]);
  const closeSettingsNav = () => { if (settingsNav.current) settingsNav.current.open = false; };

  return <>
    {props.backdropVisible && <button className="sidebar-backdrop" type="button" aria-label="隐藏侧边栏" onClick={props.onCloseSidebar} />}
    {props.open && <aside className="sidebar">
      <div className="sidebar-top">
        <button className="brand-button" type="button" title="Pinory｜元栖" onClick={props.onBrandSettings}>
          <span className="brand-mark">π</span><span className="brand-title">Pinory｜元栖</span>
        </button>
        <button className="new-button" type="button" title="新建会话" onClick={props.onCreateSession}>新建</button>
        <button className={`refresh-button${props.refreshing ? " spinning" : ""}${props.refreshDone ? " done" : ""}`} type="button" title={props.refreshDone ? "已刷新" : "刷新"} aria-label="刷新" disabled={props.refreshing} onClick={props.onRefresh}>
          <RefreshIcon done={props.refreshDone} />
        </button>
        {props.mobile && <button className="sidebar-close-button" type="button" title="隐藏侧边栏" aria-label="隐藏侧边栏" onClick={props.onCloseSidebar}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
        </button>}
      </div>

      <ProjectPicker {...props.project} mobile={props.mobile}
        onToggleMenu={props.onToggleProjectMenu} onSelectProject={props.onSelectProject}
        onStartRename={props.onStartRenameProject} onProjectNameDraftChange={props.onProjectNameDraftChange}
        onApplyRename={props.onApplyRenameProject} onCancelRename={props.onCancelRenameProject}
        onStartDelete={props.onStartDeleteProject} onConfirmDelete={props.onConfirmDeleteProject}
        onCancelDelete={props.onCancelDeleteProject} onOpenDefaultProject={props.onOpenDefaultProject}
        onOpenCustomProject={props.onOpenCustomProject} onNewProjectNameChange={props.onNewProjectNameChange}
        onCustomProjectPathChange={props.onCustomProjectPathChange} onApplyCustomProject={props.onApplyCustomProject}
        onCancelCustomProject={props.onCancelCustomProject} onProjectPicker={props.onProjectPicker}
        onCustomProjectInput={props.onCustomProjectInput} />

      <div className={`sidebar-lists${props.apps.expanded ? "" : " apps-collapsed"}`}>
        <SessionList {...props.sessions} workSessionCount={props.workSessionCount} onOpenWorkSessions={props.onOpenWorkSessions} onSelect={props.onSelectSession} onToggleCollapsed={props.onToggleSessionCollapsed}
          onStartRename={props.onStartRenameSession} onStartDelete={props.onStartDeleteSession}
          onConfirmDelete={props.onConfirmDeleteSession} onCancelDelete={props.onCancelDeleteSession}
          onSessionNameDraftChange={props.onSessionNameDraftChange} onApplyRename={props.onApplyRenameSession}
          onCancelRename={props.onCancelRenameSession} />
        <AppsLauncher<AppDefinition> {...props.apps} onOpen={props.onOpenApp} onTogglePin={props.onTogglePinApp}
          onReorder={props.onReorderApps} onToggleExpanded={props.onToggleAppsExpanded} onExpand={props.onExpandApps}
          onToggleView={props.onToggleAppsView} onToggleAll={props.onToggleAllApps} onDetails={props.onAppErrorDetails} />
      </div>

      <div className="sidebar-footer">
        <details ref={setSettingsNav} className="settings-nav" onKeyDown={event => { if (event.key === "Escape" && settingsNav.current) settingsNav.current.open = false; }}>
          <summary role="button" aria-label="设置">设置 {props.securityPendingCount > 0 && <em className="sidebar-footer-badge">{props.securityPendingCount}</em>}</summary>
          <nav aria-label="设置分类">
            <button type="button" onClick={() => props.onOpenSettings("account")}>账户</button>
            <button type="button" onClick={() => props.onOpenSettings("appearance")}>外观</button>
            <button type="button" onClick={() => props.onOpenSettings("agent")}>Agent</button>
            <button type="button" onClick={() => props.onOpenSettings("applications")}>打开方式</button>
            <button type="button" onClick={() => props.onOpenSettings("permissions")}>权限 {props.securityPendingCount > 0 && <em className="sidebar-footer-badge">{props.securityPendingCount}</em>}</button>
            <HomeScreenGuide onOpen={closeSettingsNav} />
          </nav>
        </details>
        <button type="button" onClick={props.onOpenModelManager}>模型</button>
        <button type="button" onClick={props.onOpenExtensionManager}>扩展</button>
      </div>
    </aside>}
  </>;
}
