import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AuthRoot } from "./auth-root";
import { readAuthStatus, type AuthStatus } from "./app/auth-status";
import { announceWorkspaceRevision, readWorkspaceDevice, workspacePresentation, WorkspacePresentationError } from "./app/workspace-presentation";
import { clearPersonalLayout } from "./app/workspace-personal-layout";
import { reopenWorkspace } from "./app/workspace-recovery";
import { activeProjectStorageKey } from "./app/workspace-preferences";
import { readLocalStorage } from "./app/local-storage";
import { useUiText } from "./app/interface-messages";
import "./auth.css";
import "./safe-mode.css";

function SafeWorkspace({ status, expireSession, signedInOnEntry }: {
  status: AuthStatus; expireSession: (status: AuthStatus) => void; signedInOnEntry: boolean;
}) {
  const text = useUiText();
  const query = new URLSearchParams(location.search);
  const stopped = query.get("startup") === "unavailable";
  const automatic = signedInOnEntry && !stopped && window.top === window.self && !!document.querySelector('meta[name="pinory-recovery-entry"][content="direct"]');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const started = useRef(false);
  async function restore() {
    if (submitting.current) return;
    const device = readWorkspaceDevice();
    if (!device) {
      setError(text("recoveryStorage"));
      return;
    }
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const projectId = query.get("projectId") || readLocalStorage(activeProjectStorageKey);
      if (!projectId) throw new Error(text("recoveryStorage"));
      const { revision } = await workspacePresentation<{ revision: string }>(status, device, projectId, { action: "reset" });
      announceWorkspaceRevision(status, revision, projectId);
      try {
        if (status.user) clearPersonalLayout(localStorage, status.user.userId, projectId);
      } catch {
        setError(text("recoveryLayout"));
        return;
      }
      reopenWorkspace();
    } catch (cause) {
      if (cause instanceof WorkspacePresentationError && [401, 409].includes(cause.status)) {
        const current = await readAuthStatus().catch(() => undefined);
        if (current && !current.authenticated) expireSession(current);
      }
      setError(cause instanceof Error ? cause.message : text("recoveryFailed"));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  useEffect(() => {
    if (!automatic || started.current) return;
    started.current = true;
    void restore();
  }, [automatic]);
  return <main className="recovery-screen">
    <section className="recovery-card">
      <img src="/icons/pinory.svg" width="44" height="44" alt="" />
      <h1>{text("safeTitle")}</h1>
      <p role={stopped ? "alert" : "status"}>{text(stopped ? "defaultStartupUnavailable" : automatic ? (error ? "recoveryFailed" : "restoring") : "recoveryExplanation")}</p>
      {error && <p role="alert" className="auth-error">{error}</p>}
      {(!automatic || error) && <div className="recovery-actions">
        <button type="button" disabled={pending} onClick={stopped ? reopenWorkspace : () => void restore()}>
          {text(stopped ? "retry" : pending ? "restoring" : "restoreTheme")}
        </button>
      </div>}
    </section>
  </main>;
}

const root = document.querySelector("#app");
if (!root) throw new Error("Pinory recovery root is missing");
createRoot(root).render(<AuthRoot recovery render={(status, expireSession, signedInOnEntry) =>
  <SafeWorkspace status={status} expireSession={expireSession} signedInOnEntry={signedInOnEntry} />} />);
