import { createHash, randomUUID } from "node:crypto";
import { pathKey } from "./path-utils.ts";
import { SystemProcessAdapters } from "./processes/platform.ts";
import type { ProcessAdapter, ProcessAdapterProvider, ProcessControl, ProcessRegistration, ProcessUsage } from "./processes/types.ts";
import { workspaceProcessSampleLimit, type WorkspaceProcess, type WorkspaceProcessSample } from "../shared/workspace-processes.ts";

type Entry = ProcessRegistration & { id: string; startedAt: number; state: "running" | "stopping" | "stop_failed";
  adapter: ProcessAdapter; stopping?: Promise<void>; sampling?: Promise<{ usage: ProcessUsage; sampledAt: number }> };

/** One owner of process identity, inventory and lifecycle. OS/backend operations
 * are bound adapters. No timers, background scans or retained process history. */
export class ProcessManager {
  private readonly projects = new Map<string, Map<string, Entry>>();
  private readonly adapters: ProcessAdapterProvider;
  constructor(adapters: ProcessAdapterProvider = new SystemProcessAdapters()) { this.adapters = adapters; }

  register(options: ProcessRegistration): ProcessControl {
    // Bind before publishing: unsupported targets cannot leave a partial entry.
    const adapter = this.adapters.bind(options.target, () => entry.stop());
    const key = pathKey(options.projectDir);
    let entries = this.projects.get(key);
    if (!entries) { entries = new Map(); this.projects.set(key, entries); }
    const entry: Entry = { ...options, target: { ...options.target }, adapter, id: randomUUID(), startedAt: options.startedAt ?? Date.now(), state: "running" };
    entries.set(entry.id, entry);
    return {
      id: entry.id,
      update(patch) {
        if (entries!.get(entry.id) !== entry) return;
        // A runtime handle's target and project identity are immutable, including
        // at the JS boundary. Updates only supply owner metadata and callbacks.
        for (const field of ["kind", "label", "extension", "activity", "checkActivity", "stop", "background", "timeoutMs"] as const) {
          if (Object.prototype.hasOwnProperty.call(patch, field)) Object.assign(entry, { [field]: patch[field] });
        }
      },
      unregister: () => { if (entries!.get(entry.id) === entry) this.remove(entry); },
      cleanupFailed: () => { if (!entry.stopping) entry.state = "stop_failed"; },
    };
  }

  assert(projectDir: string, id: string): void { this.find(projectDir, id); }

  list(projectDir: string, options: { limit?: number; cursor?: string; extensionId?: string } = {}) {
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error("limit 必须是 1–200 的整数");
    const entries = [...(this.projects.get(pathKey(projectDir))?.values() ?? [])].filter(entry => !options.extensionId || entry.extension?.id === options.extensionId);
    const offset = options.cursor ? entries.findIndex(entry => entry.id === options.cursor) + 1 : 0;
    if (options.cursor && offset === 0) throw Object.assign(new Error("查询游标已失效，请重新列出进程"), { code: "PROCESS_CURSOR_NOT_FOUND" });
    const page = entries.slice(offset, offset + limit);
    return { processes: page.map(entry => this.snapshot(entry)), total: entries.length,
      ...(offset + page.length < entries.length ? { nextCursor: page.at(-1)!.id } : {}) };
  }

  async inspect(projectDir: string, id: string) {
    const entry = this.find(projectDir, id), value = this.snapshot(entry);
    if (!entry.adapter.inspect) return { ...value, usage: null, usageUnavailable: "此执行后端未提供占用采样" };
    const { usage } = await this.readUsage(entry);
    this.find(projectDir, id); // No replacement runtime after the original exits.
    return { ...value, usage };
  }

  workspaceList(projectDir: string, cursor?: string) {
    const page = this.list(projectDir, { cursor, limit: workspaceProcessSampleLimit });
    const entries = this.projects.get(pathKey(projectDir));
    const leaders = new Map<number, string>();
    for (const entry of entries?.values() ?? []) {
      const pid = this.sharedPid(entry);
      if (pid !== undefined && !leaders.has(pid)) leaders.set(pid, entry.id);
    }
    const processes = page.processes.map(({ activity, backend, pid, threadId, ...row }): WorkspaceProcess => {
      const entry = entries!.get(row.id)!;
      const sharedPid = this.sharedPid(entry);
      return { ...row, sessionId: entry.sessionId, timeoutMs: entry.timeoutMs,
        background: entry.background || !!activity.backgroundContexts || undefined,
        sharedGroupId: sharedPid === undefined ? undefined : leaders.get(sharedPid) };
    });
    return { ...page, processes };
  }

