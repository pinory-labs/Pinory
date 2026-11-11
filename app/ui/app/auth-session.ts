import { readAuthStatus, type AuthStatus } from "./auth-status";

/** One guard for the workspace and its App frames; transport authorization stays server-side. */
export function watchOwnerSession(initial: AuthStatus, expired: (status: AuthStatus) => void): () => void {
  let stopped = false, checking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (expiresAt = initial.session?.expiresAt) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => { void check(); }, Math.min(30_000, Math.max(0, (expiresAt ?? Infinity) - Date.now())));
  };
  const check = async () => {
    if (stopped || checking) return;
    checking = true;
    try {
      const status = await readAuthStatus();
      if (stopped) return;
      if (!status.authenticated) { stop(); expired(status); return; }
      schedule(status.session?.expiresAt);
    } catch { schedule(Date.now() + 30_000); } // A network outage does not erase the authenticated workspace.
    finally { checking = false; }
  };
  const visible = () => { if (document.visibilityState === "visible") void check(); };
  const focus = () => { void check(); };
  const stop = () => {
    stopped = true; clearTimeout(timer);
    window.removeEventListener("focus", focus);
    window.removeEventListener("online", focus);
    document.removeEventListener("visibilitychange", visible);
  };
  window.addEventListener("focus", focus);
  window.addEventListener("online", focus);
  document.addEventListener("visibilitychange", visible);
  schedule();
  return stop;
}
