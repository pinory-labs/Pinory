import { useState, type ComponentType, type DragEvent, type KeyboardEvent } from "react";

export type LauncherApp = { key: string; label: string; packageId: string; packageName: string };
type Label = "iconView" | "listView" | "favoriteApps" | "sortApps" | "favorites" | "allApps" | "sortAppsHint" |
  "appList" | "appIcons" | "openingAppName" | "openAppName" | "moveAppUp" | "moveAppDown" | "up" | "down" |
  "unpinAppName" | "pinAppName" | "unpinApp" | "pinApp" | "noApps" | "noFavorites" | "addAppsHint" | "pinAppsHint" |
  "appCatalogUnavailable" | "appPreferencesUnavailable" | "appOpenFailed" | "details";

export type AppsLauncherProps<T extends LauncherApp> = {
  apps: readonly T[];
  pinnedKeys: ReadonlySet<string>;
  activeKey: string;
  openingKey?: string;
  view: "list" | "icons";
  expanded: boolean;
  all: boolean;
  error?: string;
  catalogError?: boolean;
  preferencesError?: boolean;
  onOpen: (app: T) => void;
  onTogglePin: (app: T) => void;
  onReorder: (key: string, targetKey: string) => void;
  onToggleExpanded: () => void;
  onExpand: () => void;
  onToggleView: () => void;
  onToggleAll: () => void;
  onDetails: () => void;
};

export function AppsLauncher<T extends LauncherApp>(props: AppsLauncherProps<T> & {
  text: (key: Label, args?: { name: string }) => string;
  icon: ComponentType<{ appKey?: string }>;
}) {
  const { text, icon: AppIcon } = props;
  const [sorting, setSorting] = useState(false);
  const [draggedKey, setDraggedKey] = useState("");
  const [dropKey, setDropKey] = useState("");
  const move = (index: number, direction: number) => {
    const source = props.apps[index], target = props.apps[index + direction];
    if (source && target) props.onReorder(source.key, target.key);
  };
  const endDrag = () => { setDraggedKey(""); setDropKey(""); };
  const startDrag = (event: DragEvent<HTMLDivElement>, key: string) => {
    if (!sorting || !event.dataTransfer) { event.preventDefault(); return; }
    setDraggedKey(key);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", key);
  };
  const dragOver = (event: DragEvent<HTMLDivElement>, key: string) => {
    if (!draggedKey || draggedKey === key) return;
    event.preventDefault(); setDropKey(key);
    event.dataTransfer.dropEffect = "move";
  };
  const drop = (event: DragEvent<HTMLDivElement>, key: string) => {
    if (!draggedKey) return;
    event.preventDefault(); props.onReorder(draggedKey, key); endDrag();
  };
  const onAppKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault(); move(index, event.key === "ArrowUp" ? -1 : 1);
  };

  const viewLabel = text(props.view === "list" ? "iconView" : "listView");
  return <section className="apps-section" aria-label={text("favoriteApps")}>
    <div className="apps-section-head">
      <button type="button" className="apps-section-toggle" aria-expanded={props.expanded} onClick={props.onToggleExpanded}>
        <svg className={`apps-section-chevron ${props.expanded ? "" : "collapsed"}`} viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
        <span>{text("favoriteApps")}</span><span className="apps-count">{props.apps.length}</span>
      </button>
      <div className="apps-section-actions">
        <button type="button" className={`apps-view-button ${sorting ? "active" : ""}`} aria-label={text("sortApps")} title={text("sortApps")} aria-pressed={sorting}
          onClick={() => { setSorting(!sorting); props.onExpand(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v16m-3-3 3 3 3-3M16 20V4m-3 3 3-3 3 3" /></svg>
        </button>
        <button type="button" className="apps-view-button" aria-label={viewLabel}
          title={viewLabel} onClick={props.onToggleView}>
          {props.view === "list"
            ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>
            : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>}
        </button>
        <button type="button" className={`apps-all-button ${props.all ? "active" : ""}`} aria-pressed={props.all} onClick={props.onToggleAll}>{text(props.all ? "favorites" : "allApps")}</button>
      </div>
    </div>
    {props.expanded && sorting && props.apps.length > 0 && <p className="apps-sort-hint">{text("sortAppsHint")}</p>}
    {props.expanded && <div className={`apps-list apps-view-${props.view} ${sorting ? "sorting" : ""} ${props.all ? "apps-show-all" : ""}`} aria-label={text(props.view === "list" ? "appList" : "appIcons")}>
      {props.apps.map((app, index) => <div key={app.key}
        className={`app-list-row ${props.activeKey === app.key ? "active" : ""} ${draggedKey === app.key ? "dragging" : ""} ${dropKey === app.key ? "drop-target" : ""}`}
        draggable={sorting} onDragStart={event => startDrag(event, app.key)} onDragEnd={endDrag}
        onDragOver={event => dragOver(event, app.key)} onDrop={event => drop(event, app.key)}>
        <button type="button" className={`app-list-item ${props.openingKey === app.key ? "opening" : ""}`} title={app.label}
          aria-label={text(props.openingKey === app.key ? "openingAppName" : "openAppName", { name: app.label })}
          aria-current={props.activeKey === app.key ? "page" : undefined} aria-busy={props.openingKey === app.key}
          onClick={() => props.onOpen(app)} onKeyDown={event => onAppKeyDown(event, index)}>
          <AppIcon appKey={app.key} /><span className="app-list-copy"><span className="app-list-label">{app.label}</span>
            <span className="app-list-caption">{app.packageName === app.label ? app.packageId : app.packageName}</span></span>
        </button>
        {sorting ? <div className="app-sort-actions">
          <button type="button" aria-label={text("moveAppUp", { name: app.label })} title={text("up")} disabled={index === 0} onClick={() => move(index, -1)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg></button>
          <button type="button" aria-label={text("moveAppDown", { name: app.label })} title={text("down")} disabled={index === props.apps.length - 1} onClick={() => move(index, 1)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
        </div> : <button type="button" className={`app-list-state ${props.pinnedKeys.has(app.key) ? "pinned" : ""}`}
          aria-label={text(props.pinnedKeys.has(app.key) ? "unpinAppName" : "pinAppName", { name: app.label })} aria-pressed={props.pinnedKeys.has(app.key)}
          title={text(props.pinnedKeys.has(app.key) ? "unpinApp" : "pinApp")} onClick={() => props.onTogglePin(app)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 3 6 0-1 6 4 4H6l4-4-1-6Zm3 10v8"/></svg>
        </button>}
      </div>)}
      {!props.apps.length && <div className="apps-empty"><AppIcon/><strong>{text(props.all ? "noApps" : "noFavorites")}</strong><span>{text(props.all ? "addAppsHint" : "pinAppsHint")}</span></div>}
      {props.error && <span className="apps-error" role="status">{text(props.catalogError ? "appCatalogUnavailable" : props.preferencesError ? "appPreferencesUnavailable" : "appOpenFailed")} <button type="button" onClick={props.onDetails}>{text("details")}</button></span>}
    </div>}
  </section>;
}
