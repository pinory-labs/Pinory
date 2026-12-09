import { join } from "node:path";
import type { BotAccountPlatform } from "./account-platform.ts";
import type { BotRunView } from "../../shared/bots.ts";
import { hostStateDir } from "../paths.ts";
import { hostConnection } from "../platform/hosts.ts";
import { BackgroundStorage } from "../extension-background-storage.ts";
import { ExtensionBackgroundScheduler } from "../extension-background-scheduler.ts";

type Batch = Awaited<ReturnType<BotAccountPlatform["dueConversationWork"]>>;
export type ConversationOccurrence = Batch["plans"][number];
// Keep the persisted caller key so in-flight pushes keep the same run identity.
export const scheduledPushCaller = (occurrenceId: string) => `edition:${occurrenceId}`;
type Handlers = {
  conversation: (row: ConversationOccurrence) => BotRunView | undefined;
  erase: (row: Batch["erasures"][number]) => void;
};
const finished = (run: BotRunView) => !run.settling && run.status !== "queued" && run.status !== "running";

/** A managed source for the same durable scheduler as the Tasks App. The wake
 * has host authority only; it never runs with an author's project authority.
 * The account service owns individual occurrences, so retrying the wake is safe. */
export class BotScheduledTaskSource {
  private readonly platform: BotAccountPlatform;
  private scheduler?: ExtensionBackgroundScheduler;
  private starting?: Promise<void>;
  private ready = false;
  private retryAt = 0;
  private stopped = false;
  constructor(platform: BotAccountPlatform) { this.platform = platform; }

  start(run: Handlers) {
    if (this.stopped || this.ready || this.starting || Date.now() < this.retryAt || !hostConnection().summary()) return;
    this.starting = (async () => {
      const key = "managed:bot-schedules";
      const scheduler = this.scheduler ??= new ExtensionBackgroundScheduler(
        new BackgroundStorage(join(hostStateDir, "bot-scheduling.sqlite")),
        async (_, signal) => {
          const host = hostConnection().summary();
          if (host && !host.releasing) await this.poll(run, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
          return { nextRunAt: Date.now() + 15_000 };
        },
        async plan => plan.key === key && plan.revision === "1",
      );
      if (!this.stopped) {
        const existing = await scheduler.storage.call("get", key);
        if (!existing || existing.revision !== "1") {
          await scheduler.upsert({ key, projectDir: hostStateDir, projectKey: key, packagePath: hostStateDir,
            extensionId: "pinory-tasks", extensionKind: "app", serviceId: "hosted-bots", planId: key,
            revision: "1", dueAt: Date.now(), payload: {}, retry: "safe" });
        }
        await scheduler.start();
        this.ready = true;
      }
    })().catch(error => {
      this.retryAt = Date.now() + 30_000;
      console.warn("[Pinory] Bot scheduled tasks unavailable", error);
    }).finally(() => { this.starting = undefined; });
  }
  async stop() {
    this.stopped = true;
    await this.starting;
    await this.scheduler?.stop();
  }
  private async poll(run: Handlers, signal: AbortSignal) {
    try {
      const batch = await this.platform.dueConversationWork(signal);
      // Separate local work from network acknowledgements. A slow account
      // operation cannot prevent unrelated occurrences from reaching the queue.
      const updates: Array<() => Promise<unknown>> = [];
      for (const entry of batch.erasures) {
        try {
          run.erase(entry);
          updates.push(() => this.platform.acknowledgeErasure(entry, signal));
        } catch { /* Retain the request for the next successful wake. */ }
      }
      for (const occurrence of batch.plans) {
        signal.throwIfAborted();
        try {
          const result = run.conversation(occurrence);
          if (!result || finished(result)) updates.push(() => this.platform.acknowledgePlan(occurrence.id, !result ? "missing-conversation"
            : result.status === "completed" ? "completed" : "failed", signal,
          occurrence.push && result?.status === "completed" ? { text: result.text ?? "", files: result.files ?? [] } : undefined));
          else if (result.status === "queued" && occurrence.waitingForAdmission)
            updates.push(() => this.platform.acknowledgePlan(occurrence.id, "queued", signal));
        } catch { /* Busy or unavailable: retry the occurrence, not a new run. */ }
      }
      for (let offset = 0; offset < updates.length && !signal.aborted; offset += 4)
        await Promise.allSettled(updates.slice(offset, offset + 4).map(update => update()));
    } catch { /* Background reconciliation retries without submitting duplicate occurrences. */ }
  }
}
