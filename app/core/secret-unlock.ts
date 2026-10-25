import { randomUUID } from "node:crypto";
import type { SecretRef } from "./secret-ref.ts";
import { beginUserWait, DEFAULT_USER_WAIT_MS, userWaitDeadline } from "./user-wait.ts";

export type SecretUnlockTarget = { scope?: string; secretRef?: SecretRef };
export type SecretUnlockStatus = { requiresUnlock: boolean; scope?: string; label?: string };
export type SecretUnlockRequest = {
  kind: "unlock";
  id: string;
  projectId: string;
  pluginId: string;
  sessionId?: string;
  provider: string;
  scope?: string;
  label?: string;
  createdAt: string;
  expiresAt: string | null;
};
type UnlockOptions = {
  key: string;
  projectId: string;
  projectPath: string;
  pluginId: string;
  sessionId?: string;
  provider: string;
  target: SecretUnlockTarget;
  timeoutMs?: number | null;
};
type Outcome = "unlocked" | "cancelled" | "expired";
type Entry = {
  request: SecretUnlockRequest;
  options: UnlockOptions;
  target: SecretUnlockTarget;
  outcome?: Outcome;
  completion: Promise<Outcome>;
  finish: (outcome: Outcome) => void;
  timer: { dispose: () => void };
  endWait: () => void;
};
type UnlockProvider = {
  unlockStatus(projectPath: string, provider: string, target: SecretUnlockTarget): Promise<SecretUnlockStatus>;
  unlock(projectPath: string, provider: string, target: SecretUnlockTarget, password: string): Promise<void>;
};

/** User unlocks a Provider directly. No passwords or permission grants reach the caller. */
export class SecretUnlockRequests {
  private readonly entries = new Map<string, Entry>();
  private readonly probes = new Set<{ options: UnlockOptions; cancelled: boolean }>();
  private readonly providers: UnlockProvider;
  private readonly ttlMs: number;
  constructor(providers: UnlockProvider, ttlMs = DEFAULT_USER_WAIT_MS) { this.providers = providers; this.ttlMs = ttlMs; }

  async ensure(options: UnlockOptions): Promise<boolean> {
    const previous = this.entries.get(options.key);
    if (previous?.outcome === "cancelled" || previous?.outcome === "expired") {
      throw new SecretUnlockError(previous.outcome);
    }
    const probe = { options, cancelled: false };
    this.probes.add(probe);
    let status: SecretUnlockStatus;
    try { status = await this.providers.unlockStatus(options.projectPath, options.provider, options.target); }
    finally { this.probes.delete(probe); }
    if (probe.cancelled) throw new SecretUnlockError("cancelled");
    // Another poll can finish while Provider status is being read.
    const concurrent = this.entries.get(options.key);
    if (concurrent !== previous) return this.ensure(options);
    if (!status.requiresUnlock) {
      if (previous && !previous.outcome) this.finish(previous, "unlocked");
      return true;
    }
    if (previous && !previous.outcome) return false;
    if (previous) this.cancel(options.key);
    const target = status.scope ? { scope: status.scope } : options.target;
    const request: SecretUnlockRequest = {
      kind: "unlock", id: randomUUID(), projectId: options.projectId, pluginId: options.pluginId,
      sessionId: options.sessionId, provider: options.provider, scope: status.scope, label: status.label,
      createdAt: new Date().toISOString(), expiresAt: null
    };
    let finish!: (outcome: Outcome) => void;
    const completion = new Promise<Outcome>(resolve => { finish = resolve; });
    const timer = userWaitDeadline(options.timeoutMs === undefined ? this.ttlMs : options.timeoutMs, () => {
      const entry = this.entries.get(options.key);
      if (entry?.request.id !== request.id) return;
      this.finish(entry, "expired");
    });
    request.expiresAt = timer.expiresAt;
    this.entries.set(options.key, { request, options, target, completion, finish, timer, endWait: beginUserWait({ projectDir: options.projectPath, sessionId: options.sessionId }, () => this.cancel(options.key)) });
    return false;
  }

