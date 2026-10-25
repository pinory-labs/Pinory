import { canonicalPath } from "./security/resources.ts";

/** Shared by extension Agent work and cross-project branches; waiting owns no runtime. */
export class AgentWorkLimits {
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
}
export const agentWorkLimits = new AgentWorkLimits();
