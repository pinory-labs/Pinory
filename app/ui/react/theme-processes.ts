import { workspaceProcessesEndpoint, type WorkspaceProcess, type WorkspaceProcessSample } from "../../shared/workspace-processes";
import type { ThemeProcessSample, ThemeProcessState } from "../../../sdk/theme/theme-sdk-v1";

const refreshMs = 3000;

type ProcessList = { processes: WorkspaceProcess[]; nextCursor?: string };
type Sample = ThemeProcessSample;

function groupsFor(rows: WorkspaceProcess[]) {
  const groups = new Map<string, WorkspaceProcess[]>();
  for (const row of rows) {
    const key = row.sharedGroupId ?? row.id;
    const members = groups.get(key) ?? [];
    members.push(row);
    groups.set(key, members);
  }
  return groups;
}

function sampleId(key: string, members: WorkspaceProcess[]) {
  return members.find(row => row.id === key)?.id ?? members[0]!.id;
}

function mergeSample(before: Sample | undefined, sample: WorkspaceProcessSample): Sample {
  const delta = sample.sampledAt - (before?.sampledAt ?? sample.sampledAt);
  const comparable = before?.id === sample.id && !!sample.membership && before.membership === sample.membership;
  const percent = (last?: number, next?: number) => last !== undefined && next !== undefined && next >= last && delta > 0
    ? (next - last) * 100 / delta : undefined;
  const cpu = !comparable ? undefined : delta === 0 ? before?.cpu : percent(before?.cpuTimeMs, sample.cpuTimeMs);
  const childCpu: { pid: number; percent: number }[] = [];
  if (before?.id === sample.id && sample.children && before.children) {
    const previous = new Map(before.children.map(row => [row.pid, row]));
    for (const row of sample.children) {
      const last = previous.get(row.pid);
      if (!last || last.parentPid !== row.parentPid || last.name !== row.name) continue;
      const oldUsage = before.childCpu?.find(item => item.pid === row.pid)?.percent;
      const usage = delta === 0 ? oldUsage : percent(last.cpuTimeMs, row.cpuTimeMs);
      if (usage !== undefined) childCpu.push({ pid: row.pid, percent: usage });
    }
  }
  return { ...sample, cpu, childCpu };
}

async function request<T>(url: URL, signal: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store", credentials: "same-origin",
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  if (!response.ok) throw Object.assign(new Error("Workspace process request failed"), { status: response.status });
  return response.json() as Promise<T>;
}

/** Keeps process data scoped to one active project and polls only while its theme view is open. */
export class ThemeProcesses {
  readonly projectId: string;
  private readonly listeners = new Set<() => void>();
  private data: ThemeProcessState = {
    open: false, hostPanel: false, loading: false, sampled: false, failed: false, stopFailed: false,
    processes: [], samples: [], expanded: [], paged: false,
  };
  private lifetime?: AbortController;
  private requestController?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private again = false;
  private disposed = false;

