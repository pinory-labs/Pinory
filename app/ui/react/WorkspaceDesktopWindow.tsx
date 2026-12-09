import { useUiText } from "../app/interface-messages";
import { Maximize2, Minus, PanelRight, Square, X } from "lucide-react";
import { createContext, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { WindowRect, WorkspaceDesktopWindows } from "./useWorkspaceDesktopWindows";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { WorkspaceThemeView, type ThemeViewRecord } from "./WorkspaceThemeView";

type Frame = ReturnType<WorkspaceDesktopWindows["frame"]>;
type Gesture = {
  pointer: number; screenX: number; screenY: number; start: WindowRect; stage: DOMRect;
  canvas: HTMLDivElement; node: HTMLElement; resize: boolean; current?: WindowRect;
};
const clamp = (n: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(n, maximum));
const axes = ["x", "y", "width", "height"] as const;
const dockEdgeWidth = 46;
export const WorkspaceWindowAppControls = createContext<HTMLElement | null>(null);
function clearGesture(gesture: Gesture) {
  delete gesture.canvas.dataset.windowGesture;
  delete gesture.canvas.dataset.dockPreview;
  for (const axis of axes) gesture.node.style.removeProperty(`--window-gesture-${axis}`);
}

export function WorkspaceDesktopWindow({ stage, frame, title, subtitle, kind, appKey, dirty, index = 0, hidden, focus, close, closeLabel: customCloseLabel, closeDisabled, actions, children, views, dockLayer, dockEdge, onDock }: {
  stage?: RefObject<HTMLDivElement | null>; frame?: Frame; title: string; subtitle?: string; kind: "agent" | "app" | "settings";
  appKey?: string; dirty?: boolean; index?: number; hidden?: boolean;
  focus: () => void; close: () => void; closeLabel?: string; closeDisabled?: boolean;
  actions?: ReactNode; children: ReactNode; views?: WorkspaceViews;
  dockLayer?: number; dockEdge?: "start" | "end"; onDock?: () => void;
}) {
  const text = useUiText();
  const closeLabel = customCloseLabel ?? text("closeNamedWindow", { v1: title });
  const root = useRef<HTMLElement>(null);
  const gesture = useRef<Gesture>(null);
  const [appControls, setAppControls] = useState<HTMLSpanElement | null>(null);
  const desktop = Boolean(frame);
  const docked = dockLayer !== undefined;
  const atDock = (x: number, stage: DOMRect) => dockEdge === "start" ? x <= stage.left + dockEdgeWidth : x >= stage.right - dockEdgeWidth;
  useLayoutEffect(() => () => {
    if (gesture.current) clearGesture(gesture.current);
    gesture.current = null;
  }, [desktop]);
  const start = (event: PointerEvent<HTMLElement>, resize: boolean) => {
    const canvas = stage?.current, node = root.current;
    if (event.button !== 0 || !event.isPrimary || frame?.maximized || docked || !canvas || !node || gesture.current) return;
    const stageRect = canvas.getBoundingClientRect(), windowRect = node.getBoundingClientRect();
    gesture.current = { pointer: event.pointerId, screenX: event.clientX, screenY: event.clientY, stage: stageRect, canvas, node, resize,
      start: { x: windowRect.left - stageRect.left, y: windowRect.top - stageRect.top, width: windowRect.width, height: windowRect.height } };
    event.currentTarget.setPointerCapture(event.pointerId);
    canvas.dataset.windowGesture = resize ? "resize" : "move";
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId || !frame) return;
    const { start, stage, resize } = drag, dx = event.clientX - drag.screenX, dy = event.clientY - drag.screenY;
    const rect = resize ? { ...start, width: clamp(start.width + dx, Math.min(360, stage.width - start.x), stage.width - start.x),
      height: clamp(start.height + dy, Math.min(240, stage.height - start.y), stage.height - start.y) }
      : { ...start, x: clamp(start.x + dx, 0, stage.width - start.width), y: clamp(start.y + dy, 0, stage.height - start.height) };
    drag.current = rect;
    if (!resize && onDock) {
      if (atDock(event.clientX, stage) && Math.abs(dx) > 12) drag.canvas.dataset.dockPreview = "";
      else delete drag.canvas.dataset.dockPreview;
    }
    // Let the frame follow the pointer without rendering the App or chat on every event.
    for (const axis of axes) drag.node.style.setProperty(`--window-gesture-${axis}`, `${rect[axis]}px`);
  };
  const end = (event: PointerEvent<HTMLElement>, commit: boolean) => {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    gesture.current = null;
    const dock = commit && drag.canvas.dataset.dockPreview !== undefined && atDock(event.clientX, drag.stage);
    if (commit && drag.current && !dock) frame?.layout(drag.current);
    clearGesture(drag);
    if (dock) onDock?.();
  };
  const pointer = { onPointerMove: move, onPointerUp: (event: PointerEvent<HTMLElement>) => end(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => end(event, false) };
  const style: (CSSProperties & Record<`--${string}`, string>) | undefined = frame ? {
    "--window-offset": `${index % 5 * 22}px`, zIndex: dockLayer ?? frame.layer,
    ...(frame.rect && { "--window-x": `${frame.rect.x}px`, "--window-y": `${frame.rect.y}px`,
      "--window-width": `${frame.rect.width}px`, "--window-height": `${frame.rect.height}px` }),
  } : undefined;
  const closeButton = <button type="button" className="workspace-window-close" aria-label={closeLabel} title={text("closeAction")} onClick={close} disabled={closeDisabled}><X size={15} /></button>;
  const windowButtons = frame && <div className="workspace-window-controls">
    <button type="button" className="workspace-window-minimize" aria-label={text("minimizeWindow")} title={text("minimizeAction")} onClick={frame.minimize}><Minus size={15} /></button>
    <button type="button" aria-label={frame.maximized ? text("restoreWindow") : text("maximizeWindow")} title={frame.maximized ? text("restoreAction") : text("maximizeAction")}
      onClick={frame.maximize}>{frame.maximized ? <Maximize2 size={14} /> : <Square size={12} />}</button>
    {closeButton}
  </div>;
  const moveHandle = frame && { ...pointer, onDoubleClick: frame.maximize, onPointerDown: (event: PointerEvent<HTMLElement>) => start(event, false) };
  const titleHandle = moveHandle && <div className="workspace-window-title" {...moveHandle}>
    <span>{title}</span>{subtitle && <span className="workspace-window-subtitle" title={subtitle}>{subtitle}</span>}
    {dirty && <span className="workspace-window-dirty" title={text("unsavedLabel")}>●</span>}</div>;
  const portableControls = kind === "app" && <span className="workspace-window-app-controls" ref={setAppControls} />;
  const dockLabel = text(dockEdge === "end" ? "dockAtRightEdge" : "dockAtLeftEdge");
  const panel = views?.panels.window;
  const maximizeLabel = frame?.maximized ? text("restoreWindow") : text("maximizeWindow");
  const commands: ThemeViewRecord[] = panel && frame ? [
    { key: "close", fields: { type: "close", name: text("closeAction"), label: closeLabel, icon: "close", disabled: Boolean(closeDisabled) }, invoke: close },
    { key: "minimize", fields: { type: "minimize", name: text("minimizeAction"), label: text("minimizeWindow"), icon: "minimize" }, invoke: frame.minimize },
    { key: "maximize", fields: { type: "maximize", name: frame.maximized ? text("restoreAction") : text("maximizeAction"), label: maximizeLabel,
      icon: frame.maximized ? "restore" : "maximize" }, invoke: frame.maximize },
    ...(onDock ? [{ key: "dock", fields: { type: "dock", name: text("dockWindow"), label: text("dockWindow"), note: dockLabel, icon: "auxiliary" }, invoke: onDock }] : []),
  ] : [];
  return <article ref={root} className="workspace-desktop-window" data-floating={desktop || undefined}
    data-window-kind={desktop ? kind : undefined} data-window-app={desktop ? appKey : undefined} data-window-front={frame?.front || undefined}
    data-window-maximized={!docked && frame?.maximized || undefined} data-window-docked={docked || undefined} hidden={desktop && (hidden || frame?.minimized)}
    aria-label={desktop ? text("windowTitle", { v1: title }) : undefined}
    style={style}
    onPointerDownCapture={desktop ? focus : undefined} onFocusCapture={desktop ? focus : undefined}>
    {frame && !docked && <header className="workspace-window-chrome" data-themed-window={Boolean(panel) || undefined}>
      {panel && views ? <WorkspaceThemeView views={views} panel={panel} area="window" model={{ sources: { commands },
        current: { key: kind, fields: { type: kind, name: title, description: subtitle ?? "", dirty: Boolean(dirty), active: frame.front } },
        handles: { move: moveHandle },
        slots: { "window-title": titleHandle, "window-controls": windowButtons, "window-app-controls": portableControls, "window-menu": actions },
      }} /> : <>
        {onDock && <button className="workspace-window-auxiliary" type="button" onClick={onDock} aria-label={text("dockWindow")} title={dockLabel}><PanelRight size={16}/></button>}
        {titleHandle}{portableControls}{actions}{windowButtons}
      </>}
    </header>}
    <div className="workspace-desktop-window-content">
      <WorkspaceWindowAppControls.Provider value={appControls}>{children}</WorkspaceWindowAppControls.Provider>
    </div>
    {frame && !frame.maximized && !docked && <span className="workspace-window-resize" aria-hidden="true" onPointerDown={event => start(event, true)}
      {...pointer} />}
  </article>;
}
