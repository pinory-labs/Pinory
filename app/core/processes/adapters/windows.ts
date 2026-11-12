import type { ProcessTarget, ProcessUsage } from "../types.ts";
import { OwnedProcessAdapter } from "./owned.ts";
import { processCommand, type ProcessCommand } from "./command.ts";

export class WindowsProcessAdapter extends OwnedProcessAdapter {
  readonly namespace = "host" as const;
  readonly pid: number | undefined;
  private readonly shared: boolean;
  private readonly run: ProcessCommand;
  constructor(target: Extract<ProcessTarget, { kind: "native" }>, stop: () => Promise<void>, run: ProcessCommand = processCommand) {
    super(stop); this.pid = target.pid; this.shared = target.sharedWithOtherWorkers === true; this.run = run;
  }
  async inspect(): Promise<ProcessUsage> {
    const pid = this.pid;
    if (!pid || !Number.isSafeInteger(pid) || pid <= 0) throw new Error("进程尚未提供系统 PID");
    // One CIM snapshot for the owned tree. Creation times reject stale parent
    // references after PID reuse. Arguments/environment are never requested.
    const script = `$ErrorActionPreference='Stop';$rows=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,WorkingSetSize,KernelModeTime,UserModeTime);$root=$rows|Where-Object ProcessId -eq ${pid};if(!$root){'{"state":"exited","scope":"task-tree"}';exit};$byParent=@{};foreach($p in $rows){$key=[int]$p.ParentProcessId;if(!$byParent.ContainsKey($key)){$byParent[$key]=[System.Collections.Generic.List[object]]::new()};$byParent[$key].Add($p)};$queue=[System.Collections.Generic.Queue[object]]::new();$queue.Enqueue($root);$seen=[System.Collections.Generic.HashSet[int]]::new();$owned=[System.Collections.Generic.List[object]]::new();while($queue.Count){$p=$queue.Dequeue();if(!$seen.Add([int]$p.ProcessId)){continue};$owned.Add($p);foreach($c in $byParent[[int]$p.ProcessId]){if($c.CreationDate -ge $p.CreationDate){$queue.Enqueue($c)}}};$rss=0.0;$cpu=0.0;$out=@(foreach($p in $owned){$r=[double]$p.WorkingSetSize;$c=([double]$p.KernelModeTime+[double]$p.UserModeTime)/10000;$rss+=$r;$cpu+=$c;@{pid=[int]$p.ProcessId;parentPid=[int]$p.ParentProcessId;name=$p.Name;rssBytes=$r;cpuTimeMs=$c}});@{state='running';scope='task-tree';rssBytes=$rss;cpuTimeMs=$cpu;processes=@($out|Select-Object -First 200);totalProcesses=$out.Count;truncated=($out.Count -gt 200)}|ConvertTo-Json -Compress -Depth 4`;
    const usage: ProcessUsage = JSON.parse((await this.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script])).trim());
    return { ...usage, ...(this.shared ? { sharedWithOtherWorkers: true } : {}) };
  }
}
