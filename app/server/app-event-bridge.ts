import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { AppUnavailable, disconnectAppUi, getViewLease, subscribeApp } from "../core/apps/service.ts";

const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });

/** App notifications must not consume the browser's HTTP/1 connection pool. */
export function upgradeAppEvents(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
  if (new URL(request.url ?? "/", "http://localhost").pathname !== "/api/apps/events/ws") return false;
  try {
    const origin = new URL(String(request.headers.origin ?? ""));
    if (!["http:", "https:"].includes(origin.protocol) || origin.host !== request.headers.host) throw new Error("Invalid origin");
    sockets.handleUpgrade(request, socket, head, ws => {
      let token = "", stop: (() => void) | undefined, alive = true;
      const handshake = setTimeout(() => ws.close(1008, "subscription-required"), 10_000);
      const send = (value: unknown) => {
        if (ws.readyState !== ws.OPEN) return;
        if (ws.bufferedAmount > 2 * 1024 * 1024) { ws.close(1013, "slow-client"); return; }
        ws.send(JSON.stringify(value));
      };
      ws.on("message", (data, binary) => {
        if (token || binary) { ws.close(1008, "invalid-subscription"); return; }
        try {
          const value = JSON.parse(data.toString());
          if (typeof value.token !== "string") throw new Error("Missing connection");
          // Keep the capability in the first frame, out of URLs and access logs.
          stop = subscribeApp(value.token, event => {
            send(event);
            if (event.type === "invalidated") ws.close(4004, "app-unavailable");
          });
          token = value.token; clearTimeout(handshake); send({ type: "ready" });
        } catch (error) {
          if (!(error instanceof AppUnavailable) && !(error instanceof SyntaxError)) {
            console.error("[Pinory] App event subscription failed", error);
          }
          send({ type: "unavailable", message: "应用连接无效或已失效，请重新打开" });
          ws.close(4004, "app-unavailable");
        }
      });
      ws.on("pong", () => { alive = true; });
      const detach = () => { stop?.(); stop = undefined; if (token) disconnectAppUi(token); };
      const heartbeat = setInterval(() => {
        if (!alive) { detach(); ws.terminate(); return; }
        try {
          if (token) getViewLease(token);
          alive = false; ws.ping();
          // Browser JavaScript cannot observe WebSocket control pings. A small
          // application heartbeat lets it detect a silently stalled proxy too.
          if (token) send({ type: "heartbeat" });
        } catch { send({ type: "unavailable", message: "应用已更新或停用，请重新打开" }); ws.close(4004, "app-unavailable"); }
      }, 25_000);
      heartbeat.unref(); handshake.unref();
      ws.on("error", () => ws.close());
      ws.once("close", () => {
        clearTimeout(handshake); clearInterval(heartbeat); detach();
      });
    });
  } catch { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); }
  return true;
}
