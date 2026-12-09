import { useUiText } from "../app/interface-messages";
import { ArrowUpRight, PanelRight, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { observeLayout } from "../app/observe-layout";
import type { InspectorTab } from "./WorkspacePanelNavigation";
import { RightPanelTabs } from "./RightPanelTabs";
import { WorkspaceThemeView } from "./WorkspaceThemeView";
import { workspacePanelTabs } from "./WorkspacePanelNavigation";

type Stage = RefObject<HTMLDivElement | null>;

function DockWidthHandle({ stage, panel, edge }: { stage: Stage; panel: RefObject<HTMLElement | null>; edge: "start" | "end" }) {
  const text = useUiText();
  const [width, setWidth] = useState({ current: 0, min: 320, max: 760 });
  const gesture = useRef<{ x: number; width: number; pointer: number }>(undefined);
  const limits = (node: HTMLElement) => {
    const max = Math.max(1, Math.min(760, node.clientWidth - 28));
    return { min: Math.min(320, max), max };
  };
  useLayoutEffect(() => {
    const node = stage.current, current = panel.current;
    if (!node || !current) return;
    const update = () => {
      const currentWidth = current.offsetWidth;
      if (!currentWidth) return;
      const bounds = limits(node);
      setWidth(previous => previous.current === currentWidth && previous.max === bounds.max ? previous
        : { current: currentWidth, ...bounds });
    };
    update();
    const stop = observeLayout([node, current], update);
    return () => {
      stop();
      node.removeAttribute("data-dock-resizing");
      node.style.removeProperty("--desktop-auxiliary-requested-width");
    };
  }, [stage, panel]);
  const resize = (requested: number) => {
    const node = stage.current;
    if (!node) return;
    const { min, max } = limits(node);
    node.style.setProperty("--desktop-auxiliary-requested-width", `${Math.round(Math.max(min, Math.min(max, requested)))}px`);
  };
  const finish = () => { gesture.current = undefined; stage.current?.removeAttribute("data-dock-resizing"); };
  const direction = edge === "end" ? -1 : 1;
  return <div role="separator" tabIndex={0} className="workspace-auxiliary-resize" aria-label={text("resizeAuxiliaryPanel")}
    aria-orientation="vertical" aria-valuenow={width.current || undefined} aria-valuemin={width.min} aria-valuemax={width.max}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || !panel.current) return;
      gesture.current = { x: event.clientX, width: panel.current.offsetWidth, pointer: event.pointerId };
      event.currentTarget.setPointerCapture(event.pointerId);
      stage.current?.setAttribute("data-dock-resizing", "");
    }}
    onPointerMove={event => {
      const active = gesture.current;
      if (active?.pointer === event.pointerId) resize(active.width + (event.clientX - active.x) * direction);
    }}
    onLostPointerCapture={finish}
    onKeyDown={event => {
      const current = panel.current?.offsetWidth ?? width.min;
      const step = event.shiftKey ? 64 : 24;
      switch (event.key) {
        case "ArrowLeft": resize(current - step * direction); break;
        case "ArrowRight": resize(current + step * direction); break;
        case "Home": resize(width.min); break;
        case "End": resize(width.max); break;
        default: return;
      }
      event.preventDefault();
    }} />;
}

export function WorkspaceDesktopAuxiliary({ stage, views, edge, resizable, visible, layer, title, docked, activeTab,
  panels, showReview, raise, hide, pop, select, closeTab, children }: {
  stage: Stage; views?: WorkspaceViews; edge: "start" | "end"; resizable?: boolean; visible: boolean; layer: number;
  title: string; docked: boolean; activeTab: string; panels: InspectorTab[]; showReview?: boolean;
  raise: () => void; hide: () => void; pop: () => void; select: (tab: string) => void;
  closeTab?: (tab: string) => void; children: ReactNode;
}) {
  const text = useUiText();
  const aside = useRef<HTMLElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const panel = views?.panels.auxiliary;
  useLayoutEffect(() => {
    const node = stage.current, chrome = header.current;
    if (!node || !chrome || !visible) return;
    const measure = () => {
      if (chrome.offsetHeight) node.style.setProperty("--desktop-auxiliary-header", `${chrome.offsetHeight}px`);
    };
    measure();
    return observeLayout([chrome], measure);
  }, [stage, panel, visible]);
  return <>
    <div className="workspace-auxiliary-drop" aria-hidden="true"><PanelRight size={26}/><strong>{text("dropToDockWindow")}</strong></div>
    <aside ref={aside} className="workspace-desktop-auxiliary" aria-label={text("auxiliary")} hidden={!visible}
      style={{ zIndex: layer }} onPointerDownCapture={raise} onFocusCapture={raise}>
      {resizable && <DockWidthHandle stage={stage} panel={aside} edge={edge} />}
      <div ref={header} className="workspace-auxiliary-chrome">
        {views && panel ? <WorkspaceThemeView views={views} panel={panel} model={{
          current: { key: "auxiliary", fields: { name: title, active: docked }, actions: { dismiss: hide, undock: docked ? pop : undefined } },
          sources: { tabs: workspacePanelTabs(activeTab, panels, docked, select, text, showReview, closeTab) },
        }} /> : <>
          <header><PanelRight size={17} aria-hidden="true"/><strong>{text("auxiliary")}</strong>
            {docked && <button type="button" className="workspace-auxiliary-popout" onClick={pop}>
              <ArrowUpRight size={15} aria-hidden="true"/>{text("popOutWindow")}
            </button>}
            <button type="button" title={text("hideAuxiliary")} aria-label={text("hideAuxiliary")} onClick={hide}><X size={17}/></button>
          </header>
          <RightPanelTabs label={text("auxiliaryViews")} activeTab={activeTab} showChat={docked} showReview={showReview}
            panels={panels} closableTabs={[...panels.filter(item=>item.key.startsWith("preview:")).map(item=>item.key),...(showReview&&closeTab?["review"]:[])]}
            onSelect={select} onCloseTab={closeTab} />
        </>}
      </div>
      {children}
    </aside>
  </>;
}