  constructor(projectId: string) {
    this.projectId = projectId;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.data;

  private emit() {
    for (const listener of this.listeners) listener();
  }

  snapshot() {
    return this.data;
  }

  open(presentation: "host" | "theme" = "theme") {
    if (this.disposed) return false;
    if (this.data.open) {
      if (presentation !== "host" || this.data.hostPanel) return false;
      this.data = { ...this.data, hostPanel: true };
      this.emit();
      return true;
    }
    this.lifetime = new AbortController();
    document.addEventListener("visibilitychange", this.visibility);
    this.data = { ...this.data, open: true, hostPanel: presentation === "host", loading: true, failed: false, stopFailed: false };
    this.emit();
    this.read();
    return true;
  }

  close() {
    if (!this.data.open) return false;
    this.data = { ...this.data, open: false, hostPanel: false, loading: false, pendingStop: undefined };
    this.clearWork();
    document.removeEventListener("visibilitychange", this.visibility);
    this.emit();
    return true;
  }

  toggle(id: string) {
    if (!this.data.open || !groupsFor(this.data.processes).has(id)) return false;
    const expanded = new Set(this.data.expanded);
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    this.data = { ...this.data, expanded: [...expanded] };
    this.emit();
    this.read(true);
    return true;
  }

  next() {
    if (!this.data.open || !this.data.nextCursor) return false;
    this.data = { ...this.data, loading: true, failed: false, paged: true };
    this.clearRequest();
    this.read(true, this.data.nextCursor);
    return true;
  }

  first() {
    if (!this.data.open || !this.nextCursorInUse) return false;
    this.data = { ...this.data, loading: true, failed: false, nextCursor: undefined, paged: false };
    this.clearRequest();
    this.read(true, undefined);
    return true;
  }

  private cursor?: string;
  private get nextCursorInUse() { return this.cursor !== undefined; }

  async stop(id: string) {
    const owner = this.lifetime;
    if (!owner || owner.signal.aborted || !this.data.processes.some(row => row.id === id) || this.data.pendingStop) return false;
    this.data = { ...this.data, pendingStop: id, stopFailed: false };
    this.emit();
    const url = new URL(workspaceProcessesEndpoint, location.origin);
    url.searchParams.set("projectId", this.projectId);
    try {
      await request(url, AbortSignal.any([owner.signal, AbortSignal.timeout(30_000)]), { action: "stop", id, cancelActive: true });
      if (owner.signal.aborted) return false;
      this.data = { ...this.data, processes: this.data.processes.filter(row => row.id !== id), pendingStop: undefined };
      this.emit();
      this.read(true);
      return true;
    } catch (error) {
      if (!owner.signal.aborted) {
        const alreadyStopped = (error as { status?: number }).status === 404;
        this.data = { ...this.data, processes: alreadyStopped
          ? this.data.processes.filter(row => row.id !== id) : this.data.processes,
          pendingStop: undefined, stopFailed: !alreadyStopped };
        this.emit();
        if (alreadyStopped) this.read(true);
      }
      return !owner.signal.aborted && (error as { status?: number }).status === 404;
    }
  }

  release() {
    this.close();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.clearWork();
    this.data = { ...this.data, open: false, hostPanel: false, loading: false, pendingStop: undefined };
    document.removeEventListener("visibilitychange", this.visibility);
  }

  private readonly visibility = () => {
    if (document.visibilityState === "hidden") this.clearRequest();
    else if (this.data.open) this.read();
  };

  private clearRequest() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.requestController?.abort();
    this.requestController = undefined;
    this.again = false;
  }

  private clearWork() {
    this.clearRequest();
    this.lifetime?.abort();
    this.lifetime = undefined;
  }

  private read(supersede = false, cursor = this.cursor) {
    const owner = this.lifetime;
    if (!owner || owner.signal.aborted || this.disposed || document.visibilityState === "hidden") return;
    clearTimeout(this.timer);
    if (this.requestController) {
      this.again = true;
      if (supersede) this.requestController.abort();
      return;
    }
    const current = new AbortController();
    this.requestController = current;
    const signal = AbortSignal.any([owner.signal, current.signal, AbortSignal.timeout(30_000)]);
    const url = new URL(workspaceProcessesEndpoint, location.origin);
    url.searchParams.set("projectId", this.projectId);
    if (cursor) url.searchParams.set("cursor", cursor);
    const sampleUrl = new URL(url);
    sampleUrl.searchParams.delete("cursor");
    void (async () => {
      try {
        const next = await request<ProcessList>(url, signal);
        if (signal.aborted) return;
        this.cursor = cursor;
        const groups = groupsFor(next.processes);
        const live = new Set(groups.keys());
        const expanded = this.data.expanded.filter(key => live.has(key));
        const ids = [...groups].map(([key, members]) => sampleId(key, members));
        const expandedIds = [...groups].filter(([key]) => expanded.includes(key)).map(([key, members]) => sampleId(key, members));
        const result = ids.length ? await request<{ samples: WorkspaceProcessSample[] }>(sampleUrl, signal,
          { action: "sample", ids, expanded: expandedIds }) : { samples: [] };
        if (signal.aborted) return;
        const previous = new Map(this.data.samples.map(item => [item.id, item]));
        this.data = {
          ...this.data, processes: next.processes, nextCursor: next.nextCursor, expanded,
          samples: result.samples.map(sample => mergeSample(previous.get(sample.id), sample)),
          loading: false, sampled: true, failed: false,
        };
        this.emit();
      } catch (error) {
        if (owner.signal.aborted || current.signal.aborted) return;
        if (cursor && (error as { status?: number }).status === 409) {
          this.cursor = undefined;
          this.data = { ...this.data, nextCursor: undefined, paged: false, loading: true };
          this.emit();
          this.again = true;
        } else {
          this.data = { ...this.data, loading: false, failed: true };
          this.emit();
        }
      } finally {
        if (this.requestController === current) this.requestController = undefined;
        if (!owner.signal.aborted && this.data.open && document.visibilityState !== "hidden") {
          if (this.again) {
            this.again = false;
            queueMicrotask(() => this.read());
          } else this.timer = setTimeout(() => this.read(), refreshMs);
        }
      }
    })();
  }
}
