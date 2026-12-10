type Subscription = { closed: Promise<string | void>; close(): void | Promise<void> };

/** Retry only resource listeners, never a business request. Both protocol
 * clients use the same ownership, backoff and late-open cleanup rules. */
export function resourceSubscriptions(open: (uris: string[], signal: AbortSignal) => Promise<Subscription>) {
  const stops = new Set<() => Promise<void>>();
  let closed = false;
  return {
    async listen(uris: string[]) {
      if (closed) return async () => {};
      const owner = new AbortController();
      let active: Subscription | undefined, retry: ReturnType<typeof setTimeout> | undefined, delay = 1000;
      const stop = async () => {
        if (owner.signal.aborted) return;
        owner.abort(); clearTimeout(retry); stops.delete(stop);
        await active?.close();
      };
      const schedule = () => {
        if (owner.signal.aborted || closed) return;
        retry = setTimeout(() => { void start(); }, delay);
        retry.unref(); delay = Math.min(30_000, delay * 2);
      };
      const start = async () => {
        if (owner.signal.aborted || closed) return;
        try {
          const subscription = await open(uris, owner.signal);
          void subscription.closed.then(cause => { if (cause === "remote" || cause === undefined) schedule(); }, schedule);
          if (owner.signal.aborted || closed) { await subscription.close(); return; }
          active = subscription; delay = 1000;
        } catch { schedule(); }
      };
      stops.add(stop);
      await start();
      return stop;
    },
    async close() { closed = true; await Promise.allSettled([...stops].map(stop => stop())); },
  };
}
