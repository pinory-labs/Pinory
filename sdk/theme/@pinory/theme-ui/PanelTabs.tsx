import type { ReactNode } from "react";
import { X } from "lucide-react";

export type PanelItem = { key: string; label: string; extensionName?: string; icon?: unknown; kind?: "preview" };

export type PanelTabsProps<T extends PanelItem> = {
  activeTab: string;
  showChat?: boolean;
  showReview?: boolean;
  panels: readonly T[];
  closableTabs?: readonly string[];
  onSelect: (tab: string) => void;
  onCloseTab?: (tab: string) => void;
  onClose?: () => void;
  label?: string;
};

function PanelIcon({ kind }: { kind: "browser" | "extension" | "right-panel" }) {
  if (kind === "browser") return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M3 9h18M7 6.5h.01M10 6.5h.01"></path></svg>;
  if (kind === "extension") return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M9 3v18"></path></svg>;
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M15 3v18"></path></svg>;
}

export function PanelTabs<T extends PanelItem>(props: PanelTabsProps<T> & {
  text: (key: "closeAction" | "rightPanelViews" | "conversationsLabel" | "openConversation" | "reviewLabel" |
    "reviewFileChanges" | "hideRightSidebar") => string;
  previewIcon?: (panel: T) => ReactNode;
}) {
  const { text } = props;
  const closeTab = (key: string, label: string) => <button type="button" className="right-panel-tab-close"
    title={`${text("closeAction")} · ${label}`} aria-label={`${text("closeAction")} · ${label}`}
    onClick={event => { event.stopPropagation(); props.onCloseTab?.(key); }}><X size={13}/></button>;
  const tab = (key: string, label: string, icon: ReactNode, closable: boolean, title = label) =>
    <span key={key} className={`right-panel-tab${props.activeTab === key ? " active" : ""}`}>
      <button type="button" aria-pressed={props.activeTab === key} className="right-panel-tab-select"
        title={title} onClick={() => props.onSelect(key)}>{icon}<span>{label}</span></button>
      {closable && props.onCloseTab && closeTab(key, label)}
    </span>;
  return <nav className="right-panel-tabs" aria-label={props.label ?? text("rightPanelViews")}>
    {props.showChat && tab("chat", text("conversationsLabel"),
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4.03A2.5 2.5 0 0 1 4 13.5Z"></path><path d="M8 8h8M8 11.5h5"></path></svg>,
      false, text("openConversation"))}
    {props.showReview && tab("review", text("reviewLabel"),
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2"></circle><circle cx="6" cy="19" r="2"></circle><circle cx="18" cy="12" r="2"></circle><path d="M6 7v10M8 5h3a7 7 0 0 1 7 7"></path></svg>,
      Boolean(props.onCloseTab && props.closableTabs?.includes("review")), text("reviewFileChanges"))}
    {props.panels.map(panel => tab(panel.key, panel.label,
      panel.kind === "preview" ? props.previewIcon?.(panel) : <PanelIcon kind={panel.icon === "browser" ? "browser" : "extension"} />,
      Boolean(props.onCloseTab && props.closableTabs?.includes(panel.key)), panel.extensionName ? `${panel.extensionName} · ${panel.label}` : panel.label))}
    {props.onClose && <button className="right-panel-tabs-close" type="button" title={text("hideRightSidebar")} aria-label={text("hideRightSidebar")} onClick={props.onClose}>
      <PanelIcon kind="right-panel" />
    </button>}
  </nav>;
}
