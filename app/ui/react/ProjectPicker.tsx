import { useUiText } from "../app/interface-messages";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import type { AgentWorkspaceController } from "../app/agent-workspace-controller.ts";
import { AgentSwitcherMenu } from "./AgentSwitcherMenu";
import { AgentNavigation } from "./AgentNavigation";
import type { Project } from "../app/types";
import type { ExecutionMode } from "../../shared/execution-mode.ts";
import { projectLocationLabel } from "../app/project-location.ts";
import type { BotCard } from "../../shared/bots.ts";
import { agentPickerEntries, agentPickerKey, botPickerKey } from "../app/agent-picker-entries.ts";
import type { BotDirectory } from "./useBotDirectory.ts";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { WorkspaceThemeView, type ThemeViewRecord } from "./WorkspaceThemeView";

export type ProjectPickerProps = {
  mobile?: boolean;
  desktop?: WorkspaceViews;
  agentWorkspace?: AgentWorkspaceController;
  activeProject: Project;
  activeProjectId: string;
  activeExecutionMode: ExecutionMode;
  projects: readonly Project[];
  canManageProjects: boolean;
  isProjectMenuOpen: boolean;
  isCustomProjectOpen: boolean;
  editingProjectId: string | null;
  deletingProjectId: string | null;
  projectNameDraft: string;
  newProjectName: string;
  customProjectPath: string;
  customProjectMode: "default" | "custom" | null;
  customProjectError: string;
  isCreatingDefaultProject: boolean;
  activeBot?: BotCard;
  botDirectory?: BotDirectory;
  onOpenBot?: (bot: BotCard) => void;
  onOpenAgent?: () => void;
  onToggleMenu: () => void;
  onSelectProject: (id: string) => void;
  onStartRename: (project: Project) => void;
  onProjectNameDraftChange: (value: string) => void;
  onApplyRename: () => void;
  onCancelRename: () => void;
  onStartDelete: (project: Project) => void;
  onConfirmDelete: (id: string, mode: "keepData" | "deleteData") => void;
  onCancelDelete: () => void;
  onOpenDefaultProject: () => void;
  onOpenCustomProject: () => void;
  onNewProjectNameChange: (value: string) => void;
  onCustomProjectPathChange: (value: string) => void;
  onApplyCustomProject: () => void;
  onCancelCustomProject: () => void;
  onProjectPicker: (element: HTMLElement | null) => void;
  onCustomProjectInput: (element: HTMLInputElement | null) => void;
};

function RenameIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>;
}

function DeleteIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 15H6L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /></svg>;
}

