import { resolve } from 'node:path';
import { constants as osConstants } from 'node:os';

export function projectStorageFailure(error: unknown): 'quota' | 'disk' | undefined {
  if (!error || typeof error !== 'object') return;
  const { code, errno } = error as NodeJS.ErrnoException;
  if (code === 'EDQUOT' || (osConstants.errno.EDQUOT && errno === -osConstants.errno.EDQUOT)) return 'quota';
  if (code === 'ENOSPC') return 'disk';
}
export type ProjectStoragePolicy = Readonly<{ maxUploadBytes?: number; maxProjectBytes?: number }>;
export interface ProjectStorageQuotaAdapter {
  /** Idempotently enforce the whole project, including native writers.
   * undefined removes this adapter's existing project limit. Never scan files
   * to approximate a quota, and never return before the OS change completes. */
  ensure(projectDir: string, maxBytes: number | undefined): Promise<void>;
}
export interface ProjectStoragePolicyProvider {
  policy(projectDir: string): ProjectStoragePolicy;
  quota?: ProjectStorageQuotaAdapter;
}
let provider: ProjectStoragePolicyProvider | undefined;
type Preparation = { bytes: number | undefined; task: Promise<void>; pending: number;
  applied?: number; uncertain: boolean; failed: boolean };
const prepared = new Map<string, Preparation>();
/** Trusted deployment module only; deliberately absent from project settings and Host API. */
export function setProjectStoragePolicyProvider(value: ProjectStoragePolicyProvider | undefined) {
  if (provider === value) return;
  if ([...prepared.values()].some(entry => entry.pending || entry.applied !== undefined || entry.uncertain))
    throw new Error('Remove native project limits and finish storage preparation before replacing its provider');
  provider = value; prepared.clear();
}
export function projectStoragePolicy(projectDir: string): ProjectStoragePolicy {
  const value = provider?.policy(projectDir) ?? {};
  for (const n of [value.maxUploadBytes, value.maxProjectBytes])
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 0)) throw new Error('Invalid project storage policy');
  return Object.freeze({ ...value });
}
export async function prepareProjectStorage(projectDir: string): Promise<ProjectStoragePolicy> {
  const path = resolve(projectDir), key = process.platform === 'win32' ? path.toLowerCase() : path;
  for (;;) {
    const policy = projectStoragePolicy(path), limit = policy.maxProjectBytes;
    const quota = provider?.quota;
    if (limit !== undefined && !quota) throw new Error('Project capacity policy requires a native filesystem quota adapter');
    let entry = prepared.get(key);
    if (!quota && !entry) return policy;
    if (!entry || entry.bytes !== limit || entry.failed) {
      const previous = entry?.task ?? Promise.resolve();
      const state = entry ?? { bytes: limit, task: previous, pending: 0, uncertain: false, failed: false };
      state.bytes = limit; state.failed = false; state.pending++;
      // Serialize limit A -> limit B -> unlimited even when callers overlap.
      // A failed adapter can have partially applied a limit: retain that state
      // until a later successful ensure proves the current OS policy.
      const task = previous.catch(() => {}).then(async () => {
        if (quota) { state.uncertain = true; await quota.ensure(path, limit); }
        state.applied = limit; state.uncertain = false;
      });
      state.task = task; prepared.set(key, state); entry = state;
      void task.then(() => {}, () => { if (state.task === task) state.failed = true; }).finally(() => { state.pending--; });
    }
    await entry.task;
    const current = projectStoragePolicy(path);
    if (current.maxProjectBytes !== limit) continue;
    // Retain only metadata for active OS limits. Unlimited idle entries form
    // a small cache; evicting one merely re-verifies it on the next use.
    if (prepared.size > 256) for (const [cachedKey, cached] of prepared) {
      if (!cached.pending && cached.applied === undefined && !cached.uncertain) prepared.delete(cachedKey);
      if (prepared.size <= 256) break;
    }
    return current;
  }
}
