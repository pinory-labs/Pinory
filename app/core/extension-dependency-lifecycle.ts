import { pathKey } from "./path-utils.ts";

type Slot = { readers: number; updating: boolean; revision: symbol };
export type DependencyUse = Readonly<{ slot: Slot; revision: symbol }>;

// A slot represents a physical dependency store. Native, container, global,
// and project execution use the same coordinator, with distinct keys only
// when their stores are physically distinct.
const slots = new Map<string, WeakRef<Slot>>();
const preparations = new WeakMap<Slot, Promise<void>>();
const expired = new FinalizationRegistry<{ key: string; ref: WeakRef<Slot> }>(({ key, ref }) => {
  if (slots.get(key) === ref) slots.delete(key);
});

export function extensionDependencySlot(root: string, volumeProject?: string): Slot {
  const key = JSON.stringify([volumeProject && pathKey(volumeProject), volumeProject ? root : pathKey(root)]);
  let slot = slots.get(key)?.deref();
  if (!slot) {
    slot = { readers: 0, updating: false, revision: Symbol() };
    const ref = new WeakRef(slot);
    slots.set(key, ref);
    expired.register(slot, { key, ref });
  }
  return slot;
}

export function captureDependencyUse(slot: Slot): DependencyUse {
  return { slot, revision: slot.revision };
}

export function isDependencyUseCurrent(use: DependencyUse): boolean {
  return !use.slot.updating && use.slot.revision === use.revision;
}

/** Lease the dependency store before a launcher can use a prepared path.
 * Consumers hold their leases until the actual process tree is reaped. */
export function retainDependencyUses(uses: readonly DependencyUse[] = []): () => void {
  if (uses.some(use => !isDependencyUseCurrent(use)))
    throw Object.assign(new Error("扩展依赖已更新，请重试"), { code: "PREPARED_ARTIFACT_UNAVAILABLE" });
  const retained = [...new Set(uses.map(use => use.slot))];
  for (const slot of retained) slot.readers++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const slot of retained) slot.readers--;
  };
}

export async function changeExtensionDependencies<T>(slot: Slot, change: () => Promise<T>): Promise<T> {
  const release = reserveExtensionDependencyChanges([slot]);
  let finish!: () => void;
  preparations.set(slot, new Promise<void>(resolve => { finish = resolve; }));
  try { return await change(); }
  finally {
    release();
    preparations.delete(slot);
    finish();
  }
}

/** Share the committed files, never another caller's command, credentials or authorization. */
export function pendingDependencyChange(slot: Slot, signal?: AbortSignal): Promise<void> | undefined {
  const pending = preparations.get(slot);
  if (!pending || !signal) return pending;
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    void pending.then(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    });
  });
}

/** Reserve all stores before removing any data. No consumer may attach
 * between the preflight and a transaction's final cleanup. */
export function reserveExtensionDependencyChanges(stores: readonly Slot[]): () => void {
  const reserved = [...new Set(stores)];
  if (reserved.some(slot => slot.updating || slot.readers))
    throw new Error("扩展依赖正在使用或准备中；请在相关任务结束后重试");
  for (const slot of reserved) {
    slot.updating = true;
    slot.revision = Symbol();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const slot of reserved) slot.updating = false;
  };
}
