type View = { key: string; sessionId: string; revision: number; blank: boolean; streaming: boolean };
type ReplayEvent = { type?: string; eventStreamId?: unknown; replayReset?: unknown; latestEventSeq?: unknown; eventSeq?: unknown };
type Cursor = { revision: number; seq: number; stream?: string; lifecycle?: string; finalized?: string };
type Ports = {
  view(): View;
  url(view: View, seq: number, stream?: string): string;
  message(event: MessageEvent, view: View): void;
  disconnected(streaming: boolean): void;
  reconnecting?(value: boolean): void;
  received(): void;
  opened(): void;
  sourceChanged(source: EventSource | null): void;
  createSource?(url: string): EventSource;
};

/** Owns the connection, reconnect timer and bounded replay state for one workspace. */
export class ConversationEventsController {
  private source: EventSource | null = null;
  private connectedView?: View;
  private reconnect?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private disposed = false;
  private messageSequence = 0;
  private cursors = new Map<string, Cursor>();
  private readonly ports: Ports;
  constructor(ports: Ports) { this.ports = ports; }

  private cursor(key: string): Cursor {
    let entry = this.cursors.get(key);
    const revision = this.ports.view().revision;
    // Only a reconnect in the same mounted view still has the partial message.
    // Returning to a discarded view needs the active snapshot before any suffix.
    if (!entry || entry.revision !== revision) {
      entry = { revision, seq: 0 }; this.cursors.set(key, entry);
      while (this.cursors.size > 256) this.cursors.delete(this.cursors.keys().next().value!);
    }
    return entry;
  }
  sequence(key: string): number { return this.cursor(key).seq; }
  stream(key: string): string | undefined { return this.cursor(key).stream; }
  lifecycle(key: string): string | undefined { return this.cursor(key).lifecycle; }
  checkpoint(key: string): () => boolean {
    const entry = this.cursor(key), { seq, stream } = entry;
    return () => !this.disposed && this.ports.view().revision === entry.revision &&
      this.cursors.get(key) === entry && entry.seq === seq && entry.stream === stream;
  }
  messageId(key: string, eventSeq?: unknown): string {
    const sequence = typeof eventSeq === "number" && Number.isSafeInteger(eventSeq) && eventSeq >= 0
      ? eventSeq : `local-${++this.messageSequence}`;
    return `runtime:${key}:${this.cursor(key).stream ?? "local"}:${sequence}`;
  }
  beginTurn(key: string, identity: string): void { this.cursor(key).lifecycle = identity; }
  finalize(key: string, identity: string): boolean {
    const entry = this.cursor(key);
    if (entry.finalized === identity) return false;
    entry.finalized = identity; return true;
  }
  accept(key: string, event: ReplayEvent): boolean {
    const entry = this.cursor(key);
    if (event.type === "connected") {
      if (typeof event.eventStreamId === "string") {
        if (event.replayReset || entry.stream && entry.stream !== event.eventStreamId
          || typeof event.latestEventSeq === "number" && entry.seq > event.latestEventSeq) {
          entry.seq = 0; entry.lifecycle = undefined; entry.finalized = undefined;
        }
        entry.stream = event.eventStreamId;
      }
      return false;
    }
    if (event.type === "heartbeat") return false;
    if (typeof event.eventSeq !== "number") return true;
    if (event.eventSeq <= entry.seq) return false;
    entry.seq = event.eventSeq; return true;
  }

  connect(sessionId: string, force = false): void {
    const view = this.ports.view();
    if (this.disposed || !sessionId || sessionId !== view.sessionId || view.blank) return;
    if (!force && this.reconnect) return;
    if (!force && this.source && this.source.readyState !== 2
      && this.connectedView?.key === view.key && this.connectedView.revision === view.revision) return;
    this.closeSource();
    const source = (this.ports.createSource ?? (url => new EventSource(url)))(this.ports.url(view, this.sequence(view.key), this.stream(view.key)));
    this.source = source; this.connectedView = view; this.ports.sourceChanged(source);
    this.ports.opened();
    const current = () => !this.disposed && this.source === source
      && this.ports.view().key === view.key && this.ports.view().revision === view.revision;
    const received = () => { this.failures = 0; this.ports.reconnecting?.(false); this.ports.received(); };
    source.onopen = () => { if (current()) received(); };
    source.onmessage = event => { if (current()) { received(); this.ports.message(event, view); } };
    source.addEventListener("error", () => {
      if (!current()) return;
      const streaming = this.ports.view().streaming;
      this.ports.disconnected(streaming);
      this.ports.reconnecting?.(true);
      // Let EventSource retry a live idle connection itself. A closed source
      // needs a fresh connection even when no turn is currently running.
      if (!streaming && source.readyState !== 2) return;
      this.closeSource();
      this.reconnect = setTimeout(() => {
        this.reconnect = undefined;
        const next = this.ports.view();
        if (next.key === view.key && next.revision === view.revision) this.connect(sessionId);
      }, Math.min(15_000, (streaming ? 1000 : 2000) * 2 ** Math.min(this.failures++, 4)));
    });
  }
  private closeSource(): void {
    clearTimeout(this.reconnect); this.reconnect = undefined;
    this.source?.close(); this.source = null; this.connectedView = undefined;
    this.ports.sourceChanged(null);
  }
  disconnect(): void { this.closeSource(); this.failures = 0; this.ports.reconnecting?.(false); }
  dispose(): void { this.disposed = true; this.disconnect(); this.cursors.clear(); }
}
