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
  serviceId: string;
  signature: string;
  start: () => BackgroundServiceHandle | Promise<BackgroundServiceHandle>;
};

export type BackgroundServiceStopOptions = {
  cwd: string;
  pluginId: string;
  serviceId: string;
  force?: boolean;
  reason?: BackgroundServiceStopReason;
};

export type BackgroundServicesStopOptions = {
  cwd?: string;
  pluginId?: string;
  force?: boolean;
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
  serviceId: string;
  signature: string;
  refCount: number;
  status: string;
  stopping: boolean;
  handle?: BackgroundServiceHandle;
  ready: Promise<void>;
};

declare global {
  var __piAgentUiBackgroundServices: Map<string, BackgroundServiceEntry> | undefined;
}

export async function startBackgroundService(options: BackgroundServiceStartOptions): Promise<BackgroundServiceStartResult> {
  const key = serviceKey(options.cwd, options.pluginId, options.serviceId);
  const registry = backgroundServiceRegistry();
  const existing = registry.get(key);
  if (existing && existing.signature === options.signature && !existing.stopping) {
    existing.refCount += 1;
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
    serviceId: options.serviceId,
    signature: options.signature,
    refCount: 1,
    status: "starting",
    stopping: false,
    ready: Promise.resolve()
  };
  entry.ready = Promise.resolve()
    .then(options.start)
    .then((handle) => {
      entry.handle = handle;
      entry.status = handle.status ?? "running";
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

export async function stopBackgroundService(options: BackgroundServiceStopOptions): Promise<void> {
  const entry = backgroundServiceRegistry().get(serviceKey(options.cwd, options.pluginId, options.serviceId));
  if (!entry) return;
  await releaseBackgroundServiceEntry(entry, options.reason ?? "shutdown", options.force === true);
}

export async function stopBackgroundServices(options: BackgroundServicesStopOptions = {}): Promise<void> {
  const cwd = options.cwd ? pathKey(options.cwd) : undefined;
  const entries = [...backgroundServiceRegistry().values()].filter((entry) => {
    if (cwd && pathKey(entry.cwd) !== cwd) return false;
    if (options.pluginId && entry.pluginId !== options.pluginId) return false;
    return true;
  });
  await Promise.allSettled(
    entries.map((entry) => releaseBackgroundServiceEntry(entry, options.reason ?? "shutdown", options.force === true))
  );
}

function backgroundServiceRegistry(): Map<string, BackgroundServiceEntry> {
  if (!globalThis.__piAgentUiBackgroundServices) {
    globalThis.__piAgentUiBackgroundServices = new Map();
  }
  return globalThis.__piAgentUiBackgroundServices;
}

async function stopBackgroundServiceEntry(entry: BackgroundServiceEntry, reason: BackgroundServiceStopReason): Promise<void> {
  if (entry.stopping) return;
  entry.stopping = true;
  backgroundServiceRegistry().delete(entry.key);
  try {
    await entry.ready.catch(() => {});
    await entry.handle?.stop(reason);
  } finally {
    entry.refCount = 0;
  }
}

async function releaseBackgroundServiceEntry(
  entry: BackgroundServiceEntry,
  reason: BackgroundServiceStopReason,
  force: boolean
): Promise<void> {
  if (!force) {
    entry.refCount -= 1;
    if (entry.refCount > 0) return;
  }
  await stopBackgroundServiceEntry(entry, reason);
}

function serviceKey(cwd: string, pluginId: string, serviceId: string): string {
  return `${pathKey(cwd)}|${pluginId}|${serviceId}`;
}
