import { basename } from "node:path";
import type { ProcessTarget, ProcessUsage } from "../types.ts";
import { OwnedProcessAdapter } from "./owned.ts";
import { processCommand, type ProcessCommand } from "./command.ts";

/** Linux and macOS share the POSIX ps fields and process-group lifecycle. */
export class PosixProcessAdapter extends OwnedProcessAdapter {
  readonly namespace = "host" as const;
  readonly pid: number | undefined;
  private readonly shared: boolean;
  private readonly run: ProcessCommand;
  constructor(target: Extract<ProcessTarget, { kind: "native" }>, stop: () => Promise<void>, run: ProcessCommand = processCommand) {
    super(stop); this.pid = target.pid; this.shared = target.sharedWithOtherWorkers === true; this.run = run;
  }
  async inspect(): Promise<ProcessUsage> {
    if (!this.pid || !Number.isSafeInteger(this.pid) || this.pid <= 0) throw new Error("进程尚未提供系统 PID");
    const stdout = await this.run("ps", ["-axo", "pid=,ppid=,rss=,time=,comm="]);
    const usage = parsePosixProcessTable(stdout, this.pid);
    return { ...usage, ...(this.shared ? { sharedWithOtherWorkers: true } : {}) };
  }
}

export function parsePosixProcessTable(stdout: string, pid: number): ProcessUsage {
  type Row = NonNullable<ProcessUsage["processes"]>[number];
  const rows: Row[] = [];
  for (const line of stdout.trim().split("\n").filter(line => line.trim())) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s+(.+?)\s*$/.exec(line);
    if (!match) throw new Error("无法解析系统进程占用");
    rows.push({ pid: Number(match[1]), parentPid: Number(match[2]), name: basename(match[8]!), rssBytes: Number(match[3]) * 1024,
      cpuTimeMs: (Number(match[4] ?? 0) * 86400 + Number(match[5] ?? 0) * 3600 + Number(match[6]) * 60 + Number(match[7])) * 1000 });
  }
  const root = rows.find(row => row.pid === pid), parents = new Map<number, Row[]>();
  for (const row of rows) { const list = parents.get(row.parentPid!) ?? []; list.push(row); parents.set(row.parentPid!, list); }
  const queue = root ? [root] : [], seen = new Set<number>(), owned: Row[] = [];
  for (const row of queue) {
    if (seen.has(row.pid)) continue;
    seen.add(row.pid); owned.push(row); queue.push(...parents.get(row.pid) ?? []);
  }
  return root ? { state: "running", scope: "task-tree", rssBytes: owned.reduce((sum, row) => sum + row.rssBytes!, 0),
    cpuTimeMs: owned.reduce((sum, row) => sum + row.cpuTimeMs!, 0), processes: owned.slice(0, 200), totalProcesses: owned.length, truncated: owned.length > 200 }
    : { state: "exited", scope: "task-tree" };
}
