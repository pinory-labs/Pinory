import { randomUUID } from "node:crypto";
import { AssistantStreamAccumulator, AssistantUpdateProjector } from "../shared/assistant-stream.ts";
import { currentProjectAgent } from "./agent-context.ts";
import { pathKey } from "./path-utils.ts";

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
const assistantUpdates = new AssistantUpdateProjector();
const sessionEventReplayLimit = 100;
const replaySessionBytes = 4 * 1024 * 1024;
const replayTotalBytes = 32 * 1024 * 1024;
const replayMaxSessions = 256;
const replayIdleMs = 10 * 60_000;
type CachedEvent = { seq: number; json: string; bytes: number; type: unknown };
type Replay = { events: CachedEvent[]; bytes: number; latestSeq: number; discardedThroughSeq: number; touched: number;
  checkpoint?: { seq: number; state: AssistantStreamAccumulator; bytes: number }; checkpointOverflow?: boolean };
const replayBySession = new Map<string, Replay>();
let sequence = 0, totalBytes = 0;
let expiryTimer: ReturnType<typeof setInterval> | undefined;
const eventStreamId = randomUUID();
function replayKey(sessionId: string): string {
  if (sessionId.includes("\0")) return sessionId;
  const owner = currentProjectAgent();
  return owner ? `${pathKey(owner.projectDir)}\0${owner.agentId}\0${sessionId}` : sessionId;
}

export function sessionEventCursor(sessionId: string) {
  expireReplay();
  const replay = replayBySession.get(replayKey(sessionId));
  return { eventStreamId, latestEventSeq: replay?.latestSeq ?? 0, discardedThroughSeq: replay?.discardedThroughSeq ?? 0 };
}

/** Only transport replay is released. Persisted history and model input are untouched. */
export function clearSessionReplayEvents(sessionId: string): void {
  const key = replayKey(sessionId), replay = replayBySession.get(key);
  if (replay) { totalBytes -= replay.bytes; replayBySession.delete(key); }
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
  const replay = replayBySession.get(replayKey(sessionId));
  const events = replay?.events ?? [];
  const fresh = afterSeq === 0 || afterSeq < (replay?.discardedThroughSeq ?? 0);
  if (activeOnly && afterSeq === 0) {
    // History supplies settled turns; replay only the unfinished turn on first load.
    for (let index = events.length - 1; index >= 0; index -= 1) {
      if (events[index].type === "agent_settled") {
        afterSeq = events[index].seq;
        break;
      }
    }
  }
  const checkpoint = fresh ? replay?.checkpoint : undefined;
  const result = events.filter(event => event.seq > afterSeq && (!checkpoint || event.type !== "message_update" || event.seq > checkpoint.seq))
    .map(event => ({ sessionId, seq: event.seq, event: JSON.parse(event.json), serializedEvent: event.json }));
  if (checkpoint) {
    const owner = currentProjectAgent();
    const event = { type: "message_update", message: structuredClone(checkpoint.state.snapshot()),
      ...(owner ? { projectId: owner.projectId, agentId: owner.agentId } : {}) };
    result.push({ sessionId, seq: checkpoint.seq, event, serializedEvent: JSON.stringify(event) });
    result.sort((a, b) => a.seq - b.seq);
  }
  return result;
}

function recordSequencedSessionEvent(sessionId: string, event: Record<string, unknown>): SequencedSessionEvent {
  expireReplay();
  const owner = currentProjectAgent(), key = replayKey(sessionId);
  if (owner) event = { ...event, projectId: owner.projectId, agentId: owner.agentId };
  const seq = ++sequence;
  const transportEvent = assistantUpdates.project(event);
  const json = JSON.stringify(transportEvent), bytes = Buffer.byteLength(json);
  const sequenced: SequencedSessionEvent = { sessionId, seq, event: transportEvent, serializedEvent: json };
  // A nonzero cursor before this window can refer to a previous, evicted replay.
  const replay: Replay = replayBySession.get(key) ?? { events: [], bytes: 0, latestSeq: 0, discardedThroughSeq: seq - 1, touched: 0 };
  if (event.type === "message_start" || event.type === "message_end" || event.type === "agent_settled") {
    if (replay.checkpoint) { replay.bytes -= replay.checkpoint.bytes; totalBytes -= replay.checkpoint.bytes; }
    replay.checkpoint = undefined; replay.checkpointOverflow = false;
  }
  if (transportEvent !== event) {
    // Build recovery state from wire deltas, never retain mutable SDK object graphs.
    // Count all delta bytes conservatively, including end events, in the replay budget.
    if (!replay.checkpointOverflow) {
      const checkpoint = replay.checkpoint ?? { seq, state: new AssistantStreamAccumulator(), bytes: 0 };
      checkpoint.bytes += bytes; replay.bytes += bytes; totalBytes += bytes;
      checkpoint.seq = seq; checkpoint.state.applyDelta(transportEvent.assistantMessageEvent);
      replay.checkpoint = checkpoint;
      if (checkpoint.bytes > replaySessionBytes) {
        replay.bytes -= checkpoint.bytes; totalBytes -= checkpoint.bytes;
        replay.checkpoint = undefined; replay.checkpointOverflow = true;
      }
    }
  }
  replay.latestSeq = seq; replay.touched = Date.now();
  // Store immutable wire data, not mutable SDK messages with hidden object graphs.
  if (bytes <= replaySessionBytes) {
    replay.events.push({ seq, json, bytes, type: typeof event.type === "string" ? event.type : undefined }); replay.bytes += bytes; totalBytes += bytes;
    while (replay.events.length > sessionEventReplayLimit || replay.bytes > replaySessionBytes) trimReplay(replay);
  } else {
    while (replay.events.length) trimReplay(replay);
    replay.discardedThroughSeq = seq;
  }
  replayBySession.delete(key); replayBySession.set(key, replay);
  while (totalBytes > replayTotalBytes || replayBySession.size > replayMaxSessions) clearSessionReplayEvents(replayBySession.keys().next().value!);
  if (!expiryTimer) { expiryTimer = setInterval(expireReplay, 60_000); expiryTimer.unref(); }
  for (const listener of sequencedSessionEventListeners) {
    listener(sequenced);
  }
  return sequenced;
}
