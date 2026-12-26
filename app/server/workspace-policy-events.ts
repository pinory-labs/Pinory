import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { workspaceShellPolicy } from "../core/workspace-policy.ts";
import { appCatalogChanges } from "../core/apps/catalog-changes.ts";
import { SseWriter } from "./sse-writer.ts";

const clients = new Set<SseWriter>();
const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
const socketClients = new Map<WebSocket, { policy: boolean; alive: boolean }>();
let lastPolicy: string | undefined;
let heartbeat: ReturnType<typeof setInterval> | undefined;
let socketHeartbeat: ReturnType<typeof setInterval> | undefined;

function send(socket: WebSocket, frame: string): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 64 * 1024) socket.terminate();
  else socket.send(frame);
}

export function publishWorkspacePolicy(): void {
  if (!clients.size && !socketClients.size) { lastPolicy = undefined; return; }
  const policy = JSON.stringify(workspaceShellPolicy());
  if (policy === lastPolicy) return;
  lastPolicy = policy;
  for (const client of clients) client.send(`data: ${policy}\n\n`);
  for (const [socket, client] of socketClients) if (client.policy) send(socket, `{"type":"policy","policy":${policy}}`);
}

export function subscribeWorkspacePolicy(response: ServerResponse): void {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  const client = new SseWriter(response);
  publishWorkspacePolicy();
  clients.add(client);
  client.send(`data: ${lastPolicy ??= JSON.stringify(workspaceShellPolicy())}\n\n`);
  heartbeat ??= setInterval(() => {
    for (const subscriber of clients) subscriber.send(": keep-alive\n\n");
  }, 25_000).unref();
  response.once("close", () => {
    clients.delete(client);
    if (!clients.size) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
  });
}

export const workspaceUpdatesSocketPath = "/api/workspace/updates";

/** Use the same upgrade boundary as App events without occupying an HTTP/1 request slot. */
export function upgradeWorkspaceUpdates(request: IncomingMessage, socket: Duplex, head: Buffer,
  url: URL, findProject: (id: string) => { path: string } | undefined): void {
  try {
    const origin = new URL(String(request.headers.origin ?? ""));
    if (!["http:", "https:"].includes(origin.protocol) || origin.host !== request.headers.host) throw new Error("Invalid origin");
    const projectId = url.searchParams.get("projectId");
    const project = projectId ? findProject(projectId) : undefined;
    if (projectId && !project) throw new Error("Invalid project");
    const policy = url.searchParams.get("policy") === "1";
    const initialPolicy = policy ? JSON.stringify({ type: "policy", policy: workspaceShellPolicy() }) : undefined;
    sockets.handleUpgrade(request, socket, head, ws => {
      const state = { policy, alive: true };
      socketClients.set(ws, state);
      ws.on("error", () => ws.terminate());
      ws.on("message", () => ws.close(1008, "read-only"));
      ws.on("pong", () => { state.alive = true; });
      const unwatch = project && appCatalogChanges.subscribe(project.path, revision => {
        send(ws, JSON.stringify({ type: "app-catalog", revision }));
      });
      ws.once("close", () => {
        unwatch?.();
        socketClients.delete(ws);
        if (!socketClients.size) { clearInterval(socketHeartbeat); socketHeartbeat = undefined; }
      });
      if (initialPolicy) send(ws, initialPolicy);
      socketHeartbeat ??= setInterval(() => {
        for (const [client, live] of socketClients) {
          if (!live.alive) { client.terminate(); continue; }
          live.alive = false;
          if (client.readyState !== WebSocket.OPEN) continue;
          client.ping();
          send(client, '{"type":"heartbeat"}');
        }
      }, 25_000).unref();
    });
  } catch { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); }
}