  async sampleWorkspace(projectDir: string, ids: readonly string[], expanded: ReadonlySet<string>, signal?: AbortSignal) {
    const results: WorkspaceProcessSample[] = [];
    const key = pathKey(projectDir);
    const entries = this.projects.get(key);
    const shared = new Set<number>();
    const sample = async (entry: Entry) => {
      if (signal?.aborted || !entry.adapter.inspect) return;
      try {
        const { usage, sampledAt } = await this.readUsage(entry);
        if (signal?.aborted || entries?.get(entry.id) !== entry || usage.state !== "running") return;
        const processes = usage.processes;
        const membership = processes && !usage.truncated && createHash("sha256")
          .update(processes.map(row => `${row.pid}:${row.parentPid}:${row.name}`).sort().join("\n")).digest("hex");
        const children = expanded.has(entry.id) ? processes?.filter(row => row.pid !== usage.rootPid)
          .map(({ pid, parentPid, name, rssBytes, cpuTimeMs }) => ({ pid, parentPid, name, rssBytes, cpuTimeMs })) : undefined;
        results.push({ id: entry.id, sampledAt, rssBytes: usage.rssBytes,
          cpuTimeMs: membership ? usage.cpuTimeMs : undefined, membership: membership || undefined,
          processCount: usage.totalProcesses, children, truncated: usage.truncated });
      } catch {
        // One unavailable sampler must not hide the rest of the inventory.
      }
    };
    const sampling: Promise<void>[] = [];
    for (const id of new Set(ids.slice(0, workspaceProcessSampleLimit))) {
      const entry = entries?.get(id);
      if (!entry) continue;
      const pid = this.sharedPid(entry);
      if (pid !== undefined) {
        if (shared.has(pid)) continue;
        shared.add(pid);
      }
      sampling.push(sample(entry));
    }
    await Promise.all(sampling);
    return results;
  }

  private sharedPid(entry: Entry) {
    return entry.target.kind === "native" && entry.target.sharedWithOtherWorkers ? entry.target.pid : undefined;
  }

  private readUsage(entry: Entry) {
    return entry.sampling ??= Promise.resolve().then(() => entry.adapter.inspect!())
      .then(usage => ({ usage, sampledAt: Date.now() })).finally(() => { entry.sampling = undefined; });
  }

  async stop(projectDir: string, id: string, cancelActive = false) {
    const entry = this.find(projectDir, id);
    const activity = !cancelActive && !entry.stopping && entry.checkActivity ? await entry.checkActivity() : entry.activity();
    this.find(projectDir, id);
    if (activity.busy && !cancelActive && !entry.stopping) return { id, status: "busy" as const, activity, requiresCancelActive: true };
    if (!entry.stopping) {
      entry.state = "stopping";
      // Publish coalescing before synchronous owner admission close. No new
      // request can slip between the idle check and starting retirement.
      let resolveStop!: () => void, rejectStop!: (error: unknown) => void;
      const stopped = new Promise<void>((resolve, reject) => { resolveStop = resolve; rejectStop = reject; });
      entry.stopping = stopped.then(() => this.remove(entry))
        .catch(error => { entry.state = "stop_failed"; entry.stopping = undefined; throw error; });
      try { void entry.adapter.stop().then(resolveStop, rejectStop); } catch (error) { rejectStop(error); }
    }
    await entry.stopping;
    return { id, status: "stopped" as const, cancelledActive: activity.busy };
  }

  private snapshot(entry: Entry) {
    return { id: entry.id, kind: entry.kind, label: entry.label, backend: entry.backend, namespace: entry.adapter.namespace,
      ...(entry.adapter.pid !== undefined ? { pid: entry.adapter.pid } : {}), ...(entry.threadId !== undefined ? { threadId: entry.threadId } : {}),
      ...(entry.extension ? { extension: { ...entry.extension } } : {}), startedAt: entry.startedAt, state: entry.state, activity: entry.activity() };
  }
  private find(projectDir: string, id: string): Entry {
    const entry = this.projects.get(pathKey(projectDir))?.get(id);
    if (!entry) throw Object.assign(new Error("进程标识已失效或不属于当前项目；请重新查询"), { code: "PROCESS_HANDLE_NOT_FOUND" });
    return entry;
  }
  private remove(entry: Entry): void {
    const key = pathKey(entry.projectDir), entries = this.projects.get(key);
    if (entries?.get(entry.id) !== entry) return;
    entries.delete(entry.id);
    if (!entries.size) this.projects.delete(key);
  }
}

// Independently bundled trusted tools and the server use the same host manager.
const shared = globalThis as typeof globalThis & { __pinoryProcessManager?: ProcessManager };
export const processManager = shared.__pinoryProcessManager ??= new ProcessManager();