export const ProjectPicker = observer(function ProjectPicker(props: ProjectPickerProps) {
  const text = useUiText();
  const [menuPage, setMenuPage] = useState<"agents" | "projects">("agents");
  const agent = props.agentWorkspace?.active;
  const entries = agentPickerEntries(props.agentWorkspace?.agents ?? [], props.botDirectory?.own ?? [], props.botDirectory?.external ?? []);
  const activeKey = props.activeBot ? botPickerKey(props.activeBot) : agentPickerKey(agent?.id ?? "");
  const showProjects = !props.agentWorkspace || props.agentWorkspace.shellPolicy.projectNavigation === "local-picker";
  const openMenu = (page: "agents" | "projects") => {
    if (page === "projects" && !showProjects) return;
    setMenuPage(page);
    if (page === "agents" && (!props.isProjectMenuOpen || menuPage !== page)) props.botDirectory?.refresh();
    if (!props.isProjectMenuOpen || menuPage === page) props.onToggleMenu();
  };
  const openBot = (bot: BotCard) => {
    if (props.isProjectMenuOpen) props.onToggleMenu();
    props.onOpenBot?.(bot);
  };
  const customProjectInput = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const pick = (page: "projects" | "agents") => {
    if (document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
    openMenu(page);
  };
  const desktopEntries: ThemeViewRecord[] = props.desktop ? [
    { key: "project", fields: { name: props.activeProject.name, label: text("switchProject"), type: "project", icon: "project",
      expanded: props.isProjectMenuOpen && menuPage === "projects", disabled: !showProjects }, invoke: () => pick("projects") },
    ...(props.agentWorkspace ? [{ key: "manage", fields: { label: text("manageAgentsAndBots"), type: "manage",
      icon: "more", expanded: props.isProjectMenuOpen && menuPage === "agents" }, invoke: () => pick("agents") }] : []),
  ] : [];
  const setProjectPicker = useCallback((element: HTMLElement | null) => props.onProjectPicker(element), [props.onProjectPicker]);
  const setCustomProjectInput = useCallback((element: HTMLInputElement | null) => {
    customProjectInput.current = element;
    props.onCustomProjectInput(element);
  }, [props.onCustomProjectInput]);

  useLayoutEffect(() => {
    if (!props.isCustomProjectOpen || !customProjectInput.current) return;
    customProjectInput.current.focus();
    customProjectInput.current.select();
  }, [props.isCustomProjectOpen]);

  return <section ref={setProjectPicker} className="sidebar-section project-picker-section" onKeyDown={props.desktop ? event => {
    if (event.key !== "Escape" || event.defaultPrevented || !props.isProjectMenuOpen) return;
    event.preventDefault();
    props.onToggleMenu();
    trigger.current?.focus({ preventScroll: true });
  } : undefined}>
    {props.desktop ? props.desktop.panels.project && <WorkspaceThemeView views={props.desktop} panel={props.desktop.panels.project}
      model={{ sources: { entries: desktopEntries } }} /> : props.agentWorkspace ? <AgentNavigation controller={props.agentWorkspace} mobile={props.mobile === true}
      showProjects={showProjects} projectName={props.activeProject.name}
      entries={entries} activeKey={activeKey} onOpenAgent={props.onOpenAgent} onOpenBot={openBot}
      openMenu={props.isProjectMenuOpen ? menuPage : undefined} onOpenMenu={openMenu} />
    : <button className="project-select" type="button" onClick={() => openMenu("projects")} aria-expanded={props.isProjectMenuOpen} aria-label={text("switchProject")}>
      <strong>{agent?.name ?? props.activeProject.name}</strong>
      <span>{agent ? agent.description || text("generalAssistant") : projectLocationLabel(props.activeProject, props.activeExecutionMode)}</span>
    </button>}
    {props.isProjectMenuOpen && props.agentWorkspace && menuPage === "agents" ? <AgentSwitcherMenu controller={props.agentWorkspace}
      entries={entries} activeKey={activeKey} directory={props.botDirectory} openAgent={props.onOpenAgent}
      openBot={props.onOpenBot && openBot} /> : props.isProjectMenuOpen && showProjects && <div className="project-menu" aria-label={text("switchProject")}>
      {props.projects.map(project => <div key={project.id} className="project-menu-row">
        {props.canManageProjects && props.deletingProjectId === project.id ? <span className="project-delete-confirm">
          <span className="project-delete-title">{text("deleteProjectConfirm")}</span>
          <span className="project-delete-actions" onClick={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
            <button type="button" onClick={event => { event.stopPropagation(); props.onConfirmDelete(project.id, "keepData"); }}>{text("keepProjectData")}</button>
            <button className="danger" type="button" onClick={event => { event.stopPropagation(); props.onConfirmDelete(project.id, "deleteData"); }}>{text("deleteProjectData")}</button>
            <button type="button" onClick={event => { event.stopPropagation(); props.onCancelDelete(); }}>{text("cancel")}</button>
          </span>
        </span> : props.canManageProjects && props.editingProjectId === project.id ? <input
          className="project-custom-input project-rename-input"
          type="text"
          autoFocus
          placeholder={text("projectName")}
          value={props.projectNameDraft}
          onClick={event => event.stopPropagation()}
          onMouseDown={event => event.stopPropagation()}
          onChange={event => props.onProjectNameDraftChange(event.currentTarget.value)}
          onBlur={props.onApplyRename}
          onKeyDown={event => {
            if (event.key === "Enter") { event.preventDefault(); props.onApplyRename(); }
            else if (event.key === "Escape") { event.preventDefault(); props.onCancelRename(); }
          }}
        /> : <>
          <button className={`project-menu-item${project.id === props.activeProjectId ? " active" : ""}`} type="button" onClick={() => props.onSelectProject(project.id)}>
            <strong>{project.name}</strong>
            <span>{projectLocationLabel(project, props.activeExecutionMode)}</span>
          </button>
          {props.canManageProjects && <button className="project-icon-action" type="button" title={text("rename")} aria-label={text("rename")} onClick={event => { event.stopPropagation(); props.onStartRename(project); }}><RenameIcon /></button>}
          {props.canManageProjects && !project.managedStorage && <button className="project-icon-action danger project-delete-trigger" type="button" title={text("deleteProject")} aria-label={text("deleteProject")} onClick={event => { event.stopPropagation(); props.onStartDelete(project); }}><DeleteIcon /></button>}
        </>}
      </div>)}
      {!props.isCustomProjectOpen && props.canManageProjects && <>
        <button className="project-menu-action with-divider" type="button" title={text("addProject")} onClick={props.onOpenDefaultProject}>
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 3a1 1 0 0 1 1-1h2l1 1.5h3.5A.5.5 0 0 1 9 4v4a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 1 8Z" /></svg>
          <span>{text("addProject")}</span>
        </button>
        <button className="project-menu-action" type="button" title={text("addProjectFromFolder")} onClick={props.onOpenCustomProject}>
          <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1v8M1 5h8" /></svg>
          <span>{text("addProjectFromFolder")}</span>
        </button>
      </>}
      {props.isCustomProjectOpen && props.canManageProjects && <div className="project-custom-box">
        <input ref={setCustomProjectInput} className="project-custom-input" type="text" placeholder={text("projectName")} value={props.newProjectName}
          onClick={event => event.stopPropagation()} onChange={event => props.onNewProjectNameChange(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Enter") { event.preventDefault(); props.onApplyCustomProject(); }
            else if (event.key === "Escape") { event.preventDefault(); props.onCancelCustomProject(); }
          }} />
        <input className="project-custom-input" type="text" readOnly={props.customProjectMode === "default"} value={props.customProjectPath}
          placeholder={props.customProjectMode === "default" ? text("defaultWorkingFolderLoading") : text("workingDirectoryPath")}
          onClick={event => event.stopPropagation()} onChange={event => props.onCustomProjectPathChange(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Enter") { event.preventDefault(); props.onApplyCustomProject(); }
            else if (event.key === "Escape") { event.preventDefault(); props.onCancelCustomProject(); }
          }} />
        {props.customProjectError && <div className="project-custom-error">{props.customProjectError}</div>}
        <div className="project-custom-actions">
          <button className="primary" type="button" disabled={props.isCreatingDefaultProject || !props.newProjectName.trim() || !props.customProjectPath.trim()} onClick={props.onApplyCustomProject}>{text("addAction")}</button>
          <button type="button" onClick={props.onCancelCustomProject}>{text("cancel")}</button>
        </div>
      </div>}
    </div>}
  </section>;
});
