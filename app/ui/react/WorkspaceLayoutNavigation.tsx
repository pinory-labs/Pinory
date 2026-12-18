import { useUiText } from "../app/interface-messages";
import { observer } from "mobx-react-lite";
import { useThemeText } from "./workspace-theme-text";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import type { WorkspaceBlockView, WorkspaceRegionItem } from "../../../resources/extension-runtime/workspace-theme";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { workspaceRegionViews } from "../../../resources/extension-runtime/workspace-theme";
import type { Session } from "../app/types";
import type { AgentPickerEntry } from "../app/agent-picker-entries";
import type { WorkspaceActivityItem } from "../app/workspace-activity";
import type { AppDefinition } from "../../shared/apps";
import { AppIcon } from "./WorkspaceIcon";
import { WorkspaceThemeView } from "./WorkspaceThemeView";

function LauncherMenu({ title, keepOpen, children }: { title: string; keepOpen?: boolean; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>
    {open && <div className="workspace-recent-sessions" onClick={event => {
      if (!keepOpen && event.target instanceof Element && event.target.closest("button")) {
        const menu = event.currentTarget.closest("details");
        if (menu?.contains(document.activeElement)) menu.querySelector<HTMLElement>("summary")?.focus();
        if (menu) menu.open = false;
      }
    }} onKeyDown={event => {
      if (event.key !== "Escape") return;
      const menu = event.currentTarget.closest("details");
      menu?.querySelector<HTMLElement>("summary")?.focus();
      if (menu) menu.open = false;
    }}>{children()}</div>}
  </details>;
}

// Arrow keys enhance native buttons. Tab/Enter retain their normal behavior.
function moveCardFocus(event: KeyboardEvent<HTMLDivElement>) {
  const direction = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, number[]>)[event.key];
  if (!direction || !(event.target instanceof HTMLButtonElement) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])"));
  const origin = event.target.getBoundingClientRect();
  const [x, y] = direction;
  const nearest = buttons.flatMap(button => {
    const rect = button.getBoundingClientRect();
    const dx = rect.left + rect.width / 2 - origin.left - origin.width / 2;
    const dy = rect.top + rect.height / 2 - origin.top - origin.height / 2;
    const forward = dx * x + dy * y;
    return forward > 1 ? [{ button, distance: forward + 2 * Math.abs(dy * x + dx * y) }] : [];
  }).sort((a, b) => a.distance - b.distance)[0];
  if (nearest) { event.preventDefault(); nearest.button.focus(); }
}

