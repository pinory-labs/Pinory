/** Browser SDK for sandboxed App UIs. The host retains credentials and identity. */
export type AppInit = { type: "pinory-app-init"; version: 1; app: { key: string; label: string; config: Record<string, unknown> }; project: { id: string; path: string }; navigation?: Record<string, unknown>; httpBaseUrl: string; snapshot: AppSnapshot; theme: "light" | "dark"; active: boolean };
export type AppSnapshot = { revision: number; storageVersion: number; state: unknown; updatedAt: string };
export type AppEvent = { type: "theme"; theme: "light" | "dark" } | { type: "visibility"; active: boolean } | { type: "refresh" } | { type: "navigation"; navigation?: Record<string, unknown> } | { type: "state"; snapshot: AppSnapshot } | { type: "invalidated"; error: string };
export class AppBridgeError extends Error {
  constructor(message: string, readonly status?: number, readonly snapshot?: AppSnapshot) { super(message); this.name = "AppBridgeError"; }
}

export function createAppBridge(options: { init: (value: AppInit) => void; event?: (value: AppEvent) => void }) {
  let disposed = false, initialized = false, sequence = 0;
  let httpBaseUrl = "";
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  function rejectPending(error: Error) {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  }
  function onMessage(event: MessageEvent) {
    if (disposed || event.source !== window.parent || !event.data || typeof event.data !== "object") return;
    const value = event.data;
    if (value.type === "pinory-app-init" && value.version === 1) {
      if (!initialized) { initialized = true; httpBaseUrl = value.httpBaseUrl; options.init(value); }
    } else if (value.type === "pinory-app-event") options.event?.(value.event);
    else if (value.type === "pinory-app-invalidated") {
      disposed = true; rejectPending(new Error(value.error));
      options.event?.({ type: "invalidated", error: value.error });
    } else if (value.type === "pinory-app-response" && typeof value.id === "string") {
      const request = pending.get(value.id);
      if (!request) return;
      pending.delete(value.id); clearTimeout(request.timer);
      if (value.ok) request.resolve(value.result); else request.reject(new AppBridgeError(value.error ?? "App request failed", value.status, value.snapshot));
    }
  }
  window.addEventListener("message", onMessage);
  window.parent.postMessage({ type: "pinory-app-ready" }, "*");
  function request<T>(method: "read" | "save" | "action" | "rpc" | "dirty" | "compose" | "close", payload: Record<string, unknown> = {}): Promise<T> {
    if (disposed) return Promise.reject(new AppBridgeError("App connection closed"));
    const id = String(++sequence);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new AppBridgeError("App request timed out")); }, 120_000);
      pending.set(id, { resolve: value => resolve(value as T), reject, timer });
      window.parent.postMessage({ type: "pinory-app-request", id, method, payload }, "*");
    });
  }
  return {
    request,
    rpc: <T>(apiId: string, body: Record<string, unknown>) => request<T>("rpc", { apiId, body }),
    httpUrl(apiId: string, query: Record<string, string> = {}) {
      if (disposed || !initialized || !httpBaseUrl) throw new AppBridgeError("App connection is not ready");
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(apiId)) throw new AppBridgeError("Invalid server API identifier");
      return `${httpBaseUrl}${encodeURIComponent(apiId)}?${new URLSearchParams(query)}`;
    },
    dirty: (dirty: boolean) => request("dirty", { dirty }),
    compose: (text: string) => request("compose", { text }),
    close: () => request("close"),
    dispose() { disposed = true; window.removeEventListener("message", onMessage); rejectPending(new Error("App closed")); }
  };
}
