import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { basename, join } from "node:path";
import { hostStateDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { redactMcpText } from "./mcp-security.ts";

export type McpRuntimeStatus = "starting" | "running" | "stopping" | "stopped" | "crashed";

export type McpRuntimeSnapshot = {
  extensionKind?: "app" | "plugin";
  id: string;
  ownerId: string;
  cwd: string;
  pluginId: string;
  pluginPath: string;
  serverName: string;
  transport: "stdio" | "sse" | "streamable-http";
  pid?: number;
  startedAt: string;
  status: McpRuntimeStatus;
  lastError?: string;
  recentStderr?: string;
};

type McpRuntimeEntry = McpRuntimeSnapshot & {
  executable?: string;
  stop: (reason: string) => Promise<void>;
  stopPromise?: Promise<void>;
  stderrChunks: string[];
  sensitiveValues: Set<string>;
  persistentSensitiveValues: Set<string>;
  dynamicSensitiveValueCounts: Map<string, number>;
  onSensitiveValues?: (values: string[]) => void;
  onSensitiveValuesRemoved?: (values: string[]) => void;
};

type RegisterMcpRuntimeOptions = Omit<McpRuntimeSnapshot, "startedAt" | "status" | "recentStderr"> & {
  executable?: string;
  stop: (reason: string) => Promise<void>;
  sensitiveValues?: string[];
  onSensitiveValues?: (values: string[]) => void;
  onSensitiveValuesRemoved?: (values: string[]) => void;
};

declare global {
  var __pinoryMcpRuntimes: Map<string, McpRuntimeEntry> | undefined;
  var __pinoryProcessStartedAt: string | undefined;
}

const maxStderrChars = 8_000;
const processStartedAt = globalThis.__pinoryProcessStartedAt ??= new Date(Date.now() - process.uptime() * 1_000).toISOString();
const workerOwnershipDir = hostStateDir;
const workerOwnershipFile = join(workerOwnershipDir, `mcp-workers-${process.pid}.json`);
const processStartToleranceMs = 15_000;

type OwnedWorkerRecord = {
  pid: number;
  startedAt: string;
  executable?: string;
};

type WorkerOwnershipFile = {
  parentPid: number;
  parentStartedAt: string;
  workers: OwnedWorkerRecord[];
};

export function registerMcpRuntime(options: RegisterMcpRuntimeOptions) {
  const existing = registry().get(options.id);
  if (existing && isRuntimeEntryActive(existing)) {
    throw new Error(
      `MCP runtime is already active and cannot be replaced: ${options.id}`
      + `${existing.pid ? ` (PID ${existing.pid})` : ""}`
    );
  }
  if (existing) registry().delete(options.id);
  const entry: McpRuntimeEntry = {
    ...options,
    cwd: resolve(options.cwd),
    pluginPath: resolve(options.pluginPath),
    startedAt: new Date().toISOString(),
    status: "starting",
    stderrChunks: [],
    sensitiveValues: new Set(options.sensitiveValues ?? []),
    persistentSensitiveValues: new Set(options.sensitiveValues ?? []),
    dynamicSensitiveValueCounts: new Map()
  };
  registry().set(entry.id, entry);
  return {
    update(patch: Partial<Pick<McpRuntimeSnapshot, "pid" | "status" | "lastError">>) {
      if (registry().get(entry.id) !== entry) return;
      Object.assign(entry, patch);
      persistOwnedWorkers();
    },
    appendStderr(chunk: string) {
      if (registry().get(entry.id) !== entry) return;
      const text = redactMcpText(chunk, [...entry.sensitiveValues]);
      if (!text) return;
      entry.stderrChunks.push(text);
      let total = entry.stderrChunks.reduce((sum, item) => sum + item.length, 0);
      while (total > maxStderrChars && entry.stderrChunks.length > 1) {
        total -= entry.stderrChunks.shift()?.length ?? 0;
      }
    },
    addSensitiveValues(values: string[]) {
      if (registry().get(entry.id) !== entry) return;
      const added: string[] = [];
      for (const value of values) {
        if (value.length > 0 && !entry.sensitiveValues.has(value)) {
          entry.sensitiveValues.add(value);
          entry.persistentSensitiveValues.add(value);
          added.push(value);
        } else if (value.length > 0) {
          entry.persistentSensitiveValues.add(value);
        }
      }
      if (added.length > 0) entry.onSensitiveValues?.(added);
    },
    async unregister(status: "stopped" | "crashed", lastError?: string): Promise<void> {
      if (registry().get(entry.id) !== entry) return;
      if (status === "stopped" && entry.pid && !(await waitForMcpProcessExit(entry.pid))) {
        entry.status = "crashed";
        entry.lastError = redactMcpText(`MCP worker is still running and remains registered: PID ${entry.pid}`);
        persistOwnedWorkers();
        throw new Error(entry.lastError);
      }
      if (registry().get(entry.id) !== entry) return;
      entry.status = status;
      entry.lastError = lastError ? redactMcpText(lastError) : entry.lastError;
      if (status === "stopped") registry().delete(entry.id);
      persistOwnedWorkers();
    }
  };
}

export async function clearMcpRuntimesForOwner(ownerId: string): Promise<void> {
  const entries = [...registry().values()].filter((entry) => entry.ownerId === ownerId);
  await Promise.allSettled(entries.map((entry) => stopEntry(entry, "owner-release")));
}

export function listMcpRuntimes(filter?: McpRuntimeFilter): McpRuntimeSnapshot[] {
  return [...registry().values()]
    .filter((entry) => matches(entry, filter))
    .map(toSnapshot)
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt));
}

