import { useUiText, currentInterfaceText } from "../app/interface-messages";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceSource } from "../../shared/workspace-access";
import { PermissionSettingsPanel } from "./PermissionSettingsPanel";
import { subscribePermissionChanges } from "../app/permission-changes";
import "./workspace-access-panel.css";

type Permission = { category: string; allowed: boolean; blocked: boolean; unavailable: boolean };
type Source = { source: WorkspaceSource; name: string; permissions: Permission[] };
type PendingWork = { id: string; plan: { extensionId: string; serviceId: string; retry: string; registration?: boolean }; error: string };
export type WorkspaceAccessPanelProps = {
  projectId: string;
  sourceOnly?: WorkspaceSource;
};

async function readJson(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error ?? currentInterfaceText()("uiOperationFailed"));
  return data;
}

export function WorkspaceAccessPanel(props: WorkspaceAccessPanelProps) {
  const text = useUiText();
  const [sources, setSources] = useState<Source[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attention, setAttention] = useState<PendingWork[]>([]);
  const busyRef = useRef(false);
  const disposed = useRef(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const projectIdRef = useRef(props.projectId);
  projectIdRef.current = props.projectId;
  const sourceOnlyKey = props.sourceOnly ? `${props.sourceOnly.kind}:${props.sourceOnly.id}` : "";

  const load = useCallback(async () => {
    controller.current?.abort();
    controller.current = new AbortController();
    const token = ++generation.current;
    if (!props.projectId) return;
    try {
      const state = await readJson(`/api/workspace?projectId=${encodeURIComponent(props.projectId)}`, { signal: controller.current.signal });
      if (token !== generation.current) return;
      setSources(state.sources);
      setAttention(state.backgroundAttention ?? []);
    } catch (cause) {
      if (token === generation.current && !(cause instanceof DOMException && cause.name === "AbortError")) setError(String(cause));
    }
  }, [props.projectId]);

  useEffect(() => {
    disposed.current = false;
    setSources([]);
    setAttention([]);
    setError("");
    void load();
    return () => {
      disposed.current = true;
      generation.current++;
      controller.current?.abort();
    };
  }, [props.projectId, sourceOnlyKey, load]);

  useEffect(() => subscribePermissionChanges(change => {
    if (change.projectId === props.projectId) void load();
  }), [props.projectId, load]);

  const change = useCallback(async (value: Record<string, unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    const projectId = props.projectId;
    try {
      await readJson("/api/workspace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, ...value }) });
      if (disposed.current || projectId !== projectIdRef.current) return;
      await load();
    } catch (cause) {
      if (!disposed.current && projectId === projectIdRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busyRef.current = false;
      if (!disposed.current) setBusy(false);
    }
  }, [load, props.projectId]);

  const retry = (work: PendingWork) => {
    if (work.plan.retry !== "safe" && !work.plan.registration && !window.confirm(text("confirmRepeatWork"))) return;
    void change({ action: "backgroundRetry", executionId: work.id, confirm: true });
  };

  return <section className="workspace-access-settings">
    {error && <p className="access-error" role="alert">{error}</p>}
    <>
      <PermissionSettingsPanel sources={sources} busy={busy} sourceOnly={props.sourceOnly}
        onChange={(source, setting, allowed) => void change({ action: "permissionSetting", source, setting, allowed })} />
      {!props.sourceOnly && attention.length > 0 && <>
        <h3>{text("backgroundNeedsAttention")}</h3>
        <p>{text("backgroundAttentionHint")}</p>
        {attention.map(work => <div key={work.id} className="access-share"><div><strong>{work.plan.extensionId} · {work.plan.serviceId}</strong><small>{work.error.replace("PERMISSION_REQUIRED:", "")}</small></div><button type="button" disabled={busy} onClick={() => retry(work)}>{text("continueAction")}</button></div>)}
      </>}
    </>
  </section>;
}
