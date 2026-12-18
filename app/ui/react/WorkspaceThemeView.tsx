import { ArrowLeft, ArrowUpRight, Bell, Bot, ChevronsUpDown, Ellipsis, Folder, GitBranch, GitPullRequest, Grid2X2, Menu, MessageCircle, Minus, PanelLeft, PanelRight, Pencil, Pin, PinOff, Plus, RefreshCw, Search, Settings, Shield, Square, SquaresIntersect, Trash2, UserRoundPlus, X } from "lucide-react";
import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import type { WorkspaceViewAction, WorkspaceViewField, WorkspaceViewGesture, WorkspaceViewLook, WorkspaceViewNode, WorkspaceViewPanel,
  WorkspaceViewSlot, WorkspaceViewSource, WorkspaceViews, WorkspaceViewValue } from "../../../resources/extension-runtime/workspace-theme-views";
import { workspaceViewMatches } from "../../../resources/extension-runtime/workspace-theme-views";
import { AppIcon, AppIconGlyph } from "./WorkspaceIcon";
import { isAppIconName } from "../../shared/app-icons";
import { observeLayout } from "../app/observe-layout";
import { ThemeViewStateContext, type ThemeViewState } from "./useWorkspaceThemeData";
import { WorkspaceThemeScene } from "./WorkspaceThemeScene";
import { ThemeProgramContext } from "./workspace-theme-program-client";
import type { ThemePrograms } from "../../../resources/extension-runtime/workspace-theme-program";
import type { WorkspaceThemeTranslator } from "../../../resources/extension-runtime/workspace-theme-text";
import { useThemeText } from "./workspace-theme-text";
import "./workspace-theme-view.css";

type Datum = string | number | boolean;
export type ThemeViewRecord = {
  key: string;
  appKey?: string;
  fields: Partial<Record<WorkspaceViewField, Datum>>;
  invoke?: () => void | boolean | Promise<boolean | void>;
  openButtonRef?: (button: HTMLButtonElement | null) => void;
  actions?: Partial<Record<Exclude<WorkspaceViewAction, "open">, ThemeViewRecord["invoke"]>>;
  actionLabels?: Partial<Record<Exclude<WorkspaceViewAction, "open">, string>>;
  slots?: Partial<Record<WorkspaceViewSlot, ReactNode>>;
};
export type ThemeViewModel = {
  current?: ThemeViewRecord;
  sources?: Partial<Record<WorkspaceViewSource, readonly ThemeViewRecord[]>>;
  actions?: Partial<Record<Exclude<WorkspaceViewAction, "open">, ThemeViewRecord["invoke"]>>;
  slots?: Partial<Record<WorkspaceViewSlot, ReactNode>>;
  handles?: Partial<Record<WorkspaceViewGesture, HTMLAttributes<HTMLDivElement>>>;
  search?: { query: string; change: (query: string) => void };
};

const icons = { bell: Bell, switch: ChevronsUpDown, more: Ellipsis, project: Folder, apps: Grid2X2,
  menu: Menu, chat: MessageCircle, auxiliary: PanelRight, pin: Pin, "pin-off": PinOff, plus: Plus, search: Search, settings: Settings, close: X,
  rename: Pencil, delete: Trash2, popout: ArrowUpRight, review: GitPullRequest,
  minimize: Minus, maximize: Square, restore: SquaresIntersect, directory: PanelLeft,
  branches: GitBranch, system: Shield, refresh: RefreshCw, bot: Bot, back: ArrowLeft, recommend: UserRoundPlus };
