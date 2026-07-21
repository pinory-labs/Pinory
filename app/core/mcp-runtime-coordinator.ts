type SharedMcpRuntimeSlot = {
  id: string;
  owners: Set<string>;
  startPromise: Promise<unknown>;
  value?: unknown;
  stop: (value: unknown) => Promise<void>;
  stopPromise?: Promise<void>;
  stopError?: unknown;
};

declare global {
  var __piAgentUiSharedMcpRuntimes: Map<string, SharedMcpRuntimeSlot> | undefined;
}

export async function acquireSharedMcpRuntime<T>(options: {
  id: string;
  ownerId: string;
  start: () => Promise<T>;
  stop: (value: T) => Promise<void>;
}): Promise<T> {
  for (;;) {
    let slot = sharedRuntimes().get(options.id);
    if (slot?.stopPromise) {
      await slot.stopPromise.catch(() => {});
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
      return await slot.startPromise as T;
    } catch (error) {
      slot.owners.delete(options.ownerId);
      throw error;
    }
  }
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
  start: () => Promise<T>;
  stop: (value: T) => Promise<void>;
}): SharedMcpRuntimeSlot {
  const slot = {
    id: options.id,
    owners: new Set<string>(),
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
  globalThis.__piAgentUiSharedMcpRuntimes ??= new Map<string, SharedMcpRuntimeSlot>();
  return globalThis.__piAgentUiSharedMcpRuntimes;
}

function sharedStopError(slot: SharedMcpRuntimeSlot): Error {
  return new Error(`Shared MCP runtime shutdown failed and remains registered: ${slot.id}. ${formatError(slot.stopError)}`);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
