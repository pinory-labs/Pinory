import { useCallback, useEffect, useRef, useState } from "react";
import { shouldBoundToolActivities, type ToolActivityItem } from "../app/tool-activity";

type ToolActivityGroupProps = {
  items: readonly ToolActivityItem[];
  onToggle: (id: string) => void;
};

export function ToolActivityGroup({ items, onToggle }: ToolActivityGroupProps) {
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

  return <div className={`tool-activity-group${hasLiveItem ? " live" : ""}`}>
    <div ref={viewport} className={`tool-activity-viewport${bounded ? " bounded" : ""}${bounded && faded ? " faded" : ""}`} onScroll={handleScroll}>
      <div ref={content} className="tool-activity-list">
        {items.map(item => <div key={item.id} className={`tool-activity-item${item.expanded ? " expanded" : ""}`} data-state={item.state}>
          <div className="tool-activity-row-shell">
            <button className="tool-activity-row" type="button" aria-expanded={item.expanded} onClick={() => onToggle(item.id)}>
              <span className="tool-activity-state" aria-hidden="true">
                {(item.state === "failed" || item.state === "timedOut") && <svg viewBox="0 0 16 16"><path d="m4.5 4.5 7 7m0-7-7 7" /></svg>}
                {item.state === "cancelled" && <svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>}
                {(item.state === "running" || item.state === "waiting") && <span />}
              </span>
              <strong>{item.title}</strong>
              <span className="tool-activity-preview" title={item.preview}>{item.preview}</span>
              {item.status && <em>{item.status}</em>}
              <svg className="tool-activity-chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" /></svg>
            </button>
          </div>
          {item.expanded && <div className="tool-activity-details">
            <section><span>参数</span><pre>{item.input}</pre></section>
            {item.hasResult && <section><span>结果</span><pre className={item.resultEmpty ? "empty" : undefined}>{item.result}</pre></section>}
          </div>}
        </div>)}
      </div>
    </div>
  </div>;
}
