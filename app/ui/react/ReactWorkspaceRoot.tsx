import { useEffect, useRef, useState } from "react";
import { watchOwnerSession } from "../app/auth-session";
import type { AuthStatus } from "../app/auth-status";
import { createWorkspaceController } from "../app/workspace-controller";
import { Workspace } from "./Workspace";

export function ReactWorkspaceRoot(props: { initialAuthStatus: AuthStatus; onSessionExpired: (status: AuthStatus) => void }) {
  const latest = useRef(props); latest.current = props;
  const [controller, setController] = useState<ReturnType<typeof createWorkspaceController> | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let disposed = false;
    let instance: ReturnType<typeof createWorkspaceController> | undefined;
    let stopWatching: (() => void) | undefined;
    // React's development probe cleans up before this microtask. No speculative
    // constructor or render can start a Core request, event stream or App view.
    queueMicrotask(() => {
      if (disposed) return;
      try {
        instance = createWorkspaceController({ initialAuthStatus: latest.current.initialAuthStatus });
        instance.lifecycle.connect();
        stopWatching = watchOwnerSession(latest.current.initialAuthStatus, status => latest.current.onSessionExpired(status));
        setController(instance);
      } catch (cause) { instance?.lifecycle.dispose(); setError(cause instanceof Error ? cause.message : String(cause)); }
    });
    return () => { disposed = true; stopWatching?.(); instance?.lifecycle.dispose(); };
  }, []);
  if (error) return <section className="auth-screen"><div className="auth-card"><strong>工作区加载失败</strong><p className="auth-error" role="alert">{error}</p></div></section>;
  return controller ? <Workspace v={controller.view} /> : <div className="boot-screen" role="status">正在打开工作区…</div>;
}
