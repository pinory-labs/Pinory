import { Fragment, useCallback, useRef, type ReactNode } from "react";
import type { AppDefinition } from "../../shared/apps";
import type { SettingsPageKey } from "../app/types";
import { AppsLauncher, type AppsLauncherProps } from "./AppsLauncher";
import { HomeScreenGuide } from "./HomeScreenGuide";
import { BrandMark, useBrandName } from "./BrandMark";
import { ProjectPicker, type ProjectPickerProps } from "./ProjectPicker";
import { SessionList, type SessionListProps } from "./SessionList";
import { sidebarSettingsKeys } from "./SettingsPageFrame";
import { useUiText } from "../app/interface-messages";
import { useThemeText } from "./workspace-theme-text";
import { workspacePageKey } from "./workspace-bindings";
import type { WorkspaceDirectorySection, WorkspaceDirectorySections, WorkspaceRegionItem } from "../../../resources/extension-runtime/workspace-theme";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { WorkspaceThemeView, type ThemeViewRecord } from "./WorkspaceThemeView";

export type AppsLauncherState = Pick<AppsLauncherProps<AppDefinition>,
  "apps" | "pinnedKeys" | "activeKey" | "openingKey" | "view" | "expanded" | "all" | "error" | "catalogError" | "preferencesError">;

