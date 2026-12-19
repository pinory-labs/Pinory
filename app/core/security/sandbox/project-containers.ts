import { createHash, randomUUID } from "node:crypto";
import { ProjectComputeGroups } from "./project-compute-group.ts";
import { botContainerRoot } from "./task-workspace.ts";
import { resolve } from "node:path";
import { projectRoot } from "../../paths.ts";
import { removeContainer } from "./container-cleanup.ts";
import { runContainerCommand, type RunContainerCommand } from "./container-command.ts";
import { holdContainerEngine, resolveContainerEngineAsync, type ContainerEngine } from "./container-engine.ts";
import { extensionDataStorageIdentity, extensionDataVolumeRoot } from "./extension-data-storage.ts";
import { RunnerUnavailableError } from "./types.ts";
import { isProjectTaskActive, registerProjectTaskActivityListener, suspendCurrentProjectTask, transitionProjectContainer } from "../../project-execution-gate.ts";
import { extensionDependencyStorage } from "./filesystem-capabilities.ts";
import { normalizeProjectResourceBudget, projectResourceBudgetArgs, projectResourceBudgetCreateArgs, projectResourceBudgetKey,
  type ProjectResourceBudget, type ProjectResourceBudgetProvider } from "./project-resource-budget.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 20);
export const PROJECT_CONTAINER_IDLE_STOP_MS = 30 * 60 * 1000;
const PROJECT_CONTAINER_IDLE_RETRY_MS = 5 * 60 * 1000;
export const PROJECT_CONTAINER_RUNNING_CHECK_MS = 60 * 1000;
// WSL must launch a Windows bridge process before Docker can answer an inspect.
const projectContainerInspectTimeout = (engine: ContainerEngine) => engine.distribution ? 15_000 : 5_000;
export const PROJECT_CONTAINER_READY_FILE = "/tmp/pinory-project-ready";
const projectContainerReadyCommand = `until test -f ${PROJECT_CONTAINER_READY_FILE}; do sleep 0.05; done`;
const installation = digest(projectRoot);
const managedNetworkPrefix = `pinory-${installation.slice(0, 8)}-`;
export const projectContainerNetworkName = `${managedNetworkPrefix}shared-net`;
export function projectExtensionDataLabels(project: string): { installation: string; project: string } {
  const normalized = process.platform === "win32" ? resolve(project).toLowerCase() : resolve(project);
  return { installation, project: digest(normalized) };
}
export function projectExtensionDataVolumeName(project: string): string {
  const labels = projectExtensionDataLabels(project);
  return `pinory-extension-data-${labels.installation.slice(0, 8)}-${labels.project}`;
}
export function projectContainerName(project: string): string {
  const labels = projectExtensionDataLabels(project);
  return `pinory-${labels.installation.slice(0, 8)}-${labels.project}`;
}
type DependencyVolume = { project: string; target: string; readOnly?: boolean };
type ContainerPoolPolicy = { dependencyVolume?: DependencyVolume | null; fixedResourceLimits?: boolean; sourceProject?:string };
type Entry = {
  key: string; project: string; runtime: ContainerEngine; name: string; dependencyVolume?: DependencyVolume; active: number; activeTasks: number; projectTaskActive: boolean; specificationHash: string; specification: string[]; network?: string;
  budget: ProjectResourceBudget; budgetKey: string; budgetApplied: boolean; budgetUpdate?: Promise<void>; fixedResourceLimits: boolean;
  ready: Promise<void>; running: boolean; runningCheckedAt: number; runningCheck?: Promise<boolean>; retiring?: Promise<void>; transition?: Promise<void>; idleStopping?: Promise<void>; idleTimer?: ReturnType<typeof setTimeout>;
  transitionTarget?: { specificationHash: string; runtimeHash: string }; idleWaiters: Array<() => void>;
  releaseEngine: () => void;
};
export type ContainerLease = { name: string; release(): void };
export type ContainerLeaseKind = "task" | "service";

/** One fixed outer environment per project; each execution's grant is enforced by its Supervisor policy. */
export class ProjectContainerPool {
  private entries = new Map<string, Entry>();
  // Only a live host-to-isolated transition proves that this generation has
  // no work yet. An empty pool after a restart alone proves nothing.
  private readonly unusedIsolation = new Set<string>();
  private readonly budgetChanges = new Map<string, Promise<void>>();
  private managedNetworkPreparation = new Map<string, Promise<void>>();
  private owner = randomUUID().slice(0, 8);
  private closed = false;
  private run: RunContainerCommand;
  private requiresPrivateDependencyStorage: (project: string) => boolean;
  private resourceBudgetProvider: ProjectResourceBudgetProvider;
  private groups?:ProjectComputeGroups;
  private readonly engineCpuCounts = new Map<string, Promise<number>>();
  private readonly unregisterTaskActivity: () => void;
  constructor(run: RunContainerCommand = runContainerCommand, options: {
    requiresPrivateDependencyStorage?: (project: string) => boolean;
    resourceBudgetProvider?: ProjectResourceBudgetProvider;
    idleStopMs?: number;
    runningCheckIntervalMs?: number;
  } = {}) {
    this.run = run;
    this.requiresPrivateDependencyStorage = options.requiresPrivateDependencyStorage
      ?? (project => extensionDependencyStorage(project) === "private-linux-volume");
    this.resourceBudgetProvider = options.resourceBudgetProvider ?? (() => undefined);
    this.unregisterTaskActivity = registerProjectTaskActivityListener((project, active) => {
      const entry = this.entries.get(projectKey(project));
      if (!entry) return;
      entry.projectTaskActive = active;
      if (active) this.clearIdleStop(entry);
      else this.scheduleIdleStop(entry);
    });
    this.idleStopMs = options.idleStopMs ?? PROJECT_CONTAINER_IDLE_STOP_MS;
    if (!Number.isFinite(this.idleStopMs) || this.idleStopMs < 0) throw new Error("Invalid project container idle timeout");
    this.runningCheckIntervalMs = options.runningCheckIntervalMs ?? PROJECT_CONTAINER_RUNNING_CHECK_MS;
    if (!Number.isFinite(this.runningCheckIntervalMs) || this.runningCheckIntervalMs < 0) throw new Error("Invalid project container health-check interval");
  }
  setResourceBudgetProvider(provider: ProjectResourceBudgetProvider): void {
    this.resourceBudgetProvider = provider;
    this.groups=new ProjectComputeGroups(provider);
  }

