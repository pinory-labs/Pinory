import type { IncomingMessage, ServerResponse } from "node:http";
import { currentProjectAgent } from "../core/agent-context.ts";
import { appUiNavigation, appUiScope } from "../core/apps/ui-navigation.ts";
import { getSessionReplayEvents, onSequencedSessionEvent, sessionEventCursor, type SequencedSessionEvent } from "../core/session-events.ts";
import { appUiNavigationVersionQuery } from "../shared/app-ui-navigation.ts";
import { readIntegerQuery, sendText } from "./http.ts";
import { SseWriter } from "./sse-writer.ts";

export async function streamAgentSessionEvents(request: IncomingMessage, response: ServerResponse, url: URL, sessionId: string,
  resolveSession: () => Promise<boolean>): Promise<void> {
  const exists = await resolveSession();
  // The socket may already have emitted close while the session was being looked up.
  if (response.destroyed) return;
  if (!exists) {
    sendText(response, 404, "Session not found");
    return;
  }

  const origin = request.headers.origin;
  response.socket?.setNoDelay(true);
  response.socket?.setKeepAlive(true);
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": typeof origin === "string" ? origin : "*",
    Vary: "Origin",
    "X-Accel-Buffering": "no"
  });
  const writer = new SseWriter(response);
  const eventOwner = currentProjectAgent();
  const uiScope = appUiScope(sessionId, url.searchParams.get("uiClientId"));
  const unsubscribeUi = uiScope ? appUiNavigation.register(uiScope, event => {
    writer.send(`data: ${JSON.stringify(event)}\n\n`);
  }, url.searchParams.get(appUiNavigationVersionQuery)) : undefined;
  const unsubscribeEvents = onSequencedSessionEvent(event => {
    if (event.sessionId !== sessionId) return;
    if (eventOwner && (event.event.projectId !== eventOwner.projectId || event.event.agentId !== eventOwner.agentId)) return;
    writeSequencedSessionEvent(writer, event);
  });
  const heartbeat = setInterval(() => {
    writer.send(`data: ${JSON.stringify({ type: "heartbeat", sessionId })}\n\n`);
  }, 10_000);
  response.once("close", () => {
    clearInterval(heartbeat);
    unsubscribeEvents();
    unsubscribeUi?.();
  });

  response.flushHeaders();
  writer.send("retry: 1000\n\n");
  const cursor = sessionEventCursor(sessionId);
  const requestedSeq = readLastSessionEventSeq(request, url);
  const requestedStream = url.searchParams.get("stream");
  const replayReset = requestedSeq > cursor.latestEventSeq || Boolean(requestedStream && requestedStream !== cursor.eventStreamId) || requestedSeq > 0 && requestedSeq < cursor.discardedThroughSeq;
  const afterSeq = replayReset ? 0 : requestedSeq;
  writer.send(`data: ${JSON.stringify({ type: "connected", sessionId, ...cursor, replayReset })}\n\n`);
  for (const event of getSessionReplayEvents(sessionId, afterSeq, url.searchParams.get("replay") === "active")) {
    writeSequencedSessionEvent(writer, event, true);
  }
}

function writeSequencedSessionEvent(writer: SseWriter, event: SequencedSessionEvent, replayed = false): void {
  const json = event.serializedEvent ?? JSON.stringify(event.event);
  const metadata = JSON.stringify({ sessionId: event.sessionId, eventSeq: event.seq, ...(replayed ? { replayed: true } : {}) });
  writer.send(`id: ${event.seq}\ndata: ${json.slice(0, -1)}${json.length > 2 ? "," : ""}${metadata.slice(1)}\n\n`);
}

function readLastSessionEventSeq(request: IncomingMessage, url: URL): number {
  const after = readIntegerQuery(url, "after");
  const lastEventId = request.headers["last-event-id"];
  const value = Array.isArray(lastEventId) ? lastEventId[0] : lastEventId;
  const afterSeq = after !== undefined ? Math.max(0, after) : 0;
  if (!value) return afterSeq;
  const parsed = Number.parseInt(value, 10);
  const headerSeq = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  return Math.max(afterSeq, headerSeq);
}
