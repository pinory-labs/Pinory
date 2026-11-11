import { useCallback, useEffect, useRef, useState } from "react";
import type { ExtensionUninstallPlan, ExtensionUninstallRequest } from "../../shared/extension-uninstall";
import { DialogFrame } from "./DialogFrame";
import "./extension-uninstall-dialog.css";

type UninstallResponse = {
  error?: unknown;
  warning?: unknown;
  plan?: ExtensionUninstallPlan;
  transaction?: {
    retainedBackupPaths?: unknown;
    phases?: { name: string; status: string }[];
  };
};

function errorText(error: unknown, fallback: string): string {
  return typeof error === "string" && error ? error : fallback;
}

export type ExtensionUninstallDialogProps = {
  request: ExtensionUninstallRequest;
  onClose: () => void;
  onCompleted: (request: ExtensionUninstallRequest, warning: string) => void;
};

export function ExtensionUninstallDialog({ request, onClose, onCompleted }: ExtensionUninstallDialogProps) {
  const kindLabel = { app: "应用", plugin: "插件", skill: "Skill" }[request.kind];
  const requestKey = [request.projectId, request.kind, request.name, request.targetPath ?? "", request.packageId ?? ""].join("\0");
  const [plan, setPlan] = useState<ExtensionUninstallPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dataMode, setDataMode] = useState<"keep" | "delete">("keep");
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const busyRef = useRef(false);
  const loadedRequestKey = useRef("");

  const loadPlan = useCallback(async () => {
    setLoading(true);
    setError("");
    setPlan(null);
    setSelectedPaths([]);
    setDataMode("keep");
    try {
      const response = await fetch("/api/resources/uninstall-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const data = await response.json() as UninstallResponse;
      if (!response.ok || !data.plan) throw new Error(errorText(data.error, `HTTP ${response.status}`));
      setPlan(data.plan);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [request.projectId, request.kind, request.name, request.targetPath, request.packageId]);

  useEffect(() => {
    if (loadedRequestKey.current === requestKey) return;
    loadedRequestKey.current = requestKey;
    void loadPlan();
  }, [loadPlan, requestKey]);

  const close = () => {
    if (!busyRef.current) onClose();
  };

  const submit = async () => {
    if (!plan || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/resources/uninstall", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: request.projectId,
          kind: plan.kind,
          targetPath: plan.targetPath,
          resourceId: plan.resourceId,
          scope: plan.scope,
          deleteDataPaths: dataMode === "delete" ? selectedPaths : [],
        }),
      });
      const data = await response.json() as UninstallResponse;
      if (!response.ok) {
        const retainedPaths = Array.isArray(data.transaction?.retainedBackupPaths)
          ? data.transaction.retainedBackupPaths.map(path => `保留的备份：${String(path)}`)
          : [];
        throw new Error([errorText(data.error, `HTTP ${response.status}`), ...retainedPaths].join("\n"));
      }
      const cleanupFailed = data.transaction?.phases?.some(phase => phase.name === "cleanup" && phase.status === "failed");
      const retainedPaths = Array.isArray(data.transaction?.retainedBackupPaths)
        ? data.transaction.retainedBackupPaths.map(String).join("、")
        : "";
      const warning = [
        errorText(data.warning, ""),
        cleanupFailed ? `扩展已卸载，但备份未完全删除：${retainedPaths}` : "",
      ].filter(Boolean).join("\n");
      onCompleted(request, warning);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const changeDataMode = (mode: "keep" | "delete") => {
    setDataMode(mode);
    setSelectedPaths(mode === "delete" ? plan?.dataDirectories.filter(directory => !directory.shared).map(directory => directory.path) ?? [] : []);
  };

  return <DialogFrame title={`卸载${kindLabel}`} subtitle={request.name} panelClass="extension-uninstall-dialog" onClose={close}
    footer={<>
      <button type="button" disabled={busy} onClick={close}>取消</button>
      {!plan && !loading && <button type="button" onClick={() => void loadPlan()}>重试</button>}
      <button className="uninstall-confirm" type="button" disabled={loading || busy || !plan || dataMode === "delete" && !selectedPaths.length} onClick={() => void submit()}>
        {busy ? "正在卸载…" : dataMode === "delete" ? "卸载并删除数据" : "卸载并保留数据"}
      </button>
    </>}>
    {loading && <p role="status">正在检查扩展和数据目录…</p>}
    {!loading && plan && <>
      <p>卸载{plan.scope === "global" ? "全局" : "当前项目"}安装的{kindLabel}「{plan.name}」。{plan.scope === "global" ? "所有项目将不再使用这份全局安装。" : ""}</p>
      <code className="uninstall-path">{plan.targetPath}</code>
      <fieldset className="uninstall-data-options" disabled={busy}>
        <legend>扩展数据</legend>
        <label><input type="radio" name="uninstall-data-mode" value="keep" checked={dataMode === "keep"} onChange={() => changeDataMode("keep")} />保留数据（默认），重新安装后可继续使用</label>
        <label><input type="radio" name="uninstall-data-mode" value="delete" checked={dataMode === "delete"} disabled={!plan.dataDirectories.length} onChange={() => changeDataMode("delete")} />删除选中的数据目录</label>
      </fieldset>
      {!plan.dataDirectories.length && <p className="settings-note">没有发现此扩展的数据目录。</p>}
      {plan.dataDirectories.length > 0 && <div className="uninstall-directories">
        {plan.dataDirectories.map(directory => <label key={directory.path} className="uninstall-directory">
          <input type="checkbox" value={directory.path} checked={selectedPaths.includes(directory.path)} disabled={busy || dataMode !== "delete"}
            onChange={event => setSelectedPaths(paths => event.target.checked ? [...paths, directory.path] : paths.filter(path => path !== directory.path))} />
          <span><strong>{directory.label}</strong><code className="uninstall-path">{directory.path}</code>{directory.shared && <small className="uninstall-warning">同名扩展的其他安装也可能使用此目录，删除将同时清除它们的数据。</small>}</span>
        </label>)}
      </div>}
      {dataMode === "delete" && selectedPaths.length > 0 && <p className="uninstall-warning">选中的数据会永久删除。请确认不再需要这些数据。</p>}
      {plan.scope === "global" && <p className="settings-note">列出全局和已登记项目的数据；未登记的项目目录不会被扫描或清理。</p>}
    </>}
    {error && <p role="alert" className="uninstall-warning">{error}</p>}
  </DialogFrame>;
}