  /** Keep new leases behind a settings change, without draining existing work.
   * Only publish the local policy after the Docker engine accepts it. */
  async applyResourceBudget(project: string, budget: ProjectResourceBudget, commit: () => void, runtime?: ContainerEngine): Promise<void> {
    const key = projectKey(project);
    const desired = normalizeProjectResourceBudget(budget);
    const previous = this.budgetChanges.get(key);
    const change = (previous ?? Promise.resolve()).then(async () => {
      if(this.groups && runtime) {
        const sourceName=projectContainerName(project);
        await this.groups.change(runtime,sourceName,[sourceName,projectContainerName(botContainerRoot(project))],resolve(project),desired,commit);
        return;
      }
      const resident = await this.applyToExistingContainer(project, key, desired, runtime);
      try { commit(); }
      catch (error) {
        if (resident) resident.budgetApplied = false;
        throw error;
      }
    });
    const settled = change.then(() => {}, () => {});
    this.budgetChanges.set(key, settled);
    try { await change; }
    finally { if (this.budgetChanges.get(key) === settled) this.budgetChanges.delete(key); }
  }

  private async applyToExistingContainer(project: string, key: string, budget: ProjectResourceBudget, runtime?: ContainerEngine) {
    const refreshResident = async (entry: Entry) => {
      if (entry.fixedResourceLimits) return;
      await entry.ready;
      if (entry.budgetUpdate) await entry.budgetUpdate.catch(() => {});
      if (entry.retiring || this.entries.get(entry.key) !== entry) return;
      if (!entry.budgetApplied || entry.budgetKey !== projectResourceBudgetKey(budget)) {
        this.clearIdleStop(entry);
        try { await this.updateBudget(entry, budget); }
        catch (error) {
          // A timeout may have changed Docker even without an acknowledgement.
          // The next lease restores the last committed policy before starting work.
          entry.budgetApplied = false;
          throw error;
        }
        finally { this.scheduleIdleStop(entry); }
      }
      return entry;
    };
    const entry = this.entries.get(key);
    if (entry) return refreshResident(entry);
    if (!runtime) return;
    // A prior server may have left a running project container. Only inspect
    // on a policy change, and never create a container for an idle project.
    const name = projectContainerName(project), labels = projectExtensionDataLabels(project);
    const saved = await this.run(runtime, ["inspect", "--format",
      '{{index .Config.Labels "com.pinory.installation"}} {{index .Config.Labels "com.pinory.project"}}',
      name], projectContainerInspectTimeout(runtime));
    const appeared = this.entries.get(key);
    if (appeared) return refreshResident(appeared);
    if (!saved.timedOut && saved.code !== 0 && isMissingContainerResource(saved.stderr)) return;
    if (saved.code !== 0 || saved.timedOut)
      throw new RunnerUnavailableError("container", "无法检查已保存的项目环境：" + (saved.timedOut ? "引擎超时" : saved.stderr));
    if (saved.stdout?.trim() !== `${labels.installation} ${labels.project}`)
      throw new RunnerUnavailableError("container", "项目容器身份不匹配，拒绝修改资源上限");
    await this.writeBudget(runtime, name, budget);
  }

  async validateResourceBudget(budget: ProjectResourceBudget): Promise<ContainerEngine | undefined> {
    const runtime = await resolveContainerEngineAsync();
    if (!runtime && (budget.cpuCores !== undefined || budget.memoryBytes !== undefined))
      throw new Error("项目隔离引擎不可用");
    if (!runtime) return;
    if (budget.cpuCores !== undefined && budget.cpuCores > await this.getEngineCpuCount(runtime))
      throw new Error("项目 CPU 上限不能超过隔离引擎可用的核心数");
    return runtime;
  }
  private readonly idleStopMs: number;
  private readonly runningCheckIntervalMs: number;

  beginIsolation(project: string): void {
    const key = projectKey(project);
    if (!this.closed && !this.entries.has(key)) this.unusedIsolation.add(key);
  }

  async acquire(project: string, runtime: ContainerEngine, specification: string[], signal?: AbortSignal, kind: ContainerLeaseKind = "task",
    policy: ContainerPoolPolicy = {}): Promise<ContainerLease> {
    const normalizedProject = process.platform === "win32" ? resolve(project).toLowerCase() : resolve(project);
    const key = projectKey(normalizedProject);
    this.unusedIsolation.delete(key);
    const fixedResourceLimits = policy.fixedResourceLimits === true;
    if(this.groups){
      const source=resolve(policy.sourceProject??project);
      const parent=await this.groups.prepare(runtime,projectContainerName(source),source);
      if(parent){
        specification=["--cgroup-parent",parent,...specification];
      }
    }
    // Detached pools either borrow the source's store read-only, or need no
    // volume. They never allocate a second writable extension data store.
    const volume = policy.dependencyVolume === undefined
      ? this.projectDependencyVolume(project, specification)
      : policy.dependencyVolume ?? undefined;
    return await this.acquireInOrder(project, runtime,
      normalizeProjectNetwork(this.withDependencyVolume(specification, volume), runtime), fixedResourceLimits || specification[0]==="--cgroup-parent", signal, key, kind, volume);
  }

  private projectDependencyVolume(project: string, specification: string[]): DependencyVolume | undefined {
    if (this.requiresPrivateDependencyStorage(project) || specification.some((value, index) =>
      value === "--mount" && specification[index + 1]?.includes(`target=${extensionDataVolumeRoot}`)))
      return { project, target: extensionDataVolumeRoot };
  }

  private withDependencyVolume(specification: string[], volume?: DependencyVolume): string[] {
    const args = [...specification];
    if (!volume) return args;
    const expected = `type=volume,source=${projectExtensionDataVolumeName(volume.project)},target=${volume.target}${volume.readOnly ? ",readonly" : ""}`;
    for (let index = 0; index < args.length - 1; index++) {
      if (args[index] !== "--mount" || !args[index + 1]?.includes(`target=${volume.target}`)) continue;
      if (args[index + 1] !== expected) throw new RunnerUnavailableError("container", "项目扩展数据卷挂载身份不匹配");
      return args;
    }
    // The specification ends with the image and its init command. Docker
    // interprets anything after the image as arguments to that command.
    const entrypoint = args.indexOf("--entrypoint");
    args.splice(entrypoint < 0 ? args.length : entrypoint, 0, "--mount", expected);
    return args;
  }

