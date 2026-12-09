import { z } from "zod";
import { BotRunFailure } from "./failure.ts";

export type BotModelUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };

const counters = ["input", "output", "cacheRead", "cacheWrite"] as const;
const rate = z.number().int().min(0).max(1e12);
export const botRunMeter = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("total"), rate }),
  z.object({ kind: z.literal("by-part"), input: rate, output: rate, cacheRead: rate, cacheWrite: rate }),
]);
export type BotRunBudget = { meter: z.infer<typeof botRunMeter>; maximum: number };
const tokensPerRate = 1_000_000n;

/** Pi normalizes provider counters into four non-overlapping categories. A
 * missing report makes the whole run unbillable; estimates never enter the bill. */
export class BotModelUsageRecorder {
  private readonly total: BotModelUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  private complete = true;
  private readonly budget: BotRunBudget;
  constructor(budget: BotRunBudget) { this.budget = budget; }

  add(usage: BotModelUsage) {
    const tokens = counters.reduce((sum, key) => sum + usage[key], 0);
    if (tokens <= 0 || !Number.isSafeInteger(tokens) ||
        counters.some(key => !Number.isSafeInteger(usage[key]) || usage[key] < 0)) {
      this.complete = false;
      return;
    }
    if (!Number.isSafeInteger(tokens + counters.reduce((sum, key) => sum + this.total[key], 0)))
      throw new BotRunFailure("model", "usage_overflow");
    for (const key of counters) this.total[key] += usage[key];
    this.assertAffordable();
  }

  private assertAffordable() {
    const { meter, maximum } = this.budget;
    const charge = counters.reduce((sum, key) =>
      sum + BigInt(this.total[key]) * BigInt(meter.kind === "total" ? meter.rate : meter[key]), 0n);
    if (charge > BigInt(maximum) * tokensPerRate)
      throw new BotRunFailure("allowance", "purchase_ceiling");
  }

  read(): BotModelUsage | undefined {
    this.assertAffordable();
    return this.complete && counters.some(key => this.total[key] > 0) ? { ...this.total } : undefined;
  }
}