export function registerMcpRuntimeSensitiveValues(runtimeId: string, values: string[]): void {
  const entry = registry().get(runtimeId);
  if (!entry) return;
  const added: string[] = [];
  for (const value of values) {
    if (value.length === 0) continue;
    entry.dynamicSensitiveValueCounts.set(value, (entry.dynamicSensitiveValueCounts.get(value) ?? 0) + 1);
    if (!entry.sensitiveValues.has(value)) {
      entry.sensitiveValues.add(value);
      added.push(value);
    }
  }
  if (added.length > 0) entry.onSensitiveValues?.(added);
}

export function removeMcpRuntimeSensitiveValues(runtimeId: string, values: string[]): void {
  const entry = registry().get(runtimeId);
  if (!entry) return;
  const removed: string[] = [];
  for (const value of values) {
    const count = entry.dynamicSensitiveValueCounts.get(value) ?? 0;
    if (count > 1) {
      entry.dynamicSensitiveValueCounts.set(value, count - 1);
      continue;
    }
    entry.dynamicSensitiveValueCounts.delete(value);
    if (!entry.persistentSensitiveValues.has(value) && entry.sensitiveValues.delete(value)) removed.push(value);
  }
  if (removed.length > 0) entry.onSensitiveValuesRemoved?.(removed);
}

export async function stopMcpRuntimes(
  filter: McpRuntimeFilter,
  reason: string
): Promise<McpRuntimeSnapshot[]> {
  const entries = [...registry().values()].filter((entry) => matches(entry, filter));
  await Promise.allSettled(entries.map((entry) => stopEntry(entry, reason)));
  return entries.map(toSnapshot);
}

export async function waitForMcpProcessExit(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessRunning(pid)) return true;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  return !isProcessRunning(pid);
}

export async function cleanupOrphanedMcpWorkers(): Promise<{ inspected: number; terminated: number }> {
  if (!existsSync(workerOwnershipDir)) return { inspected: 0, terminated: 0 };
  let inspected = 0;
  let terminated = 0;
  for (const name of readdirSync(workerOwnershipDir)) {
    const match = /^mcp-workers-(\d+)\.json$/.exec(name);
    if (!match) continue;
    const filePath = join(workerOwnershipDir, name);
    const parentPid = Number.parseInt(match[1], 10);
    const ownership = readOwnershipFile(filePath);
    const parentIdentity = await inspectProcess(parentPid);
    if (ownership && parentIdentity && processIdentityMatches(parentIdentity, ownership.parentStartedAt)) continue;
    const remainingWorkers: OwnedWorkerRecord[] = [];
    if (ownership) {
      for (const worker of ownership.workers) {
        inspected += 1;
        const identity = await inspectProcess(worker.pid);
        if (!identity) {
          if (isProcessRunning(worker.pid)) remainingWorkers.push(worker);
          continue;
        }
        if (!processIdentityMatches(identity, worker.startedAt, worker.executable)) continue;
        if (await terminateTrackedProcess(worker.pid, identity)) {
          terminated += 1;
          continue;
        }
        const remainingIdentity = await inspectProcess(worker.pid);
        if (!remainingIdentity || processIdentityMatches(remainingIdentity, worker.startedAt, worker.executable)) {
          if (isProcessRunning(worker.pid)) remainingWorkers.push(worker);
        }
      }
    }
    if (ownership && remainingWorkers.length > 0) {
      writeOwnershipFile(filePath, { ...ownership, workers: remainingWorkers });
    } else {
      rmSync(filePath, { force: true });
    }
  }
  return { inspected, terminated };
}

