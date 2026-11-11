import { useLayoutEffect, useState } from "react";
import type { AssistantProcessViewEntry } from "../app/tool-activity";
import { ThinkingDisclosure } from "./ThinkingDisclosure";
import { ToolActivityGroup } from "./ToolActivityGroup";

type AssistantProcessGroupProps = {
  active: boolean;
  entries: readonly AssistantProcessViewEntry[];
  onToggle: (id: string) => void;
};

export function AssistantProcessGroup({ active, entries, onToggle }: AssistantProcessGroupProps) {
  const latestEntry = entries.at(-1);
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const latestKey = latestEntry?.key;

  useLayoutEffect(() => setUserOpen(null), [latestKey]);

  const toolItems = entries.flatMap(entry => entry.kind === "toolGroup" ? entry.items : []);
  const hasLiveItem = active || toolItems.some(item => item.state === "running" || item.state === "waiting");
  const hasToolEntry = entries.some(entry => entry.kind === "toolGroup");
  const autoOpen = latestEntry?.kind === "thinkingGroup" && latestEntry.active;
  const open = userOpen ?? autoOpen;
  const latestTool = latestEntry?.kind === "toolGroup" ? latestEntry.items.at(-1) : null;
  const state = hasLiveItem ? "running" : latestTool?.state === "cancelled" ? "cancelled" : "completed";
  const title = state === "cancelled" ? "处理已取消" : hasLiveItem ? "处理中" : hasToolEntry ? "思考与执行" : "思考过程";
  const preview = hasLiveItem ? latestTool?.preview || latestTool?.status || "" : "";

  return <div className={`assistant-process${state === "running" ? " active" : ""}${open ? " expanded" : ""}`} data-state={state}>
    <button className="assistant-process-row" type="button" aria-expanded={open} onClick={() => setUserOpen(!open)}>
      <span className="assistant-process-state" aria-hidden="true">
        {state === "completed" && <svg className="assistant-process-history-icon" viewBox="0 0 16 16"><path d="M4 3v7a2 2 0 0 0 2 2h2M4 6h3M9 6h3M10 12h2" /></svg>}
        {state === "cancelled" && <svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>}
        {state === "running" && <span />}
      </span>
      <strong>{title}</strong>
      {preview && <span className="assistant-process-preview" title={preview}>{preview}</span>}
      <svg className="assistant-process-chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg>
    </button>
    {open && <div className="assistant-process-details">
      {entries.map(entry => entry.kind === "thinkingGroup"
        ? <ThinkingDisclosure key={entry.key} active={entry.active} thoughts={entry.thoughts} />
        : <ToolActivityGroup key={entry.key} items={entry.items} onToggle={onToggle} />)}
    </div>}
  </div>;
}
