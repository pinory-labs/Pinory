export type SessionFileChangedEvent = {
  sessionId: string;
  reason: "channel" | "file";
  changedAt: string;
};

export type SessionRuntimeEvent = {
  sessionId: string;
  event: Record<string, unknown>;
};

type SessionFileChangedListener = (event: SessionFileChangedEvent) => void;
type SessionRuntimeEventListener = (event: SessionRuntimeEvent) => void;

const sessionFileChangedListeners = new Set<SessionFileChangedListener>();
const sessionRuntimeEventListeners = new Set<SessionRuntimeEventListener>();

export function notifySessionFileChanged(event: Omit<SessionFileChangedEvent, "changedAt">): void {
  const payload: SessionFileChangedEvent = {
    ...event,
    changedAt: new Date().toISOString()
  };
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