function stopEntry(entry: McpRuntimeEntry, reason: string): Promise<void> {
  if (entry.stopPromise) return entry.stopPromise;
  entry.status = "stopping";
  entry.stopPromise = entry.stop(reason)
    .then(async () => {
      if (entry.pid && !(await waitForMcpProcessExit(entry.pid))) {
        throw new Error(`MCP worker is still running after shutdown and remains registered: PID ${entry.pid}`);
      }
      entry.status = "stopped";
      if (registry().get(entry.id) === entry) registry().delete(entry.id);
      persistOwnedWorkers();
    })
    .catch((error: unknown) => {
      entry.status = "crashed";
      entry.lastError = redactMcpText(formatError(error));
      persistOwnedWorkers();
      throw error;
    });
  return entry.stopPromise;
}

type McpRuntimeFilter = { cwd?: string; pluginId?: string; pluginPath?: string; extensionKind?: "app" | "plugin" };

function matches(entry: McpRuntimeEntry, filter?: McpRuntimeFilter): boolean {
  if (!filter) return true;
  if (filter.cwd && pathKey(entry.cwd) !== pathKey(filter.cwd)) return false;
  if (filter.pluginId && entry.pluginId !== filter.pluginId) return false;
  if (filter.extensionKind && entry.extensionKind !== filter.extensionKind) return false;
  if (filter.pluginPath && pathKey(entry.pluginPath) !== pathKey(filter.pluginPath)) return false;
  return true;
}

function toSnapshot(entry: McpRuntimeEntry): McpRuntimeSnapshot {
  const recentStderr = entry.stderrChunks.join("").slice(-maxStderrChars).trim();
  return {
    id: entry.id,
    extensionKind: entry.extensionKind,
    ownerId: entry.ownerId,
    cwd: entry.cwd,
    pluginId: entry.pluginId,
    pluginPath: entry.pluginPath,
    serverName: entry.serverName,
    transport: entry.transport,
    pid: entry.pid,
    startedAt: entry.startedAt,
    status: entry.status,
    lastError: entry.lastError,
    recentStderr: recentStderr || undefined
  };
}

function registry(): Map<string, McpRuntimeEntry> {
  globalThis.__pinoryMcpRuntimes ??= new Map<string, McpRuntimeEntry>();
  return globalThis.__pinoryMcpRuntimes;
}

function persistOwnedWorkers(): void {
  try {
    const workers = [...registry().values()]
      .filter((entry) => entry.pid && entry.status !== "stopped" && isProcessRunning(entry.pid))
      .map((entry): OwnedWorkerRecord => ({
        pid: entry.pid!,
        startedAt: entry.startedAt,
        executable: entry.executable
      }));
    const workerPids = new Set(workers.map((worker) => worker.pid));
    const previous = readOwnershipFile(workerOwnershipFile);
    for (const worker of previous?.workers ?? []) {
      if (workerPids.has(worker.pid) || !isProcessRunning(worker.pid)) continue;
      workers.push(worker);
      workerPids.add(worker.pid);
    }
    if (workers.length === 0) {
      rmSync(workerOwnershipFile, { force: true });
      return;
    }
    const payload: WorkerOwnershipFile = {
      parentPid: process.pid,
      parentStartedAt: processStartedAt,
      workers
    };
    writeOwnershipFile(workerOwnershipFile, payload);
  } catch {
    // Ownership metadata must never break an MCP call or shutdown path.
  }
}