const shadow = { small: "0 3px 10px #17102532", medium: "0 9px 28px #1710254a", large: "0 16px 55px #1710255c" };
function ink(value: string | undefined) {
  return value && (value.startsWith("#") || value === "transparent" || value === "inherit"
    ? value : `var(--ui-${value.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)})`);
}
type LookStyle = CSSProperties & {
  "--theme-fill"?: string; "--theme-hover"?: string; "--theme-selected"?: string; "--theme-lines"?: number; "--theme-icon-size"?: string;
};
export function workspaceViewStyle(look: WorkspaceViewLook | undefined): LookStyle | undefined {
  if (!look) return;
  const { flow, columns, align, justify, alignSelf, justifySelf, width, minHeight, maxHeight, rowHeight = 74, gap, pad, padInline, padBlock, wrap, grow,
    stroke, radius, fill, size, iconSize = size, weight, lines, overflow, textAlign } = look;
  const columnGrid = flow === "column-grid";
  const visibleColumns = columns ?? 1;
  const columnWidth = `calc((100% - ${(visibleColumns - 1) * (gap ?? 0)}px) / ${visibleColumns})`;
  return {
    display: flow && (flow === "grid" || flow === "stack" || columnGrid ? "grid" : "flex"),
    flexDirection: flow === "column" || flow === "row" ? flow : undefined,
    gridTemplateColumns: columnGrid ? `repeat(${visibleColumns}, ${columnWidth})`
      : flow === "stack" ? "minmax(0, 1fr)" : columns && `repeat(${columns}, minmax(0, 1fr))`,
    gridAutoFlow: columnGrid ? "column" : undefined,
    gridTemplateRows: columnGrid ? `repeat(auto-fill, ${rowHeight}px)` : undefined,
    gridAutoColumns: columnGrid ? columnWidth : undefined,
    alignItems: align, justifyItems: flow === "grid" ? align : undefined, justifyContent: justify, alignSelf, justifySelf,
    flexWrap: wrap ? "wrap" : undefined, flex: grow ? "1 1 0%" : undefined,
    width: width === "fill" ? "100%" : width, minHeight, maxHeight, gap, padding: pad, paddingInline: padInline, paddingBlock: padBlock,
    border: stroke && `1px solid ${ink(stroke)}`, borderRadius: radius, color: ink(look.ink),
    boxShadow: look.shadow && shadow[look.shadow], backdropFilter: look.blur ? `blur(${look.blur}px)` : undefined,
    fontSize: size, fontWeight: weight === "strong" ? 650 : weight === "medium" ? 550 : weight === "normal" ? 400 : undefined,
    overflowX: overflow === "x" ? "auto" : overflow ? "hidden" : undefined, overflowY: overflow === "y" ? "auto" : overflow ? "hidden" : undefined,
    textAlign, textShadow: look.textHalo && `0 1px 3px ${ink(look.textHalo)}, 0 0 4px ${ink(look.textHalo)}`,
    "--theme-fill": ink(fill), "--theme-hover": ink(look.hover), "--theme-selected": ink(look.selected),
    "--theme-lines": lines, "--theme-icon-size": iconSize ? `${iconSize}px` : undefined,
  };
}

function field(value: WorkspaceViewValue | undefined, record: ThemeViewRecord | undefined, translate: WorkspaceThemeTranslator): Datum | undefined {
  return value && typeof value === "object" && "field" in value ? record?.fields[value.field] : translate(value);
}
const text = (value: Datum | undefined): string => typeof value === "string" || typeof value === "number" ? String(value) : "";
type TreeProps = { looks: WorkspaceViews["looks"]; model: ThemeViewModel; record?: ThemeViewRecord;
  state?: ThemeViewState | null; programs?: ThemePrograms;
  menu?: { query: string; search: (query: string) => void; close: (focus: boolean) => void } };

function Nodes({ nodes, ...props }: TreeProps & { nodes: WorkspaceViewNode[] }) {
  return nodes.map((item, index) => <Node key={index} item={item} {...props} />);
}
function Node({ item, ...props }: TreeProps & { item: WorkspaceViewNode }) {
  const translate = useThemeText();
  const { model, record, looks, menu, state } = props;
  if (!workspaceViewMatches(item.when, record?.fields)) return null;
  const condition = item.whenState;
  if (condition && ("is" in condition ? state?.data[condition.key] !== condition.is
    : Boolean(state && Object.hasOwn(state.data, condition.key)) !== condition.exists)) return null;
  const look = item.look ? looks[item.look] : undefined;
  const style = workspaceViewStyle(look);
  const base = { style, "data-look": item.look };
  switch (item.node) {
    case "box": return <span className="workspace-view-box" data-stack={look?.flow === "stack" || undefined}
      {...base}><Nodes nodes={item.children} {...props} /></span>;
    case "handle": {
      const handle = model.handles?.[item.gesture];
      return handle && <div className="workspace-view-handle" data-gesture={item.gesture} {...base} {...handle}>
        <Nodes nodes={item.children} {...props} />
      </div>;
    }
    case "text": {
      const Tag = item.emphasis ? "strong" : "span";
      return <Tag className="workspace-view-text" data-lines={Boolean(style?.["--theme-lines"]) || undefined} {...base}>{text(field(item.value, record, translate))}</Tag>;
    }
    case "icon": {
      const name = typeof item.value === "string" ? item.value : text(record?.fields[item.value.field]);
      if (!name) return null;
      const Icon = Object.hasOwn(icons, name) ? icons[name as keyof typeof icons] : undefined;
      return <span className="workspace-view-icon" aria-hidden="true" {...base}>
        {typeof item.value !== "string" && item.value.field === "icon" && record?.appKey ? <AppIcon appKey={record.appKey} />
          : Icon ? <Icon /> : isAppIconName(name) ? <span className={`app-icon app-icon-${name}`}><AppIconGlyph icon={name}/></span> : null}
      </span>;
    }
    case "button": {
      const run = item.action === "open" ? record?.invoke : item.action === "dismiss" && menu ? () => menu.close(true)
        : record?.actions?.[item.action] ?? model.actions?.[item.action];
      if (!run) return null;
      const label = text(field(item.label, record, translate)) || (item.action !== "open" && record?.actionLabels?.[item.action])
        || text(record?.fields.label) || undefined;
      return <button type="button" {...base} className="workspace-view-button" aria-label={label}
        ref={item.action === "open" ? record?.openButtonRef : undefined}
        data-view-command={record?.fields.type}
        data-reveal={item.reveal}
        title={(item.action === "open" && text(record?.fields.note)) || label}
        disabled={Boolean(record?.fields.disabled)}
        aria-pressed={item.action === "pin" && record?.fields.pinned !== undefined ? Boolean(record.fields.pinned) : undefined}
        aria-expanded={item.state === "expanded" || item.state === "both" ? Boolean(record?.fields.expanded) : undefined}
        aria-current={(item.state === "active" || item.state === "both") && record?.fields.active ? "true" : undefined}
        data-active={Boolean(record?.fields.active || record?.fields.expanded) || undefined}
        onClick={event => {
          const target = event.currentTarget;
          const finished = (result: boolean | void) => {
            if (result !== false && item.action === "open") menu?.close(document.activeElement === target);
          };
          try {
            const result = run();
            if (result instanceof Promise) void result.then(finished, console.error);
            else finished(result);
          } catch (error) { console.error(error); }
        }}>
        <Nodes nodes={item.children} {...props} />
      </button>;
    }
    case "state-button": {
      return <StateButton item={item} {...props} />;
    }
    case "list": return <ViewList key={menu?.query ?? ""} item={item} {...props} />;
    case "menu": return <Disclosure item={item} {...props} />;
    case "search": {
      const search = menu ? { query: menu.query, change: menu.search } : model.search;
      const label = translate(item.label);
      return search && <input type="search" className="workspace-view-search" {...base} aria-label={label}
        placeholder={label} maxLength={100} value={search.query} onChange={event => search.change(event.target.value)} />;
    }
    case "slot": {
      const content = record?.slots?.[item.name] ?? model.slots?.[item.name];
      return content != null && content !== false ? (look
        ? <div className="workspace-view-slot" {...base}>{content}</div> : content) : null;
    }
  }
}

