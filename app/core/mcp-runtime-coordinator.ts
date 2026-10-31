import { waitForProjectPreparation } from "./project-execution-gate.ts";

type SharedMcpRuntimeSlot = {
  id: string;
  scope?: string;
  owners: Set<string>;
  activeTasks: number;
  taskWaiters: Array<() => void>;
  invalidated?: boolean;
  startPromise: Promise<unknown>;
  value?: unknown;
  stop: (value: unknown) => Promise<void>;
  stopPromise?: Promise<void>;
  stopError?: unknown;
};

declare global {
  var __pinorySharedMcpRuntimes: Map<string, SharedMcpRuntimeSlot> | undefined;
}

export async function acquireSharedMcpRuntime<T>(options: {
  id: string;
  ownerId: string;
  scope?: string;
  start: () => Promise<T>;
  stop: (value: T) => Promise<void>;
}): Promise<T> {
  for (;;) {
    let slot = sharedRuntimes().get(options.id);
    if (slot?.stopPromise || slot?.invalidated) {
      if (slot.invalidated && !slot.stopPromise) void stopSharedSlot(slot, true);
      if (slot.invalidated && !slot.stopPromise) await slot.startPromise.catch(() => {});
      else await slot.stopPromise!.catch(() => {});
      if (sharedRuntimes().get(options.id) === slot && slot.stopError) {
        throw sharedStopError(slot);
      }
      continue;
    }
    if (slot?.stopError) throw sharedStopError(slot);

    if (!slot) {
      slot = createSharedSlot(options);
      sharedRuntimes().set(options.id, slot);
    }
    slot.owners.add(options.ownerId);
    try {
      return await (options.scope && slot.value === undefined ? waitForProjectPreparation(options.scope, slot.startPromise) : slot.startPromise) as T;
    } catch (error) {
      slot.owners.delete(options.ownerId);
      throw error;
    }
  }
}

/** Atomically pins a shared MCP process for one submitted tools/call task. */
export async function acquireSharedMcpRuntimeTask<T>(options: {
  id: string;
  ownerId: string;
  scope: string;
  start: () => Promise<T>;
  stop: (value: T) => Promise<void>;
}): Promise<{ value: T; release(): void }> {
  for (;;) {
    let slot = sharedRuntimes().get(options.id);
    if (slot?.stopPromise || slot?.invalidated) {
      if (slot.invalidated && !slot.stopPromise) void stopSharedSlot(slot, true);
      await (slot.stopPromise ?? slot.startPromise).catch(() => {});
      if (sharedRuntimes().get(options.id) === slot && slot.stopError) throw sharedStopError(slot);
      continue;
    }
    if (!slot) {
      slot = createSharedSlot(options);
      slot.scope = options.scope;
      sharedRuntimes().set(options.id, slot);
    }
    slot.owners.add(options.ownerId);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      slot!.activeTasks = Math.max(0, slot!.activeTasks - 1);
      if (slot!.activeTasks === 0) for (const resolveTask of slot!.taskWaiters.splice(0)) resolveTask();
    };
    try {
      const value = await (slot.value === undefined ? waitForProjectPreparation(options.scope, slot.startPromise) : slot.startPromise) as T;
      if (slot.invalidated) continue;
      slot.activeTasks++;
      return { value, release };
    } catch (error) {
      slot.owners.delete(options.ownerId);
      throw error;
    }
  }
}

/** Invalidate all shared MCP connections for a project after its runner config changes. */
export async function invalidateSharedMcpRuntimesForScope(scope: string, options: { preservePendingStarts?: boolean } = {}): Promise<void> {
  const slots = [...sharedRuntimes().values()].filter(slot => slot.scope === scope && (!options.preservePendingStarts || slot.value !== undefined));
  for (const slot of slots) slot.invalidated = true;
  const results = await Promise.allSettled(slots.map(slot => stopSharedSlot(slot, true)));
  const failure = results.find(result => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}

export async function releaseSharedMcpRuntimesForOwner(ownerId: string): Promise<void> {
  const releases: Promise<void>[] = [];
  for (const slot of sharedRuntimes().values()) {
    if (!slot.owners.delete(ownerId) || slot.owners.size > 0) continue;
    releases.push(stopSharedSlot(slot, false));
  }
  await Promise.allSettled(releases);
}

export function stopSharedMcpRuntime(id: string, value: unknown): Promise<void> {
  const slot = sharedRuntimes().get(id);
  if (!slot || (slot.value !== undefined && slot.value !== value)) return Promise.resolve();
  slot.owners.clear();
  return stopSharedSlot(slot, true);
}

export function forgetSharedMcpRuntime(id: string, value: unknown): void {
  const slot = sharedRuntimes().get(id);
  if (!slot || slot.stopPromise || slot.value !== value) return;
  sharedRuntimes().delete(id);
}

function createSharedSlot<T>(options: {
  id: string;
  ownerId: string;
  scope?: string;
  start: () => Promise<T>;
  stop: (value: T) => Promise<void>;
}): SharedMcpRuntimeSlot {
  const slot = {
    id: options.id,
    scope: options.scope,
    owners: new Set<string>(),
    activeTasks: 0,
    taskWaiters: [],
    startPromise: Promise.resolve(),
    stop: (value: unknown) => options.stop(value as T)
  } as SharedMcpRuntimeSlot;
  slot.startPromise = Promise.resolve()
    .then(options.start)
    .then((value) => {
      slot.value = value;
      return value;
    })
    .catch((error: unknown) => {
      if (sharedRuntimes().get(slot.id) === slot) sharedRuntimes().delete(slot.id);
      throw error;
    });
  return slot;
}

function stopSharedSlot(slot: SharedMcpRuntimeSlot, force: boolean): Promise<void> {
  if (slot.stopPromise) return slot.stopPromise;
  if (!force && slot.owners.size > 0) return Promise.resolve();

  const operation = (async () => {
    if (slot.activeTasks > 0) await new Promise<void>(resolve => slot.taskWaiters.push(resolve));
    let value: unknown;
    try {
      value = await slot.startPromise;
    } catch {
      if (sharedRuntimes().get(slot.id) === slot) sharedRuntimes().delete(slot.id);
      return;
    }
    if (!force && slot.owners.size > 0) return;
    await slot.stop(value);
    if (sharedRuntimes().get(slot.id) === slot) sharedRuntimes().delete(slot.id);
  })();
  const stopPromise = operation.catch((error: unknown) => {
    slot.stopError = error;
    throw error;
  }).finally(() => {
    if (sharedRuntimes().get(slot.id) === slot) slot.stopPromise = undefined;
  });
  slot.stopPromise = stopPromise;
  return stopPromise;
}

function sharedRuntimes(): Map<string, SharedMcpRuntimeSlot> {
  globalThis.__pinorySharedMcpRuntimes ??= new Map<string, SharedMcpRuntimeSlot>();
  return globalThis.__pinorySharedMcpRuntimes;
}

function sharedStopError(slot: SharedMcpRuntimeSlot): Error {
  return new Error(`Shared MCP runtime shutdown failed and remains registered: ${slot.id}. ${formatError(slot.stopError)}`);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