  private async acquireInOrder(project: string, runtime: ContainerEngine, specification: string[],
    fixedResourceLimits: boolean, signal: AbortSignal | undefined, key: string, kind: ContainerLeaseKind,
    dependencyVolume?: DependencyVolume): Promise<ContainerLease> {
    // A project is the container trust boundary. The specification is the
    // fixed boundary of that project, not a second pool key. If a later task
    // asks for a wider or different boundary, reject it instead of silently
    // creating another container for the same project.
    // Older persisted fixed pools may have received the dynamic "unlimited"
    // update during reuse. Replace those pools once so the create flags apply.
    const specificationHash = digest(JSON.stringify(fixedResourceLimits ? ["fixed-resource-limits", specification] : specification));
    const runtimeHash = digest(JSON.stringify(runtime));
    for (let attempt = 0; attempt < 3; attempt++) {
      signal?.throwIfAborted();
      while (this.budgetChanges.has(key)) await waitForQueue(this.budgetChanges.get(key)!, signal);
      if (this.closed) throw new RunnerUnavailableError("container", "执行服务正在关闭");
      let entry = this.entries.get(key);
      if (entry?.idleStopping) { await waitForQueue(entry.idleStopping, signal); continue; }
      if (entry?.retiring) { await entry.retiring; continue; }
      if (entry?.transition) {
        // Once an outer boundary replacement is queued, no new lease may
        // enter the draining generation. Requests for that exact replacement
        // wait behind it; stale or conflicting snapshots fail explicitly so
        // they cannot trigger a reverse replacement when the queue drains.
        if (!entry.transitionTarget || entry.transitionTarget.specificationHash !== specificationHash
          || entry.transitionTarget.runtimeHash !== runtimeHash)
          throw new RunnerUnavailableError("container", "项目隔离配置已更新，请使用最新配置重新提交任务");
        const resume = suspendCurrentProjectTask(project);
        try { await waitForQueue(entry.transition, signal); } finally { resume(); }
        continue;
      }
      if (entry && (entry.specificationHash !== specificationHash || digest(JSON.stringify(entry.runtime)) !== runtimeHash)) {
        const changed = entry.specificationHash !== specificationHash ? boundaryChanges(entry.specification, specification) : "容器引擎";
        console.info("[Pinory] project environment boundary queued", { project: entry.project, container: entry.name, active: entry.active, changed });
        entry.transitionTarget = { specificationHash, runtimeHash };
        this.clearIdleStop(entry);
        const transition = this.transition(entry);
        entry.transition = transition;
        await waitForQueue(transition, signal);
        continue;
      }
      const reused = Boolean(entry);
      if (!entry) {
        const initial = fixedResourceLimits ? undefined : this.resourceBudgetProvider(resolve(project));
        const budget = normalizeProjectResourceBudget(initial instanceof Promise ? await initial : initial);
        if (this.entries.has(key) || this.budgetChanges.has(key)) continue;
        signal?.throwIfAborted();
        if (this.closed) throw new RunnerUnavailableError("container", "执行服务正在关闭");
        const name = projectContainerName(project);
        entry = { key, project: resolve(project), runtime, name,
          dependencyVolume,
          active: 0, activeTasks: 0, projectTaskActive: isProjectTaskActive(project), specificationHash, specification: [...specification],
          budget, budgetKey: projectResourceBudgetKey(budget), budgetApplied: false, fixedResourceLimits,
          ready: Promise.resolve(), running: false, runningCheckedAt: 0, idleWaiters: [], releaseEngine: holdContainerEngine(runtime) };
        this.entries.set(key, entry);
        const created = entry;
        entry.ready = this.create(entry, specification).catch(error => {
          created.releaseEngine();
          if (this.entries.get(key) === created) this.entries.delete(key);
          throw error;
        });
      }
      this.retain(entry, kind);
      try {
        await entry.ready;
        signal?.throwIfAborted();
        if (entry.retiring || this.closed) throw new RunnerUnavailableError("container", "项目执行环境已关闭，请重新执行");
        if (reused && !await this.ensureRunning(entry)) {
          await this.retire(entry);
          this.release(entry, kind);
          continue;
        }
        await this.ensureCurrentBudget(entry);
        if (entry.retiring) throw new RunnerUnavailableError("container", "项目执行环境已关闭，请重新执行");
      } catch (error) { this.release(entry, kind); throw error; }
      this.scheduleIdleStop(entry);
      let released = false;
      return { name: entry.name, release: () => { if (!released) { released = true; this.release(entry!, kind); } } };
    }
    throw new RunnerUnavailableError("container", "项目环境连续失效，请检测隔离环境");
  }

  /** Check a retained container only when the local ownership state is stale. */
  private async inspectRunning(entry: Entry): Promise<boolean> {
    const state = await this.run(entry.runtime, ["inspect", "--format", "{{.State.Running}}", entry.name],
      projectContainerInspectTimeout(entry.runtime));
    if (state.code === 0) return state.stdout?.trim() === "true";
    if (!state.timedOut && isMissingContainerResource(state.stderr)) return false;
    throw new RunnerUnavailableError("container", "无法检测项目环境：" + (state.timedOut ? "引擎超时" : state.stderr));
  }

  /** Coalesce periodic status checks and stopped-container restarts per project. */
  private ensureRunning(entry: Entry): Promise<boolean> {
    if (entry.running && Date.now() - entry.runningCheckedAt < this.runningCheckIntervalMs)
      return Promise.resolve(true);
    if (entry.runningCheck) return entry.runningCheck;
    let check!: Promise<boolean>;
    check = (async () => {
      entry.running = await this.inspectRunning(entry);
      entry.runningCheckedAt = Date.now();
      if (entry.running) return true;
      const started = await this.run(entry.runtime, ["start", entry.name], 15000);
      if (started.code !== 0 || started.timedOut) {
        if (!started.timedOut && isMissingContainerResource(started.stderr)) return false;
        throw new RunnerUnavailableError("container", "无法启动已保存的项目环境：" + (started.timedOut ? "引擎超时" : started.stderr));
      }
      await this.waitForStartup(entry);
      entry.running = true;
      entry.runningCheckedAt = Date.now();
      return true;
    })().finally(() => { if (entry.runningCheck === check) entry.runningCheck = undefined; });
    entry.runningCheck = check;
    return check;
  }

