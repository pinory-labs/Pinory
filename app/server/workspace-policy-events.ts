import type { ServerResponse } from "node:http";
import { workspaceShellPolicy } from "../core/workspace-policy.ts";
import { SseWriter } from "./sse-writer.ts";

const clients = new Set<SseWriter>();
let lastFrame: string | undefined;
let heartbeat: ReturnType<typeof setInterval> | undefined;
const readFrame = () => `data: ${JSON.stringify(workspaceShellPolicy())}\n\n`;

export function publishWorkspacePolicy(): void {
  if (!clients.size) return;
  const frame = readFrame();
  if (frame === lastFrame) return;
  lastFrame = frame;
  for (const client of clients) client.send(frame);
}

export function subscribeWorkspacePolicy(response: ServerResponse): void {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  const client = new SseWriter(response);
  // Initial state and later updates use the same payload, including on reconnect.
  publishWorkspacePolicy();
  clients.add(client);
  lastFrame ??= readFrame();
  client.send(lastFrame);
  heartbeat ??= setInterval(() => {
    for (const subscriber of clients) subscriber.send(": keep-alive\n\n");
  }, 25_000).unref();
  response.once("close", () => {
    clients.delete(client);
    if (!clients.size) {
      clearInterval(heartbeat);
      heartbeat = undefined;
      lastFrame = undefined;
    }
  });
}
