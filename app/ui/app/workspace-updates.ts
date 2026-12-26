import type { WorkspaceShellPolicy } from "../../shared/agents.ts";

export function watchWorkspaceUpdates(projectId: string, callbacks: {
  policy?: (policy?: WorkspaceShellPolicy) => void;
  appCatalog: (projectId: string, revision: string) => void;
}): () => void {
  const url = new URL("/api/workspace/updates", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.search = new URLSearchParams({ projectId, policy: callbacks.policy ? "1" : "0" }).toString();
  let stopped = false, delay = 500, events: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
  const connect = () => {
    if (stopped) return;
    const socket = new WebSocket(url);
    events = socket;
    timeout = setTimeout(() => socket.close(), 15_000);
    socket.onmessage = ({ data }) => {
      if (stopped) return;
      clearTimeout(timeout);
      timeout = setTimeout(() => socket.close(), 70_000);
      delay = 500;
      try {
        const update = JSON.parse(data);
        if (update.type === "policy") callbacks.policy?.(update.policy);
        else if (update.type === "app-catalog" && typeof update.revision === "string") callbacks.appCatalog(projectId, update.revision);
      } catch { /* Leave the last valid snapshot in place. */ }
    };
    socket.onclose = () => {
      clearTimeout(timeout);
      if (stopped) return;
      callbacks.policy?.();
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timeout);
    clearTimeout(retry);
    events?.close();
    callbacks.policy?.();
  };
}
