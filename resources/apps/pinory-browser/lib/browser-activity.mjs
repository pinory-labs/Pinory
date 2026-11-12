import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";

export const browserIdleMs = 5 * 60 * 1000;

// One deadline per physical browser. Activity follows async tool/workflow calls;
// passive panel refreshes can borrow a browser without extending its deadline.
export class BrowserActivity {
  constructor(expire, { idleMs = browserIdleMs, onError = () => {}, now = () => performance.now() } = {}) {
    this.expire = expire;
    this.idleMs = idleMs;
    this.onError = onError;
    this.now = now;
    this.states = new WeakMap();
    this.scopes = new AsyncLocalStorage();
  }

  track(browser) {
    let state = this.states.get(browser);
    if (!state) {
      state = { browser, active: 0, lastUsed: Date.now(), deadline: this.now() + this.idleMs, timer: null, disposed: false };
      this.states.set(browser, state);
      this.schedule(state);
    }
    return state;
  }

  observe(browser) {
    const state = this.track(browser), scope = this.scopes.getStore();
    if (scope?.open && state.expiring) throw Object.assign(new Error("浏览器正在闲置退出，请待退出后重新启动；任务未自动重放。"), { code: "BROWSER_SESSION_CLOSING" });
    if (scope?.open && !scope.leases.has(state)) scope.leases.set(state, this.retain(browser, scope.touch));
  }

  retain(browser, touch = true) {
    const state = this.track(browser);
    if (state.disposed) return () => {};
    clearTimeout(state.timer); state.timer = null;
    state.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.active--;
      if (touch) this.markUsed(state);
      this.schedule(state);
    };
  }

  touch(browser) {
    const state = this.track(browser);
    this.markUsed(state);
    this.schedule(state);
  }

  markUsed(state) {
    state.lastUsed = Date.now();
    state.deadline = this.now() + this.idleMs;
  }

  snapshot(browser) {
    const state = this.states.get(browser);
    if (!state || state.disposed) return;
    return {
      idleTimeoutMs: this.idleMs,
      activeOperations: state.active,
      lastActivityAt: new Date(state.lastUsed).toISOString(),
      idleForMs: state.active ? 0 : Math.max(0, this.idleMs - (state.deadline - this.now())),
      closing: Boolean(state.expiring)
    };
  }

  async run(operation, { touch = true } = {}) {
    const scope = { open: true, touch, leases: new Map() };
    return this.scopes.run(scope, async () => {
      try { return await operation(); }
      finally {
        scope.open = false;
        for (const release of scope.leases.values()) release();
        scope.leases.clear();
      }
    });
  }

  forget(browser) {
    const state = this.states.get(browser);
    if (!state) return;
    state.disposed = true;
    clearTimeout(state.timer); state.timer = null;
  }

  schedule(state) {
    clearTimeout(state.timer); state.timer = null;
    if (state.disposed || state.active || state.expiring) return;
    // Timer delays are approximate. Keep one monotonic deadline, and rearm on
    // an early wakeup instead of silently losing the only cleanup callback.
    // Teardown must not inherit the request's AsyncLocalStorage activity scope.
    state.timer = this.scopes.exit(() => setTimeout(() => {
      state.timer = null;
      if (state.disposed || state.active) return;
      // No polling or project scans. Cleanup owns retries once stopping begins.
      Promise.resolve().then(() => {
        if (state.disposed || state.active || state.expiring) return;
        if (this.now() < state.deadline) { this.schedule(state); return; }
        state.expiring = true;
        return this.expire(state.browser);
      }).catch(this.onError);
    }, Math.max(1, Math.ceil(state.deadline - this.now()))));
    state.timer.unref?.();
  }
}
