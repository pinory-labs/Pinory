import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { WorkspaceCanvas, WorkspaceGrid as Grid, WorkspaceGridCell, WorkspaceGridTrack, WorkspaceSurface } from "../../../resources/extension-runtime/workspace-theme";
import { useThemeText } from "./workspace-theme-text";

type Position = Pick<WorkspaceGridCell, "column" | "row" | "columns" | "rows">;
const position = (cell: Position): CSSProperties => ({
  gridColumn: `${cell.column} / span ${cell.columns ?? 1}`,
  gridRow: `${cell.row} / span ${cell.rows ?? 1}`,
});
const tracks = (values: WorkspaceGridTrack[]) => values.map(value =>
  value === "auto" ? "minmax(0,auto)" : "pixels" in value ? `minmax(0,${value.pixels}px)` : `minmax(0,${value.weight}fr)`).join(" ");
type GridGeometry = Omit<WorkspaceCanvas, "cells">;
function gridStyle(area: GridGeometry): CSSProperties & { "--workspace-grid-inset": string } {
  return { gridTemplateColumns: tracks(area.columns), gridTemplateRows: tracks(area.rows), gap: area.gap ?? 0,
    "--workspace-grid-inset": `${area.inset ?? 0}px` };
}

/** Only presentation state. Moving between pages never closes a session or an App. */
export function useWorkspaceGrid(grid: Grid | undefined, scope: string) {
  const index = useMemo(() => grid && new Map(grid.pages.map(page => [page.id, page])), [grid]);
  const active = useRef({ grid, scope });
  useLayoutEffect(() => { active.current = { grid, scope }; }, [grid, scope]);
  const [state, setState] = useState<{ grid: Grid; scope: string; path: string[] }>();
  const stack = state?.grid === grid && state?.scope === scope ? state.path : undefined;
  const id = stack?.at(-1) ?? grid?.initial;
  const page = id ? index?.get(id) : undefined;
  const cells = useMemo(() => {
    const map = new Map<WorkspaceSurface, Extract<WorkspaceGridCell, { surface: WorkspaceSurface }>>();
    for (const cell of page?.cells ?? []) if ("surface" in cell) map.set(cell.surface, cell);
    return map;
  }, [page]);
  const update = useCallback((move: (path: string[]) => string[]) => {
    if (!grid || active.current.grid !== grid || active.current.scope !== scope) return;
    setState(previous => {
      const current = previous?.grid === grid && previous.scope === scope ? previous.path : [grid.initial];
      const next = move(current);
      return current === next ? previous : { grid, scope, path: next };
    });
  }, [grid, scope]);
  const go = useCallback((next: string) => {
    if (!index?.has(next)) return;
    update(path => path.at(-1) === next ? path : [...path.slice(-31), next]);
  }, [index, update]);
  const show = useCallback((surface: WorkspaceSurface, preferred?: string) => {
    if (!grid) return;
    const includes = (id: string | undefined) => Boolean(id && index?.get(id)?.cells.some(cell => "surface" in cell && cell.surface === surface));
    update(path => {
      const current = path.at(-1);
      if ((!preferred || preferred === current) && includes(current)) return path;
      const target = preferred && includes(preferred) ? preferred
        : grid.pages.find(page => includes(page.id))?.id;
      return !target || target === current ? path : [...path.slice(-31), target];
    });
  }, [grid, index, update]);
  const back = () => update(path => path.length > 1 ? path.slice(0, -1) : path);
  const dismiss = useCallback((surface: WorkspaceSurface) => {
    update(path => {
      const current = path.at(-1);
      const page = current && index?.get(current);
      const surfaces = page && page.cells.flatMap(cell => "surface" in cell ? [cell.surface] : []);
      return path.length > 1 && surfaces && surfaces.length === 1 && surfaces[0] === surface
        ? path.slice(0, -1) : path;
    });
  }, [index, update]);
  const style = useMemo(() => page && gridStyle(page), [page]);
  return { page, cells, go, show, dismiss, back, canBack: Boolean(stack && stack.length > 1), style };
}

export type GridNavigation = ReturnType<typeof useWorkspaceGrid>;

/** Every business view keeps a stable DOM parent while its cell or visibility changes. */
export function WorkspaceSurfaceSlot({ grid, name, children }: { grid?: GridNavigation; name: WorkspaceSurface; children: ReactNode }) {
  const cell = grid?.cells.get(name);
  return <div className="workspace-surface-slot" data-surface={name} hidden={Boolean(grid && !cell)}
    style={cell && position(cell)}>{children}</div>;
}

type ContentCell = WorkspaceCanvas["cells"][number];
export function WorkspaceGridContent({ cells, scope, render, layoutRegion }: {
  cells: readonly WorkspaceGridCell[]; scope: string; render: (cell: ContentCell) => ReactNode; layoutRegion?: string;
}) {
  const translate = useThemeText();
  return cells.map((cell, index) => {
    if (!("content" in cell)) return null;
    const title = translate(cell.title);
    return <section key={`${scope}:${index}`} className="workspace-grid-cell"
      aria-label={title} data-frame={cell.frame} data-theme-layout-region={layoutRegion} style={position(cell)}>
      {title && <h2>{title}</h2>}{render(cell)}
    </section>;
  });
}

export function WorkspaceCanvasContent({ canvas, hidden, render }: {
  canvas: WorkspaceCanvas; hidden: boolean; render: (cell: ContentCell) => ReactNode;
}) {
  return <div className="workspace-canvas-content" data-theme-layout-layer hidden={hidden} style={gridStyle(canvas)}>
    <WorkspaceGridContent cells={canvas.cells} scope="canvas" layoutRegion="canvas" render={render}/>
  </div>;
}

type WorkspaceGridPage = Grid["pages"][number];
/** A page announcement and focus target, without adding chrome to the theme. */
export function WorkspaceGridHeading({ page }: { page: WorkspaceGridPage }) {
  const translate = useThemeText();
  const title = useRef<HTMLHeadingElement>(null);
  const prior = useRef(page.id);
  useLayoutEffect(() => {
    if (prior.current !== page.id) title.current?.focus({ preventScroll: true });
    prior.current = page.id;
  }, [page.id]);
  return <h1 ref={title} className="workspace-grid-heading" tabIndex={-1}>{translate(page.name)}</h1>;
}
