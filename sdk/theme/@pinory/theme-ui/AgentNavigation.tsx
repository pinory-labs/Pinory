import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowUpRight, Bot, PanelsTopLeft, UsersRound } from "lucide-react";
import { agentNavigationLayout } from "./agent-navigation-layout.ts";
import { observeLayout } from "./observe-layout.ts";

const hoverPreviewDelay = 150, swipePreviewInterval = 160, swipeStep = 72;

export type AgentNavigationEntry = { key: string; name: string; description: string; bot?: { kind: "external" | "own" } };
export function AgentNavigation({ projectId, loading, entries, activeKey, mobile, showProjects, showAgentMenu = true, projectName, openMenu, onOpenMenu, onSelect, text }: {
  projectId: string; loading: boolean; mobile: boolean; showProjects: boolean; projectName: string;
  showAgentMenu?: boolean; openMenu?: "agents" | "projects"; onOpenMenu: (menu: "agents" | "projects") => void;
  entries: readonly AgentNavigationEntry[]; activeKey: string;
  onSelect: (key: string) => void | Promise<void>;
  text: (key: "agentsAndProjects" | "switchAgent" | "switchNamedAgent" | "externalBot" | "ownedBot" |
    "agentsLoading" | "agentMenu" | "projectMenu" | "projectMenuPrefix", args?: { v1: string; v2: string }) => string;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(170), [preview, setPreview] = useState<string>();
  const [switching, setSwitching] = useState(false), [error, setError] = useState("");
  const gesture = useRef<{ id: number; x: number; y: number; index: number; agentId?: string; moved: boolean } | undefined>(undefined);
  const suppressClick = useRef(false);
  const pendingPreview = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const lastPreviewAt = useRef(-Infinity);
  const expanded = Math.max(0, entries.findIndex(entry => entry.key === (preview ?? activeKey)));
  const layout = agentNavigationLayout(width, entries.length, expanded);
  useLayoutEffect(() => {
    const element = rail.current; if (!element) return;
    const measure = () => setWidth(element.clientWidth); measure();
    return observeLayout([element], measure);
  }, []);
  const cancelPreview = () => {
    if (pendingPreview.current) clearTimeout(pendingPreview.current.timer);
    pendingPreview.current = undefined;
  };
  const showPreview = (id?: string) => {
    cancelPreview(); lastPreviewAt.current = performance.now(); setPreview(id);
  };
  const queuePreview = (id: string, hover: boolean) => {
    if (id === preview) { cancelPreview(); return; }
    if (pendingPreview.current?.id === id) return;
    // Hover requires a short dwell. Swipes coalesce pointer events, keeping
    // only the latest target rather than replaying a queue after the gesture.
    if (hover) cancelPreview();
    else if (pendingPreview.current) { pendingPreview.current.id = id; return; }
    const delay = hover ? hoverPreviewDelay : Math.max(0, swipePreviewInterval - (performance.now() - lastPreviewAt.current));
    if (!delay) { showPreview(id); return; }
    pendingPreview.current = { id, timer: setTimeout(() => {
      const target = pendingPreview.current?.id;
      if (target) showPreview(target);
    }, delay) };
  };
  useLayoutEffect(() => {
    cancelPreview(); lastPreviewAt.current = -Infinity; setPreview(undefined);
    return cancelPreview;
  }, [activeKey, projectId]);
  const select = async (key: string) => {
    showPreview(key);
    if (switching) return;
    if (!entries.some(item => item.key === key)) return;
    setSwitching(true); setError("");
    try { await onSelect(key); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setSwitching(false); }
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const drag = gesture.current;
    if (drag && drag.id === event.pointerId) {
      const delta = event.clientX - drag.x;
      if (!drag.moved && Math.hypot(delta, event.clientY - drag.y) < 6) return;
      drag.moved = true;
      if (Math.abs(delta) < 6) return;
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
      const index = Math.max(0, Math.min(entries.length - 1, drag.index - Math.round(delta / swipeStep)));
      const id = entries[index]?.key;
      if (id) queuePreview(id, false);
    } else if (event.pointerType === "mouse") {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-agent-index]");
      if (!button) { cancelPreview(); return; }
      const id = entries[Number(button.dataset.agentIndex)]?.key;
      if (id) queuePreview(id, true);
    }
  };
  const finish = (event: PointerEvent<HTMLDivElement>, cancel = false) => {
    const drag = gesture.current; if (!drag || drag.id !== event.pointerId) return;
    gesture.current = undefined; suppressClick.current = true;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (cancel) showPreview(undefined);
    else if (drag.moved) { if (pendingPreview.current) showPreview(pendingPreview.current.id); }
    else if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) {
      const hit = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-agent-index]");
      // Touch browsers may omit their compatibility click after a swipe.
      // This recognizer owns touch taps as well as swipes; mouse/keyboard
      // still use the native button click. Never dispatch both for one tap.
      if (drag.agentId && hit?.dataset.agentIndex === String(drag.index)) {
        // The host checks the theme's focus before accepting its request.
        // On touch, the browser's default focus can come after pointerup.
        hit.focus({ preventScroll: true });
        void select(drag.agentId);
      }
    }
  };
  return <>
    <nav className="agent-navigation" aria-label={text("agentsAndProjects")} data-mobile={mobile} aria-busy={switching}>
      <div ref={rail} className="agent-navigation-rail" aria-label={text("switchAgent")}
        data-stacked={layout.stacked} onPointerMove={move} onPointerLeave={() => { if (!mobile && !gesture.current) showPreview(undefined); }}
        onPointerDown={event => {
          suppressClick.current = false;
          if (event.pointerType === "mouse" || !event.isPrimary || switching || !entries.length) return;
          cancelPreview();
          const hit = (event.target as HTMLElement).closest<HTMLElement>("[data-agent-index]");
          const index = hit ? Number(hit.dataset.agentIndex) : expanded;
          gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, index, agentId: hit ? entries[index]?.key : undefined, moved: false };
        }} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}>
        {layout.items.map(item => {
          const entry = entries[item.index]!, bot = entry.bot;
          return <button key={entry.key} type="button" data-agent-index={item.index}
            className={"agent-circle" + (!item.depth ? " expanded" : "") + (entry.key === activeKey ? " selected" : "")}
            aria-label={text("switchNamedAgent", { v1: bot ? text(bot.kind === "external" ? "externalBot" : "ownedBot") : "Agent", v2: entry.name })} aria-pressed={entry.key === activeKey}
            title={`${entry.name}${bot ? ` · ${text(bot.kind === "external" ? "externalBot" : "ownedBot")}` : ""} · ${entry.description}`} disabled={switching}
            style={{ left: item.left, width: item.width, zIndex: 20 - item.depth }}
            onFocus={() => showPreview(entry.key)} onKeyDown={event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const next = Math.max(0, Math.min(entries.length - 1, item.index + (event.key === "ArrowLeft" ? -1 : 1)));
              showPreview(entries[next]?.key);
              requestAnimationFrame(() => rail.current?.querySelector<HTMLButtonElement>('[data-agent-index="' + next + '"]')?.focus({ preventScroll: true }));
            }} onClick={event => { if (event.detail === 0 || !suppressClick.current) void select(entry.key); }}>
            <span className="agent-circle-avatar" aria-hidden="true">
              {Array.from(entry.name.trim())[0]?.toLocaleUpperCase()}
              {bot && <span className={`bot-circle-mark ${bot.kind}`} title={text(bot.kind === "external" ? "externalBot" : "ownedBot")}>
                {bot.kind === "external" ? <ArrowUpRight size={9} /> : <Bot size={9} />}
              </span>}
            </span>
            {!item.depth && <span className="agent-circle-copy"><strong>{entry.name}</strong><span>{entry.description}</span></span>}
          </button>;
        })}
        {!entries.length && <span className="agent-navigation-empty">{loading ? text("agentsLoading") : "Agent"}</span>}
      </div>
      <div className="agent-navigation-actions">
        {showAgentMenu && <button type="button" className="agent-navigation-action" aria-label={text("agentMenu")} title={text("agentMenu")}
          aria-expanded={openMenu === "agents"} onClick={() => onOpenMenu("agents")}><UsersRound size={16} /></button>}
        {showProjects && <button type="button" className="agent-navigation-action" aria-label={text("projectMenu")} title={text("projectMenuPrefix") + projectName}
          aria-expanded={openMenu === "projects"} onClick={() => onOpenMenu("projects")}><PanelsTopLeft size={16} /></button>}
      </div>
    </nav>
    {error && <p className="project-custom-error" role="alert">{error}</p>}
  </>;
}
