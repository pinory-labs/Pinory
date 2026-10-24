import type { PinoryHostApi } from "./pinory-host.ts";

/** Serialize shared JSON/index mutations across execution environments. */
export async function withExtensionLock<T>(host: PinoryHostApi, key: string, run: () => Promise<T>, options?: { signal?: AbortSignal; wait?: boolean }): Promise<T> {
  const lease = await host.locks.acquire(key, options);
  try { options?.signal?.throwIfAborted(); return await run(); }
  finally { await host.locks.release(lease); }
}
