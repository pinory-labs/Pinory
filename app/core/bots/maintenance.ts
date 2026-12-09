import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { appDir, buildDir } from "../paths.ts";

export type BotMaintenanceJob = { databaseFile: string; recordCutoff?: number; recoverFiles?: boolean };
export type BotMaintenanceResult = { nextExpiry: number | null; recordsPending: boolean };

/** Requests one bounded pass on demand, off the serving thread. */
export class BotMaintenance {
  private nextExpiry = 0; // The first request checks for files from previous host runs.
  private nextPressureCheck = 0;
  private nextRetiredCheck = 0;
  private nextRecordCheck = 0;
  private retryAt = 0;
  private recovered = false;
  private worker?: Worker;
  private queued = false;
  private retiredFiles = false;
  private readonly databaseFile: string;
  private readonly recordRetentionMs: number;

  constructor(databaseFile: string, recordRetentionMs: number) {
    this.databaseFile = databaseFile;
    this.recordRetentionMs = recordRetentionMs;
  }

  noteExpiry(expiresAt?: number) {
    if (expiresAt !== undefined) this.nextExpiry = Math.min(this.nextExpiry, expiresAt);
  }

  afterRun(hasReleasedFiles: () => boolean) {
    const now = Date.now();
    if (this.worker || this.queued || now < this.retryAt) return;
    if (this.retiredFiles || this.nextExpiry <= now || this.nextRecordCheck <= now) {
      this.request();
      return;
    }
    // An empty garbage check is also a result. Don't repeat it for every
    // completed reply during a burst; storage pressure can still request a pass.
    if (now >= this.nextRetiredCheck && now >= this.nextPressureCheck) {
      this.nextRetiredCheck = now + 15_000;
      if (hasReleasedFiles()) this.request(true);
    }
  }
  onStoragePressure() { this.request(true); }
  onFilesRetired() { this.retiredFiles = true; this.request(); }

  private request(pressure = false) {
    const now = Date.now();
    if (this.queued || this.worker || now < this.retryAt) return;
    if (!this.retiredFiles && this.nextRecordCheck > now && this.nextExpiry > now &&
        !(pressure && now >= this.nextPressureCheck)) return;
    // A saved deadline is a hint. A full store may contain newly expired rows
    // or workspaces which had a live lease when the last batch ran.
    this.nextPressureCheck = now + 15_000;
    this.queued = true;
    setImmediate(() => {
      this.queued = false;
      this.launch();
    }).unref();
  }

  private launch() {
    const now = Date.now();
    const collectRecords = this.nextRecordCheck <= now;
    try {
      this.retiredFiles = false;
      const source = join(appDir, "core/bots/maintenance-worker.ts");
      const job: BotMaintenanceJob = {
        databaseFile: this.databaseFile,
        recordCutoff: collectRecords ? now - this.recordRetentionMs : undefined,
        recoverFiles: !this.recovered,
      };
      const worker = this.worker = new Worker(existsSync(source) ? source : join(buildDir, "server/bot-maintenance-worker.js"), {
        workerData: job, execArgv: ["--experimental-strip-types"],
      });
      this.nextExpiry = Infinity;
      worker.once("message", ({ nextExpiry, recordsPending }: BotMaintenanceResult) => {
        this.recovered = true;
        this.nextExpiry = Math.min(this.nextExpiry, nextExpiry ?? Infinity);
        if (collectRecords) this.nextRecordCheck = Date.now() + (recordsPending ? 30_000 : 60 * 60_000);
      });
      worker.once("error", error => console.warn("[Pinory] Bot maintenance failed", error));
      worker.once("exit", code => {
        this.worker = undefined;
        if (code !== 0) this.deferRetry();
        else if (this.retiredFiles) this.request();
      });
      worker.unref();
    } catch (error) {
      this.deferRetry();
      console.warn("[Pinory] Could not start Bot maintenance", error);
    }
  }

  private deferRetry() {
    this.nextExpiry = 0;
    this.retryAt = Date.now() + 15_000;
  }
}
