import { useCallback, useRef, type ReactNode } from "react";
import { GitBranch, PanelLeft, PanelRight, ShieldPlus } from "lucide-react";

type TopPanel = "branches" | "system" | null;
type StatRow = { label: string; value: string };

type Text = (key: "branches" | "systemPrompt" | "conversationStatistics" | "tokenBreakdown" | "tokenEstimateHint") => string;

export type ChatToolbarProps = {
  hasActiveApp: boolean;
  isSidebarOpen: boolean;
  activeTopPanel: TopPanel;
  isRightPanelVisible: boolean;
  sidebarToggleTitle: string;
  rightPanelToggleTitle: string;
  topbarStats: readonly StatRow[];
  tokenBreakdownRows?: readonly StatRow[];
  onToggleSidebar?: () => void;
  onToggleTopPanel: (panel: Exclude<TopPanel, null>) => void;
  onToggleRightPanel?: () => void;
  onTopPanelTriggerGroup?: (element: HTMLElement | null) => void;
  onTokenDetails?: (element: HTMLDetailsElement | null) => void;
};

export function ChatToolbar(props: ChatToolbarProps & { text: Text; transfer?: ReactNode }) {
  const { text } = props;
  return <div className="chat-topbar">
    {!props.hasActiveApp && props.onToggleSidebar && <button
      className={`topbar-icon-button chat-shell-navigation${props.isSidebarOpen ? "" : " active"}`}
      type="button"
      title={props.sidebarToggleTitle}
      aria-label={props.sidebarToggleTitle}
      aria-expanded={props.isSidebarOpen}
      onClick={props.onToggleSidebar}
    ><PanelLeft aria-hidden/></button>}

    <div ref={props.onTopPanelTriggerGroup} className="topbar-session-tools">
      <span className="topbar-session-inline">
        {props.transfer}
        <button className={`topbar-text-button${props.activeTopPanel === "branches" ? " active" : ""}`} type="button" title={text("branches")} aria-label={text("branches")} onClick={() => props.onToggleTopPanel("branches")}>
          <GitBranch aria-hidden/>
          <span>{text("branches")}</span>
        </button>
        <button className={`topbar-text-button${props.activeTopPanel === "system" ? " active" : ""}`} type="button" title={text("systemPrompt")} aria-label={text("systemPrompt")} onClick={() => props.onToggleTopPanel("system")}>
          <ShieldPlus aria-hidden/>
          <span>{text("systemPrompt")}</span>
        </button>
      </span>
    </div>

    <ChatStatistics {...props} />
    {!props.hasActiveApp && props.onToggleRightPanel && <button
      className={`topbar-icon-button chat-shell-navigation right-panel-toggle${props.isRightPanelVisible ? "" : " active"}`}
      type="button"
      title={props.rightPanelToggleTitle}
      aria-label={props.rightPanelToggleTitle}
      onClick={props.onToggleRightPanel}
    ><PanelRight aria-hidden/></button>}
  </div>;
}

export function ChatStatistics(props: Pick<ChatToolbarProps, "topbarStats" | "tokenBreakdownRows" | "onTokenDetails"> & { text: Text }) {
  const { text } = props;
  const details = useRef<HTMLDetailsElement>(null);
  const setDetails = useCallback((element: HTMLDetailsElement | null) => {
    details.current = element;
    props.onTokenDetails?.(element);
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
        {!!props.tokenBreakdownRows?.length && <>
        <div className="topbar-token-breakdown-head"><strong>{text("tokenBreakdown")}</strong><span>{text("tokenEstimateHint")}</span></div>
        <div className="topbar-token-breakdown-list">
          {props.tokenBreakdownRows.map(item => <span key={item.label}><em>{item.label}</em><strong>{item.value}</strong></span>)}
        </div>
        </>}
      </div>
    </details>;
}
