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
};

type SessionFileChangedListener = (event: SessionFileChangedEvent) => void;
type SessionRuntimeEventListener = (event: SessionRuntimeEvent) => void;
type SequencedSessionEventListener = (event: SequencedSessionEvent) => void;

const sessionFileChangedListeners = new Set<SessionFileChangedListener>();
const sessionRuntimeEventListeners = new Set<SessionRuntimeEventListener>();
const sequencedSessionEventListeners = new Set<SequencedSessionEventListener>();
const sessionEventReplayLimit = 100;
const nextSeqBySession = new Map<string, number>();
const replayEventsBySession = new Map<string, SequencedSessionEvent[]>();
const eventStreamId = randomUUID();

export function sessionEventCursor(sessionId: string) {
  return { eventStreamId, latestEventSeq: (nextSeqBySession.get(sessionId) ?? 1) - 1 };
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
  const events = replayEventsBySession.get(sessionId) ?? [];
  if (activeOnly && afterSeq === 0) {
    // History supplies settled turns; replay only the unfinished turn on first load.
    for (let index = events.length - 1; index >= 0; index -= 1) {
      if (events[index].event.type === "agent_settled") {
        afterSeq = events[index].seq;
        break;
      }
    }
  }
  return events.filter((event) => event.seq > afterSeq);
}

function recordSequencedSessionEvent(sessionId: string, event: Record<string, unknown>): SequencedSessionEvent {
  const seq = nextSeqBySession.get(sessionId) ?? 1;
  nextSeqBySession.set(sessionId, seq + 1);
  const sequenced: SequencedSessionEvent = { sessionId, seq, event };
  const replayEvents = replayEventsBySession.get(sessionId) ?? [];
  replayEvents.push(sequenced);
  if (replayEvents.length > sessionEventReplayLimit) {
    replayEvents.splice(0, replayEvents.length - sessionEventReplayLimit);
  }
  replayEventsBySession.set(sessionId, replayEvents);
  for (const listener of sequencedSessionEventListeners) {
    listener(sequenced);
  }
  return sequenced;
}
