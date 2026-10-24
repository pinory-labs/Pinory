import { randomUUID } from "node:crypto";

export type SessionFileChangedEvent = {
  sessionId: string;
  reason: "channel" | "file";
  changedAt: string;
};

export type SessionRuntimeEvent = {
  sessionId: string;
  event: Record<string, unknown>;
};

export type SequencedSessionEvent = {
  sessionId: string;
  seq: number;
  event: Record<string, unknown>;
  serializedEvent?: string;
};

type SessionFileChangedListener = (event: SessionFileChangedEvent) => void;
type SessionRuntimeEventListener = (event: SessionRuntimeEvent) => void;
type SequencedSessionEventListener = (event: SequencedSessionEvent) => void;

const sessionFileChangedListeners = new Set<SessionFileChangedListener>();
const sessionRuntimeEventListeners = new Set<SessionRuntimeEventListener>();
const sequencedSessionEventListeners = new Set<SequencedSessionEventListener>();
const sessionEventReplayLimit = 100;
const replaySessionBytes = 4 * 1024 * 1024;
const replayTotalBytes = 32 * 1024 * 1024;
const replayMaxSessions = 256;
const replayIdleMs = 10 * 60_000;
type CachedEvent = { seq: number; json: string; bytes: number; type: unknown };
type Replay = { events: CachedEvent[]; bytes: number; latestSeq: number; discardedThroughSeq: number; touched: number };
const replayBySession = new Map<string, Replay>();
let sequence = 0, totalBytes = 0;
let expiryTimer: ReturnType<typeof setInterval> | undefined;
const eventStreamId = randomUUID();

export function sessionEventCursor(sessionId: string) {
  expireReplay();
  const replay = replayBySession.get(sessionId);
  return { eventStreamId, latestEventSeq: replay?.latestSeq ?? 0, discardedThroughSeq: replay?.discardedThroughSeq ?? 0 };
}

/** Only transport replay is released. Persisted history and model input are untouched. */
export function clearSessionReplayEvents(sessionId: string): void {
  const replay = replayBySession.get(sessionId);
  if (replay) { totalBytes -= replay.bytes; replayBySession.delete(sessionId); }
  if (!replayBySession.size) { clearInterval(expiryTimer); expiryTimer = undefined; }
}
function expireReplay(): void {
  const before = Date.now() - replayIdleMs;
  for (const [id, replay] of replayBySession) if (replay.touched <= before) clearSessionReplayEvents(id);
}
export function sessionReplayCacheStatus() {
  expireReplay();
  return { sessions: replayBySession.size, bytes: totalBytes,
    limits: { sessionBytes: replaySessionBytes, totalBytes: replayTotalBytes, sessions: replayMaxSessions, idleMs: replayIdleMs } };
}
function trimReplay(replay: Replay): void {
  const removed = replay.events.shift();
  if (!removed) return;
  replay.discardedThroughSeq = Math.max(replay.discardedThroughSeq, removed.seq);
  replay.bytes -= removed.bytes; totalBytes -= removed.bytes;
}

export function notifySessionFileChanged(event: Omit<SessionFileChangedEvent, "changedAt">): void {
  const payload: SessionFileChangedEvent = {
    ...event,
    changedAt: new Date().toISOString()
  };
  recordSequencedSessionEvent(payload.sessionId, { type: "session_file_changed", ...payload });
  for (const listener of sessionFileChangedListeners) {
    listener(payload);
  }
}

export function onSessionFileChanged(listener: SessionFileChangedListener): () => void {
  sessionFileChangedListeners.add(listener);
  return () => {
    sessionFileChangedListeners.delete(listener);
  };
}

export function notifySessionRuntimeEvent(event: SessionRuntimeEvent): void {
  recordSequencedSessionEvent(event.sessionId, event.event);
  for (const listener of sessionRuntimeEventListeners) {
    listener(event);
  }
}

export function onSessionRuntimeEvent(listener: SessionRuntimeEventListener): () => void {
  sessionRuntimeEventListeners.add(listener);
  return () => {
    sessionRuntimeEventListeners.delete(listener);
  };
}

export function onSequencedSessionEvent(listener: SequencedSessionEventListener): () => void {
  sequencedSessionEventListeners.add(listener);
  return () => {
    sequencedSessionEventListeners.delete(listener);
  };
}

export function getSessionReplayEvents(sessionId: string, afterSeq = 0, activeOnly = false): SequencedSessionEvent[] {
  expireReplay();
  const events = replayBySession.get(sessionId)?.events ?? [];
  if (activeOnly && afterSeq === 0) {
    // History supplies settled turns; replay only the unfinished turn on first load.
    for (let index = events.length - 1; index >= 0; index -= 1) {
      if (events[index].type === "agent_settled") {
        afterSeq = events[index].seq;
        break;
      }
    }
  }
  return events.filter(event => event.seq > afterSeq).map(event => ({ sessionId, seq: event.seq, event: JSON.parse(event.json), serializedEvent: event.json }));
}

function recordSequencedSessionEvent(sessionId: string, event: Record<string, unknown>): SequencedSessionEvent {
  expireReplay();
  const seq = ++sequence;
  const json = JSON.stringify(event), bytes = Buffer.byteLength(json);
  const sequenced: SequencedSessionEvent = { sessionId, seq, event, serializedEvent: json };
  const replay = replayBySession.get(sessionId) ?? { events: [], bytes: 0, latestSeq: 0, discardedThroughSeq: 0, touched: 0 };
  replay.latestSeq = seq; replay.touched = Date.now();
  // Store immutable wire data, not mutable SDK messages with hidden object graphs.
  if (bytes <= replaySessionBytes) {
    replay.events.push({ seq, json, bytes, type: typeof event.type === "string" ? event.type : undefined }); replay.bytes += bytes; totalBytes += bytes;
    while (replay.events.length > sessionEventReplayLimit || replay.bytes > replaySessionBytes) trimReplay(replay);
  } else {
    while (replay.events.length) trimReplay(replay);
    replay.discardedThroughSeq = seq;
  }
  replayBySession.delete(sessionId); replayBySession.set(sessionId, replay);
  while (totalBytes > replayTotalBytes || replayBySession.size > replayMaxSessions) clearSessionReplayEvents(replayBySession.keys().next().value!);
  if (!expiryTimer) { expiryTimer = setInterval(expireReplay, 60_000); expiryTimer.unref(); }
  for (const listener of sequencedSessionEventListeners) {
    listener(sequenced);
  }
  return sequenced;
}
