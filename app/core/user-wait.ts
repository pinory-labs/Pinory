import { AsyncLocalStorage } from "node:async_hooks";
import { currentSecurityContext } from "./security/context.ts";
import { pathKey } from "./path-utils.ts";

export const DEFAULT_USER_WAIT_MS = 60_000;
export type UserWaitOptions = { timeoutMs?: number | null; signal?: AbortSignal };
type Identity = { projectDir: string; sessionId?: string };
type Observer = { count: number; changed: (waiting: boolean) => void; parent?: Observer };
const observers = new AsyncLocalStorage<Observer>();
const waits = new Set<{ identity?: Identity; cancel?: () => void }>();
const listeners = new Set<() => void>();

/** null means wait until answered or cancelled. Execution deadlines are separate. */
export function userWaitTimeout(value: number | null | undefined = DEFAULT_USER_WAIT_MS): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) throw new Error("timeoutMs must be a positive integer or null");
  return value;
}

export class UserWaitError extends Error {
  readonly statusCode = 410;
  readonly code: "cancelled" | "expired";
  constructor(code: "cancelled" | "expired") {
    super(code === "expired" ? "等待用户响应已超时。" : "等待用户响应已取消。");
    this.name = "UserWaitError";
    this.code = code;
  }
}

/** Hold the invoking operation, never the whole project or another conversation. */
export function beginUserWait(identity: Identity | undefined = currentSecurityContext(), cancel?: () => void): () => void {
  const wait = { identity, cancel }, chain: Observer[] = [];
  for (let observer = observers.getStore(); observer; observer = observer.parent) chain.push(observer);
  waits.add(wait);
  for (const observer of chain) if (++observer.count === 1) observer.changed(true);
  for (const listener of listeners) listener();
  return () => {
    if (!waits.delete(wait)) return;
    for (const observer of chain) if (--observer.count === 0) observer.changed(false);
    for (const listener of listeners) listener();
  };
}

export function observeUserWait<T>(changed: (waiting: boolean) => void, run: () => T): T {
  return observers.run({ count: 0, changed, parent: observers.getStore() }, run);
}

export function cancelUserWaits(identity: { projectDir?: string; sessionId: string }): void {
  for (const wait of [...waits]) if (wait.identity?.sessionId === identity.sessionId &&
    (!identity.projectDir || pathKey(wait.identity.projectDir) === pathKey(identity.projectDir))) wait.cancel?.();
}

export function hasUserWait(identity: { projectDir: string; sessionId: string }): boolean {
  for (const wait of waits) if (wait.identity?.sessionId === identity.sessionId &&
    pathKey(wait.identity.projectDir) === pathKey(identity.projectDir)) return true;
  return false;
}

/** Execution time excludes time spent waiting for a human. */
export function activeTimer(callback: () => void, timeoutMs: number | null, identity: Identity | undefined = currentSecurityContext()) {
  const observer = observers.getStore();
  let remaining = timeoutMs, started = 0, timer: NodeJS.Timeout | undefined, remoteWaiting = false, stopped = false;
  const update = () => {
    if (timer) { clearTimeout(timer); timer = undefined; remaining! -= performance.now() - started; }
    if (stopped || remaining === null) return;
    const waiting = remoteWaiting || Boolean(observer?.count) || identity?.sessionId &&
      hasUserWait({ projectDir: identity.projectDir, sessionId: identity.sessionId });
    if (!waiting) { started = performance.now(); timer = setTimeout(() => { dispose(); callback(); }, Math.max(0, remaining)); }
  };
  const dispose = () => { stopped = true; if (timer) clearTimeout(timer); listeners.delete(update); };
  listeners.add(update); update();
  return { dispose, waiting(value: boolean) { remoteWaiting = value; update(); } };
}

export function userWaitDeadline(timeoutMs: number | null | undefined, expire: () => void) {
  const duration = userWaitTimeout(timeoutMs);
  const timer = duration === null ? undefined : setTimeout(expire, duration);
  return { expiresAt: duration === null ? null : new Date(Date.now() + duration).toISOString(), dispose: () => { if (timer) clearTimeout(timer); } };
}

/** Abort-aware execution budget. Human response deadlines are owned by the request. */
export async function withExecutionDeadline<T>(timeoutMs: number, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  combined.throwIfAborted();
  const timer = activeTimer(() => controller.abort(new ExecutionTimeoutError(timeoutMs)), timeoutMs);
  let abort!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(combined.reason);
    combined.addEventListener("abort", abort, { once: true });
  });
  try { return await observeUserWait(waiting => timer.waiting(waiting), () => Promise.race([run(combined), cancelled])); }
  finally { timer.dispose(); combined.removeEventListener("abort", abort); }
}

export class ExecutionTimeoutError extends Error {
  constructor(timeoutMs: number) { super(`Execution timed out after ${timeoutMs} ms`); this.name = "ExecutionTimeoutError"; }
}
