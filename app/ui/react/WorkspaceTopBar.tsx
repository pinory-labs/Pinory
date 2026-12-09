import { useCallback, useRef } from "react";
import { SessionTransferMenu } from "./SessionTransferMenu";
import { useUiText } from "../app/interface-messages";

type TopPanel = "branches" | "system" | null;
type StatRow = { label: string; value: string };

export type WorkspaceTopBarProps = {
  hasActiveApp: boolean;
  isSidebarOpen: boolean;
  isDarkMode: boolean;
  activeTopPanel: TopPanel;
  isRightPanelVisible: boolean;
  sidebarToggleTitle: string;
  rightPanelToggleTitle: string;
  isBlankSession: boolean;
  isMobileLayout: boolean;
  topbarStats: readonly StatRow[];
  tokenBreakdownRows: readonly StatRow[];
  onToggleSidebar?: () => void;
  onToggleTopPanel: (panel: Exclude<TopPanel, null>) => void;
  onToggleRightPanel?: () => void;
  onExportSession: (format: "html" | "jsonl") => void;
  onImportSession: (file: File) => void;
  onTopPanelTriggerGroup: (element: HTMLElement | null) => void;
  onTokenDetails: (element: HTMLDetailsElement | null) => void;
};

function PanelIcon({ kind }: { kind: "left" | "right" }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><path d={kind === "left" ? "M9 3v18" : "M15 3v18"} /></svg>;
}

export function WorkspaceChatTransfer(props: Pick<WorkspaceTopBarProps, "isBlankSession" | "isMobileLayout" | "isDarkMode" | "onExportSession" | "onImportSession">) {
  return <SessionTransferMenu blank={props.isBlankSession} mobile={props.isMobileLayout} dark={props.isDarkMode}
    onExport={props.onExportSession} onImport={props.onImportSession} />;
}

export function WorkspaceTopBar(props: WorkspaceTopBarProps) {
  const text = useUiText();
  return <div className="chat-topbar">
    {!props.hasActiveApp && props.onToggleSidebar && <button
      className={`topbar-icon-button${props.isSidebarOpen ? "" : " active"}`}
      type="button"
      title={props.sidebarToggleTitle}
      aria-label={props.sidebarToggleTitle}
      aria-expanded={props.isSidebarOpen}
      onClick={props.onToggleSidebar}
    ><PanelIcon kind="left" /></button>}

    <div ref={props.onTopPanelTriggerGroup} className="topbar-session-tools">
      <span className="topbar-session-inline">
        <WorkspaceChatTransfer {...props} />
        <button className={`topbar-text-button${props.activeTopPanel === "branches" ? " active" : ""}`} type="button" title={text("branches")} aria-label={text("branches")} onClick={() => props.onToggleTopPanel("branches")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2" /><circle cx="18" cy="18" r="2" /><path d="M6 8v3a7 7 0 0 0 7 7h3M6 8v10" /></svg>
          <span>{text("branches")}</span>
        </button>
        <button className={`topbar-text-button${props.activeTopPanel === "system" ? " active" : ""}`} type="button" title={text("systemPrompt")} aria-label={text("systemPrompt")} onClick={() => props.onToggleTopPanel("system")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 7v6c0 4 3.5 6.5 8 8 4.5-1.5 8-4 8-8V7l-8-4Z" /><path d="M9 12h6M12 9v6" /></svg>
          <span>{text("systemPrompt")}</span>
        </button>
      </span>
    </div>

    <WorkspaceChatStatistics {...props} />
    {!props.hasActiveApp && props.onToggleRightPanel && <button
      className={`topbar-icon-button right-panel-toggle${props.isRightPanelVisible ? "" : " active"}`}
      type="button"
      title={props.rightPanelToggleTitle}
      aria-label={props.rightPanelToggleTitle}
      onClick={props.onToggleRightPanel}
    ><PanelIcon kind="right" /></button>}
  </div>;
}

export function WorkspaceChatStatistics(props: Pick<WorkspaceTopBarProps, "topbarStats" | "tokenBreakdownRows" | "onTokenDetails">) {
  const text = useUiText();
  const details = useRef<HTMLDetailsElement>(null);
  const setDetails = useCallback((element: HTMLDetailsElement | null) => {
    details.current = element;
    props.onTokenDetails(element);
  }, [props.onTokenDetails]);
  return <details
      ref={setDetails}
      className="topbar-token-details"
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if (details.current) details.current.open = false;
      }}
    >
      <summary className="topbar-token-summary" aria-label={text("conversationStatistics")}>
        {props.topbarStats.map(item => <span key={item.label}><em>{item.label}</em><strong>{item.value}</strong></span>)}
      </summary>
      <div className="topbar-token-breakdown">
        <div className="topbar-token-breakdown-head"><strong>{text("conversationStatistics")}</strong></div>
        <div className="topbar-token-breakdown-list">
          {props.topbarStats.map(item => <span key={item.label}><em>{item.label}</em><strong>{item.value}</strong></span>)}
        </div>
        <div className="topbar-token-breakdown-head"><strong>{text("tokenBreakdown")}</strong><span>{text("tokenEstimateHint")}</span></div>
        <div className="topbar-token-breakdown-list">
          {props.tokenBreakdownRows.map(item => <span key={item.label}><em>{item.label}</em><strong>{item.value}</strong></span>)}
        </div>
      </div>
    </details>;
}
