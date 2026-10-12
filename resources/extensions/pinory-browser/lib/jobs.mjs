import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./paths.mjs";
import { ensureDataDirs, readJson, writeJson } from "./storage.mjs";

export class JobManager {
  constructor() {
    ensureDataDirs();
    this.active = new Map();
    this.markInterruptedJobs();
  }

  start(type, input, runner) {
    const id = `${type}-${randomUUID()}`;
    const now = new Date().toISOString();
    const job = {
      version: 1,
      id,
      type,
      status: "queued",
      progress: 0,
      total: 1,
      message: "Queued",
      input: stripControlFields(input),
      createdAt: now,
      updatedAt: now
    };
    this.write(job);
    const controller = new AbortController();
    const promise = this.run(job, controller, runner);
    this.active.set(id, { controller, promise });
    promise.finally(() => this.active.delete(id));
    return publicJob(job, false);
  }

  status(id, includeResult = false) {
    const job = this.read(id);
    if (!job) throw new Error(`unknown browser job: ${id}`);
    return publicJob(job, includeResult);
  }

  list() {
    ensureDataDirs();
    return readdirSync(paths.jobsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => readJson(join(paths.jobsDir, entry.name), null))
      .filter(Boolean)
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
      .slice(0, 100)
      .map((job) => publicJob(job, false));
  }

  cancel(id) {
    const job = this.read(id);
    if (!job) throw new Error(`unknown browser job: ${id}`);
    if (["completed", "failed", "cancelled", "interrupted"].includes(job.status)) return publicJob(job, false);
    const active = this.active.get(id);
    if (!active) {
      job.status = "interrupted";
      job.message = "Worker no longer owns this job";
      job.updatedAt = new Date().toISOString();
      this.write(job);
      return publicJob(job, false);
    }
    job.status = "cancelling";
    job.message = "Cancelling";
    job.updatedAt = new Date().toISOString();
    this.write(job);
    active.controller.abort(new Error("browser job cancelled"));
    return publicJob(job, false);
  }

  async shutdown() {
    for (const { controller } of this.active.values()) controller.abort(new Error("MCP worker is shutting down"));
    await Promise.allSettled([...this.active.values()].map((item) => item.promise));
  }

  async run(job, controller, runner) {
    job.status = "running";
    job.message = "Running";
    job.startedAt = new Date().toISOString();
    job.updatedAt = job.startedAt;
    this.write(job);
    const context = {
      signal: controller.signal,
      reportProgress: (update = {}) => {
        if (controller.signal.aborted) throw abortError(controller.signal.reason);
        job.progress = finiteNumber(update.progress, job.progress);
        job.total = finiteNumber(update.total, job.total);
        job.message = typeof update.message === "string" ? update.message.slice(0, 500) : job.message;
        job.updatedAt = new Date().toISOString();
        this.write(job);
      }
    };
    try {
      const result = await runner(context);
      if (controller.signal.aborted) throw abortError(controller.signal.reason);
      job.status = "completed";
      job.progress = job.total;
      job.message = "Completed";
      job.result = result;
      job.completedAt = new Date().toISOString();
    } catch (error) {
      if (controller.signal.aborted || error?.name === "AbortError") {
        job.status = "cancelled";
        job.message = "Cancelled";
        job.cancelledAt = new Date().toISOString();
      } else {
        job.status = "failed";
        job.message = error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000);
        job.failedAt = new Date().toISOString();
      }
    } finally {
      job.updatedAt = new Date().toISOString();
      this.write(job);
    }
  }

  markInterruptedJobs() {
    for (const job of this.listRaw()) {
      if (!["queued", "running", "cancelling"].includes(job.status)) continue;
      job.status = "interrupted";
      job.message = "MCP worker exited before the job completed";
      job.updatedAt = new Date().toISOString();
      this.write(job);
    }
  }

  listRaw() {
    ensureDataDirs();
    return readdirSync(paths.jobsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => readJson(join(paths.jobsDir, entry.name), null))
      .filter(Boolean);
  }

  read(id) {
    if (!/^[a-z0-9._-]{1,160}$/i.test(String(id ?? ""))) throw new Error("invalid browser job id");
    return readJson(join(paths.jobsDir, `${id}.json`), null);
  }

  write(job) {
    writeJson(join(paths.jobsDir, `${job.id}.json`), job);
  }
}

function publicJob(job, includeResult) {
  const value = {
    id: job.id,
    type: job.type,
    status: job.status,
    progress: job.progress,
    total: job.total,
    message: job.message,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt,
    cancelledAt: job.cancelledAt,
    failedAt: job.failedAt
  };
  if (includeResult && job.status === "completed") value.result = job.result;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

function stripControlFields(input) {
  const value = { ...input };
  delete value.confirm;
  delete value.background;
  return value;
}

function finiteNumber(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function abortError(reason) {
  const error = new Error(reason instanceof Error ? reason.message : "operation cancelled");
  error.name = "AbortError";
  return error;
}
