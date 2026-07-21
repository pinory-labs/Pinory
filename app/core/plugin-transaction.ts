import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { rename } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { pathKey } from "./path-utils.ts";

export type PluginTransactionPhaseName =
  | "preflight"
  | "stage"
  | "validate"
  | "stop_resources"
  | "backup"
  | "activate"
  | "refresh"
  | "rollback"
  | "cleanup";

export type PluginTransactionPhase = {
  name: PluginTransactionPhaseName;
  status: "completed" | "failed" | "skipped";
  error?: string;
};

export type PluginTransactionResult = {
  targetPath: string;
  replaced: boolean;
  removed?: boolean;
  rolledBack: boolean;
  phases: PluginTransactionPhase[];
};

export class PluginTransactionError extends Error {
  readonly transaction: PluginTransactionResult;

  constructor(message: string, transaction: PluginTransactionResult) {
    super(message);
    this.name = "PluginTransactionError";
    this.transaction = transaction;
  }
}

type ReplacePathTransactionOptions = {
  targetPath: string;
  overwrite: boolean;
  stage: (stagePath: string) => void | Promise<void>;
  validate: (stagePath: string) => void | Promise<void>;
  stopResources?: () => void | Promise<void>;
  refresh?: () => void | Promise<void>;
  restoreAfterRollback?: () => void | Promise<void>;
};

const transactionQueues = new Map<string, Promise<void>>();
const renameRetryDelaysMs = [25, 50, 100, 200, 400, 800, 1200, 1200] as const;

export function replacePathTransaction(options: ReplacePathTransactionOptions): Promise<PluginTransactionResult> {
  return enqueueTransaction(options.targetPath, () => runReplacePathTransaction(options));
}

export function removePathTransaction(options: {
  targetPath: string;
  stopResources?: () => void | Promise<void>;
  refresh?: () => void | Promise<void>;
  restoreAfterRollback?: () => void | Promise<void>;
}): Promise<PluginTransactionResult> {
  return enqueueTransaction(options.targetPath, () => runRemovePathTransaction(options));
}

function enqueueTransaction<T>(targetPath: string, run: () => Promise<T>): Promise<T> {
  const key = pathKey(targetPath);
  const previous = transactionQueues.get(key) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(run);
  const tail = operation.then(() => {}, () => {});
  transactionQueues.set(key, tail);
  void tail.finally(() => {
    if (transactionQueues.get(key) === tail) transactionQueues.delete(key);
  });
  return operation;
}

async function runRemovePathTransaction(options: {
  targetPath: string;
  stopResources?: () => void | Promise<void>;
  refresh?: () => void | Promise<void>;
  restoreAfterRollback?: () => void | Promise<void>;
}): Promise<PluginTransactionResult> {
  const targetPath = options.targetPath;
  const backupPath = join(dirname(targetPath), `.${basename(targetPath)}.backup-${randomUUID()}`);
  const result: PluginTransactionResult = { targetPath, replaced: false, removed: false, rolledBack: false, phases: [] };
  let backupCreated = false;
  try {
    if (!existsSync(targetPath)) throw new Error("Target does not exist");
    complete(result, "preflight");
    complete(result, "stage", "skipped");
    complete(result, "validate", "skipped");
    if (options.stopResources) await options.stopResources();
    complete(result, "stop_resources", options.stopResources ? "completed" : "skipped");
    if (options.stopResources) await yieldForReleasedHandles();
    await renameTransactionPath(targetPath, backupPath);
    backupCreated = true;
    result.removed = true;
    complete(result, "backup");
    complete(result, "activate", "skipped");
    if (options.refresh) await options.refresh();
    complete(result, "refresh", options.refresh ? "completed" : "skipped");
    try {
      rmSync(backupPath, { recursive: true, force: true });
      backupCreated = false;
      complete(result, "cleanup");
    } catch (cleanupError) {
      result.phases.push({ name: "cleanup", status: "failed", error: formatError(cleanupError) });
    }
    return result;
  } catch (error) {
    failCurrentPhase(result, error);
    if (backupCreated && existsSync(backupPath)) {
      try {
        await renameTransactionPath(backupPath, targetPath);
        result.rolledBack = true;
        result.removed = false;
        if (options.restoreAfterRollback) await options.restoreAfterRollback();
        complete(result, "rollback");
      } catch (rollbackError) {
        result.phases.push({ name: "rollback", status: "failed", error: formatError(rollbackError) });
      }
    } else {
      complete(result, "rollback", "skipped");
    }
    throw new PluginTransactionError(formatError(error), result);
  }
}

