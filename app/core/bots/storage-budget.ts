import type { DatabaseSync } from "node:sqlite";
import { defaultBotRetainedMiB, maxBotInputBytes } from "../../shared/bots.ts";
import { BotRunFailure } from "./failure.ts";
import { BotHostPolicy, mebibyte } from "./host-policy.ts";

/** File admission reads the counters maintained by the storage transaction. */
export class BotStorageBudget {
  private readonly sql: DatabaseSync;
  private readonly host: BotHostPolicy;
  private readonly onPressure?: () => void;
  constructor(sql: DatabaseSync, host: BotHostPolicy, onPressure?: () => void) {
    this.sql = sql;
    this.host = host;
    this.onPressure = onPressure;
  }

  private hostUsed() {
    return Number(this.sql.prepare("SELECT bytes FROM bot_file_usage WHERE singleton=1").get()!.bytes);
  }

  requireFiles(bytes: number) {
    if (bytes + this.hostUsed() <= this.host.fileLimitBytes()) return;
    this.onPressure?.();
    throw new BotRunFailure("storage");
  }

  requireWorkspace(bot: string, bytes: number) {
    const owner = this.owner(bot);
    if (bytes + owner.used > owner.limit) {
      this.onPressure?.();
      throw new BotRunFailure("storage", "bot_work_limit");
    }
    this.requireFiles(bytes);
  }

  historyExpiry(bot: string, bytes: number, now: number) {
    const owner = this.owner(bot);
    if (!owner.retainHistory) return;
    const policy = this.host.read();
    const hostLimit = this.host.fileLimitBytes(policy);
    // Leave room for active file work before admitting optional history.
    const reserve = (limit: number) => Math.min(maxBotInputBytes, Math.floor(limit / 4));
    if (bytes + owner.used > owner.limit - reserve(owner.limit) ||
        bytes + this.hostUsed() > hostLimit - reserve(hostLimit)) {
      this.onPressure?.();
      return;
    }
    return now + policy.retentionDays * 86_400_000;
  }

  private owner(bot: string) {
    const row = this.sql.prepare("SELECT retained_mib,retained_bytes,retain_history FROM bots WHERE id=?").get(bot)!;
    return {
      limit: Number(row.retained_mib ?? defaultBotRetainedMiB) * mebibyte,
      used: Number(row.retained_bytes),
      retainHistory: row.retain_history === 1,
    };
  }
}
