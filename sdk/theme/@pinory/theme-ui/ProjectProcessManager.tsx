import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Activity, ArrowDown, ChevronDown, ChevronRight, Layers, Square, X } from "lucide-react";
import type { ThemeProcess, ThemeProcessChild, ThemeProcessState, ThemeSDK } from "../../theme-sdk-v1";

type Group = { key: string; members: ThemeProcess[]; shared: boolean };
type Sort = "default" | "cpu" | "ram";
type Text = (key: string) => string;

export type ProjectProcessManagerProps = {
  state?: ThemeProcessState;
  sessionId?: string;
  mobile?: boolean;
  className?: string;
  text: Text;
  onClose: () => void;
  onToggle: (id: string) => void;
  onStop: (id: string) => void;
  onNextPage: () => void;
  onFirstPage: () => void;
  onManageExtensions: () => void;
};

export type ProjectProcessManagerControlProps = {
  sdk: ThemeSDK;
  state?: ThemeProcessState;
  sessionId?: string;
  mobile?: boolean;
  id?: string;
  className?: string;
  panelClassName?: string;
  presentation?: "host" | "theme";
  showLabel?: boolean;
  onManageExtensions?: () => void;
};

function groupsFor(rows: ThemeProcess[]): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = row.sharedGroupId ?? row.id;
    const group = groups.get(key) ?? { key, shared: !!row.sharedGroupId, members: [] };
    group.members.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function groupSampleId(group: Group) {
  return group.members.find(row => row.id === group.key)?.id ?? group.members[0]!.id;
}

function treeRows(children: ThemeProcessChild[]) {
  const pids = new Set(children.map(row => row.pid));
  const byParent = new Map<number, ThemeProcessChild[]>();
  const roots: ThemeProcessChild[] = [];
  for (const row of children) {
    if (!row.parentPid || !pids.has(row.parentPid) || row.parentPid === row.pid) { roots.push(row); continue; }
    const entries = byParent.get(row.parentPid) ?? [];
    entries.push(row);
    byParent.set(row.parentPid, entries);
  }
  const seen = new Set<number>();
  const items: { row: ThemeProcessChild; depth: number }[] = [];
  function append(row: ThemeProcessChild, depth: number) {
    if (seen.has(row.pid)) return;
    seen.add(row.pid);
    items.push({ row, depth });
    for (const child of byParent.get(row.pid) ?? []) append(child, depth + 1);
  }
  for (const row of roots) append(row, 0);
  for (const row of children) append(row, 0);
  return items;
}

const ram = (bytes?: number) => bytes === undefined ? "—" : `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MiB`;
const cpu = (percent?: number) => percent === undefined ? "—" : `${percent.toFixed(1)}%`;
const elapsed = (now: number, start: number) => {
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  const part = (value: number) => String(value).padStart(2, "0");
  return `${seconds >= 3600 ? `${Math.floor(seconds / 3600)}:` : ""}${part(Math.floor(seconds / 60) % 60)}:${part(seconds % 60)}`;
};

function processSource(row: ThemeProcess, sessionId: string, text: Text) {
  if (row.extension) return `${text(row.extension.kind === "app" ? "process-app" : "process-plugin")} · ${row.extension.id}`;
  if (!row.sessionId) return text("process-project-service");
  return text(row.sessionId === sessionId ? "process-current-conversation" : "process-other-conversation");
}