async function runReplacePathTransaction(options: ReplacePathTransactionOptions): Promise<PluginTransactionResult> {
  const targetPath = options.targetPath;
  const targetParent = dirname(targetPath);
  const suffix = extname(targetPath);
  const stem = suffix ? basename(targetPath, suffix) : basename(targetPath);
  const nonce = randomUUID();
  const stagePath = join(targetParent, `.${stem}.stage-${nonce}${suffix}`);
  const backupPath = join(targetParent, `.${stem}.backup-${nonce}${suffix}`);
  const result: PluginTransactionResult = { targetPath, replaced: false, rolledBack: false, phases: [] };
  let backupCreated = false;

  try {
    mkdirSync(targetParent, { recursive: true });
    if (existsSync(targetPath) && !options.overwrite) throw new Error("Target already exists");
    complete(result, "preflight");

    await options.stage(stagePath);
    if (!existsSync(stagePath)) throw new Error("Staging did not create the target payload");
    complete(result, "stage");

    await options.validate(stagePath);
    complete(result, "validate");

    if (options.stopResources) await options.stopResources();
    complete(result, "stop_resources", options.stopResources ? "completed" : "skipped");
    if (options.stopResources) await yieldForReleasedHandles();

    if (existsSync(targetPath)) {
      await renameTransactionPath(targetPath, backupPath);
      backupCreated = true;
      complete(result, "backup");
    } else {
      complete(result, "backup", "skipped");
    }

    await renameTransactionPath(stagePath, targetPath);
    result.replaced = true;
    complete(result, "activate");

    if (options.refresh) await options.refresh();
    complete(result, "refresh", options.refresh ? "completed" : "skipped");

    try {
      if (backupCreated) rmSync(backupPath, { recursive: true, force: true });
      backupCreated = false;
      complete(result, "cleanup");
    } catch (cleanupError) {
      result.phases.push({ name: "cleanup", status: "failed", error: formatError(cleanupError) });
    }
    return result;
  } catch (error) {
    failCurrentPhase(result, error);
    if (result.replaced || backupCreated) {
      try {
        if (existsSync(targetPath)) rmSync(targetPath, { recursive: true, force: true });
        if (backupCreated && existsSync(backupPath)) await renameTransactionPath(backupPath, targetPath);
        result.rolledBack = backupCreated;
        if (options.restoreAfterRollback) await options.restoreAfterRollback();
        complete(result, "rollback");
      } catch (rollbackError) {
        result.phases.push({ name: "rollback", status: "failed", error: formatError(rollbackError) });
      }
    } else {
      complete(result, "rollback", "skipped");
    }
    rmSync(stagePath, { recursive: true, force: true });
    if (existsSync(backupPath) && !result.rolledBack) {
      // Keep the backup when rollback itself failed; deleting it would destroy the last good copy.
    }
    throw new PluginTransactionError(formatError(error), result);
  } finally {
    if (existsSync(stagePath)) rmSync(stagePath, { recursive: true, force: true });
  }
}

function complete(
  result: PluginTransactionResult,
  name: PluginTransactionPhaseName,
  status: "completed" | "skipped" = "completed"
): void {
  result.phases.push({ name, status });
}

function failCurrentPhase(result: PluginTransactionResult, error: unknown): void {
  const order: PluginTransactionPhaseName[] = [
    "preflight",
    "stage",
    "validate",
    "stop_resources",
    "backup",
    "activate",
    "refresh"
  ];
  const completed = new Set(result.phases.map((phase) => phase.name));
  const name = order.find((phase) => !completed.has(phase)) ?? "activate";
  result.phases.push({ name, status: "failed", error: formatError(error) });
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function renameTransactionPath(sourcePath: string, targetPath: string): Promise<void> {
  let waitedMs = 0;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(sourcePath, targetPath);
      return;
    } catch (error) {
      const retryDelayMs = renameRetryDelaysMs[attempt];
      if (!isRetryableRenameError(error)) throw error;
      if (retryDelayMs === undefined) {
        throw new Error(
          `Plugin path is still busy after ${attempt + 1} rename attempts (${waitedMs} ms): ${formatError(error)}`,
          { cause: error }
        );
      }
      await delay(retryDelayMs);
      waitedMs += retryDelayMs;
    }
  }
}

function isRetryableRenameError(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  const code = String((error as NodeJS.ErrnoException).code ?? "");
  if (code === "EBUSY") return true;
  return process.platform === "win32" && (code === "EPERM" || code === "EACCES");
}

function yieldForReleasedHandles(): Promise<void> {
  return new Promise((resolveYield) => setImmediate(resolveYield));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}
