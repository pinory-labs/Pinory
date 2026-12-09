import { botRunProgress, type BotRunProgress, type BotRunStatusResponse } from "../../shared/bots.ts";

export const botRunWaitHeader = "x-pinory-bot-run-after";
export const botRunWaitMs = 10_000;

/** A wakeup only. All state and authorization still come from the status read. */
export class BotRunChanges {
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly waitMs: number;
  private readonly limit: number;
  private count = 0;

  constructor(waitMs = botRunWaitMs, limit = 1024) {
    this.waitMs = waitMs;
    this.limit = limit;
  }

  notify(id: string) {
    for (const wake of this.listeners.get(id) ?? []) wake();
  }

  async status(id: string, read: () => BotRunStatusResponse, after?: BotRunProgress, signal?: AbortSignal): Promise<BotRunStatusResponse> {
    signal?.throwIfAborted();
    const view = read();
    if (!after) return view;
    if (botRunProgress(view.run) !== after) return { ...view, watching: true };
    const listeners = this.listeners.get(id) ?? new Set<() => void>();
    if (this.count >= this.limit || listeners.size >= 4) return view;

    // Reading and subscribing are synchronous, so an in-process commit cannot
    // land in between. The timeout also covers changes made by maintenance.
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        listeners.delete(finish);
        if (!listeners.size) this.listeners.delete(id);
        this.count--;
        resolve();
      };
      const timer = setTimeout(finish, this.waitMs);
      listeners.add(finish);
      this.listeners.set(id, listeners);
      this.count++;
      signal?.addEventListener("abort", finish, { once: true });
    });
    signal?.throwIfAborted();
    return { ...read(), watching: true };
  }
}