function StateButton({ item, ...props }: TreeProps & { item: Extract<WorkspaceViewNode, { node: "state-button" }> }) {
  const translate = useThemeText();
  const client = useContext(ThemeProgramContext);
  const { programs, state, record, looks } = props;
  const change = item.change;
  const label = text(field(item.label, record, translate)) || undefined;
  return <button type="button" data-look={item.look} style={workspaceViewStyle(item.look ? looks[item.look] : undefined)}
    className="workspace-view-button" aria-label={label} disabled={!state?.ready}
    onClick={event => {
      if (!event.nativeEvent.isTrusted) return;
      state?.update(change.key, previous => "program" in change
        ? (client && programs ? client.reduce(programs, change.program, [previous ?? null], previous) : previous)
        : change.value);
    }}>
    <Nodes nodes={item.children} {...props} />
  </button>;
}

function ViewList({ item, ...props }: TreeProps & { item: Extract<WorkspaceViewNode, { node: "list" }> }) {
  const translate = useThemeText();
  const { menu, model, looks } = props;
  const [requestedPage, setPage] = useState(0);
  const scroll = useRef<HTMLSpanElement>(null);
  const query = menu?.query.trim().toLocaleLowerCase();
  const source = model.sources?.[item.source] ?? [];
  const rows = item.filter || query ? source.filter(row => workspaceViewMatches(item.filter, row.fields)
    && (!query || text(row.fields.name).toLocaleLowerCase().includes(query))) : source;
  const pageSize = item.limit ?? Math.max(1, rows.length);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = item.paging ? Math.min(requestedPage, pageCount - 1) : 0;
  const visibleRows = rows.slice(page * pageSize, (page + 1) * pageSize);
  const look = item.look ? looks[item.look] : undefined;
  const style = workspaceViewStyle(look);
  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [page]);
  if (item.scene && props.programs) return <WorkspaceThemeScene config={{ ...item.scene,
    height: look?.rowHeight ?? item.scene.height, gap: look?.gap ?? item.scene.gap,
    width: typeof look?.width === "number" ? look.width : item.scene.width }}
    programs={props.programs} keys={visibleRows.map(row => row.key)} label={translate(item.label!)} instructions={translate(item.scene.edit?.instructions)}
    look={item.look} style={style} state={props.state ?? null}
    render={index => <Nodes nodes={item.children} {...props} record={visibleRows[index]} />}
    empty={item.empty && <Nodes nodes={item.empty} {...props} />} />;
  const content = <span ref={scroll} className="workspace-view-list" style={style} data-look={item.look}
    role={item.label ? "group" : undefined} aria-label={translate(item.label)}
    data-column-grid={look?.flow === "column-grid" || undefined}
    data-scroll={style?.overflowX === "auto" ? "x" : style?.overflowY === "auto" ? "y" : undefined}
    tabIndex={style?.overflowX === "auto" || style?.overflowY === "auto" && item.label ? 0 : undefined}>
    {visibleRows.length ? visibleRows.map(row => <Fragment key={row.key}><Nodes nodes={item.children} {...props} record={row} /></Fragment>)
      : item.empty && <span className="workspace-view-list-empty"><Nodes nodes={item.empty} {...props} /></span>}
  </span>;
  if (!item.paging || pageCount <= 1) return content;
  const paging = item.paging;
  const buttonStyle = workspaceViewStyle(paging.buttonLook ? looks[paging.buttonLook] : undefined);
  return <span className="workspace-view-paged">
    {content}
    <span className="workspace-view-page" style={workspaceViewStyle(paging.look ? looks[paging.look] : undefined)}>
      <button type="button" className="workspace-view-button" style={buttonStyle} disabled={page === 0}
        onClick={() => setPage(page - 1)}>{translate(paging.previous)}</button>
      <span aria-live="polite">{page + 1} / {pageCount}</span>
      <button type="button" className="workspace-view-button" style={buttonStyle} disabled={page + 1 === pageCount}
        onClick={() => setPage(page + 1)}>{translate(paging.next)}</button>
    </span>
  </span>;
}