  /** One bounded handshake per actual start, never per task or warm lease. */
  private async waitForStartup(entry: Entry): Promise<void> {
    const ready = await this.run(entry.runtime, ["exec", entry.name, "/bin/sh", "-ec", projectContainerReadyCommand], 10000);
    if (ready.code === 0 && !ready.timedOut) return;
    // Capture the init failure before cleanup removes Docker's stderr and exit
    // state. A successful `docker start` only means PID 1 was launched.
    const diagnostics = await Promise.allSettled([
      this.run(entry.runtime, ["inspect", "--format", "exitCode={{.State.ExitCode}} OOMKilled={{.State.OOMKilled}} {{.State.Error}}", entry.name], 5000),
      this.run(entry.runtime, ["logs", "--tail", "20", entry.name], 5000)
    ]);
    const detail = diagnostics.flatMap(result => result.status === "fulfilled" && result.value.code === 0
      ? [result.value.stdout?.trim(), result.value.stderr.trim()].filter(Boolean) : []).join("; ").slice(0, 2048);
    await this.removeResources(entry).catch(error => console.warn("[Pinory] failed initialization cleanup", error));
    const cause = ready.timedOut ? "就绪确认超时" : ready.stderr.trim() || "就绪确认失败";
    throw new RunnerUnavailableError("container", "项目环境初始化失败：" + cause + (detail ? "; " + detail : ""));
  }

  private async ensureDependencyVolume(entry: Entry): Promise<void> {
    if (!entry.dependencyVolume) return;
    const { project } = entry.dependencyVolume;
    if (await this.verifyProjectDataVolume(project, entry.runtime)) return;
    const name = projectExtensionDataVolumeName(project);
    const labels = projectExtensionDataLabels(project);
    const volume = await this.run(entry.runtime, ["volume", "create", "--label", "com.pinory.installation=" + labels.installation,
      "--label", "com.pinory.project=" + labels.project, name], 15000);
    if (volume.code !== 0 || volume.timedOut)
      throw new RunnerUnavailableError("container", "无法准备项目扩展数据存储：" + (volume.timedOut ? "容器引擎超时" : volume.stderr));
    // Named-volume creation can return an existing volume of the same name.
    if (!await this.verifyProjectDataVolume(project, entry.runtime))
      throw new RunnerUnavailableError("container", "创建后找不到项目扩展数据卷");
  }

  private async create(entry: Entry, specification: string[]): Promise<void> {
    const args = [...specification];
    const projectLabels = projectExtensionDataLabels(entry.project);
    const runtimeHash = digest(JSON.stringify(entry.runtime));
    const boundaryHash = entry.specificationHash;
    const bridge = args.findIndex((value, index) => value === "--network=bridge" || value === "--network" && args[index + 1] === "bridge");
    const managedNetwork = entry.runtime.name === "docker" && usesManagedProjectNetwork(args);
    if (bridge >= 0 && !managedNetwork) entry.network = entry.name + "-net";
    const checkSavedBudget = entry.runtime.name === "docker" && !entry.fixedResourceLimits;
    // Independent prerequisites. Wait for all of them to settle before startup
    // or error cleanup, so a retry cannot race dependency volume preparation.
    const [volume, inspected, network] = await Promise.allSettled([
      this.ensureDependencyVolume(entry),
      this.run(entry.runtime, ["inspect", "--format",
        '{{index .Config.Labels "com.pinory.installation"}} {{index .Config.Labels "com.pinory.project"}} {{index .Config.Labels "com.pinory.boundary"}} {{index .Config.Labels "com.pinory.runtime"}} {{index .Config.Labels "com.pinory.owner"}} {{.State.Running}}'
        + (checkSavedBudget ? ' {{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}}' : ''),
        entry.name], projectContainerInspectTimeout(entry.runtime)),
      managedNetwork ? this.ensureManagedNetwork(entry.runtime) : undefined,
    ]);
    if (volume.status === "rejected") throw volume.reason;
    if (inspected.status === "rejected") throw inspected.reason;
    if (network.status === "rejected") throw network.reason;
    const existing = inspected.value;

    let reusable = false, needsStart = true, savedBudgetMatches = false;
    if (existing.code === 0) {
      const [ownerInstallation, ownerProject, existingBoundary, existingRuntime, containerOwner, running, nanoCpus, memory, swap] =
        (existing.stdout ?? "").trim().split(/\s+/);
      if (ownerInstallation !== installation || ownerProject !== projectLabels.project)
        throw new RunnerUnavailableError("container", "固定项目容器名称已被其他容器占用");
      if (existingBoundary === boundaryHash && existingRuntime === runtimeHash) {
        savedBudgetMatches = checkSavedBudget
          && nanoCpus === String(Math.trunc((entry.budget.cpuCores ?? 0) * 1e9))
          && memory === String(entry.budget.memoryBytes ?? 0)
          && swap === String((entry.budget.memoryBytes ?? 0) * 2);
        if (running === "true" && containerOwner !== this.owner) {
          // A previous Pinory process may have crashed with docker-exec tasks
          // still attached. Stop the saved container once at first reuse so
          // task processes cannot leak into the new server generation.
          const stopped = await this.run(entry.runtime, ["stop", "--time", "5", entry.name], 15000);
          if ((stopped.code !== 0 && !isNotRunning(stopped.stderr)) || stopped.timedOut)
            throw new RunnerUnavailableError("container", "无法停止上次服务遗留的项目任务：" + (stopped.timedOut ? "容器引擎超时" : stopped.stderr));
          needsStart = true;
        } else {
          needsStart = running !== "true";
        }
        reusable = true;
      } else {
        await this.removeResources(entry);
      }
    } else if (existing.timedOut || !isMissingContainerResource(existing.stderr)) {
      throw new RunnerUnavailableError("container", "无法检查已保存的项目环境：" + (existing.timedOut ? "引擎超时" : existing.stderr));
    }

    if (entry.network) {
      await this.ensureProjectNetwork(entry, projectLabels.project);
      if (args[bridge] === "--network") args[bridge + 1] = entry.network;
      else args[bridge] = "--network=" + entry.network;
    }

    if (reusable) {
      // Reconcile a changed or unknown policy before restarting the environment.
      if (entry.fixedResourceLimits || savedBudgetMatches) entry.budgetApplied = true;
      else await this.updateBudget(entry, entry.budget);
      if (needsStart) {
        const started = await this.run(entry.runtime, ["start", entry.name], 15000);
        if (started.code !== 0 || started.timedOut)
          throw new RunnerUnavailableError("container", "无法启动已保存的项目环境：" + (started.timedOut ? "引擎超时" : started.stderr));
        await this.waitForStartup(entry);
      }
      entry.running = true;
      entry.runningCheckedAt = Date.now();
      return;
    }

    const created = await this.run(entry.runtime, ["create", "--name", entry.name,
      "--label", "com.pinory.installation=" + installation,
      "--label", "com.pinory.project=" + projectLabels.project,
      "--label", "com.pinory.boundary=" + boundaryHash,
      "--label", "com.pinory.runtime=" + runtimeHash,
      "--label", "com.pinory.owner=" + this.owner,
      ...projectResourceBudgetCreateArgs(entry.budget),
      ...args], 30000);
    if (created.code !== 0 || created.timedOut) {
      await this.removeResources(entry).catch(error => console.warn("[Pinory] failed startup cleanup", error));
      throw new RunnerUnavailableError("container", "无法创建项目环境：" + (created.timedOut ? "引擎超时" : created.stderr));
    }
    const started = await this.run(entry.runtime, ["start", entry.name], 15000);
    if (started.code !== 0 || started.timedOut) {
      await this.removeResources(entry).catch(error => console.warn("[Pinory] failed startup cleanup", error));
      throw new RunnerUnavailableError("container", "无法启动项目环境：" + (started.timedOut ? "引擎超时" : started.stderr));
    }
    await this.waitForStartup(entry);
    entry.running = true;
    entry.runningCheckedAt = Date.now();
    entry.budgetApplied = true;
  }