function writeOwnershipFile(filePath: string, payload: WorkerOwnershipFile): void {
  mkdirSync(workerOwnershipDir, { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function isRuntimeEntryActive(entry: McpRuntimeEntry): boolean {
  if (entry.status === "starting" || entry.status === "running" || entry.status === "stopping") return true;
  return Boolean(entry.pid && isProcessRunning(entry.pid));
}

function readOwnershipFile(filePath: string): WorkerOwnershipFile | undefined {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!isObject(parsed) || typeof parsed.parentPid !== "number" || typeof parsed.parentStartedAt !== "string" || !Array.isArray(parsed.workers)) {
      return undefined;
    }
    const workers = parsed.workers.filter((worker): worker is OwnedWorkerRecord =>
      isObject(worker)
      && typeof worker.pid === "number"
      && typeof worker.startedAt === "string"
      && (worker.executable === undefined || typeof worker.executable === "string")
    );
    return { parentPid: parsed.parentPid, parentStartedAt: parsed.parentStartedAt, workers };
  } catch {
    return undefined;
  }
}

type ProcessIdentity = { startedAtMs: number; executable?: string };

async function inspectProcess(pid: number): Promise<ProcessIdentity | undefined> {
  // This is a control-plane identity probe used only while recovering MCP
  // ownership files. User commands are authorized and started by ExecutionRunner.
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  if (process.platform === "win32") return inspectWindowsProcess(pid);
  if (process.platform === "linux") {
    try {
      const processDir = `/proc/${pid}`;
      const stats = statSync(processDir);
      return {
        startedAtMs: stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.ctimeMs,
        executable: readlinkSync(join(processDir, "exe"))
      };
    } catch {
      return undefined;
    }
  }
  return inspectPosixProcess(pid);
}

function inspectWindowsProcess(pid: number): Promise<ProcessIdentity | undefined> {
  const command = `$p = Get-Process -Id ${pid} -ErrorAction Stop; $p | Select-Object @{n='startedAt';e={$_.StartTime.ToUniversalTime().ToString('o')}},Path | ConvertTo-Json -Compress`;
  return runProcess("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command]).then((stdout) => {
    const parsed = JSON.parse(stdout) as unknown;
    if (!isObject(parsed) || typeof parsed.startedAt !== "string") return undefined;
    const startedAtMs = Date.parse(parsed.startedAt);
    if (!Number.isFinite(startedAtMs)) return undefined;
    return { startedAtMs, executable: typeof parsed.Path === "string" ? parsed.Path : undefined };
  }).catch(() => undefined);
}

function inspectPosixProcess(pid: number): Promise<ProcessIdentity | undefined> {
  return runProcess("ps", ["-p", String(pid), "-o", "lstart=", "-o", "comm="]).then((stdout) => {
    const match = /^(.{24})\s+(.+)$/.exec(stdout.trim());
    if (!match) return undefined;
    const startedAtMs = Date.parse(match[1]);
    return Number.isFinite(startedAtMs) ? { startedAtMs, executable: match[2].trim() } : undefined;
  }).catch(() => undefined);
}

function runProcess(command: string, args: string[]): Promise<string> {
  // Process inspection is intentionally separate from user execution. The
  // command is fixed by the platform and receives only a validated PID.
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(command, args, { windowsHide: true, timeout: 5_000 }, (error, stdout) => {
      if (error) rejectPromise(error);
      else resolvePromise(stdout.trim());
    });
  });
}

function processIdentityMatches(identity: ProcessIdentity, expectedStartedAt: string, expectedExecutable?: string): boolean {
  const expectedStartedAtMs = Date.parse(expectedStartedAt);
  if (!Number.isFinite(expectedStartedAtMs) || Math.abs(identity.startedAtMs - expectedStartedAtMs) > processStartToleranceMs) return false;
  if (!expectedExecutable || !identity.executable) return true;
  return executableName(identity.executable) === executableName(expectedExecutable);
}

function executableName(value: string): string {
  return basename(value).toLowerCase().replace(/\.exe$/, "");
}

async function terminateTrackedProcess(pid: number, identity: ProcessIdentity): Promise<boolean> {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return !isProcessRunning(pid);
  }
  if (await waitForMcpProcessExit(pid, 2_000)) return true;
  const currentIdentity = await inspectProcess(pid);
  if (!currentIdentity || currentIdentity.startedAtMs !== identity.startedAtMs) return false;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    return !isProcessRunning(pid);
  }
  return waitForMcpProcessExit(pid, 2_000);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM";
  }
}
