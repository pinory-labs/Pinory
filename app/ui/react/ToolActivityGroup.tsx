import { useUiText } from "../app/interface-messages";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { shouldBoundToolActivities, type ToolActivityItem } from "../app/tool-activity";
import { CollaborationActivityContext } from "./collaboration-activity-context";
import { collaborationStatus } from "../app/collaboration-controller";
import { CollaborationActivityDetails } from "./CollaborationActivityDetails";
import { Bot } from "lucide-react";
import { BotOutputActions } from "./BotOutputActions";

type ToolActivityGroupProps = {
  items: readonly ToolActivityItem[];
  onToggle: (id: string) => void;
  recent?: boolean;
};

export function ToolActivityGroup({ items, onToggle, recent = false }: ToolActivityGroupProps) {
  const text = useUiText();
  const collaboration = useContext(CollaborationActivityContext);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const bounded = shouldBoundToolActivities(items.length, items.some(item => item.expanded));
  const boundedRef = useRef(bounded);
  const [faded, setFaded] = useState(false);
  const pinFrame = useRef<number | null>(null);
  boundedRef.current = bounded;

  const updateFade = useCallback(() => {
    setFaded((viewport.current?.scrollTop ?? 0) > 4);
  }, []);

  const pinLatest = useCallback(() => {
    if (!boundedRef.current || !stickToBottom.current || !viewport.current || pinFrame.current !== null) return;
    pinFrame.current = window.requestAnimationFrame(() => {
      pinFrame.current = null;
      if (!boundedRef.current || !stickToBottom.current || !viewport.current) return;
      viewport.current.scrollTop = viewport.current.scrollHeight;
      updateFade();
    });
  }, [updateFade]);

  useEffect(() => {
    if (!bounded) {
      stickToBottom.current = true;
      setFaded(false);
    }
    if (!bounded || !content.current) return;
    const observer = new ResizeObserver(pinLatest);
    observer.observe(content.current);
    pinLatest();
    return () => observer.disconnect();
  }, [bounded, pinLatest]);

  useEffect(() => () => {
    if (pinFrame.current !== null) window.cancelAnimationFrame(pinFrame.current);
  }, []);

  const handleScroll = () => {
    const element = viewport.current;
    if (!element || !bounded) return;
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 8;
    updateFade();
  };
  const hasLiveItem = items.some(item => item.state === "running" || item.state === "waiting");

  if (items.length === 0) return null;

  return <div className={`tool-activity-group${hasLiveItem ? " live" : ""}${recent ? " recent" : ""}`}>
    <div ref={viewport} className={`tool-activity-viewport${bounded ? " bounded" : ""}${bounded && faded ? " faded" : ""}`} onScroll={handleScroll}>
      <div ref={content} className="tool-activity-list">
        {items.map(item => {
          const reference = item.collaboration;
          const task = reference && collaboration?.tasks.find(task => reference.taskId ? task.id === reference.taskId
            : task.messageId === reference.callId && task.sourceSessionId === collaboration.sessionId && task.sourceAgentId === collaboration.agentId);
          const agentIds = reference?.agentIds.length ? reference.agentIds : [collaboration?.agentId];
          const names = [...new Set(agentIds.map(id => collaboration?.agents.find(agent => agent.id === id)?.name
            || task?.members.find(member => member.agentId === id)?.agentName).filter(Boolean))].join("、");
          const delegated = Boolean(reference && collaboration);
          const external = item.externalBot;
          const preview = delegated ? reference?.instruction || task?.title || item.preview : item.preview;
          const status = task ? collaborationStatus(task.status) : external?.statusKey ? text(external.statusKey)
            : item.status || (recent && item.state === "completed" ? text("activityCompleted") : "");
          return <div key={item.id} className={`tool-activity-item${item.expanded ? " expanded" : ""}${delegated || external ? " collaboration-activity" : ""}`} data-state={item.state}>
          <div className="tool-activity-row-shell">
            <button className="tool-activity-row" type="button" aria-expanded={item.expanded} onClick={() => onToggle(item.id)}>
              <span className="tool-activity-state" aria-hidden="true">
                {delegated ? <svg className="collaboration-glyph" viewBox="0 0 16 16"><circle cx="5" cy="4" r="2" /><path d="M1.5 12V10a3.5 3.5 0 0 1 7 0v2M10 2.5a2 2 0 0 1 0 4M11 8a3 3 0 0 1 3 3v1" /></svg> : external ? <Bot className="collaboration-glyph" size={16} /> : <>
                {(item.state === "failed" || item.state === "timedOut") && <svg viewBox="0 0 16 16"><path d="m4.5 4.5 7 7m0-7-7 7" /></svg>}
                {item.state === "cancelled" && <svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>}
                {(item.state === "running" || item.state === "waiting") && <span />}
                </>}
              </span>
              <strong>{delegated ? text("delegatedWorkNamed", { v1: names ? ` · ${names}` : "" }) : external
                ? `${external.kind === "own" ? text("ownBot") : external.kind === "external" ? text("externalBot") : "Bot"}${external.name ? ` · ${external.name}` : ""}` : item.title}</strong>
              <span className="tool-activity-preview" title={preview}>{preview}</span>
              {status && <em>{status}</em>}
              <svg className="tool-activity-chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg>
            </button>
          </div>
          {item.expanded && delegated && <CollaborationActivityDetails activity={reference!} input={item.input} result={item.result} />}
          {item.expanded && !delegated && <div className="tool-activity-details">
            <section><span>{text("parametersLabel")}</span><pre>{item.input}</pre></section>
            {item.hasResult && <section><span>{text("resultLabel")}</span><pre className={item.resultEmpty ? "empty" : undefined}>{item.result}</pre></section>}
            {external?.downloads?.length && <BotOutputActions projectId={external.projectId ?? ""}
              expiresAt={external.outputsExpireAt} files={external.downloads} />}
          </div>}
        </div>; })}
      </div>
    </div>
  </div>;
}
