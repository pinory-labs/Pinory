import { canonicalPath } from "./security/resources.ts";
import { AsyncLocalStorage } from "node:async_hooks";

type WorkLease = { project: string; signal: AbortSignal; release?: () => void };

/** Shared by foreground, extension Agent work and project-local branches. */
export class AgentWorkLimits {
  private readonly lease = new AsyncLocalStorage<WorkLease | undefined>();
  private active = new Map<string, number>();
  private waiting: Array<{ project: string; signal: AbortSignal; resolve: (release: () => void) => void; reject: (error: unknown) => void; abort: () => void }> = [];
  private globalLimit: number;
  private projectLimit: number;
  constructor(globalLimit = 4, projectLimit = 2) { this.globalLimit=globalLimit; this.projectLimit=projectLimit; }
  acquire(projectDir: string, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (this.waiting.length >= 128) return Promise.reject(new Error("Agent 工作队列已满，请稍后再试"));
    return new Promise((resolve, reject) => {
      const row = { project: canonicalPath(projectDir), signal, resolve, reject, abort: () => { this.waiting = this.waiting.filter(item => item !== row); reject(signal.reason); } };
      signal.addEventListener("abort", row.abort, { once: true }); this.waiting.push(row); this.pump();
    });
  }
  private pump() {
    let count = [...this.active.values()].reduce((a,b) => a+b, 0);
    for (const row of [...this.waiting]) {
      if (count >= this.globalLimit) break;
      if ((this.active.get(row.project) ?? 0) >= this.projectLimit) continue;
      this.waiting.splice(this.waiting.indexOf(row),1); row.signal.removeEventListener("abort",row.abort);
      this.active.set(row.project,(this.active.get(row.project)??0)+1); count++;
      let released = false;
      row.resolve(() => { if (released) return; released = true; const n = (this.active.get(row.project)??1)-1; if (n) this.active.set(row.project,n); else this.active.delete(row.project); this.pump(); });
    }
  }
  status() { return { running: [...this.active.values()].reduce((a,b)=>a+b,0), queued: this.waiting.length }; }
  /** Background work must never inherit the coordinator's releasable lease. */
  detached<T>(run: () => T): T { return this.lease.run(undefined, run); }
  async run<T>(projectDir: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    const value: WorkLease = { project: projectDir, signal, release: await this.acquire(projectDir, signal) };
    try { signal.throwIfAborted(); return await this.lease.run(value, run); }
    finally { value.release?.(); value.release = undefined; }
  }
  /** A coordinator waiting for collaborators must not occupy their capacity. */
  async yieldWhile<T>(run: () => Promise<T>): Promise<T> {
    const value = this.lease.getStore();
    if (!value?.release) return run();
    value.release(); value.release = undefined;
    try { return await this.lease.run(undefined, run); }
    finally { if (!value.signal.aborted) value.release = await this.acquire(value.project, value.signal); }
  }
}
export const agentWorkLimits = new AgentWorkLimits();