function Disclosure({ item, ...props }: TreeProps & { item: Extract<WorkspaceViewNode, { node: "menu" }> }) {
  const translate = useThemeText();
  const ref = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  const name = text(field(item.label, props.record, translate));
  const close = (focus: boolean) => {
    if (!ref.current?.open) return;
    ref.current.open = false;
    if (focus) trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof globalThis.Node && !ref.current?.contains(event.target)) close(false);
    };
    const blur = () => close(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("blur", blur);
    };
  }, [open]);
  return <details ref={ref} className="workspace-view-menu" onToggle={event => {
    const next = event.currentTarget.open;
    setOpen(next);
    if (!next) search("");
  }} onKeyDown={event => {
    if (event.key === "Escape" && open && !event.defaultPrevented) { event.preventDefault(); close(true); }
  }}>
    <summary ref={trigger} className="workspace-view-button" aria-label={name} data-look={item.look}
      style={workspaceViewStyle(item.look ? props.looks[item.look] : undefined)} data-active={open || undefined}>
      <Nodes nodes={item.trigger} {...props} />
    </summary>
    {open && <MenuContents item={item} {...props} menu={{ query, search, close }} />}
  </details>;
}
function MenuContents({ item, ...props }: TreeProps & { item: Extract<WorkspaceViewNode, { node: "menu" }> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector("input")?.focus({ preventScroll: true }); }, []);
  return <div ref={ref} className="workspace-view-menu-content" data-placement={item.placement ?? "above"}
    data-align={item.align ?? "center"} data-look={item.contentLook}
    style={workspaceViewStyle(item.contentLook ? props.looks[item.contentLook] : undefined)}>
    <Nodes nodes={item.children} {...props} />
  </div>;
}

export function WorkspaceThemeView({ views, panel, model, area, onRoot }: {
  views: WorkspaceViews; panel: WorkspaceViewPanel; model: ThemeViewModel; area?: string;
  onRoot?: (root: HTMLDivElement | null) => void;
}) {
  const state = useContext(ThemeViewStateContext);
  const root = useRef<HTMLDivElement>(null);
  const attach = useCallback((node: HTMLDivElement | null) => { root.current = node; onRoot?.(node); }, [onRoot]);
  const scrollState = model.sources?.shortcuts?.map(row => `${row.key}${row.fields.active ? "*" : ""}`).join("\n");
  useLayoutEffect(() => {
    if (scrollState === undefined) return;
    const rails = [...(root.current?.querySelectorAll<HTMLElement>("[data-scroll=x]") ?? [])];
    if (!rails.length) return;
    const reveal = () => {
      for (const rail of rails) {
        const selected = rail.querySelector<HTMLElement>("[aria-current=true]");
        if (!selected) continue;
        const bounds = rail.getBoundingClientRect(), item = selected.getBoundingClientRect();
        if (item.right > bounds.right) rail.scrollLeft += item.right - bounds.right;
        else if (item.left < bounds.left) rail.scrollLeft += item.left - bounds.left;
      }
    };
    reveal();
    return observeLayout(rails, reveal);
  }, [scrollState, panel]);
  return <div ref={attach} className="workspace-view" data-workspace-view={area} data-look={panel.look} style={workspaceViewStyle(panel.look ? views.looks[panel.look] : undefined)}>
    <Nodes nodes={panel.children} looks={views.looks} model={model} record={model.current} state={state} programs={views.programs} />
  </div>;
}
