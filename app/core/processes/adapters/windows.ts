import type { ProcessTarget, ProcessUsage } from "../types.ts";
import { OwnedProcessAdapter } from "./owned.ts";
import type { ProcessCommand } from "./command.ts";

type Row = { pid: number; parentPid: number; created: string; name: string; rssBytes: number; cpuTimeMs: number };
const query = `$ErrorActionPreference='Stop';$processes=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,WorkingSetSize,KernelModeTime,UserModeTime
$rows=foreach($p in $processes){
  if($p.CreationDate){@{pid=[int]$p.ProcessId;parentPid=[int]$p.ParentProcessId;created=$p.CreationDate.ToUniversalTime().ToString('o');
  name=$p.Name;rssBytes=[double]$p.WorkingSetSize;cpuTimeMs=([double]$p.KernelModeTime+[double]$p.UserModeTime)/10000}}
};ConvertTo-Json -InputObject @($rows) -Compress -Depth 3`;

class WindowsProcessTable {
  private readonly rows = new Map<number, Row>();
  private readonly children = new Map<number, Row[]>();
  constructor(rows: Row[]) {
    for (const row of rows) {
      this.rows.set(row.pid, row);
      const children = this.children.get(row.parentPid);
      if (children) children.push(row); else this.children.set(row.parentPid, [row]);
    }
  }
  inspect(pid: number, created?: string): { created?: string; usage: ProcessUsage } {
    const root = this.rows.get(pid);
    if (!root || created !== undefined && root.created !== created) return { usage: { state: "exited", scope: "task-tree" } };
    const processes: NonNullable<ProcessUsage["processes"]> = [];
    const seen = new Set<number>(), pending = [root];
    let rssBytes = 0, cpuTimeMs = 0;
    for (let i = 0; i < pending.length; i++) {
      const row = pending[i]!;
      if (seen.has(row.pid)) continue;
      seen.add(row.pid);
      rssBytes += row.rssBytes; cpuTimeMs += row.cpuTimeMs;
      if (processes.length < 200) processes.push({ pid: row.pid, parentPid: row.parentPid, name: row.name, rssBytes: row.rssBytes, cpuTimeMs: row.cpuTimeMs });
      // Stale parents can refer to an older process with the same PID.
      for (const child of this.children.get(row.pid) ?? []) if (child.created >= row.created) pending.push(child);
    }
    return { created: root.created, usage: { state: "running", scope: "task-tree", rootPid: root.pid, rssBytes, cpuTimeMs, processes,
      totalProcesses: seen.size, truncated: seen.size > processes.length } };
  }
}

/** Concurrent owners share a CIM read; no whole-system table persists between reads. */
export class WindowsProcessSampler {
  private readonly run: ProcessCommand;
  private pending?: Promise<WindowsProcessTable>;
  constructor(run: ProcessCommand) { this.run = run; }
  sample() {
    // Cold CIM startup on Windows can take longer than a normal native command.
    return this.pending ??= this.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], 18_000)
      .then(text => {
        const rows: unknown = JSON.parse(text.trim());
        if (!Array.isArray(rows) || rows.some(row => !Number.isSafeInteger(row?.pid) || !Number.isSafeInteger(row?.parentPid)
          || typeof row?.created !== "string" || typeof row?.name !== "string" || !Number.isFinite(row?.rssBytes) || !Number.isFinite(row?.cpuTimeMs))) {
          throw new Error("无法解析系统进程信息");
        }
        return new WindowsProcessTable(rows);
      }).finally(() => { this.pending = undefined; });
  }
}

export class WindowsProcessAdapter extends OwnedProcessAdapter {
  readonly namespace = "host" as const;
  readonly pid: number | undefined;
  private readonly shared: boolean;
  private readonly sampler: WindowsProcessSampler;
  private creation?: string;
  constructor(target: Extract<ProcessTarget, { kind: "native" }>, stop: () => Promise<void>, sampler: WindowsProcessSampler) {
    super(stop); this.pid = target.pid; this.shared = target.sharedWithOtherWorkers === true; this.sampler = sampler;
  }
  async inspect(): Promise<ProcessUsage> {
    const pid = this.pid;
    if (!pid || !Number.isSafeInteger(pid) || pid <= 0) throw new Error("进程尚未提供系统 PID");
    const { created, usage } = (await this.sampler.sample()).inspect(pid, this.creation);
    this.creation ??= created;
    return { ...usage, ...(this.shared ? { sharedWithOtherWorkers: true } : {}) };
  }
}
