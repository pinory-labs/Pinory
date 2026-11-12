import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./paths.mjs";
import { ensureDataDirs, readJson, writeJson } from "./storage.mjs";
import { executionNamespace, isProcessAlive, namespaceWasRemoved } from "./file-lock.mjs";
import { getToolErrorReport } from "./error-report.mjs";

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
      owner: { pid: process.pid, namespace: executionNamespace() },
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
    const settled = () => { this.active.delete(id); if (!this.active.size) this.onIdle?.(); };
    // A persistence failure may reject run(); cleanup must not create another
    // unobserved rejected promise while the Worker is shutting down.
    void promise.then(settled, settled);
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
      if (!namespaceWasRemoved(job.owner?.namespace) && (job.owner?.namespace !== executionNamespace() || isProcessAlive(job.owner?.pid))) {
        throw Object.assign(new Error("This job belongs to another running or unverified Browser Worker; it was not cancelled."), { code: "BROWSER_JOB_OWNER_UNAVAILABLE" });
      }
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
        const report = getToolErrorReport(error, { tool: job.type });
        job.failure = { code: report.code, phase: report.phase, message: report.message, suggestion: report.suggestion };
        job.message = report.message;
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
      // Installers and the project Worker may share job storage. A new Worker
      // must never mark another live owner's work interrupted on startup.
      if (!namespaceWasRemoved(job.owner?.namespace) && (job.owner?.namespace !== executionNamespace() || isProcessAlive(job.owner?.pid))) continue;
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
  if (job.status === "failed" && job.failure) value.failure = job.failure;
  if (["queued", "running", "cancelling"].includes(job.status) && job.owner?.namespace !== executionNamespace()) {
    value.recordedStatus = job.status;
    value.status = namespaceWasRemoved(job.owner?.namespace) ? "interrupted" : "unverified";
    value.message = value.status === "interrupted" ? "原 Worker 已退出；未重放任务" : "原 Worker 的运行归属尚未确认；未取消或重放任务";
  }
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
