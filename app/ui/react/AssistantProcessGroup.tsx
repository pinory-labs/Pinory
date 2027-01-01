import { ChevronDown, CircleAlert, FileText } from "lucide-react";
import { useUiText } from "../app/interface-messages";
import { liveToolPreview, type AssistantProcessViewEntry } from "../app/tool-activity";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { ToolActivityGroup } from "./ToolActivityGroup";
import { useContext } from "react";
import { CollaborationActivityContext } from "./collaboration-activity-context";

type AssistantProcessGroupProps = {
  active: boolean;
  entries: readonly AssistantProcessViewEntry[];
  expanded: boolean | undefined;
  inline?: boolean;
  liveToolEntryKey?: string;
  onExpand: (expanded: boolean) => void;
  onToggle: (id: string) => void;
};

export function AssistantProcessGroup({ active, entries, expanded, inline, liveToolEntryKey, onExpand, onToggle }: AssistantProcessGroupProps) {
  const text = useUiText();
  const collaboration = useContext(CollaborationActivityContext);
  let latestEntry: AssistantProcessViewEntry | undefined;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.kind === "toolGroup" || entry?.kind === "thinkingGroup") {
      latestEntry = entry;
      break;
    }
  }

  const toolItems = entries.flatMap(entry => entry.kind === "toolGroup" ? entry.items : []);
  const hasActiveDelegation = toolItems.some(item => item.collaboration && collaboration?.tasks.some(task => task.status === "running"
    && (item.collaboration!.taskId ? task.id === item.collaboration!.taskId : task.messageId === item.collaboration!.callId)));
  const hasLiveItem = active || hasActiveDelegation || toolItems.some(item => item.state === "running" || item.state === "waiting");
  const hasActionEntry = entries.some(entry => entry.kind !== "thinkingGroup");
  const autoOpen = latestEntry?.kind === "thinkingGroup" && latestEntry.active
    || hasActiveDelegation || toolItems.some(item => item.collaboration && (item.state === "running" || item.state === "waiting"));
  const open = inline || (expanded ?? autoOpen);
  const visibleEntries = open ? entries : entries.filter(entry => entry.key === liveToolEntryKey);
  const latestTool = latestEntry?.kind === "toolGroup" ? latestEntry.items.at(-1) : null;
  const state = hasLiveItem ? "running" : latestTool?.state === "cancelled" ? "cancelled" : "completed";
  const title = state === "cancelled" ? text("processingCancelled") : hasLiveItem ? text("processingLabel") : hasActionEntry ? text("reasoningAndActions") : text("reasoningProcess");
  const preview = hasLiveItem && !visibleEntries.length ? latestTool?.preview || latestTool?.status || "" : "";

  return <div className={`assistant-process${state === "running" ? " active" : ""}${open ? " expanded" : ""}${liveToolEntryKey ? " recent-tool" : ""}`} data-state={state}>
    {!inline && <button className="assistant-process-row" type="button" aria-expanded={open} onClick={() => onExpand(!open)}>
      <span className="assistant-process-state" aria-hidden="true">
        {state === "completed" && <svg className="assistant-process-history-icon" viewBox="0 0 16 16"><path d="M4 3v7a2 2 0 0 0 2 2h2M4 6h3M9 6h3M10 12h2" /></svg>}
        {state === "cancelled" && <svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>}
        {state === "running" && <span />}
      </span>
      <strong>{title}</strong>
      {preview && <span className="assistant-process-preview" title={preview}>{preview}</span>}
      <svg className="assistant-process-chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg>
    </button>}
    {visibleEntries.length > 0 && <div className="assistant-process-details">
      {visibleEntries.map(entry => entry.kind === "thinkingGroup"
        ? <ThinkingDisclosure key={entry.key} active={entry.active} thoughts={entry.thoughts} />
        : entry.kind === "toolGroup"
          ? <ToolActivityGroup key={entry.key} items={open ? entry.items : liveToolPreview(entry.items)} recent={!open} onToggle={onToggle} />
          : entry.kind === "compaction" ? <div key={entry.key} className="assistant-process-summary">
            <span className="assistant-process-summary-label"><FileText size={12} aria-hidden="true" />{text("contextSummarized")}</span>
            {entry.detail && <span className="assistant-process-summary-detail" title={entry.detail}>{entry.detail}</span>}
            {entry.time && <time>{entry.time}</time>}
          </div> : <details key={entry.key} className="assistant-process-recovery">
            <summary className="assistant-process-summary">
              <span className="assistant-process-summary-label"><CircleAlert size={12} aria-hidden="true" />{entry.failure.reason}</span>
              <span>{text("chatFailureRecovered")}</span>
              {entry.time && <time>{entry.time}</time>}
              <ChevronDown className="assistant-error-chevron" aria-hidden="true" />
            </summary>
            {entry.failure.model && <div className="assistant-error-model">{entry.failure.model}</div>}
            <pre className="assistant-error-detail">{entry.failure.detail}</pre>
          </details>)}
    </div>}
  </div>;
}