  /** Recheck the current policy after each shared update, never queue a stale snapshot. */
  private async ensureCurrentBudget(entry: Entry): Promise<void> {
    if (entry.fixedResourceLimits) return;
    for (;;) {
      const change = this.budgetChanges.get(entry.key);
      if (change) { await change; continue; }
      if (entry.budgetUpdate) {
        await entry.budgetUpdate;
        continue;
      }
      const value = this.resourceBudgetProvider(entry.project);
      const budget = normalizeProjectResourceBudget(value instanceof Promise ? await value : value);
      if (entry.budgetUpdate || this.budgetChanges.has(entry.key)) continue;
      if (entry.budgetApplied && entry.budgetKey === projectResourceBudgetKey(budget)) return;
      const update = this.updateBudget(entry, budget);
      entry.budgetUpdate = update;
      try { await update; }
      finally { if (entry.budgetUpdate === update) entry.budgetUpdate = undefined; }
    }
  }

  private async updateBudget(entry: Entry, budget: ProjectResourceBudget): Promise<void> {
    await this.writeBudget(entry.runtime, entry.name, budget);
    entry.budget = budget;
    entry.budgetKey = projectResourceBudgetKey(budget);
    entry.budgetApplied = true;
  }

  private async writeBudget(runtime: ContainerEngine, name: string, budget: ProjectResourceBudget): Promise<void> {
    const engineCpuCount = budget.cpuCores ?? await this.getEngineCpuCount(runtime);
    const updated = await this.run(runtime, ["update", ...projectResourceBudgetArgs(budget, engineCpuCount), name], 15000);
    if (updated.code !== 0 || updated.timedOut)
      throw new RunnerUnavailableError("container", "无法原位更新项目资源配额：" + (updated.timedOut ? "引擎超时" : updated.stderr));
  }

  private getEngineCpuCount(runtime: ContainerEngine): Promise<number> {
    const key = JSON.stringify(runtime);
    let pending = this.engineCpuCounts.get(key);
    if (!pending) {
      const format = runtime.name === "podman" ? "{{.Host.CPUs}}" : "{{.NCPU}}";
      pending = this.run(runtime, ["info", "--format", format], 10000).then(result => {
        const count = Number(result.stdout?.trim());
        if (result.code !== 0 || result.timedOut || !Number.isSafeInteger(count) || count < 1)
          throw new RunnerUnavailableError("container", "无法读取容器引擎 CPU 容量：" + (result.timedOut ? "引擎超时" : result.stderr || result.stdout));
        return count;
      }).catch(error => {
        this.engineCpuCounts.delete(key);
        throw error;
      });
      this.engineCpuCounts.set(key, pending);
    }
    return pending;
  }

  private ensureManagedNetwork(runtime: ContainerEngine): Promise<void> {
    const key = JSON.stringify(runtime);
    const pending = this.managedNetworkPreparation.get(key);
    if (pending) return pending;
    const preparation = (async () => {
      const inspect = () => this.run(runtime, ["network", "inspect", "--format",
        '{{index .Labels "com.pinory.installation"}} {{index .Options "com.docker.network.bridge.enable_icc"}}', projectContainerNetworkName], projectContainerInspectTimeout(runtime));
      const existing = await inspect();
      if (existing.code === 0) {
        if (existing.stdout?.trim() !== `${installation} false`)
          throw new RunnerUnavailableError("container", "Pinory 共用项目网络的身份或容器间隔离设置不匹配");
        return;
      }
      if (existing.timedOut || !isMissingContainerResource(existing.stderr))
        throw new RunnerUnavailableError("container", "无法检查 Pinory 共用项目网络：" + (existing.timedOut ? "引擎超时" : existing.stderr));

      const created = await this.run(runtime, ["network", "create", "--driver", "bridge",
        "--opt", "com.docker.network.bridge.enable_icc=false",
        "--label", "com.pinory.installation=" + installation,
        "--label", "com.pinory.network-scope=installation", projectContainerNetworkName], 20000);
      if (created.code === 0 && !created.timedOut) return;

      // Another Pinory process may have created the stable network after our
      // inspect. Recheck its identity and isolation option before accepting it.
      const raced = await inspect();
      if (raced.code === 0 && raced.stdout?.trim() === `${installation} false`) return;
      const detail = created.timedOut ? "引擎超时" : created.stderr;
      const hint = /address pools have been fully subnetted/i.test(detail)
        ? "；Docker 地址池没有可用网段，请检查引擎网络配置"
        : "";
      throw new RunnerUnavailableError("container", "无法创建 Pinory 共用项目网络：" + detail + hint);
    })().finally(() => { this.managedNetworkPreparation.delete(key); });
    this.managedNetworkPreparation.set(key, preparation);
    return preparation;
  }

  private async ensureProjectNetwork(entry: Entry, projectHash: string): Promise<void> {
    const name = entry.network!;
    const inspected = await this.run(entry.runtime, ["network", "inspect", "--format",
      '{{index .Labels "com.pinory.installation"}} {{index .Labels "com.pinory.project"}}', name], projectContainerInspectTimeout(entry.runtime));
    if (inspected.code === 0) {
      if (inspected.stdout?.trim() !== `${installation} ${projectHash}`)
        throw new RunnerUnavailableError("container", "项目网络身份不匹配");
      return;
    }
    if (inspected.timedOut || !isMissingContainerResource(inspected.stderr))
      throw new RunnerUnavailableError("container", "无法检查项目网络：" + (inspected.timedOut ? "引擎超时" : inspected.stderr));
    const created = await this.run(entry.runtime, ["network", "create", "--driver", "bridge",
      "--label", "com.pinory.installation=" + installation, "--label", "com.pinory.project=" + projectHash, name], 20000);
    if (created.code !== 0 || created.timedOut)
      throw new RunnerUnavailableError("container", "无法创建项目网络：" + (created.timedOut ? "引擎超时" : created.stderr));
  }

