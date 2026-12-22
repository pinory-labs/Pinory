import { pathKey } from "./path-utils.ts";
import { waitFor } from "./security/abortable-wait.ts";
import { readdir, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { runtimeHomeDir } from "./paths.ts";
import { dependencyImageSource, ensureExtensionDependencyDirectory } from "./security/sandbox/extension-data-storage.ts";
import { recoverInterruptedDependencies } from "../../resources/extension-runtime/runtime-manager.mjs";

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

export function extensionDependencySlot(root: string, imageProject?: string): Slot {
  const key = JSON.stringify([imageProject && pathKey(imageProject), imageProject ? root : pathKey(root)]);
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
  return pending && waitFor(pending, signal);
}

/** Reserve all stores before removing any data. No consumer may attach
 * between the preflight and a transaction's final cleanup. */
export function reserveExtensionDependencyChanges(stores: readonly Slot[]): () => void {
  const reserved = [...new Set(stores)];
  if (!idle(reserved))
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

/** Cleanup owns the whole directory, including any image left by a different execution mode. */
export function dependencyRemovalSlots(project: string, root: string): Slot[] {
  return [extensionDependencySlot(root), extensionDependencySlot(dependencyImageSource(basename(root)), project)];
}

function idle(stores: readonly Slot[]) {
  return stores.every(slot => !slot.readers && !slot.updating);
}

/** Recovery only touches a validated project slot, never the container engine. */
export async function recoverProjectDependencyInstalls(projects: readonly { path: string }[]) {
  for (const project of projects) {
    const parent = join(project.path, ".pi", "dependencies");
    try {
      if (!ensureExtensionDependencyDirectory(project.path, parent)) continue;
      for (const entry of await readdir(parent, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-f0-9]{32}$/.test(entry.name)) continue;
        const root = join(parent, entry.name);
        try {
          if (!ensureExtensionDependencyDirectory(project.path, root)) continue;
          const owners = dependencyRemovalSlots(project.path, root);
          if (!idle(owners)) continue;
          const partials = (await readdir(root, { withFileTypes: true })).filter(item =>
            item.isFile() && /^linux\.squashfs\.[a-f0-9-]{36}\.partial$/.test(item.name));
          // Each writer uses a unique task id. Recheck after enumeration, then
          // pin the directory against removal while deleting only that snapshot.
          if (partials.length && idle(owners)) {
            const release = retainDependencyUses(owners.map(captureDependencyUse));
            try {
              for (const item of partials) await unlink(join(root, item.name)).catch(error => {
                if (error.code !== "ENOENT") throw error;
              });
            } finally { release(); }
          }
          await recoverInterruptedDependencies(root, { runtimeHome: runtimeHomeDir, reserve() {
            if (idle(owners)) return reserveExtensionDependencyChanges(owners);
          } });
        } catch (error) { console.warn("[Pinory] dependency slot recovery failed", error); }
      }
    } catch (error) { console.warn("[Pinory] dependency recovery failed", error); }
  }
}
