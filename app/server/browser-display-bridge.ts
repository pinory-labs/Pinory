/** Hermes hermes_cli/web_routers/display.py port: sibling WS, same origin, single-use ticket, bounded relay. */
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { browserStreams, browserPanelCall } from "../core/browser/service.ts";
import { displayTickets, registerDisplaySocket, validateDisplayViewer } from "./browser-api.ts";
const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024, perMessageDeflate: false });
export function upgradeBrowserDisplay(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname !== "/api/display/ws") return false;
  try {
    const origin = new URL(String(request.headers.origin ?? ""));
    if (!["http:", "https:"].includes(origin.protocol) || origin.host !== request.headers.host) throw new Error("invalid origin");
    const viewer = displayTickets.consume(url.searchParams.get("display_ticket") ?? ""); validateDisplayViewer(viewer);
    if (!viewer.session) throw new Error("no browser session");
    wss.handleUpgrade(request, socket, head, ws => {
      const id = randomUUID();
      const unregister = registerDisplaySocket(viewer.id, () => ws.close(4000, "control-taken"));
      let sending = Promise.resolve();
      ws.on("message", (data, binary) => {
        if (!binary || data instanceof Array) { ws.close(1003); return; }
        try { validateDisplayViewer(viewer); browserStreams.input(viewer.projectDir, id, Buffer.from(data as Buffer)); }
        catch { ws.close(4003, "permission-revoked"); }
      });
      ws.on("error", () => ws.close());
      ws.on("close", () => { unregister(); browserStreams.close(viewer.projectDir, id); clearInterval(leasePoll); });
      // On eviction refresh a ticket and reconnect as watcher (Hermes Screen behavior).
      let wasHolder = false;
      const leasePoll = setInterval(() => {
        sending = sending.then(async () => {
          validateDisplayViewer(viewer);
          const result = await browserPanelCall(viewer.projectDir, viewer.id, "renew_control");
          if (result.lease?.heldByCurrentPanel) wasHolder = true;
        }).catch(() => { if (wasHolder) ws.close(4000, "control-taken"); });
      }, 15000); leasePoll.unref();
      browserStreams.open(viewer.projectDir, id, viewer.session, viewer.id, data => {
        if (!data) { ws.close(1011, "display-disconnected"); return; }
        try { validateDisplayViewer(viewer); } catch { ws.close(4003, "permission-revoked"); return; }
        if (ws.bufferedAmount > 4 * 1024 * 1024) { ws.close(1013, "slow-viewer"); return; }
        ws.send(data, { binary: true });
      }).catch(() => ws.close(1011, "display-unavailable"));
    });
  } catch { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); }
  return true;
}
