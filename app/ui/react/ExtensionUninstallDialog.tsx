import { useUiText } from "../app/interface-messages";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ExtensionUninstallPlan, ExtensionUninstallRequest } from "../../shared/extension-uninstall";
import { DialogFrame } from "./DialogFrame";
import "./extension-uninstall-dialog.css";

type UninstallResponse = {
  code?: string;
  error?: unknown;
  warning?: unknown;
  plan?: ExtensionUninstallPlan;
  appCatalogRevision?: string;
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
  onCompleted: (request: ExtensionUninstallRequest, warning: string, appCatalogRevision?: string) => void;
};

export function ExtensionUninstallDialog({ request, onClose, onCompleted }: ExtensionUninstallDialogProps) {
  const text = useUiText();
  const kindLabel = { app: text("uninstallKindApp"), plugin: text("uninstallKindPlugin"), skill: "Skill" }[request.kind];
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
          ? data.transaction.retainedBackupPaths.map(path => text("retainedBackup", { v1: String(path) }))
          : [];
        const message = data.code === "DEPENDENCY_CLEANUP_FAILED" ? text("uninstallDependencyCleanupFailed") : errorText(data.error, `HTTP ${response.status}`);
        throw new Error([message, ...retainedPaths].join("\n"));
      }
      const cleanupFailed = data.transaction?.phases?.some(phase => phase.name === "cleanup" && phase.status === "failed");
      const retainedPaths = Array.isArray(data.transaction?.retainedBackupPaths)
        ? data.transaction.retainedBackupPaths.map(String).join("、")
        : "";
      const warning = [
        errorText(data.warning, ""),
        cleanupFailed ? text("uninstallBackupCleanupFailed", { v1: retainedPaths }) : "",
      ].filter(Boolean).join("\n");
      onCompleted(request, warning, data.appCatalogRevision);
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

  return <DialogFrame title={text("uninstallExtensionName", { v1: kindLabel })} subtitle={request.name} panelClass="extension-uninstall-dialog" onClose={close}
    footer={<>
      <button type="button" disabled={busy} onClick={close}>{text("cancel")}</button>
      {!plan && !loading && <button type="button" onClick={() => void loadPlan()}>{text("retryLabel")}</button>}
      <button className="uninstall-confirm" type="button" disabled={loading || busy || !plan || dataMode === "delete" && !selectedPaths.length} onClick={() => void submit()}>
        {busy ? text("uninstalling") : dataMode === "delete" ? text("uninstallAndDeleteData") : text("uninstallAndKeepData")}
      </button>
    </>}>
    {loading && <p role="status">{text("checkingExtensionData")}</p>}
    {!loading && plan && <>
      <p>{text("uninstallFromScope", { name: plan.name, scope: text(plan.scope === "global" ? "uninstallScopeGlobal" : "uninstallScopeProject"), kind: kindLabel })}{" "}{plan.scope === "global" ? text("allProjectsLoseGlobalInstall") : ""}</p>
      <code className="uninstall-path">{plan.targetPath}</code>
      <fieldset className="uninstall-data-options" disabled={busy}>
        <legend>{text("extensionData")}</legend>
        <label><input type="radio" name="uninstall-data-mode" value="keep" checked={dataMode === "keep"} onChange={() => changeDataMode("keep")} />{text("keepDataForReinstall")}</label>
        <label><input type="radio" name="uninstall-data-mode" value="delete" checked={dataMode === "delete"} disabled={!plan.dataDirectories.length} onChange={() => changeDataMode("delete")} />{text("deleteSelectedData")}</label>
      </fieldset>
      {!plan.dataDirectories.length && <p className="settings-note">{text("noExtensionData")}</p>}
      {plan.dataDirectories.length > 0 && <div className="uninstall-directories">
        {plan.dataDirectories.map(directory => <label key={directory.path} className="uninstall-directory">
          <input type="checkbox" value={directory.path} checked={selectedPaths.includes(directory.path)} disabled={busy || dataMode !== "delete"}
            onChange={event => setSelectedPaths(paths => event.target.checked ? [...paths, directory.path] : paths.filter(path => path !== directory.path))} />
          <span><strong>{directory.label}</strong><code className="uninstall-path">{directory.path}</code>{directory.shared && <small className="uninstall-warning">{text("sharedExtensionDataHint")}</small>}</span>
        </label>)}
      </div>}
      {dataMode === "delete" && selectedPaths.length > 0 && <p className="uninstall-warning">{text("deleteExtensionDataWarning")}</p>}
      {plan.scope === "global" && <p className="settings-note">{text("listedExtensionDataHint")}</p>}
    </>}
    {error && <p role="alert" className="uninstall-warning">{error}</p>}
  </DialogFrame>;
}
