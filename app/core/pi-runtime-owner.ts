/** Owns execution resources only. Native Pi remains the sole event dispatcher. */
export class PiRuntimeOwner {
  private readonly active = new AbortController();
  private readonly closing = new AbortController();
  private readonly stops = new Set<() => Promise<void>>();
  private timer?: ReturnType<typeof setTimeout>;
  private disposing?: Promise<void>;
  readonly signal = this.active.signal;
  readonly shutdownSignal = this.closing.signal;

  own(stop: () => Promise<void>): () => void {
    this.signal.throwIfAborted();
    this.stops.add(stop);
    return () => {
      this.stops.delete(stop);
      if (!this.stops.size) clearTimeout(this.timer);
    };
  }

  beginShutdown(): void {
    if (this.signal.aborted) return;
    this.active.abort(new Error('Pi session is shutting down'));
    if (!this.stops.size) return;
    // One budget covers every package and cooperative stop; the session's
    // five-second outer deadline must not strand later native subscribers.
    this.timer = setTimeout(() => {
      this.closing.abort(new Error('Pi session shutdown deadline exceeded'));
      void this.dispose().catch(error => console.warn('[Pinory] Pi runtime shutdown failed', error));
    }, 4000);
  }

  dispose(): Promise<void> {
    return this.disposing ??= (async () => {
      this.beginShutdown();
      try {
        const results = await Promise.allSettled([...this.stops].map(stop => Promise.resolve().then(stop)));
        const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Pi runtime cleanup failed');
      } finally {
        clearTimeout(this.timer); this.stops.clear();
        this.closing.abort(new Error('Pi session is closed'));
      }
    })();
  }
}