export function ProjectProcessManager({ state, sessionId = "", mobile = false, className = "", text,
  onClose, onToggle, onStop, onNextPage, onFirstPage, onManageExtensions }: ProjectProcessManagerProps) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmation, setConfirmation] = useState<string>();
  const [sort, setSort] = useState<Sort>("default");
  const [now, setNow] = useState(Date.now);
  const groups = useMemo(() => groupsFor(state?.processes ?? []), [state?.processes]);
  const samples = useMemo(() => new Map((state?.samples ?? []).map(sample => [sample.id, sample])), [state?.samples]);

  useEffect(() => {
    const node = dialog.current;
    if (!state?.open || !node || node.open) return;
    node.showModal();
    return () => { if (node.open) node.close(); };
  }, [state?.open]);
  useEffect(() => {
    if (!state?.open) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state?.open]);

  const value = (group: Group) => {
    const sample = samples.get(groupSampleId(group));
    return (sort === "cpu" ? sample?.cpu : sample?.rssBytes) ?? -1;
  };
  groups.sort((a, b) => (sort === "default" ? 0 : value(b) - value(a))
    || Number(b.members.some(row => row.sessionId === sessionId)) - Number(a.members.some(row => row.sessionId === sessionId))
    || b.members[0]!.startedAt - a.members[0]!.startedAt);

  function stopButton(row: ThemeProcess) {
    if (row.background) return <button type="button" aria-label={text("process-manage-automatic")} title={text("process-manage-automatic")}
      onClick={onManageExtensions}><Layers size={14} aria-hidden/></button>;
    return <button type="button" disabled={!!state?.pendingStop || row.state === "stopping"}
      aria-label={text("process-stop")} title={text("process-stop")}
      onClick={() => { setConfirmation(row.id); }}><Square size={12} aria-hidden/></button>;
  }

  function confirmationRow(row: ThemeProcess) {
    return confirmation === row.id && <div className="theme-process-confirm" role="group" aria-label={text("process-confirm-title")}>
      <span><strong>{displayName(row)}</strong> · {text("process-confirm-stop")}</span>
      <button type="button" onClick={() => setConfirmation(undefined)}>{text("process-cancel")}</button>
      <button type="button" className="danger" onClick={() => { setConfirmation(undefined); onStop(row.id); }}>{text("process-stop")}</button>
    </div>;
  }

  function note(row: ThemeProcess) {
    const stateText = state?.pendingStop === row.id || row.state === "stopping" ? text("process-stopping")
      : row.state === "stop_failed" ? text("process-cleanup-failed") : elapsed(now, row.startedAt);
    return `${processSource(row, sessionId, text)} · ${stateText}`;
  }

  function displayName(row: ThemeProcess) {
    return row.label === "bash" ? text("process-command") : row.label;
  }

  function renderGroup(group: Group) {
    const row = group.members[0]!;
    const expanded = state?.expanded.includes(group.key) ?? false;
    const sample = samples.get(groupSampleId(group));
    const name = group.shared ? text("process-shared") : displayName(row);
    return <Fragment key={group.key}>
      <div className="theme-process-row theme-process-owner" role="row">
        <button type="button" className="theme-process-disclosure" aria-expanded={expanded} onClick={() => onToggle(group.key)}>
          {expanded ? <ChevronDown size={14} aria-hidden/> : <ChevronRight size={14} aria-hidden/>}
          <span className="theme-process-name"><strong title={name}>{name}</strong>
            <small>{group.shared ? `${text("process-shared-users")} ${group.members.length}` : note(row)}</small></span>
        </button>
        <span className="theme-process-cpu">{cpu(sample?.cpu)}</span>
        <span className="theme-process-ram">{ram(sample?.rssBytes)}</span>
        <span className="theme-process-action">{!group.shared && stopButton(row)}</span>
      </div>
      {!group.shared && confirmationRow(row)}
      {expanded && <>
        {group.shared && group.members.map(member => <Fragment key={member.id}>
          <div className="theme-process-row theme-process-child" role="row">
            <span className="theme-process-name"><strong title={member.label}>{member.label}</strong><small>{note(member)}</small></span>
            <span className="theme-process-shared-label">{text("process-shared-worker")}</span>
            <span className="theme-process-action">{stopButton(member)}</span>
          </div>
          {confirmationRow(member)}
        </Fragment>)}
        {!group.shared && <div className="theme-process-details">
          {text(row.namespace === "container" ? "process-isolated" : row.namespace === "host" ? "process-local" : "process-internal")}
          {row.timeoutMs !== undefined && ` · ${text("process-time-limit")}: ${row.timeoutMs / 1000}s`}
        </div>}
        {sample?.children?.length ? treeRows(sample.children).map(({ row: child, depth }) => <div className="theme-process-row theme-process-child" role="row"
          key={child.pid} style={{ paddingInlineStart: 28 + Math.min(depth, mobile ? 3 : 5) * 12 }}>
          <span className="theme-process-name"><strong title={child.name}>{child.name}</strong><small>PID {child.pid}</small></span>
          <span className="theme-process-cpu">{cpu(sample.childCpu?.find(item => item.pid === child.pid)?.percent)}</span>
          <span className="theme-process-ram">{ram(child.rssBytes)}</span>
          <span className="theme-process-action"/>
        </div>) : <div className="theme-process-details">{text(sample?.children ? "process-no-children"
          : sample?.processCount !== undefined || !state?.sampled ? "process-sampling" : "process-unavailable")}</div>}
        {sample?.truncated && <div className="theme-process-details">{text("process-partial-children")}</div>}
      </>}
    </Fragment>;
  }

  if (!state?.open) return null;
  return <dialog ref={dialog} className={`theme-process-manager ${className}${mobile ? " narrow" : ""}`}
    aria-labelledby={title} onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="theme-process-header">
      <h2 id={title}>{text("process-manager-title")}</h2>
      <button type="button" aria-label={text("process-close")} title={text("process-close")} onClick={onClose}><X size={15} aria-hidden/></button>
    </header>
    {state.failed && <p className="theme-process-notice" role="status">{text("process-read-failed")}</p>}
    {state.stopFailed && <p className="theme-process-notice" role="alert">{text("process-stop-failed")}</p>}
    <div className="theme-process-scroll">
      {groups.length ? <div className="theme-process-table" role="table" aria-label={text("process-manager-title")}>
        <div className="theme-process-row theme-process-heading" role="row">
          <span role="columnheader"><button type="button" onClick={() => setSort("default")}>{text("process-name")}</button></span>
          <span className="theme-process-cpu" role="columnheader" aria-sort={sort === "cpu" ? "descending" : undefined}>
            <button type="button" title={text("process-cpu-hint")} onClick={() => setSort("cpu")}>{text("process-cpu")}{sort === "cpu" && <ArrowDown size={11} aria-hidden/>}</button></span>
          <span className="theme-process-ram" role="columnheader" aria-sort={sort === "ram" ? "descending" : undefined}>
            <button type="button" title={text("process-memory-hint")} onClick={() => setSort("ram")}>{text("process-memory")}{sort === "ram" && <ArrowDown size={11} aria-hidden/>}</button></span>
          <span className="theme-process-action" role="columnheader" aria-label={text("process-actions")}/>
        </div>
        <div role="rowgroup">{groups.map(renderGroup)}</div>
      </div> : <p className="theme-process-empty">{state.failed ? "" : text(state.loading ? "process-loading" : "process-empty")}</p>}
    </div>
    {(state.paged || state.nextCursor) && <footer>
      {state.paged && <button type="button" onClick={onFirstPage}>{text("process-first-page")}</button>}
      {state.nextCursor && <button type="button" onClick={onNextPage}>{text("process-next-page")}</button>}
    </footer>}
  </dialog>;
}

