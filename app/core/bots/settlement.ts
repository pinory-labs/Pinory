import type { BotAccountPlatform } from "./account-platform.ts";
import type { BotRepository } from "./repository.ts";
import { HostIntegrationError } from "../platform/hosts.ts";

const declined = {
  BOT_ALLOWANCE_INSUFFICIENT: "allowance",
  BOT_WINDOW_LIMIT: "window",
  BOT_ENTITLEMENT_REQUIRED: "authorization",
  BOT_FREE_ACCESS_ENDED: "authorization",
  BOT_SOURCE_MODEL_CHANGED: "model",
  BOT_RUN_CLOSED: "authorization",
  BOT_CONVERSATION_DELETED: "authorization",
} as const;
type Declined = keyof typeof declined;

/** Only replies produced after the ledger has ruled out an existing hold can close locally. */
export function admissionDecline(error: unknown) {
  if (!(error instanceof HostIntegrationError) || !error.code ||
    !Object.hasOwn(declined, error.code)) return undefined;
  return declined[error.code as Declined];
}

/** The account owns the money; the host owns delivery evidence and retry timing. */
export async function reconcileBotUsage(repo: BotRepository, account: Pick<BotAccountPlatform, "finish">) {
  await Promise.all(repo.pendingUsage(Date.now(), 4).map(async row => {
    try {
      const outcome = await account.finish(row.id, row.digest, row.usage);
      if (outcome.state !== "held") {
        repo.finishUsage(row.id, outcome.charged);
        return;
      }
    } catch (error) {
      if (error instanceof HostIntegrationError && error.code === "BOT_RESULT_CONFLICT") {
        // The account already has delivery evidence. Continue checking for its
        // terminal decision; never replace the submitted digest or guess the fee.
        console.warn("[Pinory] Bot settlement has conflicting delivery evidence", row.id);
      }
    }
    const delay = Math.min(15 * 60_000, 2_000 * 2 ** Math.min(row.attempts, 9));
    repo.deferUsage(row.id, Date.now() + delay);
  }));
}
