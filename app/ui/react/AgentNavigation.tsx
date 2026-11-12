import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { observer } from "mobx-react-lite";
import { PanelsTopLeft, UsersRound } from "lucide-react";
import type { AgentWorkspaceController } from "../app/agent-workspace-controller";
import { agentNavigationLayout } from "../app/agent-navigation-layout";
import { observeLayout } from "../app/observe-layout";
import "./agent-navigation.css";

const hoverPreviewDelay = 150, swipePreviewInterval = 160, swipeStep = 72;

export const AgentNavigation = observer(function AgentNavigation({ controller, mobile, showProjects, projectName, openMenu, onOpenMenu }: {
  controller: AgentWorkspaceController; mobile: boolean; showProjects: boolean; projectName: string;
  openMenu?: "agents" | "projects"; onOpenMenu: (menu: "agents" | "projects") => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(170), [preview, setPreview] = useState<string>();
  const [switching, setSwitching] = useState(false), [error, setError] = useState("");
  const gesture = useRef<{ id: number; x: number; y: number; index: number; agentId?: string; moved: boolean } | undefined>(undefined);
  const suppressClick = useRef(false);
  const pendingPreview = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const lastPreviewAt = useRef(-Infinity);
  const active = controller.active ?? controller.agents[0];
  const expanded = Math.max(0, controller.agents.findIndex(agent => agent.id === (preview ?? active?.id)));
  const layout = agentNavigationLayout(width, controller.agents.length, expanded);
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
  }, [active?.id, controller.projectId]);
  const select = async (id: string) => {
    showPreview(id);
    if (switching || id === active?.id) return;
    setSwitching(true); setError("");
    try { await controller.select(id); }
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
      const index = Math.max(0, Math.min(controller.agents.length - 1, drag.index - Math.round(delta / swipeStep)));
      const id = controller.agents[index]?.id;
      if (id) queuePreview(id, false);
    } else if (event.pointerType === "mouse") {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-agent-index]");
      if (!button) { cancelPreview(); return; }
      const id = controller.agents[Number(button.dataset.agentIndex)]?.id;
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
      const hit = (event.target as HTMLElement).closest<HTMLElement>("[data-agent-index]");
      // Touch browsers may omit their compatibility click after a swipe.
      // This recognizer owns touch taps as well as swipes; mouse/keyboard
      // still use the native button click. Never dispatch both for one tap.
      if (drag.agentId && hit?.dataset.agentIndex === String(drag.index)) void select(drag.agentId);
    }
  };
  return <>
    <nav className="agent-navigation" aria-label="Agent 与项目" data-mobile={mobile} aria-busy={switching}>
      <div ref={rail} className="agent-navigation-rail" aria-label="切换 Agent"
        data-stacked={layout.stacked} onPointerMove={move} onPointerLeave={() => { if (!mobile && !gesture.current) showPreview(undefined); }}
        onPointerDown={event => {
          suppressClick.current = false;
          if (event.pointerType === "mouse" || !event.isPrimary || switching || !controller.agents.length) return;
          cancelPreview();
          const hit = (event.target as HTMLElement).closest<HTMLElement>("[data-agent-index]");
          const index = hit ? Number(hit.dataset.agentIndex) : expanded;
          gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, index, agentId: hit ? controller.agents[index]?.id : undefined, moved: false };
        }} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}>
        {layout.items.map(item => {
          const agent = controller.agents[item.index]!;
          return <button key={agent.id} type="button" data-agent-index={item.index}
            className={"agent-circle" + (!item.depth ? " expanded" : "") + (agent.id === active?.id ? " selected" : "")}
            aria-label={"切换到 Agent " + agent.name} aria-pressed={agent.id === active?.id}
            title={agent.name + " · " + (agent.description || "通用助手")} disabled={switching}
            style={{ left: item.left, width: item.width, zIndex: 20 - item.depth }}
            onFocus={() => showPreview(agent.id)} onKeyDown={event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const next = Math.max(0, Math.min(controller.agents.length - 1, item.index + (event.key === "ArrowLeft" ? -1 : 1)));
              showPreview(controller.agents[next]?.id);
              requestAnimationFrame(() => rail.current?.querySelector<HTMLButtonElement>('[data-agent-index="' + next + '"]')?.focus({ preventScroll: true }));
            }} onClick={event => { if (event.detail === 0 || !suppressClick.current) void select(agent.id); }}>
            <span className="agent-circle-avatar" aria-hidden="true">{Array.from(agent.name.trim())[0]?.toLocaleUpperCase()}</span>
            {!item.depth && <span className="agent-circle-copy"><strong>{agent.name}</strong><span>{agent.description || "通用助手"}</span></span>}
          </button>;
        })}
        {!active && <span className="agent-navigation-empty">{controller.loading ? "正在读取 Agent…" : "Agent"}</span>}
      </div>
      <div className="agent-navigation-actions">
        <button type="button" className="agent-navigation-action" aria-label="Agent 菜单" title="Agent 菜单"
          aria-expanded={openMenu === "agents"} onClick={() => onOpenMenu("agents")}><UsersRound size={16} /></button>
        {showProjects && <button type="button" className="agent-navigation-action" aria-label="项目菜单" title={"项目 · " + projectName}
          aria-expanded={openMenu === "projects"} onClick={() => onOpenMenu("projects")}><PanelsTopLeft size={16} /></button>}
      </div>
    </nav>
    {error && <p className="project-custom-error" role="alert">{error}</p>}
  </>;
});