export type WorkspaceSidebarProps = {
  placement?: "agent-window" | "embedded";
  directorySections?: WorkspaceDirectorySections;
  renderNavigation?: (views: WorkspaceRegionItem[]) => ReactNode;
  views?: WorkspaceViews;
  open: boolean;
  backdropVisible: boolean;
  mobile: boolean;
  refreshing: boolean;
  refreshDone: boolean;
  project: ProjectPickerProps;
  sessions: SessionListProps;
  apps: AppsLauncherState;
  securityPendingCount: number;
  onBrandSettings: () => void;
  onCreateSession: () => void;
  onRefresh: () => void;
  onCloseSidebar: () => void;
  onOpenSettings: (page: SettingsPageKey) => void;
  onOpenModelManager: () => void;
  onOpenExtensionManager: () => void;
  onSettingsNav: (element: HTMLDetailsElement | null) => void;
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
  const translate = useThemeText();
  const text = useUiText();
  const { combined: brandName } = useBrandName();
  const settingsNav = useRef<HTMLDetailsElement>(null);
  const setSettingsNav = useCallback((element: HTMLDetailsElement | null) => {
    settingsNav.current = element;
    props.onSettingsNav(element);
  }, [props.onSettingsNav]);
  const closeSettingsNav = () => { if (settingsNav.current) settingsNav.current.open = false; };
  if (!props.open) return props.backdropVisible
    ? <button className="sidebar-backdrop" type="button" aria-label={text("hideSidebar")} onClick={props.onCloseSidebar} />
    : null;
  const picker = <ProjectPicker {...props.project} mobile={props.mobile} />;
  const sessions = <SessionList {...props.sessions} />;
  const newSession = <button className="new-button" type="button" title={text("newConversation")} onClick={props.onCreateSession}>{text("newConversationButton")}</button>;
  const refresh = <button className={`refresh-button${props.refreshing ? " spinning" : ""}${props.refreshDone ? " done" : ""}`} type="button" title={text(props.refreshDone ? "refreshed" : "refresh")} aria-label={text("refresh")} disabled={props.refreshing} onClick={props.onRefresh}>
    <RefreshIcon done={props.refreshDone} />
  </button>;

  const panel = props.views?.panels.sidebar;
  if (props.placement === "agent-window" && !panel) return <aside className="sidebar workspace-agent-rail" aria-label={text("agentNavigation")}>
    {picker}
    <div className="workspace-agent-rail-header"><strong>{text("conversation")}</strong>{newSession}{refresh}</div>
    {sessions}
  </aside>;

  const toolbar = <div className="sidebar-top">
        <button className="brand-button" type="button" title={brandName} onClick={props.onBrandSettings}>
          <BrandMark className="brand-mark" size={26} /><span className="brand-title">{brandName}</span>
        </button>
        {newSession}
        {refresh}
        {props.mobile && <button className="sidebar-close-button" type="button" title={text("hideSidebar")} aria-label={text("hideSidebar")} onClick={props.onCloseSidebar}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
        </button>}
      </div>;
  const apps = <AppsLauncher<AppDefinition> {...props.apps} onOpen={props.onOpenApp} onTogglePin={props.onTogglePinApp}
          onReorder={props.onReorderApps} onToggleExpanded={props.onToggleAppsExpanded} onExpand={props.onExpandApps}
          onToggleView={props.onToggleAppsView} onToggleAll={props.onToggleAllApps} onDetails={props.onAppErrorDetails} />;
  const settings = <div className="sidebar-footer">
        <details ref={setSettingsNav} className="settings-nav" onKeyDown={event => { if (event.key === "Escape" && settingsNav.current) settingsNav.current.open = false; }}>
          <summary role="button" aria-label={text("settings")}>{text("settings")} {props.securityPendingCount > 0 && <em className="sidebar-footer-badge">{props.securityPendingCount}</em>}</summary>
          <nav aria-label={text("settingsCategories")}>
            {sidebarSettingsKeys.map(key => <button key={key} type="button"
              onClick={() => props.onOpenSettings(workspacePageKey(key))}>
              {text(key)}{key === "permissions" && props.securityPendingCount > 0 && <em className="sidebar-footer-badge">{props.securityPendingCount}</em>}
            </button>)}
            <HomeScreenGuide onOpen={closeSettingsNav} />
          </nav>
        </details>
        <button type="button" onClick={props.onOpenModelManager}>{text("models")}</button>
        <button type="button" onClick={props.onOpenExtensionManager}>{text("extensions")}</button>
      </div>;
  const sections: Record<WorkspaceDirectorySection, ReactNode> = { toolbar, projects: picker, sessions, apps, settings };
  const lists = <div className={`sidebar-lists${props.apps.expanded ? "" : " apps-collapsed"}`}>{sessions}{apps}</div>;
  const commands: ThemeViewRecord[] = panel ? [
    { key: "new-session", fields: { type: "new-session", name: text("newConversation"), label: text("newConversationButton"), icon: "plus" }, invoke: props.onCreateSession },
    { key: "refresh", fields: { type: "refresh", name: text(props.refreshDone ? "refreshed" : "refresh"), label: text("refresh"), icon: "refresh",
      disabled: props.refreshing }, invoke: props.onRefresh },
    ...(props.backdropVisible ? [{ key: "close", fields: { type: "close", name: text("closeAction"), label: text("hideSidebar"), icon: "close" }, invoke: props.onCloseSidebar }] : []),
  ] : [];
  const items = props.directorySections ?? (["toolbar", "projects", "sessions", "apps", "settings"] as const).map(section => ({section}));
  const adjacentLists = props.placement !== "embedded" && items.findIndex((item, index) => {
    const next = items[index + 1];
    return "section" in item && item.section === "sessions" && next && "section" in next && next.section === "apps";
  });
  return <>
    {props.backdropVisible && <button className="sidebar-backdrop" type="button" aria-label={text("hideSidebar")} onClick={props.onCloseSidebar} />}
    <aside className={props.placement === "embedded" ? "sidebar workspace-composed-directory" : props.placement === "agent-window" ? "sidebar workspace-agent-rail" : "sidebar"}
      aria-label={translate(panel?.label) ?? (props.placement === "embedded" ? text("projectAndConversations") : undefined)}>
      {panel && props.views ? <WorkspaceThemeView views={props.views} panel={panel} area="sidebar" model={{ sources: { commands }, slots: {
        "sidebar-toolbar": toolbar, "sidebar-projects": picker, "sidebar-sessions": sessions, "sidebar-apps": apps,
        "sidebar-settings": settings, "sidebar-lists": lists,
      } }} /> : items.map((item, index) => {
        if (adjacentLists === index) return <Fragment key="lists">{lists}</Fragment>;
        if (adjacentLists !== false && adjacentLists !== -1 && index === adjacentLists + 1) return null;
        if ("content" in item) return <div key={`navigation:${index}`} data-directory-section="navigation">{props.renderNavigation?.(item.content)}</div>;
        return props.placement === "embedded"
          ? <div key={item.section} data-directory-section={item.section}>{sections[item.section]}</div>
          : <Fragment key={item.section}>{sections[item.section]}</Fragment>;
      })}
    </aside>
  </>;
}
