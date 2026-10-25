import { BackgroundStorage } from "./extension-background-storage.ts";
import type { StoredBackgroundExecution, StoredBackgroundPlan } from "./extension-background-store.ts";
import type { BackgroundPlanResult } from "../../resources/extension-runtime/background-contract.ts";
import type { AgentWork } from "../../resources/extension-runtime/agent-contract.ts";

type Executor = (work: StoredBackgroundExecution, signal: AbortSignal) => Promise<BackgroundPlanResult | void>;
type ReceiptDriver = { read: (id: string) => Promise<AgentWork | undefined>; cancel: (id: string) => Promise<AgentWork | undefined> };

/** The clock only reads this bounded index. Plugin code and project directories
 * are consulted on registration and dispatch, never by the one-second clock. */
export class ExtensionBackgroundScheduler {
  private readonly due = new Map<string, number>();
  private readonly active = new Map<string, { work: StoredBackgroundExecution; controller: AbortController; done: Promise<void> }>();
  private timer?: ReturnType<typeof setInterval>;
  private pulsing?: Promise<void>;
  private pulseAgain = false;
  private stopping?: Promise<void>;
  private stopped = false;
  private lastProject = "";
  readonly storage: BackgroundStorage;
  private readonly execute: Executor;
  private readonly valid: (work: StoredBackgroundPlan) => Promise<boolean>;
  private readonly executionLimitMs: number;
  private readonly receipts?: ReceiptDriver;
  constructor(storage: BackgroundStorage, execute: Executor, valid: (work: StoredBackgroundPlan) => Promise<boolean>, executionLimitMs = 30 * 60_000, receipts?: ReceiptDriver) {
    this.storage = storage; this.execute = execute; this.valid = valid;
    this.executionLimitMs = executionLimitMs;
    this.receipts = receipts;
  }
  async start(): Promise<void> { if (!this.stopped) { await this.refresh(); await this.pulse(); } }
  private async refresh(): Promise<void> {
    const index = await this.storage.call("index"); this.due.clear();
    for (const plan of index) this.due.set(plan.key, plan.dueAt);
    this.armClock();
  }
  private armClock(): void {
    if (this.due.size && !this.timer && !this.stopped) {
      this.timer = setInterval(() => { void this.pulse().catch(error => console.warn("[Pinory] background dispatch failed", error)); }, 1000);
      this.timer.unref();
    } else if (!this.due.size && this.timer) { clearInterval(this.timer); this.timer = undefined; }
  }
  async upsert(plan: Omit<StoredBackgroundPlan, "generation">): Promise<void> {
    if (this.stopped) throw new Error("Background scheduler is stopping");
    const saved = await this.storage.call("upsert", plan);
    if (saved.indexDue === null) this.due.delete(plan.key); else this.due.set(plan.key, saved.indexDue);
    // Registration acknowledges durable storage, not an entire busy queue.
    this.armClock(); void this.pulse().catch(error => console.warn("[Pinory] background dispatch failed", error));
  }
  async remove(keys: string[]): Promise<void> {
    const receipts = await this.storage.call("remove", keys);
    for (const { work, controller } of this.active.values()) if (keys.includes(work.key)) controller.abort(new Error("Background plan cancelled"));
    await Promise.allSettled(receipts.map(id => this.cancelReceipt(id)));
    await this.storage.call("resumeWaiting", Date.now());
    await this.refresh();
  }
  async waitForRemoved(keys: string[]): Promise<void> {
    await Promise.allSettled([...this.active.values()].filter(item => keys.includes(item.work.key)).map(item => item.done));
  }
  async reconcile(): Promise<void> {
    const plans = await this.storage.call("plans"), invalid: string[] = [];
    for (const plan of plans) if (!await this.valid(plan)) invalid.push(plan.key);
    if (invalid.length) await this.remove(invalid);
    await this.refresh(); await this.pulse();
  }
  pulse(): Promise<void> {
    this.pulseAgain = true;
    return this.pulsing ??= (async () => {
      // Fast completions can continuously request another pass. Bound this
      // turn so registration, reconciliation and shutdown can make progress.
      for (let pass = 0; pass < 2 && !this.stopped; pass++) {
        this.pulseAgain = false; await this.dispatch();
        if (!this.pulseAgain) break;
      }
    })().finally(() => {
      this.pulsing = undefined;
      if (this.pulseAgain && !this.stopped) {
        const next = setImmediate(() => { void this.pulse().catch(error => console.warn("[Pinory] background dispatch failed", error)); });
        next.unref();
      }
    });
  }
  private async dispatch(): Promise<void> {
    if (this.stopped) return;
    const now = Date.now(); let changed = false, batch = 0;
    if (![...this.due.values()].some(dueAt => dueAt <= now)) return;
    const waiting = await this.storage.call("waiting");
    if (this.receipts) {
      for (const item of waiting) {
        const work = await this.receipts.read(item.requestId);
        if (work && ["completed", "failed", "cancelled"].includes(work.status)) await this.storage.call("updateReceipt", item.requestId, work);
      }
    }
    for (const id of await this.storage.call("resumeWaiting", now)) void this.cancelReceipt(id).catch(error => console.warn("[Pinory] Agent cancellation pending", error));
    const pendingWaits = await this.storage.call("waiting");
    for (const [key, dueAt] of this.due) {
      if (dueAt > now || batch >= 100) continue;
      if (await this.storage.call("enqueue", key, now)) { this.due.delete(key); changed = true; batch++; }
    }
    if (changed) await this.refresh();
    const queued = await this.storage.call("queued");
    while (!this.stopped && this.active.size < 6) {
      const counts = new Map<string, number>(), resources = new Set<string>(), plans = new Set<string>();
      const preparing = [...this.active.values()].filter(item => item.work.registration).length;
      const running = this.active.size - preparing;
      for (const { work } of this.active.values()) {
        counts.set(work.projectKey, (counts.get(work.projectKey) ?? 0) + 1); plans.add(work.key);
        if (work.resourceKey) resources.add(work.resourceKey);
      }
      const eligible = queued.filter(work => (work.registration ? preparing < 2 : running < 4 && (Boolean(work.continuation) || running + pendingWaits.length < 16
        && (counts.get(work.projectKey) ?? 0) + pendingWaits.filter(item => item.projectKey === work.projectKey).length < 4))
        && !plans.has(work.key) && !pendingWaits.some(item => item.key === work.key)
        && (counts.get(work.projectKey) ?? 0) < 2 && (!work.resourceKey || !resources.has(work.resourceKey)));
      const projects = [...new Set(eligible.map(work => work.projectKey))].sort();
      const project = projects.find(key => key > this.lastProject) ?? projects[0];
      const work = eligible.find(work => work.projectKey === project); if (!work) break;
      queued.splice(queued.indexOf(work), 1); this.lastProject = work.projectKey;
      if (!await this.valid(work)) {
        const current = await this.storage.call("get", work.key);
        if (current && current.generation !== work.generation) {
          // An obsolete finalizer must not remove a newer package/account plan.
          if (await this.storage.call("claim", work.executionId)) await this.storage.call("finish", {
            id: work.executionId, status: "cancelled", error: "Execution binding was replaced" });
        } else await this.remove([work.key]);
        continue;
      }
      if (!await this.storage.call("claim", work.executionId)) continue;
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(new Error("Background execution exceeded its time limit")), work.registration ? 30_000 : this.executionLimitMs);
      deadline.unref();
      const done = Promise.resolve().then(async () => {
        try {
          const result = await this.execute(work, controller.signal);
          if (result?.waitFor) {
            if (controller.signal.aborted) await this.cancelReceipt(result.waitFor.requestId);
            await this.storage.call("suspend", { id: work.executionId, ...result.waitFor });
            if (controller.signal.aborted) await this.storage.call("remove", [work.key]);
            return;
          }
          if ((await this.storage.call("activeReceipts", work.executionId)).length) throw new Error("Accepted Agent work must be returned as waitFor");
          const nextRunAt = result?.nextRunAt;
          if (nextRunAt !== undefined && nextRunAt !== null && (!Number.isSafeInteger(nextRunAt) || nextRunAt < 0)) throw new Error("Invalid next background wake time");
          await this.storage.call("finish", { id: work.executionId, status: controller.signal.aborted ? "cancelled" : "succeeded", nextRunAt: controller.signal.aborted || nextRunAt == null ? null : Math.max(Date.now() + 1000, nextRunAt) });
        } catch (error) {
          for (const id of await this.storage.call("activeReceipts", work.executionId)) await this.cancelReceipt(id);
          const pending = await this.storage.call("activeReceipts", work.executionId);
          if (pending.length) {
            await this.storage.call("suspend", { id: work.executionId, requestId: pending[0]! });
            await this.storage.call("remove", [work.key]);
            return;
          }
          // A failed operation can already have external effects; no implicit retry.
          const message=error instanceof Error?error.message:String(error);
          await this.storage.call("finish", { id: work.executionId, status: controller.signal.aborted ? "cancelled" : message.includes("PERMISSION_REQUIRED:")?"needs_attention":"failed", error: message });
        }
      }).catch(error => console.warn("[Pinory] background completion failed", error)).finally(async () => {
        clearTimeout(deadline);
        this.active.delete(work.executionId);
        if (!this.stopped) { await this.refresh(); await this.pulse(); }
      });
      this.active.set(work.executionId, { work, controller, done });
    }
    if (!this.stopped) await this.refresh();
  }
  stop(): Promise<void> { return this.stopping ??= this.shutdown(); }
  private readonly cancelling = new Map<string, Promise<void>>();
  private cancelReceipt(id: string): Promise<void> {
    if (!this.receipts) return Promise.resolve();
    const pending = this.cancelling.get(id); if (pending) return pending;
    const operation = (async () => {
      const work = await this.receipts!.cancel(id); if (work) await this.storage.call("updateReceipt", id, work);
    })().finally(() => this.cancelling.delete(id));
    this.cancelling.set(id, operation); return operation;
  }
  private async shutdown(): Promise<void> {
    this.stopped = true; clearInterval(this.timer); this.timer = undefined;
    await this.pulsing;
    for (const { controller } of this.active.values()) controller.abort(new Error("Host shutting down"));
    await Promise.allSettled([...this.active.values()].map(item => item.done));
    await Promise.allSettled((await this.storage.call("waiting")).map(item => this.cancelReceipt(item.requestId)));
    await this.storage.call("resumeWaiting", Date.now() + 1000);
    await this.storage.close();
  }
  status() { return { running: this.active.size, indexed: this.due.size, ticking: Boolean(this.timer) }; }
}
