import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { storageCategories, type ProjectStorageReport, type StoragePackage, type StorageClearPart } from "../../shared/project-storage-usage";
import { useUiText } from "../app/interface-messages";
import { useInterfaceLanguage } from "../app/interface-language";
import "./project-storage-settings.css";

const labels = { files: "storageFiles", agents: "storageAgents",
  extensionData: "storageData", programs: "storagePrograms", bot: "storageBot", other: "storageOther", unrecognized: "storageUnknown" } as const;
function size(bytes: number, locale: string) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  return `${(bytes / 1024 ** i).toLocaleString(locale, { maximumFractionDigits: 2 })} ${units[i]}`;
}

export function ProjectStorageSettings({ projectId, projectName }: { projectId: string; projectName: string }) {
  const text = useUiText();
  const locale = useInterfaceLanguage();
  const [report, setReport] = useState<ProjectStorageReport>();
  const [attempt, retry] = useState(0), [busy, setBusy] = useState(true), [error, setError] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [selected, select] = useState<{ pkg: StoragePackage; part: StorageClearPart }>();
  const [clearing, setClearing] = useState(false), [message, setMessage] = useState("");
  async function clear() {
    if (!selected || clearing) return;
    setClearing(true); setMessage("");
    try {
      const { pkg, part } = selected;
      const response = await fetch("/api/workspace/storage", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "clear", confirm: true, projectId, kind: pkg.kind, id: pkg.id, part }) });
      const result = await response.json();
      if (!response.ok || !result.cleared) throw new Error(result.error || text("storageClearFailed"));
      if (pkg.kind === "theme") window.dispatchEvent(new CustomEvent("pinory:theme-data-cleared", { detail: { projectId, themeId: pkg.id } }));
      setMessage(`${pkg.name} · ${text("storageCleared")}`);
      select(undefined); retry(n => n + 1);
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : text("storageClearFailed")); }
    finally { setClearing(false); }
  }
  const until = report?.refreshAfter ?? 0;
  useEffect(() => {
    const delay = until - Date.now();
    setCooling(delay > 0);
    if (delay > 0) {
      const timer = setTimeout(() => setCooling(false), delay);
      return () => clearTimeout(timer);
    }
  }, [until]);
  useEffect(() => {
    const request = new AbortController();
    async function load(mode: "open" | "refresh" | "wait") {
      const response = await fetch(`/api/workspace/storage?${new URLSearchParams({ projectId, mode })}`, { signal: request.signal, cache: "no-store" });
      if (!response.ok) throw new Error();
      const result: ProjectStorageReport = (await response.json()).storage;
      // Keep the expanded package and the last measurement visible while a
      // post-clear recount runs. Actions remain disabled until that scan ends.
      if (!request.signal.aborted) setReport(previous => result.updating && !result.breakdown && previous?.breakdown
        ? { ...result, breakdown: previous.breakdown } : result);
      return result;
    }
    setBusy(true); setError(false);
    void load(attempt ? "refresh" : "open").then(async result => {
      if (result.updating && !request.signal.aborted) await load("wait");
    }).catch(() => { if (!request.signal.aborted) setError(true); })
      .finally(() => { if (!request.signal.aborted) setBusy(false); });
    return () => request.abort();
  }, [projectId, attempt]);
  const snapshot = report?.breakdown;
  const rows = snapshot ? storageCategories.filter(k => snapshot.bytes[k] > 0).sort((a,b) => snapshot.bytes[b] - snapshot.bytes[a]) : [];
  const total = rows.reduce((n,k) => n + snapshot!.bytes[k], 0);
  const refreshTitle = text(cooling ? "storageCooldown" : "storageRefresh");
  return <section className="project-storage">
    <div className="storage-overview">
    <header><div><span>{projectName}</span><h2>{text("projectStorageUsage")}</h2></div>
      <button type="button" aria-label={refreshTitle} title={refreshTitle} disabled={busy || cooling && !error}
        onClick={() => retry(n => n + 1)}><RefreshCw size={16} aria-hidden="true" /></button></header>
    {report?.usedBytes != null && <div className="storage-summary"><strong>{size(report.usedBytes, locale)}</strong> {text("storageUsed")}
      {report.limitBytes != null && <> · {text("storageLimit")} {size(report.limitBytes, locale)}
        <progress aria-label={text("projectStorageUsage")} value={report.usedBytes} max={Math.max(1, report.limitBytes)} /></>}</div>}
    <div role="status">
      {busy && <p>{text("projectStorageLoading")}</p>}
      {(error || report?.failed) && <p>{text("projectStorageUnavailable")}</p>}
      {report?.nativeUnavailable && <p>{text("storageNativeUnavailable")}</p>}
      {snapshot?.partial && <p>{text("storagePartial")}</p>}
    </div>
    {snapshot && <div className="storage-strip" aria-hidden="true">{rows.map(k =>
      <i key={k} data-kind={k} style={{ width: `${snapshot.bytes[k] / total * 100}%` }} />)}</div>}
    </div>
    {snapshot && <>
      <section className="storage-categories">
      <h3>{text("storageCategories")}</h3>
      <dl>{rows.map(k => <div key={k}><dt><i data-kind={k} />{text(labels[k])}</dt><dd>{size(snapshot.bytes[k], locale)}</dd></div>)}</dl>
      {!rows.length && <p>{text("storageEmpty")}</p>}
      <p>{text("storageMeasured")} <time dateTime={new Date(snapshot.measuredAt).toISOString()}>{new Date(snapshot.measuredAt).toLocaleString(locale)}</time></p>
      </section>
      {snapshot.packages.length > 0 && <section className="storage-packages">
        <h3>{text("storagePackages")}</h3><p>{text("storagePackageScope")}</p>
        {snapshot.packages.map(pkg => <details key={pkg.kind + ":" + pkg.id}>
          <summary><span><b>{pkg.name}</b><small>{text(({ app: "storageApp", skill: "storageSkill", plugin: "storagePlugin", theme: "storageTheme" } as const)[pkg.kind])}
            {pkg.name !== pkg.id && ` · ${pkg.id}`}</small></span>
            <strong>{size(pkg.programBytes + pkg.dataBytes + pkg.dependencyBytes, locale)}</strong></summary>
          <dl><div><dt>{text("storageProgram")}</dt><dd>{pkg.sharedProgram ? text("storageShared") : size(pkg.programBytes, locale)}</dd></div>
          {(["data","dependencies"] as const).filter(part => pkg.kind !== "theme" || part !== "dependencies").map(part => {
            const n = part === "data" ? pkg.dataBytes : pkg.dependencyBytes;
            return <div key={part}><dt>{text(part === "data" ? "storagePackageData" : "storageDependencies")}</dt>
              <dd>{size(n, locale)} {n > 0 && report?.canClear && <button type="button" disabled={clearing || busy} onClick={() => {setMessage("");select({ pkg, part });}}>
                {text(part === "data" ? "storageClearData" : "storageClearDeps")}</button>}</dd></div>;
          })}</dl>
          {selected?.pkg.kind === pkg.kind && selected.pkg.id === pkg.id && <div className="storage-confirm" role="group">
            <b>{pkg.name} · {text(selected.part === "data" ? "storageClearData" : "storageClearDeps")}</b>
            <p>{text(selected.part === "dependencies" ? "storageWarnDeps" : pkg.kind === "theme" ? "storageWarnTheme" : "storageWarnData")}</p>
            <button type="button" disabled={clearing} onClick={() => select(undefined)}>{text("cancel")}</button>
            <button type="button" disabled={clearing} onClick={() => void clear()}>{text("storageConfirmClear")}</button>
          </div>}
        </details>)}</section>}
      {snapshot.unknown.count > 0 && <details className="storage-unknown"><summary>{text("storageUnknown")} ({snapshot.unknown.count})</summary>
        <p>{text("storageUnknownHint")}</p>{snapshot.unknown.examples.map(path => <code key={path}>{path}</code>)}</details>}
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
