import { randomUUID } from "node:crypto";

type Waiter = { owner: string; signal?: AbortSignal; resolve: (lease: string) => void; reject: (error: unknown) => void; abort: () => void };
const queues = new Map<string, { lease?: string; waiting: Waiter[] }>();
const leases = new Map<string, { key: string; owner: string }>();
let waiterCount = 0;

/** A host lock protects extension data across foreground and scheduled workers.
 * Its owner is the host-bound extension identity, never a caller-supplied path. */
export async function acquireExtensionLock(owner: string, name: string, signal?: AbortSignal, wait = true): Promise<string> {
  if (typeof name !== "string" || !name.length || name.length > 160 || /[\u0000-\u001f]/.test(name)) throw new Error("Invalid extension lock");
  signal?.throwIfAborted();
  const key = JSON.stringify([owner, name]);
  let queue = queues.get(key);
  if (leases.size >= 1000 || waiterCount >= 1000 || (queue?.waiting.length ?? 0) >= 128) throw new Error("Too many extension locks");
  if (!queue) { queue = { waiting: [] }; queues.set(key, queue); }
  if ((queue.lease || queue.waiting.length) && !wait) throw new Error("当前项目的这项工作正在执行，请稍后重试");
  const lease = await new Promise<string>((resolve, reject) => {
    const item: Waiter = { owner, signal, resolve, reject, abort: () => {
      const index = queue!.waiting.indexOf(item); if (index >= 0) { queue!.waiting.splice(index, 1); waiterCount--; }
      signal?.removeEventListener("abort", item.abort); reject(signal?.reason ?? new Error("Lock cancelled"));
      if (!queue!.lease && !queue!.waiting.length) queues.delete(key);
    } };
    queue!.waiting.push(item); waiterCount++; signal?.addEventListener("abort", item.abort, { once: true }); grant(key);
  });
  return lease;
}
function grant(key: string) {
  const queue = queues.get(key); if (!queue || queue.lease) return;
  const next = queue.waiting.shift();
  if (!next) { queues.delete(key); return; }
  waiterCount--;
  next.signal?.removeEventListener("abort", next.abort);
  if (next.signal?.aborted) { next.reject(next.signal.reason); grant(key); return; }
  const lease = randomUUID(); queue.lease = lease;
  // Cancellation requests do not prove that the holder has stopped writing.
  // The caller's finally, module completion or actual worker exit releases it.
  leases.set(lease, { key, owner: next.owner }); next.resolve(lease);
}
export function releaseExtensionLock(lease: string, owner?: string): void {
  const value = leases.get(lease); if (!value) return;
  if (owner !== undefined && value.owner !== owner) throw new Error("Lock belongs to another extension");
  leases.delete(lease);
  const queue = queues.get(value.key); if (queue?.lease === lease) queue.lease = undefined;
  grant(value.key);
}

/** Bind leases to an execution that cannot outlive its writable data view. */
export function createExtensionLockScope(owner: string, signal: AbortSignal) {
  const controller = new AbortController();
  const lifetime = AbortSignal.any([signal, controller.signal]);
  const owned = new Set<string>();
  return {
    async acquire(key: string, options?: { signal?: AbortSignal; wait?: boolean }) {
      const call = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
      const lease = await acquireExtensionLock(owner, key, call, options?.wait);
      if (call.aborted) {
        releaseExtensionLock(lease, owner);
        call.throwIfAborted();
      }
      owned.add(lease);
      return lease;
    },
    async release(lease: string) {
      releaseExtensionLock(lease, owner);
      owned.delete(lease);
    },
    close() {
      controller.abort();
      for (const lease of owned) releaseExtensionLock(lease, owner);
      owned.clear();
    },
  };
}