  async wait(options: UnlockOptions, signal?: AbortSignal): Promise<void> {
    const onAbort = () => this.cancel(options.key);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        signal?.throwIfAborted();
        if (await this.ensure(options)) return;
        signal?.throwIfAborted();
        const entry = this.entries.get(options.key);
        if (!entry) throw new SecretUnlockError("cancelled");
        // Also resume if the user unlocks through the Provider's settings panel.
        const outcome = await new Promise<Outcome | undefined>(resolve => {
          const timer = setTimeout(() => resolve(undefined), 400);
          void entry.completion.then(value => { clearTimeout(timer); resolve(value); });
        });
        if (outcome && outcome !== "unlocked") throw new SecretUnlockError(outcome);
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.cancel(options.key);
    }
  }

  listPending(projectId: string): SecretUnlockRequest[] {
    return [...this.entries.values()].filter(entry => entry.request.projectId === projectId && !entry.outcome)
      .map(entry => ({ ...entry.request })).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  has(projectId: string, id: string): boolean {
    return [...this.entries.values()].some(entry => entry.request.projectId === projectId && entry.request.id === id);
  }
  get(projectId: string, id: string): SecretUnlockRequest { return { ...this.read(projectId, id).request }; }
  async confirm(projectId: string, id: string, password: string): Promise<void> {
    const entry = this.read(projectId, id);
    if (!password) throw new Error("请输入保险库主密码。");
    await this.providers.unlock(entry.options.projectPath, entry.options.provider, entry.target, password);
    // Cancellation during password derivation must not resume an ended operation.
    if (this.read(projectId, id) !== entry) throw new SecretUnlockError("cancelled");
    this.finish(entry, "unlocked");
  }
  deny(projectId: string, id: string): void { this.finish(this.read(projectId, id), "cancelled"); }
  cancel(key: string): void {
    for (const probe of this.probes) if (probe.options.key === key) probe.cancelled = true;
    const entry = this.entries.get(key);
    if (!entry) return;
    this.finish(entry, "cancelled");
    entry.timer.dispose();
    this.entries.delete(key);
  }
  cancelProvider(provider?: string): void {
    for (const probe of this.probes) if (!provider || probe.options.provider === provider) probe.cancelled = true;
    for (const [key, entry] of this.entries) if (!provider || entry.options.provider === provider) this.cancel(key);
  }
  cancelRequester(pluginId: string, projectPath?: string): void {
    for (const probe of this.probes) if (probe.options.pluginId === pluginId && (!projectPath || probe.options.projectPath === projectPath)) probe.cancelled = true;
    for (const [key, entry] of this.entries) if (entry.options.pluginId === pluginId && (!projectPath || entry.options.projectPath === projectPath)) this.cancel(key);
  }
  private read(projectId: string, id: string): Entry {
    const entry = [...this.entries.values()].find(item => item.request.projectId === projectId && item.request.id === id);
    if (!entry || entry.outcome) throw new SecretUnlockError("cancelled");
    return entry;
  }
  private finish(entry: Entry, outcome: Outcome): void {
    if (entry.outcome) return;
    entry.timer.dispose();
    entry.endWait();
    entry.outcome = outcome;
    entry.finish(outcome);
    // Polling must see cancellation rather than silently recreating the dialog.
    const timer = setTimeout(() => this.cancel(entry.options.key), this.ttlMs);
    timer.unref();
    entry.timer = { dispose: () => clearTimeout(timer) };
  }
}

export class SecretUnlockError extends Error {
  readonly statusCode = 410;
  readonly code: "cancelled" | "expired";
  constructor(code: "cancelled" | "expired") {
    super(code === "expired" ? "凭据解锁等待已超时。" : "凭据解锁已取消。");
    this.code = code;
  }
}

declare global { var __pinorySecretUnlocks: SecretUnlockRequests | undefined; }
export function configureSecretUnlocks(requests: SecretUnlockRequests): void { globalThis.__pinorySecretUnlocks = requests; }
export function secretUnlocks(): SecretUnlockRequests {
  if (!globalThis.__pinorySecretUnlocks) throw new Error("Secret unlock service is unavailable");
  return globalThis.__pinorySecretUnlocks;
}
