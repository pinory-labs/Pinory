import { useUiText } from "../app/interface-messages";
import { useEffect, useRef, useState } from "react";
import type { PendingUserInput } from "../../shared/user-input";
import { UserInputRequestDialog } from "./UserInputRequestDialog";

/** One project owns the read and submit lifetime; switching projects cancels both. */
export function ConnectedUserInputDialog(props: { projectId: string; enabled: boolean; blocked?: boolean }) {
  const text = useUiText();
  const [pending, setPending] = useState<PendingUserInput | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const owner = useRef<{ projectId: string; controller: AbortController; revision: number; submitting: boolean } | null>(null);
  useEffect(() => {
    setPending(null); setError(""); setBusy(false);
    if (!props.enabled || !props.projectId) return;
    const current = { projectId: props.projectId, controller: new AbortController(), revision: 0, submitting: false };
    owner.current = current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const revision = current.revision;
      try {
        if (document.hidden || current.submitting) return;
        const response = await fetch(`/api/interactions/pending?projectId=${encodeURIComponent(current.projectId)}`,
          { cache: "no-store", signal: current.controller.signal });
        if (!response.ok) return;
        const payload = await response.json() as { requests: PendingUserInput[] };
        if (current.controller.signal.aborted || revision !== current.revision) return;
        setPending(previous => payload.requests.find(item => item.id === previous?.id) ?? payload.requests[0] ?? null);
      } catch { /* Retried without retaining form contents in errors. */ }
      finally { if (!current.controller.signal.aborted) timer = setTimeout(poll, 1000); }
    };
    void poll();
    return () => { current.controller.abort(); clearTimeout(timer); if (owner.current === current) owner.current = null; };
  }, [props.projectId, props.enabled]);
  const submit = async (accepted: boolean, values: Record<string, string> = {}) => {
    const current = owner.current, request = pending;
    if (!current || current.submitting || !request || request.projectId !== current.projectId) return;
    current.submitting = true; current.revision++; setBusy(true); setError("");
    try {
      const response = await fetch(`/api/interactions/pending/${encodeURIComponent(request.id)}/${accepted ? "submit" : "cancel"}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: current.controller.signal,
        body: JSON.stringify({ projectId: request.projectId, ...(accepted ? { values } : {}) }),
      });
      if (owner.current !== current) return;
      if (response.ok || [401, 404, 410].includes(response.status)) setPending(null);
      else setError(text("inputSubmitFailed"));
    } catch { if (owner.current === current) setError(text("serverUnavailableRetry")); }
    finally { current.submitting = false; if (owner.current === current) setBusy(false); }
  };
  if (!pending || pending.projectId !== props.projectId || !props.enabled || props.blocked) return null;
  return <UserInputRequestDialog key={pending.id} request={pending} busy={busy} error={error}
      onSubmit={values => void submit(true, values)} onCancel={() => void submit(false)} />;
}
