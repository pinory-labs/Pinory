import { useCallback, useRef, type ReactNode } from "react";
import { useTapButton } from "./tap-button";

export type SidebarControls = {
  open: boolean;
  backdropVisible: boolean;
  mobile: boolean;
  refreshing: boolean;
  canRefresh: boolean;
  refreshDone: boolean;
  securityPendingCount: number;
  onBrandSettings: () => void;
  onCreateSession: () => void;
  onRefresh: () => void;
  onCloseSidebar: () => void;
  onOpenModelManager: () => void;
  onOpenExtensionManager: () => void;
  onSettingsNav?: (element: HTMLDetailsElement | null) => void;
};

function RefreshIcon({ done }: { done: boolean }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    {done ? <path d="M20 6 9 17l-5-5" /> : <><path d="M21 12a9 9 0 0 1-15.4 6.4" /><path d="M3 12A9 9 0 0 1 18.4 5.6" /><path d="M18 2v4h-4" /><path d="M6 22v-4h4" /></>}
  </svg>;
}

export function WorkspaceSidebar(props: SidebarControls & {
  brandName: string; logo?: ReactNode; project: ReactNode; sessions: ReactNode; apps: ReactNode; expanded: boolean;
  pages: readonly { id: string; label: string; open: () => void }[];
  guide?: (dismiss: () => void) => ReactNode;
  text: (key: "hideSidebar" | "newConversation" | "newConversationButton" | "refreshed" | "refresh" |
    "settings" | "settingsCategories" | "models" | "extensions" | "projectAndConversations") => string;
}) {
  const { text, brandName } = props;
  const tap = useTapButton();
  const settingsNav = useRef<HTMLDetailsElement>(null);
  const setSettingsNav = useCallback((element: HTMLDetailsElement | null) => {
    settingsNav.current = element;
    props.onSettingsNav?.(element);
  }, [props.onSettingsNav]);
  const closeSettingsNav = () => { if (settingsNav.current) settingsNav.current.open = false; };
  if (!props.open) return props.backdropVisible
    ? <button className="sidebar-backdrop" type="button" aria-label={text("hideSidebar")} onClick={props.onCloseSidebar} />
    : null;
  const newSession = <button className="new-button" type="button" title={text("newConversation")} onClick={props.onCreateSession}>{text("newConversationButton")}</button>;
  const refresh = <button className={`refresh-button${props.refreshing ? " spinning" : ""}${props.refreshDone ? " done" : ""}`} type="button" title={text(props.refreshDone ? "refreshed" : "refresh")} aria-label={text("refresh")} disabled={!props.canRefresh} onClick={props.onRefresh}>
    <RefreshIcon done={props.refreshDone} />
  </button>;


  const toolbar = <div className="sidebar-top">
        <button className="brand-button" type="button" title={brandName} onClick={props.onBrandSettings}>
          {props.logo}<span className="brand-title">{brandName}</span>
        </button>
        {newSession}
        {refresh}
        {props.mobile && <button className="sidebar-close-button" type="button" title={text("hideSidebar")} aria-label={text("hideSidebar")} {...tap(props.onCloseSidebar)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
        </button>}
      </div>;
  const settings = <div className="sidebar-footer">
        <details ref={setSettingsNav} className="settings-nav" onKeyDown={event => { if (event.key === "Escape" && settingsNav.current) settingsNav.current.open = false; }}>
          <summary role="button" aria-label={text("settings")}>{text("settings")} {props.securityPendingCount > 0 && <em className="sidebar-footer-badge">{props.securityPendingCount}</em>}</summary>
          <nav aria-label={text("settingsCategories")}>
            {props.pages.map(page => <button key={page.id} type="button" onClick={page.open}>
              {page.label}{page.id === "permissions" && props.securityPendingCount > 0 && <em className="sidebar-footer-badge">{props.securityPendingCount}</em>}
            </button>)}
            {props.guide?.(closeSettingsNav)}
          </nav>
        </details>
        <button type="button" onClick={props.onOpenModelManager}>{text("models")}</button>
        <button type="button" onClick={props.onOpenExtensionManager}>{text("extensions")}</button>
      </div>;
  const lists = <div className={`sidebar-lists${props.expanded ? "" : " apps-collapsed"}`}>{props.sessions}{props.apps}</div>;
  return <>
    {props.backdropVisible && <button className="sidebar-backdrop" type="button" aria-label={text("hideSidebar")} onClick={props.onCloseSidebar} />}
    <aside className="sidebar" aria-label={text("projectAndConversations")}>
      {toolbar}{props.project}{lists}{settings}
    </aside>
  </>;
}
