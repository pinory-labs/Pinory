import { reaction, type IReactionOptions, type IReactionPublic } from "mobx";

/** Owns one workspace's effects. Construction performs no network or DOM subscription. */
export class WorkspaceLifecycle {
  private starts: Array<() => void | (() => void)> = [];
  private cleanups: Array<() => void> = [];
  private frames = new Map<number, () => void>();
  private controller = new AbortController();
  private connected = false;
  private disposed = false;

  fetch: typeof fetch = async (input, init) => {
    this.controller.signal.throwIfAborted();
    const incoming = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return globalThis.fetch(input, { ...init, signal: incoming
      ? AbortSignal.any([this.controller.signal, incoming]) : this.controller.signal });
  };
  cleanup = (dispose: () => void) => {
    if (this.disposed) dispose();
    else this.cleanups.push(dispose);
  };
  start = (connect: () => void | (() => void)) => {
    if (this.connected || this.disposed) throw new Error("Workspace lifetime already started");
    this.starts.push(connect);
  };
  react<T>(read: () => T, update: (value: T, previous: T | undefined, reaction: IReactionPublic) => void, immediate = false) {
    this.start(() => reaction(read, update, { fireImmediately: immediate } as IReactionOptions<T, false>));
  }
  connect = () => {
    if (this.disposed || this.connected) throw new Error("Workspace lifetime already started");
    this.connected = true;
    try {
      for (const start of this.starts) {
        const dispose = start();
        if (dispose) this.cleanup(dispose);
        if (this.disposed) break;
      }
    } catch (error) {
      try { this.dispose(); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], "Workspace startup failed"); }
      throw error;
    }
  };
  afterRender = <T = void>(action?: () => T): Promise<T | undefined> => new Promise((resolve, reject) => {
    if (this.disposed) { resolve(undefined); return; }
    const id = window.requestAnimationFrame(() => {
      this.frames.delete(id);
      try { resolve(this.disposed ? undefined : action?.()); } catch (error) { reject(error); }
    });
    this.frames.set(id, () => resolve(undefined));
  });
  dispose = () => {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.abort();
    for (const [id, resolve] of this.frames) { window.cancelAnimationFrame(id); resolve(); }
    this.frames.clear();
    const cleanups = this.cleanups.reverse();
    this.cleanups = []; this.starts = [];
    const errors: unknown[] = [];
    for (const cleanup of cleanups) {
      try { cleanup(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Workspace cleanup failed");
  };
}
