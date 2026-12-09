import { setTimeout as delay } from "node:timers/promises";
import type { BotAccountPlatform } from "./account-platform.ts";

export class BotAuthorizationEnded extends Error {}

/** Guard a running task without giving it a renewable author or caller credential. */
export class BotExecutionAuthority {
  private readonly platform: Pick<BotAccountPlatform, "authorized">;
  constructor(platform: Pick<BotAccountPlatform, "authorized">) { this.platform = platform; }

  async during<T>(id: string, parent: AbortSignal, execute: (signal: AbortSignal) => Promise<T>) {
    const ended = new AbortController(), watcher = new AbortController();
    const signal = AbortSignal.any([parent, ended.signal]);
    const watch = AbortSignal.any([signal, watcher.signal]);
    const verify = async (check: AbortSignal) => {
      check.throwIfAborted();
      const allowed = await this.platform.authorized(id, check).catch(() => {
        check.throwIfAborted();
        return false;
      });
      if (!allowed) throw new BotAuthorizationEnded();
    };
    const monitor = async () => {
      while (!watch.aborted) {
        await delay(8_000, undefined, { signal: watch });
        await verify(watch);
      }
    };
    const polling = monitor().catch(error => { if (!watch.aborted) ended.abort(error); });
    try {
      const output = await execute(signal);
      await verify(signal);
      signal.throwIfAborted();
      return output;
    } catch (error) {
      if (ended.signal.aborted) throw ended.signal.reason;
      throw error;
    } finally { watcher.abort(); await polling; }
  }
}