function ActivityItems({ read, openActivity }: {
  read: () => Promise<WorkspaceActivityItem[]>; openActivity: (item: WorkspaceActivityItem) => void;
}) {
  const text = useUiText();
  const [items, setItems] = useState<WorkspaceActivityItem[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void read().then(rows => { if (current) setItems(rows.slice(0, 8)); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [read]);
  if (!items?.length) return <span>{text(failed ? "activityLoadFailed" : items ? "activityEmpty" : "activityLoading")}</span>;
  return items.map(item => {
    const label = `${item.title} · ${{ running: text("activityRunning"), completed: text("activityCompleted"), failed: text("activityFailed"), cancelled: text("cancelled") }[item.status]}`;
    return item.kind === "app" || item.target?.sessionId
      ? <button key={item.key} type="button" onClick={() => openActivity(item)}>{label}</button>
      : <span key={item.key}>{label}</span>;
  });
}

type BlockList = Extract<WorkspaceBlockView, { display: string }>;
export type WorkspaceSelectionRoute = string | false | undefined;
function selectionRoute(view: BlockList): WorkspaceSelectionRoute {
  return !view.onSelect ? undefined : "stay" in view.onSelect ? false : view.onSelect.page;
}
export type WorkspaceNavigationModel = {
  projects: readonly { id: string; name: string }[];
  activeProject: string;
  applications: { pinned: readonly AppDefinition[]; available: readonly AppDefinition[]; active: string };
  readActivity: () => Promise<WorkspaceActivityItem[]>;
  sessions: readonly Session[];
  activeSession?: string;
  openSession: (id: string, page?: WorkspaceSelectionRoute) => void;
  views?: WorkspaceViews;
  agents: readonly AgentPickerEntry[];
  activeAgent: string;
  openAgent: (entry: AgentPickerEntry, page?: WorkspaceSelectionRoute) => void;
  openProject: (id: string, page?: WorkspaceSelectionRoute) => void;
  directoryLabel: string;
  sidebarOpen?: boolean;
  toggleSidebar: () => void;
  openApp: (app: AppDefinition, page?: WorkspaceSelectionRoute) => void;
  openActivity: (item: WorkspaceActivityItem) => void;
  showChat: () => void;
  showSettings: () => void;
  showChanges: () => void;
  goToPage: (id: string) => void;
  activePage?: string;
  goBack?: () => void;
};

export const WorkspaceLayoutNavigation = observer(function WorkspaceLayoutNavigation({ model, position, views, returnToChat }: {
  model: WorkspaceNavigationModel;
  position: "top" | "bottom" | "cell";
  views: readonly WorkspaceRegionItem[];
  returnToChat?: boolean;
}) {
  const text = useUiText();
  const translate = useThemeText();
  const { sessions, activeSession, openSession, agents, activeAgent, openAgent, openProject,
    directoryLabel, sidebarOpen, toggleSidebar, openApp, openActivity, showChat, showSettings, showChanges, goToPage, activePage, goBack } = model;
  const list = (view: BlockList, label: string, items: () => ReactNode) => {
    const title = translate(view.title) ?? label;
    return view.display === "menu" ? <LauncherMenu title={title} keepOpen={view.onSelect?.menu === "keep"}>{items}</LauncherMenu>
      : <div className="workspace-inline-block" data-display={view.display} role="group" aria-label={title}
          onKeyDown={view.display === "cards" || view.display === "rail" ? moveCardFocus : undefined}>{items()}</div>;
  };
  function render(view: WorkspaceBlockView) {
    switch (view.block) {
      case "link": return <button type="button" aria-current={view.page === activePage ? "page" : undefined} onClick={() => goToPage(view.page)}>{translate(view.label)}</button>;
      case "back": return goBack && <button type="button" onClick={goBack}>{text("back")}</button>;
      case "project": return <button type="button" aria-expanded={sidebarOpen} onClick={toggleSidebar}>{directoryLabel}</button>;
      case "chat": return <button type="button" onClick={showChat}>{text("chat")}</button>;
      case "settings": return <button type="button" onClick={showSettings}>{text("settings")}</button>;
      case "projects": return list(view, text("projectLabel"), () => model.projects.length ? model.projects.slice(0, view.limit ?? 6).map(project =>
        <button key={project.id} type="button" aria-current={project.id === model.activeProject ? "true" : undefined}
          onClick={() => openProject(project.id, selectionRoute(view))}>{project.name}</button>) : <span>{text("noProjects")}</span>);
      case "agents": return list(view, text("agentsAndBots"), () => agents.length ? agents.slice(0, view.limit ?? 6).map(entry =>
        <button type="button" key={entry.key} aria-current={entry.key === activeAgent ? "true" : undefined}
          onClick={() => openAgent(entry, selectionRoute(view))}>{entry.name}</button>) : <span>{text("noAgents")}</span>);
      case "sessions": {
        const panel = model.views?.panels.recent;
        if (view.display === "custom" && panel && model.views) return <WorkspaceThemeView views={model.views} panel={panel} model={{
          sources: { sessions: sessions.slice(0, view.limit ?? 6).map(session => ({
            key: session.id, fields: { name: session.title || text("untitledSession"), description: session.time,
              active: session.id === activeSession, icon: "chat" },
            invoke: () => openSession(session.id, selectionRoute(view)),
          })) },
        }} />;
        return list(view, text("recentConversations"), () => sessions.length ? sessions.slice(0, view.limit ?? 6).map(session =>
        <button type="button" key={session.id} aria-current={session.id === activeSession ? "true" : undefined}
          onClick={() => openSession(session.id, selectionRoute(view))}>{session.title || text("untitledSession")}</button>) : <span>{text("noConversations")}</span>);
      }
      case "apps": {
        const apps = view.source === "available" ? model.applications.available : model.applications.pinned;
        return list(view, view.source === "available" ? text("apps") : text("favoriteApps"), () => apps.length ? apps.slice(0, view.limit ?? 6).map(app =>
          <button key={app.key} type="button" aria-pressed={app.key === model.applications.active} onClick={() => openApp(app, selectionRoute(view))}>
            {(view.display === "cards" || view.display === "rail") && <AppIcon appKey={app.key} />}{app.label}
          </button>) : <span>{view.source === "available" ? text("noAvailableApps") : text("noPinnedApps")}</span>);
      }
      case "activity": return <LauncherMenu title={text("activityLabel")}>{() => <ActivityItems key={model.activeProject} read={model.readActivity} openActivity={openActivity} />}</LauncherMenu>;
      case "changes": return <button type="button" onClick={showChanges}>{text("fileChanges")}</button>;
    }
  }
  function renderItem(item: WorkspaceRegionItem, index: number): ReactNode {
    return "block" in item
      ? <div className="workspace-launcher-block" key={`${index}:${item.block}`}>{render(item)}</div>
      : <div className="workspace-launcher-group" data-direction={item.container} key={`${index}:${item.container}`}>
          {item.children.map(renderItem)}
        </div>;
  }
  if (!goBack && !returnToChat && !Array.from(workspaceRegionViews(views)).some(view => view.block !== "back")) return null;
  return <nav className="workspace-layout-navigation" data-position={position} aria-label={position === "top" ? text("topWorkspaceNavigation") : position === "cell" ? text("pageNavigation") : text("workspaceNavigation")}>
    {returnToChat && model.applications.active && <button type="button" onClick={showChat}>{text("chat")}</button>}
    {views.map(renderItem)}
  </nav>;
});