/** Optional theme-owned launcher and panel. Themes may instead compose the SDK process data themselves. */
export function ProjectProcessManagerControl({ sdk, state, sessionId, mobile = false, id, className = "",
  panelClassName = "", presentation = "host", showLabel = false, onManageExtensions }: ProjectProcessManagerControlProps) {
  if (!state) return null;
  const label = sdk.t("process-manager-title");
  return <>
    <button id={id} className={className} type="button" title={label} aria-label={label}
      aria-haspopup="dialog" aria-expanded={state.open}
      onClick={() => state.open ? sdk.processes.close() : sdk.processes.open(presentation)}>
      <Activity aria-hidden/>{showLabel && <span>{label}</span>}
    </button>
    {state.open && !state.hostPanel && <ProjectProcessManager state={state} sessionId={sessionId} mobile={mobile}
      className={panelClassName} text={sdk.t}
      onClose={() => sdk.processes.close()} onToggle={item => sdk.processes.toggle(item)}
      onStop={item => sdk.processes.stop(item)} onNextPage={() => sdk.processes.next()}
      onFirstPage={() => sdk.processes.first()}
      onManageExtensions={() => { sdk.processes.close(); (onManageExtensions ?? (() => sdk.settings.open("skillManager")))(); }}/>}
  </>;
}