  private async removeProjectNetwork(project: string, runtime: ContainerEngine): Promise<void> {
    const labels = projectExtensionDataLabels(project);
    const name = projectContainerName(project) + "-net";
    const inspected = await this.run(runtime, ["network", "inspect", "--format",
      '{{index .Labels "com.pinory.installation"}} {{index .Labels "com.pinory.project"}}', name], projectContainerInspectTimeout(runtime));
    if (inspected.code !== 0 && !isMissingContainerResource(inspected.stderr))
      throw new RunnerUnavailableError("container", "无法确认项目网络身份：" + (inspected.timedOut ? "引擎超时" : inspected.stderr));
    if (inspected.code === 0 && inspected.stdout?.trim() !== `${labels.installation} ${labels.project}`)
      throw new RunnerUnavailableError("container", "拒绝删除身份不匹配的项目网络");
    if (inspected.code !== 0) return;
    const result = await this.run(runtime, ["network", "rm", name], 10000);
    if ((result.code !== 0 || result.timedOut) && !/no such network|network .* not found/i.test(result.stderr))
      throw new RunnerUnavailableError("container", "无法回收项目网络：" + (result.timedOut ? "引擎超时" : result.stderr));
  }

  private async removeResources(entry: Entry): Promise<void> {
    await removeContainer(entry.runtime, entry.name, this.run);
    if (entry.network && entry.network !== projectContainerNetworkName)
      await this.removeProjectNetwork(entry.project, entry.runtime);
  }

  private retain(entry: Entry, kind: ContainerLeaseKind): void {
    this.clearIdleStop(entry);
    entry.active++;
    if (kind === "task") entry.activeTasks++;
  }

  private release(entry: Entry, kind: ContainerLeaseKind): void {
    entry.active = Math.max(0, entry.active - 1);
    if (kind === "task") entry.activeTasks = Math.max(0, entry.activeTasks - 1);
    if (entry.activeTasks === 0) {
      const waiters = entry.idleWaiters.splice(0);
      for (const resolveWaiter of waiters) resolveWaiter();
    }
    if (entry.activeTasks === 0) this.scheduleIdleStop(entry);
  }

  private clearIdleStop(entry: Entry): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  private canStopIdle(entry: Entry): boolean {
    return !this.closed && this.entries.get(entry.key) === entry && entry.active === 0 && entry.activeTasks === 0 && !entry.projectTaskActive
      && !entry.transition && !entry.retiring;
  }

