import { readAuthStatus, type AuthStatus } from "./auth-status";

/** One guard for the workspace and its App frames; transport authorization stays server-side. */
export function watchOwnerSession(initial: AuthStatus, expired: (status: AuthStatus) => void,
  connection: (reachable: boolean) => void): () => void {
  let stopped = false, checking = false;
  let reachable = true, expiresAt = initial.session?.expiresAt;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const report = (value: boolean) => {
    if (reachable !== value) { reachable = value; connection(value); }
  };
  const schedule = (delay = Math.min(30_000, Math.max(0, (expiresAt ?? Infinity) - Date.now()))) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => { void check(); }, delay);
  };
  const check = async () => {
    if (stopped || checking) return;
    checking = true;
    try {
      const status = await readAuthStatus();
      if (stopped) return;
      if (!status.authenticated) { stop(); expired(status); return; }
      expiresAt = status.session?.expiresAt;
      report(navigator.onLine !== false);
      schedule(expiresAt !== undefined && expiresAt <= Date.now() ? 5_000 : undefined);
    } catch {
      if (!stopped) { report(false); schedule(5_000); }
    }
    finally { checking = false; }
  };
  const focus = () => { void check(); };
  const visible = () => { if (document.visibilityState === "visible") focus(); };
  const offline = () => { report(false); };
  const stop = () => {
    stopped = true; clearTimeout(timer);
    window.removeEventListener("focus", focus);
    window.removeEventListener("online", focus);
    window.removeEventListener("offline", offline);
    document.removeEventListener("visibilitychange", visible);
  };
  window.addEventListener("focus", focus);
  window.addEventListener("online", focus);
  window.addEventListener("offline", offline);
  document.addEventListener("visibilitychange", visible);
  schedule();
  return stop;
}
