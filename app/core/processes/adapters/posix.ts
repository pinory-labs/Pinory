import { basename } from "node:path";
import type { ProcessTarget, ProcessUsage } from "../types.ts";
import { OwnedProcessAdapter } from "./owned.ts";
import { processCommand, type ProcessCommand } from "./command.ts";

export class PosixProcessSampler {
  private pending?: Promise<PosixProcessTable>;
  private readonly run: ProcessCommand;
  constructor(run: ProcessCommand) { this.run = run; }
  sample() {
    return this.pending ??= this.run("ps", ["-axo", "pid=,ppid=,rss=,time=,comm="])
      .then(stdout => new PosixProcessTable(stdout))
      .finally(() => { this.pending = undefined; });
  }
}

/** Linux and macOS share the POSIX ps fields and process-group lifecycle. */
export class PosixProcessAdapter extends OwnedProcessAdapter {
  readonly namespace = "host" as const;
  readonly pid: number | undefined;
  private readonly shared: boolean;
  private readonly sampler: PosixProcessSampler;
  constructor(target: Extract<ProcessTarget, { kind: "native" }>, stop: () => Promise<void>, sampler = new PosixProcessSampler(processCommand)) {
    super(stop); this.pid = target.pid; this.shared = target.sharedWithOtherWorkers === true; this.sampler = sampler;
  }
  async inspect(): Promise<ProcessUsage> {
    if (!this.pid || !Number.isSafeInteger(this.pid) || this.pid <= 0) throw new Error("进程尚未提供系统 PID");
    const usage = (await this.sampler.sample()).inspect(this.pid);
    return { ...usage, ...(this.shared ? { sharedWithOtherWorkers: true } : {}) };
  }
}

export function parsePosixProcessTable(stdout: string, pid: number): ProcessUsage {
  return new PosixProcessTable(stdout).inspect(pid);
}

type Row = { pid: number; parentPid: number; name: string; rssBytes: number; cpuTimeMs: number };
class PosixProcessTable {
  private readonly rows = new Map<number, Row>();
  private readonly children = new Map<number, Row[]>();
  constructor(stdout: string) {
    for (const line of stdout.trim().split("\n")) {
      if (!line.trim()) continue;
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s+(.+?)\s*$/.exec(line);
      if (!match) throw new Error("无法解析系统进程占用");
      const row = { pid: Number(match[1]), parentPid: Number(match[2]), name: basename(match[8]!), rssBytes: Number(match[3]) * 1024,
        cpuTimeMs: (Number(match[4] ?? 0) * 86400 + Number(match[5] ?? 0) * 3600 + Number(match[6]) * 60 + Number(match[7])) * 1000 };
      this.rows.set(row.pid, row);
      const children = this.children.get(row.parentPid) ?? [];
      children.push(row);
      this.children.set(row.parentPid, children);
    }
  }

  inspect(pid: number): ProcessUsage {
    const root = this.rows.get(pid);
    if (!root) return { state: "exited", scope: "task-tree" };
    const queue = [root], seen = new Set<number>(), processes: Row[] = [];
    let rssBytes = 0, cpuTimeMs = 0;
    for (const row of queue) {
      if (seen.has(row.pid)) continue;
      seen.add(row.pid); rssBytes += row.rssBytes; cpuTimeMs += row.cpuTimeMs;
      if (processes.length < 200) processes.push(row);
      for (const child of this.children.get(row.pid) ?? []) queue.push(child);
    }
    return { state: "running", scope: "task-tree", rootPid: pid, rssBytes, cpuTimeMs, processes,
      totalProcesses: seen.size, truncated: seen.size > processes.length };
  }
}