  private scheduleIdleStop(entry: Entry, delayMs = this.idleStopMs): void {
    if (!this.canStopIdle(entry) || entry.idleTimer || entry.idleStopping) return;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      if (!this.canStopIdle(entry)) return;
      let failure: unknown;
      const stopping = transitionProjectContainer(entry.project,
        () => this.stopProject(entry.project, entry.runtime), "idle-stop").catch(error => { failure = error; }).finally(() => {
        if (entry.idleStopping === stopping) entry.idleStopping = undefined;
        if (failure) {
          console.warn("[Pinory] idle project container stop failed", { container: entry.name,
            error: failure instanceof Error ? failure.message : String(failure) });
          this.scheduleIdleStop(entry, PROJECT_CONTAINER_IDLE_RETRY_MS);
        }
      });
      entry.idleStopping = stopping;
    }, delayMs);
    entry.idleTimer.unref?.();
  }

  /** Waits for the current generation to drain before replacing its boundary. */
  private waitForIdle(entry: Entry, signal?: AbortSignal): Promise<void> {
    if (entry.activeTasks === 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        entry.idleWaiters = entry.idleWaiters.filter(waiter => waiter !== onIdle);
        signal?.removeEventListener("abort", onAbort);
        error ? reject(error) : resolve();
      };
      const onIdle = () => finish();
      const onAbort = () => finish(signal?.reason ?? new Error("任务已取消"));
      entry.idleWaiters.push(onIdle);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (entry.activeTasks === 0) onIdle();
    });
  }

  private async transition(entry: Entry): Promise<void> {
    try {
      await transitionProjectContainer(entry.project, async () => {
        await this.waitForIdle(entry);
        await this.retire(entry);
      });
    } finally {
      entry.transition = undefined;
      entry.transitionTarget = undefined;
    }
  }

  private retire(entry: Entry): Promise<void> {
    if (entry.retiring) return entry.retiring;
    this.clearIdleStop(entry);
    entry.retiring = (async () => {
      await entry.idleStopping;
      await entry.ready.catch(() => {});
      await this.removeResources(entry);
      entry.releaseEngine();
      if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    })().catch(error => { entry.retiring = undefined; throw error; });
    return entry.retiring;
  }

  /** Replace this project's container and its current engine-specific network. */
  async replaceProjectEnvironment(project: string, runtimeOverride?: ContainerEngine): Promise<void> {
    const entries = this.entriesForProject(project);
    const runtime = runtimeOverride ?? entries[0]?.runtime ?? await resolveContainerEngineAsync();
    await this.closeEntries(entries);
    if (!runtime) return;

    const labels = projectExtensionDataLabels(project);
    const name = projectContainerName(project);
    const container = await this.run(runtime, ["inspect", "--format",
      '{{index .Config.Labels "com.pinory.installation"}} {{index .Config.Labels "com.pinory.project"}}', name],
      projectContainerInspectTimeout(runtime));
    if (container.code === 0) {
      if (container.stdout?.trim() !== `${labels.installation} ${labels.project}`)
        throw new RunnerUnavailableError("container", "项目容器身份不匹配，拒绝删除");
      await removeContainer(runtime, name, this.run);
    } else if (container.timedOut || !isMissingContainerResource(container.stderr)) {
      throw new RunnerUnavailableError("container", "无法检查项目容器：" + (container.timedOut ? "引擎超时" : container.stderr));
    }

    if (runtime.name !== "docker") await this.removeProjectNetwork(project, runtime);
  }

  /** Delete a project and its private extension-data backing volume, even after a server restart. */
  async removeProject(project: string, runtimeOverride?: ContainerEngine): Promise<void> {
    this.unusedIsolation.delete(projectKey(project));
    const entries = this.entriesForProject(project);
    const runtime = runtimeOverride ?? entries[0]?.runtime ?? await resolveContainerEngineAsync();
    await this.replaceProjectEnvironment(project, runtime);
    if (!runtime) return;
    await this.removeProjectDataVolume(project, runtime);
  }

  /** Stop a project's environment but keep its container and data volume for later reuse. */
  async stopProject(project: string, runtimeOverride?: ContainerEngine): Promise<void> {
    const key = projectKey(project);
    if (this.unusedIsolation.delete(key) && !this.entries.has(key)) return;
    const entries = this.entriesForProject(project);
    let runtime: ContainerEngine | undefined = runtimeOverride ?? entries[0]?.runtime;
    if (!runtime) {
      runtime = process.platform === "win32"
        ? await (await import("./wsl-engine.ts")).resolveWslEngineForStop()
        : await resolveContainerEngineAsync();
    }
    for (const entry of entries) {
      this.clearIdleStop(entry);
      await entry.ready;
      await this.waitForIdle(entry);
      const running = entry.running;
      if (running) {
        const stopped = await this.run(entry.runtime, ["stop", "--time", "5", entry.name], 15000);
        if ((stopped.code !== 0 && !isNotRunning(stopped.stderr)) || stopped.timedOut)
          throw new RunnerUnavailableError("container", "无法停止空闲的项目环境：" + (stopped.timedOut ? "容器引擎超时" : stopped.stderr));
      }
      if (running) entry.running = false;
      entry.releaseEngine();
      if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    }
    if (!runtime || entries.length) return;

    // A normal service restart drops the in-memory pool. Resolve the stable
    // resource identity so a mode change can still stop, rather than remove,
    // the retained environment from the previous process generation.
    const labels = projectExtensionDataLabels(project);
    const name = projectContainerName(project);
    const inspected = await this.run(runtime, ["inspect", "--format",
      '{{index .Config.Labels "com.pinory.installation"}} {{index .Config.Labels "com.pinory.project"}} {{.State.Running}}', name], projectContainerInspectTimeout(runtime));
    if (!inspected.timedOut && inspected.code !== 0 && isMissingContainerResource(inspected.stderr)) return;
    if (inspected.code !== 0 || inspected.timedOut)
      throw new RunnerUnavailableError("container", "无法检查已保存的项目环境：" + (inspected.timedOut ? "引擎超时" : inspected.stderr));
    const [ownerInstallation, ownerProject, running] = (inspected.stdout ?? "").trim().split(/\s+/);
    if (running !== "true" && running !== "false")
      throw new RunnerUnavailableError("container", "无法确认项目容器运行状态");
    if (ownerInstallation !== labels.installation || ownerProject !== labels.project)
      throw new RunnerUnavailableError("container", "项目容器身份不匹配，拒绝停止");
    if (running === "true") {
      const stopped = await this.run(runtime, ["stop", "--time", "5", name], 15000);
      if ((stopped.code !== 0 && !isNotRunning(stopped.stderr)) || stopped.timedOut)
        throw new RunnerUnavailableError("container", "无法停止空闲的项目环境：" + (stopped.timedOut ? "容器引擎超时" : stopped.stderr));
    }
  }

  private async removeProjectDataVolume(project: string, runtime: ContainerEngine): Promise<void> {
    const name = projectExtensionDataVolumeName(project);
    if (!await this.verifyProjectDataVolume(project, runtime)) return;
    const removed = await this.run(runtime, ["volume", "rm", name], 15000);
    if (removed.timedOut || (removed.code !== 0 && !isMissingContainerResource(removed.stderr)))
      throw new RunnerUnavailableError("container", "无法删除项目扩展运行缓存：" + (removed.timedOut ? "容器引擎超时" : removed.stderr));
  }

  private async verifyProjectDataVolume(project: string, runtime: ContainerEngine): Promise<boolean> {
    const name = projectExtensionDataVolumeName(project);
    const inspected = await this.run(runtime, ["volume", "inspect", "--format",
      '{{index .Labels "com.pinory.installation"}} {{index .Labels "com.pinory.project"}}', name], projectContainerInspectTimeout(runtime));
    if (inspected.timedOut || inspected.code !== 0) {
      if (!inspected.timedOut && isMissingContainerResource(inspected.stderr)) return false;
      throw new RunnerUnavailableError("container", "无法检查项目扩展数据卷：" +
        (inspected.timedOut ? "容器引擎超时" : inspected.stderr.trim() || `退出状态 ${inspected.code}`));
    }
    const labels = projectExtensionDataLabels(project);
    if (inspected.stdout?.trim() !== `${labels.installation} ${labels.project}`)
      throw new RunnerUnavailableError("container", "项目扩展数据卷身份不匹配");
    return true;
  }

  /** Selective teardown uses only an existing owned volume. It never starts
   * an ordinary project container or runs any extension-provided code. */
  async measureExtensionDependencies(project: string, image: string | undefined, runtimeOverride?: ContainerEngine): Promise<Map<string, number>> {
    const runtime = runtimeOverride ?? this.entriesForProject(project)[0]?.runtime ?? await resolveContainerEngineAsync();
    if (!runtime) throw new Error("无法确认隔离依赖卷");
    const result = new Map<string, number>();
    if (!await this.verifyProjectDataVolume(project, runtime)) return result;
    if (!image) throw new Error("尚未配置隔离镜像");
    // Output only slot identities and logical file lengths, never user filenames. One
    // read-only helper for the volume, with hard links counted once across slots.
    const script = `set -eo pipefail; export LC_ALL=C
      for p in /dependencies/*; do
        id=\${p##*/}; [[ $id =~ ^[a-f0-9]{32}$ ]] || continue
        [[ ! -L $p && ! -L $p/dependencies ]] || exit 65
        [[ -d $p/dependencies ]] || continue
        find "$p/dependencies" -xdev -type f -printf "$id %D:%i %n %s\\n" || exit 66
      done | awk '$3==1 || !seen[$2]++ {sum[$1]+=$4} END {for(i in sum) printf "%s %.0f\\n",i,sum[i]}'`;
    const measured = await this.run(runtime, ["run", "--rm", "--pull=never", "--network=none", "--read-only", "--user", "0:0",
      "--cap-drop=ALL", "--cap-add=DAC_READ_SEARCH", "--security-opt=no-new-privileges", "--mount",
      `type=volume,source=${projectExtensionDataVolumeName(project)},target=/dependencies,readonly,volume-nocopy`,
      "--entrypoint", "/bin/bash", image, "-c", script], 120000);
    if (measured.timedOut || measured.code !== 0) throw new Error("无法统计隔离依赖卷");
    for (const line of measured.stdout?.trim().split("\n").filter(Boolean) ?? []) {
      const match = /^([a-f0-9]{32}) (\d+)$/.exec(line.trim());
      if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error("隔离依赖统计无效");
      result.set(match[1]!, Number(match[2]));
    }
    return result;
  }
  async removeExtensionDependencies(project: string, id: string, kind: string, image: string,
    runtimeOverride?: ContainerEngine): Promise<"unavailable" | "removed" | "absent"> {
    const runtime = runtimeOverride ?? this.entriesForProject(project)[0]?.runtime ?? await resolveContainerEngineAsync();
    if (!runtime) return "unavailable";
    if (!await this.verifyProjectDataVolume(project, runtime)) return "absent";
    const name = projectExtensionDataVolumeName(project);
    const target = `/dependencies/${extensionDataStorageIdentity(id, kind)}`;
    const cleanup = 'test ! -L "$1" && test ! -L "$1/dependencies" || exit 65; rm -rf --one-file-system -- "$1/dependencies"; rmdir --ignore-fail-on-non-empty -- "$1" 2>/dev/null || test ! -e "$1"';
    const removed = await this.run(runtime, ["run", "--rm", "--pull=never", "--network=none", "--read-only", "--user", "0:0",
      "--cap-drop=ALL", "--cap-add=DAC_OVERRIDE", "--security-opt=no-new-privileges", "--mount",
      `type=volume,source=${name},target=/dependencies,volume-nocopy`, "--entrypoint", "/bin/sh", image,
      "-ec", cleanup, "pinory-dependency-removal", target], 30000);
    if (removed.code !== 0 || removed.timedOut)
      throw new RunnerUnavailableError("container", "无法回收扩展的 Linux 依赖：" + (removed.timedOut ? "容器引擎超时" : removed.stderr));
    return "removed";
  }

  /** Retire this process's active generation while retaining Docker resources. */
  async closeProject(project: string): Promise<void> { await this.closeEntries(this.entriesForProject(project)); }
  private entriesForProject(project: string): Entry[] {
    const normalized = process.platform === "win32" ? resolve(project).toLowerCase() : resolve(project);
    return [...this.entries.values()].filter(entry =>
      (process.platform === "win32" ? resolve(entry.project).toLowerCase() : resolve(entry.project)) === normalized);
  }
  async stopAll(): Promise<void> {
    this.unusedIsolation.clear();
    this.closed = true;
    this.unregisterTaskActivity();
    const results = await Promise.allSettled([...this.entries.values()].map(async entry => {
      await entry.ready;
      await this.waitForIdle(entry);
      const running = entry.running;
      if (running) {
        const stopped = await this.run(entry.runtime, ["stop", "--time", "5", entry.name], 15000);
        if (stopped.code !== 0 && !isNotRunning(stopped.stderr) || stopped.timedOut)
          throw new RunnerUnavailableError("container", "无法停止已空闲的项目环境：" + (stopped.timedOut ? "引擎超时" : stopped.stderr));
      }
      if (running) entry.running = false;
      entry.releaseEngine();
      if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    }));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
  async close(): Promise<void> {
    this.unusedIsolation.clear();
    this.closed = true;
    this.unregisterTaskActivity();
    await this.closeEntries([...this.entries.values()]);
  }
  private async closeEntries(entries: Entry[]): Promise<void> {
    const results = await Promise.allSettled(entries.map(entry => this.retire(entry)));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
  status() { return [...this.entries.values()].map(entry => ({ project: entry.project, name: entry.name, active: entry.active, activeTasks: entry.activeTasks, budget: entry.budget })); }
}

function projectKey(project: string): string {
  const normalized = process.platform === "win32" ? resolve(project).toLowerCase() : resolve(project);
  return digest(normalized);
}

const shared = globalThis as typeof globalThis & { __pinoryProjectContainers?: ProjectContainerPool };
export const projectContainers = shared.__pinoryProjectContainers ??= new ProjectContainerPool();

/** Report changed boundary fields without logging environment values or host paths. */
function boundaryChanges(before: string[], after: string[]): string {
  const fields = (args: string[]) => {
    const values = new Map<string, string[]>();
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!;
      const flag = arg.startsWith("--") ? arg.split("=")[0]! : "镜像及启动方式";
      const value = arg.startsWith("--") && !arg.includes("=") && args[index + 1] && !args[index + 1]!.startsWith("--")
        ? args[++index]! : arg;
      values.set(flag, [...(values.get(flag) ?? []), value]);
    }
    return values;
  };
  const previous = fields(before), next = fields(after);
  const labels: Record<string, string> = { "--mount": "文件挂载或读写权限", "--network": "网络", "--dns": "DNS",
    "--memory": "内存上限", "--pids-limit": "进程上限", "--shm-size": "共享内存", "--user": "执行用户" };
  return [...new Set([...previous.keys(), ...next.keys()])]
    .filter(key => JSON.stringify(previous.get(key)) !== JSON.stringify(next.get(key)))
    .map(key => labels[key] ?? key).join("、");
}

