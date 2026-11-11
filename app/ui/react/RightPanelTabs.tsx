import type { RightExtensionPanel } from "../app/right-panel";

export type RightPanelTabsProps = {
  activeTab: string;
  showChat?: boolean;
  panels: RightExtensionPanel[];
  onSelect: (tab: string) => void;
  onClose: () => void;
};

function PanelIcon({ kind }: { kind: "browser" | "extension" | "right-panel" }) {
  if (kind === "browser") return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M3 9h18M7 6.5h.01M10 6.5h.01"></path></svg>;
  if (kind === "extension") return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M9 3v18"></path></svg>;
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M15 3v18"></path></svg>;
}

export function RightPanelTabs(props: RightPanelTabsProps) {
  return <nav className="right-panel-tabs" aria-label="右侧面板视图">
    {props.showChat && <button type="button" className={props.activeTab === "chat" ? "active" : undefined} title="打开会话" onClick={() => props.onSelect("chat")}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4.03A2.5 2.5 0 0 1 4 13.5Z"></path><path d="M8 8h8M8 11.5h5"></path></svg>
      <span>会话</span>
    </button>}
    <button type="button" className={props.activeTab === "review" ? "active" : undefined} title="审核文件改动" onClick={() => props.onSelect("review")}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2"></circle><circle cx="6" cy="19" r="2"></circle><circle cx="18" cy="12" r="2"></circle><path d="M6 7v10M8 5h3a7 7 0 0 1 7 7"></path></svg>
      <span>审核</span>
    </button>
    {props.panels.map(panel => <button key={panel.key} type="button" className={props.activeTab === panel.key ? "active" : undefined}
      title={`${panel.extensionName} · ${panel.label}`} onClick={() => props.onSelect(panel.key)}>
      <PanelIcon kind={panel.icon === "browser" ? "browser" : "extension"} />
      <span>{panel.label}</span>
    </button>)}
    <button className="right-panel-tabs-close" type="button" title="隐藏右侧栏" aria-label="隐藏右侧栏" onClick={props.onClose}>
      <PanelIcon kind="right-panel" />
    </button>
  </nav>;
}
