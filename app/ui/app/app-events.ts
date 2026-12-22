import { currentInterfaceText } from "./interface-messages.ts";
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
    let heartbeat: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; lifetime.abort(); clearTimeout(handshake); clearTimeout(heartbeat); options.signal.removeEventListener("abort", abort);
      ws.close(); error ? reject(error) : resolve();
    };
    const abort = () => finish();
    const handshake = setTimeout(() => finish(new Error(currentInterfaceText()("appHandshakeTimeout"))), 15_000);
    options.signal.addEventListener("abort", abort, { once: true });
    ws.onopen = () => ws.send(JSON.stringify({ token: options.token }));
    ws.onmessage = event => {
      if (settled) return;
      try {
        const value = JSON.parse(event.data);
        clearTimeout(heartbeat);
        heartbeat = setTimeout(() => finish(new Error(currentInterfaceText()("appHeartbeatTimeout"))), 70_000);
        if (value.type === "heartbeat") return;
        if (value.type === "unavailable") { finish(new AppEventUnavailable(value.message)); return; }
        if (value.type === "ready") {
          clearTimeout(handshake);
          void options.connected(lifetime.signal).catch(error => finish(error instanceof Error ? error : new Error(String(error))));
        } else options.event(value);
      } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    ws.onclose = event => finish(event.code === 4004 ? new AppEventUnavailable(currentInterfaceText()("appChannelUnavailable")) : new Error(currentInterfaceText()("appChannelInterrupted")));
    ws.onerror = () => finish(new Error(currentInterfaceText()("appChannelRetry")));
  });
}