function waitForQueue(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return previous;
  signal.throwIfAborted();
  return new Promise<void>((resolveQueue, reject) => {
    const onAbort = () => { signal.removeEventListener("abort", onAbort); reject(signal.reason ?? new Error("任务已取消")); };
    signal.addEventListener("abort", onAbort, { once: true });
    previous.then(() => { signal.removeEventListener("abort", onAbort); resolveQueue(); }, error => {
      signal.removeEventListener("abort", onAbort); reject(error);
    });
  });
}

function isMissingContainerResource(stderr: string): boolean {
  return /no such (?:container|network|volume|object)|no volume with name|(?:container|network|volume) .* (?:does not exist|not found)/i.test(stderr);
}
function isNotRunning(stderr: string): boolean { return /not running|is not running|is stopped/i.test(stderr); }

function normalizeProjectNetwork(specification: string[], runtime: ContainerEngine): string[] {
  if (runtime.name !== "docker") return [...specification];
  const normalized = [...specification];
  const index = normalized.findIndex((value, position) => value === "--network=bridge"
    || value === "--network" && normalized[position + 1] === "bridge");
  if (index < 0) return normalized;
  if (normalized[index] === "--network") normalized[index + 1] = projectContainerNetworkName;
  else normalized[index] = "--network=" + projectContainerNetworkName;
  return normalized;
}

function usesManagedProjectNetwork(specification: string[]): boolean {
  return specification.some((value, index) => value === "--network=" + projectContainerNetworkName
    || value === "--network" && specification[index + 1] === projectContainerNetworkName);
}
