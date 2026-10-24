import { resolve } from "node:path";
import { pathKey } from "./path-utils.ts";

export type BackgroundServiceStopReason = "shutdown" | "reload" | "idle" | "error";

export type BackgroundServiceHandle = {
  status?: string;
  stop: (reason: BackgroundServiceStopReason) => void | Promise<void>;
};

export type BackgroundServiceStartOptions = {
  cwd: string;
  pluginId: string;
  extensionKind?: "app" | "plugin";
  serviceId: string;
  signature: string;
  idleTimeoutMs?: number;
  start: () => BackgroundServiceHandle | Promise<BackgroundServiceHandle>;
};

export type BackgroundServiceStopOptions = {
  cwd: string;
  pluginId: string;
  extensionKind?: "app" | "plugin";
  serviceId: string;
  reason?: BackgroundServiceStopReason;
};

export type BackgroundServicesStopOptions = {
  cwd?: string;
  pluginId?: string;
  extensionKind?: "app" | "plugin";
  reason?: BackgroundServiceStopReason;
};

export type BackgroundServiceStartResult = {
  started: boolean;
  status: string;
};

type BackgroundServiceEntry = {
  key: string;
  cwd: string;
  pluginId: string;
  extensionKind?: "app" | "plugin";
  serviceId: string;
  signature: string;
  status: string;
  stopping: boolean;
  lastUsedAt: number;
  idleTimeoutMs?: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  handle?: BackgroundServiceHandle;
  ready: Promise<void>;
};

declare global {
  var __pinoryBackgroundServices: Map<string, BackgroundServiceEntry> | undefined;
}

const stopReadyWaitMs = 3000;

export function hasBackgroundService(cwd: string, pluginId: string, extensionKind: "app" | "plugin"): boolean {
  return [...backgroundServiceRegistry().values()].some(entry => pathKey(entry.cwd) === pathKey(cwd) && entry.pluginId === pluginId && entry.extensionKind === extensionKind);
}

export async function startBackgroundService(options: BackgroundServiceStartOptions): Promise<BackgroundServiceStartResult> {
  const key = serviceKey(options.cwd, options.pluginId, options.serviceId, options.extensionKind);
  const registry = backgroundServiceRegistry();
  const existing = registry.get(key);
  if (existing && existing.signature === options.signature && !existing.stopping) {
    existing.lastUsedAt = Date.now();
    existing.idleTimeoutMs = options.idleTimeoutMs;
    scheduleIdleStop(existing);
    await existing.ready;
    return { started: false, status: existing.status };
  }
  if (existing) {
    await stopBackgroundServiceEntry(existing, "reload");
  }

  const entry: BackgroundServiceEntry = {
    key,
    cwd: resolve(options.cwd),
    pluginId: options.pluginId,
    extensionKind: options.extensionKind ?? "plugin",
    serviceId: options.serviceId,
    signature: options.signature,
    status: "starting",
    stopping: false,
    lastUsedAt: Date.now(),
    idleTimeoutMs: options.idleTimeoutMs,
    ready: Promise.resolve()
  };
  entry.ready = Promise.resolve()
    .then(options.start)
    .then((handle) => {
      entry.handle = handle;
      entry.status = handle.status ?? "running";
      scheduleIdleStop(entry);
    })
    .catch((error: unknown) => {
      registry.delete(key);
      entry.status = error instanceof Error ? error.message : String(error);
      throw error;
    });
  registry.set(key, entry);
  await entry.ready;
  return { started: true, status: entry.status };
}

export function getBackgroundServiceHandle<T extends BackgroundServiceHandle = BackgroundServiceHandle>(options: {
  cwd: string;
  pluginId: string;
  extensionKind?: "app" | "plugin";
  serviceId: string;
}): T | undefined {
  const entry = backgroundServiceRegistry().get(serviceKey(options.cwd, options.pluginId, options.serviceId, options.extensionKind));
  return entry?.handle as T | undefined;
}

export function touchBackgroundService(options: {
  cwd: string;
  pluginId: string;
  extensionKind?: "app" | "plugin";
  serviceId: string;
  idleTimeoutMs?: number;
}): boolean {
  const entry = backgroundServiceRegistry().get(serviceKey(options.cwd, options.pluginId, options.serviceId, options.extensionKind));
  if (!entry || entry.stopping) return false;
  entry.lastUsedAt = Date.now();
  if (options.idleTimeoutMs !== undefined) entry.idleTimeoutMs = options.idleTimeoutMs;
  scheduleIdleStop(entry);
  return true;
}

export async function stopBackgroundService(options: BackgroundServiceStopOptions): Promise<void> {
  const entry = backgroundServiceRegistry().get(serviceKey(options.cwd, options.pluginId, options.serviceId, options.extensionKind));
  if (!entry) return;
  await releaseBackgroundServiceEntry(entry, options.reason ?? "shutdown");
}

export async function stopBackgroundServices(options: BackgroundServicesStopOptions = {}): Promise<void> {
  const cwd = options.cwd ? pathKey(options.cwd) : undefined;
  const entries = [...backgroundServiceRegistry().values()].filter((entry) => {
    if (cwd && pathKey(entry.cwd) !== cwd) return false;
    if (options.pluginId && entry.pluginId !== options.pluginId) return false;
    if (options.extensionKind && entry.extensionKind !== options.extensionKind) return false;
    return true;
  });
  await Promise.allSettled(
    entries.map((entry) => releaseBackgroundServiceEntry(entry, options.reason ?? "shutdown"))
  );
}

function backgroundServiceRegistry(): Map<string, BackgroundServiceEntry> {
  if (!globalThis.__pinoryBackgroundServices) {
    globalThis.__pinoryBackgroundServices = new Map();
  }
  return globalThis.__pinoryBackgroundServices;
}

async function stopBackgroundServiceEntry(entry: BackgroundServiceEntry, reason: BackgroundServiceStopReason): Promise<void> {
  if (entry.stopping) return;
  entry.stopping = true;
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  backgroundServiceRegistry().delete(entry.key);
  await waitForReadyDuringStop(entry);
  await entry.handle?.stop(reason);
}

async function releaseBackgroundServiceEntry(entry: BackgroundServiceEntry, reason: BackgroundServiceStopReason): Promise<void> {
  await stopBackgroundServiceEntry(entry, reason);
}

function scheduleIdleStop(entry: BackgroundServiceEntry): void {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
  const timeoutMs = entry.idleTimeoutMs;
  if (!timeoutMs || timeoutMs <= 0 || entry.stopping) return;
  entry.idleTimer = setTimeout(() => {
    const idleMs = Date.now() - entry.lastUsedAt;
    if (idleMs >= timeoutMs) {
      void stopBackgroundServiceEntry(entry, "idle");
      return;
    }
    scheduleIdleStop(entry);
  }, timeoutMs);
  entry.idleTimer.unref();
}

async function waitForReadyDuringStop(entry: BackgroundServiceEntry): Promise<void> {
  if (entry.handle) return;
  await Promise.race([
    entry.ready.catch(() => {}),
    delay(stopReadyWaitMs)
  ]);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    const timer = setTimeout(resolveDelay, ms);
    timer.unref();
  });
}

function serviceKey(cwd: string, pluginId: string, serviceId: string, kind: "app" | "plugin" = "plugin"): string {
  return `${pathKey(cwd)}|${kind}|${pluginId}|${serviceId}`;
}
