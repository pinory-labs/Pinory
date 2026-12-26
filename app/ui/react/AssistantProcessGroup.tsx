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
  liveToolEntryKey?: string;
  onExpand: (expanded: boolean) => void;
  onToggle: (id: string) => void;
};

export function AssistantProcessGroup({ active, entries, expanded, liveToolEntryKey, onExpand, onToggle }: AssistantProcessGroupProps) {
  const text = useUiText();
  const collaboration = useContext(CollaborationActivityContext);
  const latestEntry = entries.at(-1);

  const toolItems = entries.flatMap(entry => entry.kind === "toolGroup" ? entry.items : []);
  const hasActiveDelegation = toolItems.some(item => item.collaboration && collaboration?.tasks.some(task => task.status === "running"
    && (item.collaboration!.taskId ? task.id === item.collaboration!.taskId : task.messageId === item.collaboration!.callId)));
  const hasLiveItem = active || hasActiveDelegation || toolItems.some(item => item.state === "running" || item.state === "waiting");
  const hasToolEntry = entries.some(entry => entry.kind === "toolGroup");
  const autoOpen = latestEntry?.kind === "thinkingGroup" && latestEntry.active
    || hasActiveDelegation || toolItems.some(item => item.collaboration && (item.state === "running" || item.state === "waiting"));
  const open = expanded ?? autoOpen;
  const visibleEntries = open ? entries : entries.filter(entry => entry.key === liveToolEntryKey);
  const latestTool = latestEntry?.kind === "toolGroup" ? latestEntry.items.at(-1) : null;
  const state = hasLiveItem ? "running" : latestTool?.state === "cancelled" ? "cancelled" : "completed";
  const title = state === "cancelled" ? text("processingCancelled") : hasLiveItem ? text("processingLabel") : hasToolEntry ? text("reasoningAndActions") : text("reasoningProcess");
  const preview = hasLiveItem && !visibleEntries.length ? latestTool?.preview || latestTool?.status || "" : "";

  return <div className={`assistant-process${state === "running" ? " active" : ""}${open ? " expanded" : ""}${liveToolEntryKey ? " recent-tool" : ""}`} data-state={state}>
    <button className="assistant-process-row" type="button" aria-expanded={open} onClick={() => onExpand(!open)}>
      <span className="assistant-process-state" aria-hidden="true">
        {state === "completed" && <svg className="assistant-process-history-icon" viewBox="0 0 16 16"><path d="M4 3v7a2 2 0 0 0 2 2h2M4 6h3M9 6h3M10 12h2" /></svg>}
        {state === "cancelled" && <svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>}
        {state === "running" && <span />}
      </span>
      <strong>{title}</strong>
      {preview && <span className="assistant-process-preview" title={preview}>{preview}</span>}
      <svg className="assistant-process-chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg>
    </button>
    {visibleEntries.length > 0 && <div className="assistant-process-details">
      {visibleEntries.map(entry => entry.kind === "thinkingGroup"
        ? <ThinkingDisclosure key={entry.key} active={entry.active} thoughts={entry.thoughts} />
        : <ToolActivityGroup key={entry.key} items={open ? entry.items : liveToolPreview(entry.items)} recent={!open} onToggle={onToggle} />)}
    </div>}
  </div>;
}
