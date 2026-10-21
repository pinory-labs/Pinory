import type { AppHostEvent } from "../../shared/apps";

export class AppEventUnavailable extends Error {}

export function watchAppEventChannel(options: {
  token: string; signal: AbortSignal; connected: (signal: AbortSignal) => Promise<void>; event: (event: AppHostEvent) => void;
}): Promise<void> {
  options.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const url = new URL("/api/apps/events/ws", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    const lifetime = new AbortController();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; lifetime.abort(); clearTimeout(handshake); options.signal.removeEventListener("abort", abort);
      ws.close(); error ? reject(error) : resolve();
    };
    const abort = () => finish();
    const handshake = setTimeout(() => finish(new Error("应用连接超时，正在重试")), 15_000);
    options.signal.addEventListener("abort", abort, { once: true });
    ws.onopen = () => ws.send(JSON.stringify({ token: options.token }));
    ws.onmessage = event => {
      if (settled) return;
      try {
        const value = JSON.parse(event.data);
        if (value.type === "unavailable") { finish(new AppEventUnavailable(value.message)); return; }
        if (value.type === "ready") {
          clearTimeout(handshake);
          void options.connected(lifetime.signal).catch(error => finish(error instanceof Error ? error : new Error(String(error))));
        } else options.event(value);
      } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    ws.onclose = event => finish(event.code === 4004 ? new AppEventUnavailable("应用已更新或停用，请重新打开") : new Error("应用连接中断，正在重试"));
    ws.onerror = () => finish(new Error("应用暂时无法连接，正在重试"));
  });
}
