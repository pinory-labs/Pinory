import { prepareProjectStorage } from '../project-storage-policy.ts';
import { mergeProjectEnvironmentMounts, projectEnvironmentMounts } from "./sandbox/project-environment.ts";
import { projectMountTarget } from "./sandbox/mount-identity.ts";
import { agentDir, buildDir, resourcesDir, runtimeDir } from "../paths.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ExecutionPathContext } from "./execution-path-context.ts";
import { executionFileBinding } from "./execution-file-resource.ts";
import { assertProjectDirectory } from "./sandbox/project-directory.ts";
import { planAgentConfigMounts } from "./sandbox/agent-config-mounts.ts";
import { sandboxRuntimeMounts } from "./sandbox/runtime-mounts.ts";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import type { CapabilityRequest, ExecutionConstraints, PrincipalContext } from "./types.ts";
import { canUseExecutionCwd, planExtensionDataAccess } from "./directory-access.ts";
import { activeTimer } from "../user-wait.ts";
import { mapCommandResourcePaths } from "../command-paths.ts";
import { buildEnvironment, executionProjectPath } from "./sandbox/environment.ts";
import { observeProcess, processStates } from "./sandbox/process.ts";
import { retryableCleanup } from "./sandbox/lifecycle.ts";
import { getSandboxAdapter, assertSandboxConstraints } from "./sandbox/registry.ts";
import { resolveBackend } from "./sandbox/registry.ts";
import { RunnerUnavailableError, type RunnerBackend, type SandboxProcess } from "./sandbox/types.ts";
import { runProjectTask } from "../project-execution-gate.ts";
import { currentSecurityContext } from "./context.ts";
import { processManager } from "../process-manager.ts";
import type { ProcessControl } from "../processes/types.ts";
import { retainDependencyUses, type DependencyUse } from "../extension-dependency-lifecycle.ts";
export { getRunnerCapabilities, resolveBackend, registerSandboxAdapter, sandboxLayout } from "./sandbox/registry.ts";
export { resolveContainerRuntime } from "./sandbox/docker.ts";
export { RunnerUnavailableError } from "./sandbox/types.ts";
export type { RunnerBackend, RunnerCapability, SandboxAdapter, SandboxExecution, SandboxStartContext, SandboxProcess } from "./sandbox/types.ts";

export type CommandExecutionRequest = {
  executable: string;
  arguments?: string[];
  /** Optional command text written to stdin before the process starts. */
  stdin?: string;
  cwd?: string;
  shell?: boolean;
  principal?: PrincipalContext;
  reason?: string;
  constraints?: ExecutionConstraints;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Authorization already completed by the policy/approval layer. */
  authorization?: AuthorizedExecution;
  onData?: (data: Buffer) => void;
  /** Host-selected runtime/plugin code. Never accept mounts from worker RPC. */
  readOnlyMounts?: import("./sandbox/types.ts").SandboxMount[];
  /** Host-selected program paths translated only inside a virtual filesystem. */
  mapReadOnlyPaths?: boolean;
  /** Host-selected writable data mounts. Never accept mounts from worker RPC. */
  writableMounts?: Array<{ source: string; target: string }>;
  /** Marks a managed MCP/App worker; the project boundary transition owns its restart. */
  persistentService?: boolean;
  /** Host-issued dependency leases; callers cannot supply these over RPC. */
  dependencyUses?: readonly DependencyUse[];
};

export type AuthorizedExecution = {
  request: CapabilityRequest;
  result: import("./types.ts").AuthorizationResult;
};

export type CommandExecutionResult = {
  requestId: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  timeoutMs: number;
  truncated: boolean;
  backend: RunnerBackend;
  durationMs: number;
};

export type ManagedExecutionProcess = {
  child: SandboxProcess;
  /** PID of the user command inside a supervisor, when applicable. */
  processPid?: number;
  nativeSources?: import('../system/native-source-view.ts').NativeExecutionSources;
  requestId: string;
  backend: RunnerBackend;
  startedAt: number;
  timeoutMs?: number;
  wasStopped?: () => boolean;
  /** Trusted lifecycle owners may supply their cleanup/activity adapter. Not exposed over RPC. */
  control?: ProcessControl;
  /** Stop the process tree and release the platform controller. */
  terminate: () => Promise<void>;
  /** Release the platform controller after the process has exited. */
  cleanup: () => Promise<void>;
};

type StartingExecution = { project?: string; projectTaskId?: string; controller: AbortController; done: Promise<void> };
const processRegistry = globalThis as typeof globalThis & {
  __pinoryManagedExecutions?: Map<ManagedExecutionProcess, string | undefined>;
  __pinoryStartingExecutions?: Set<StartingExecution>;
  __pinoryExecutionRevocations?: Map<string, number>;
};
const managedExecutions = processRegistry.__pinoryManagedExecutions ??= new Map<ManagedExecutionProcess, string | undefined>();
const startingExecutions = processRegistry.__pinoryStartingExecutions ??= new Set<StartingExecution>();
const executionRevocations = processRegistry.__pinoryExecutionRevocations ??= new Map<string, number>();
const projectIdentity = (value: string) => process.platform === "win32" ? resolve(value).toLowerCase() : resolve(value);

/** Revoke real tasks centrally when the host changes a project's execution boundary. */
export async function stopManagedExecutions(projectDir?: string, options: { preservePendingStarts?: boolean } = {}): Promise<void> {
  const key = projectDir ? projectIdentity(projectDir) : "*";
  executionRevocations.set(key, (executionRevocations.get(key) ?? 0) + 1);
  try {
    const starts = options.preservePendingStarts ? [] : [...startingExecutions].filter(entry => !projectDir || entry.project === key);
    for (const entry of starts) entry.controller.abort(new Error("项目执行边界正在更新"));
    const pending = [...managedExecutions].filter(([, project]) => !projectDir || project === key);
    const results = await Promise.allSettled([...starts.map(entry => entry.done), ...pending.map(([execution]) => execution.terminate())]);
    const late = [...managedExecutions].filter(([, project]) => !projectDir || project === key);
    results.push(...await Promise.allSettled(late.map(([execution]) => execution.terminate())));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  } finally {
    const remaining = (executionRevocations.get(key) ?? 1) - 1;
    if (remaining) executionRevocations.set(key, remaining); else executionRevocations.delete(key);
  }
}

export class ExecutionRunner {
  private readonly broker: CapabilityBroker;
  private readonly fileExecutions = new WeakSet<CommandExecutionRequest>();

  constructor(broker: CapabilityBroker) {
    this.broker = broker;
  }

  async run(request: CommandExecutionRequest): Promise<CommandExecutionResult> {
    const projectDir = request.authorization?.request.principal.projectPath ?? request.principal?.projectPath
      ?? request.authorization?.result.snapshot.effectiveConstraints.cwd ?? request.constraints?.cwd ?? request.cwd;
    if (projectDir) return await runProjectTask(projectDir, () => this.runInTask(request), request.signal);
    return await this.runInTask(request);
  }

  /** A file grant starts only our fixed protocol worker, never caller code.
   * Workspace binding and the worker's file scope are independent authorities. */
  async startFilesystem(request: { authorization: AuthorizedExecution; paths: ExecutionPathContext; signal?: AbortSignal }): Promise<ManagedExecutionProcess> {
    const { authorization } = request;
    const grant = authorization.request;
    if (!["fs.read", "fs.write"].includes(grant.capability) || !["path", "execution-path"].includes(grant.resource?.kind ?? "")
      || authorization.result.effect !== "allow" || !grant.principal.projectPath)
      throw new Error("Filesystem execution requires an authorized file resource");
    const projectDir = grant.principal.projectPath;
    if (resolve(projectDir) !== request.paths.projectDir) throw new Error("Filesystem context belongs to another project");
    request.paths.assertCurrent();
    const effective = authorization.result.snapshot.effectiveConstraints;
    const native = executionFileBinding(grant);
    if (grant.resource?.kind === "execution-path" && !native) throw new Error("Invalid execution file binding");
    const roots = native ? [native.path] : request.paths.fileWorkerRoots(effective.roots ?? []);
    if (!roots.length) throw new Error("Filesystem execution has no authorized roots");
    const policy = Buffer.from(JSON.stringify({ roots, projectRoot:request.paths.executionPath(projectDir), writable: grant.capability === "fs.write" && !effective.readOnly })).toString("base64url");
    const workerDir = resolve(buildDir, "server");
    const entry = resolve(workerDir, "agent-filesystem-worker.mjs");
    const backend = resolveBackend(effective.runner ?? "restricted-local", effective, projectDir);
    if (!existsSync(entry)) throw new RunnerUnavailableError(backend, "请先构建 security-worker 运行代码");
    const mapped = getSandboxAdapter(backend).layout.filesystem === "mapped";
    const target = mapped ? "/pinory/worker" : workerDir;
    const launch: CommandExecutionRequest = {
      executable: "node",
      arguments: [mapped ? `${target}/agent-filesystem-worker.mjs` : entry, policy],
      readOnlyMounts: [{ source: workerDir, target }],
      cwd: projectDir, authorization, signal: request.signal
    };
    this.fileExecutions.add(launch);
    return await this.start(launch);
  }

  private async runInTask(request: CommandExecutionRequest): Promise<CommandExecutionResult> {
    const managed = await this.start(request);
    const timeoutMs = managed.timeoutMs ?? 300_000;
    managed.control?.update({ timeoutMs });
    const principal = request.authorization?.request.principal ?? request.principal;
    const result = await collectProcess(managed.child, {
      requestId: managed.requestId,
      backend: managed.backend,
      startedAt: managed.startedAt,
      timeoutMs,
      maxOutputBytes: request.authorization?.result.snapshot.effectiveConstraints.maxOutputBytes ?? request.constraints?.maxOutputBytes ?? 4 * 1024 * 1024,
      cleanup: managed.cleanup,
      terminate: managed.terminate,
      identity: principal ? { projectDir: principal.projectPath ?? principal.projectId ?? request.cwd ?? "", sessionId: principal.sessionId } : undefined
    }, (result) => {
      const principal = request.authorization?.request.principal ?? request.principal ?? createSystemPrincipal({ requestId: managed.requestId });
      const capability = request.authorization?.request ?? {
        capability: request.shell ? "process.shell" as const : "process.exec" as const,
        operation: "execute",
        principal,
        resource: { kind: "command" as const, executable: request.executable, arguments: request.arguments ?? [], cwd: request.cwd }
      };
      this.broker.record({
        type: result.timedOut || managed.wasStopped?.() ? "failed" : result.code === 0 ? "completed" : "failed",
        requestId: managed.requestId,
        principal,
        capability: capability.capability,
        operation: capability.operation,
        resource: capability.resource,
        runner: managed.backend,
        pid: managed.processPid ?? managed.child.pid,
        durationMs: result.durationMs,
        errorCode: result.timedOut ? "TIMEOUT" : managed.wasStopped?.() ? "STOPPED" : result.code === 0 ? undefined : `EXIT_${result.code ?? "SIGNAL"}`
      });
    }, request.signal, request.onData);
    if (managed.wasStopped?.()) throw Object.assign(new Error("Command stopped by request"), { code: "PROCESS_STOPPED" });
    return result;
  }

  async start(request: CommandExecutionRequest): Promise<ManagedExecutionProcess> {
    const projectDir = request.authorization?.request.principal.projectPath ?? request.principal?.projectPath
      ?? request.authorization?.result.snapshot.effectiveConstraints.cwd ?? request.constraints?.cwd ?? request.cwd;
    if (projectDir) return await runProjectTask(projectDir, () => this.startInTask(request), request.signal);
    return await this.startInTask(request);
  }

  private async startInTask(request: CommandExecutionRequest): Promise<ManagedExecutionProcess> {
    const projectDir = request.authorization?.request.principal.projectPath ?? request.principal?.projectPath
      ?? request.authorization?.result.snapshot.effectiveConstraints.cwd ?? request.constraints?.cwd ?? request.cwd;
    if (projectDir) await prepareProjectStorage(projectDir);
    const project = projectDir ? projectIdentity(projectDir) : undefined;
    if (executionRevocations.has("*") || project && executionRevocations.has(project))
      throw new RunnerUnavailableError(request.constraints?.runner ?? "isolated-strict", "项目执行边界正在更新，请稍后重试");
    const controller = new AbortController();
    let complete!: () => void;
    const entry: StartingExecution = { project, projectTaskId: currentSecurityContext()?.projectTaskId, controller,
      done: new Promise(resolve => { complete = resolve; }) };
    startingExecutions.add(entry);
    try {
      const signal = request.signal ? AbortSignal.any([request.signal, controller.signal]) : controller.signal;
      const launch = { ...request, signal };
      if (this.fileExecutions.has(request)) this.fileExecutions.add(launch);
      return await this.startExecution(launch);
    } finally {
      startingExecutions.delete(entry);
      complete();
    }
  }

  private async startExecution(request: CommandExecutionRequest): Promise<ManagedExecutionProcess> {
    request.signal?.throwIfAborted();
    const requestId = request.authorization?.request.principal.requestId ?? request.principal?.requestId ?? randomUUID();
    const principal = request.authorization?.request.principal ?? request.principal ?? createSystemPrincipal({ requestId });
    const requestedBackend = request.constraints?.runner ?? "restricted-local";
    const capability: CapabilityRequest = request.authorization?.request ?? {
      capability: request.shell ? "process.shell" : "process.exec",
      operation: "execute",
      principal,
      resource: {
        kind: "command",
        executable: request.executable,
        arguments: request.arguments ?? [],
        cwd: request.cwd,
        // Shell execution has one platform-independent contract. The sandbox
        // adapter resolves the actual executable (Pinory Bash on Windows, POSIX
        // shell in Linux/macOS environments) later in the launch pipeline.
        shell: request.shell ? "bash" : undefined
      },
      constraints: request.constraints,
      reason: request.reason
    };
    const decision = request.authorization?.result ?? this.broker.assert(capability);
    if (decision.effect !== "allow") throw new RunnerUnavailableError(requestedBackend, "执行授权未生效");
    const constraints = decision.snapshot.effectiveConstraints;
    const fileExecution = this.fileExecutions.has(request);
    if (["fs.read", "fs.write"].includes(capability.capability) && !fileExecution)
      throw new Error("File authorization cannot launch arbitrary programs");
    const backend = resolveBackend(constraints.runner ?? requestedBackend, constraints, request.cwd ?? constraints.cwd);
    const adapter = getSandboxAdapter(backend);
    assertSandboxConstraints(adapter, constraints);

    const projectDir = principal.projectPath ?? constraints.cwd ?? request.cwd;
    const cwd = fileExecution ? resolve(projectDir!) : this.resolveCwd(request.cwd ?? constraints.cwd, constraints, projectDir);
    const projectTarget = executionProjectPath(projectDir, adapter.layout.filesystem);
    if (backend === "container" && projectDir) {
      // Project files already share one writable trust boundary. A task's
      // documentation/code alias must not create a second read-only boundary.
      const local = (request.readOnlyMounts ?? []).filter(mount =>
        mount.target === projectMountTarget(mount.source, projectDir, projectTarget)
        && ![agentDir, resourcesDir, runtimeDir].some(root => pathInside(root, mount.source)));
      request = { ...request, readOnlyMounts: (request.readOnlyMounts ?? []).filter(mount => !local.includes(mount)),
        writableMounts: [...(request.writableMounts ?? []), ...local] };
    }
    if (constraints.extensionStorage && (backend !== "container" || !projectDir)) {
      const data = planExtensionDataAccess(constraints.extensionStorage.data, backend, projectDir, projectTarget);
      const mergeMounts = (mounts: Array<{ source: string; target: string }>) => [...new Map(mounts.map(mount => [mount.target, mount])).values()];
      request = { ...request, readOnlyMounts: mergeMounts([...(request.readOnlyMounts ?? []), ...data.readOnlyMounts]),
        writableMounts: mergeMounts([...(request.writableMounts ?? []), ...data.writableMounts]) };
    }
    if (adapter.isolation === "sandbox") {
      const packagePath = constraints.extensionStorage?.packagePath;
      if (projectDir && packagePath && pathInside(projectDir, packagePath)
        && ![agentDir, resourcesDir].some(root => pathInside(root, packagePath))) {
        // A package alias must not reintroduce an inner project boundary.
        const projectCode = (request.readOnlyMounts ?? []).filter(mount => pathInside(packagePath, mount.source));
        request = { ...request,
          readOnlyMounts: (request.readOnlyMounts ?? []).filter(mount => !projectCode.includes(mount)),
          writableMounts: [...(request.writableMounts ?? []), ...projectCode] };
      }
      // Every sandbox entry uses the same installation runtimes. Explicit host
      // mounts can narrow or replace a default, including an approved installer.
      const writable = request.writableMounts ?? [];
      const runtimeMounts = sandboxRuntimeMounts(backend).filter(mount => !writable.some(write =>
        pathInside(write.target, mount.target)));
      request = { ...request, readOnlyMounts: [...new Map([...runtimeMounts, ...(request.readOnlyMounts ?? [])]
        .map(mount => [mount.target, mount])).values()] };
      if (projectDir) {
        assertProjectDirectory(projectDir);
        const configMounts = planAgentConfigMounts(backend, constraints, projectDir, projectTarget);
        const mergeMounts = (mounts: Array<{ source: string; target: string }>) => [...new Map(mounts.map(mount => [mount.target, mount])).values()];
        request = { ...request,
          readOnlyMounts: mergeMounts([...(request.readOnlyMounts ?? []), ...configMounts.readOnlyMounts]),
          writableMounts: mergeMounts([...(request.writableMounts ?? []), ...configMounts.writableMounts]) };
      }
    }
    if (backend === "container" && projectDir) {
      const shared = projectEnvironmentMounts(projectDir, constraints, projectTarget, !fileExecution);
      request = { ...request, ...mergeProjectEnvironmentMounts(shared, request) };
    }
    const env = buildEnvironment(request.env, constraints.allowedEnvironment, backend, projectTarget);
    if (request.mapReadOnlyPaths && adapter.layout.filesystem === "mapped") {
      const workspaceSource = projectDir ?? cwd;
      const mappedRoots = [
        ...(workspaceSource ? [{ source: workspaceSource, target: projectTarget! }] : [])
      ];
      const mounts = [...(request.writableMounts ?? []), ...(request.readOnlyMounts ?? []), ...mappedRoots]
        .sort((a, b) => b.source.length - a.source.length);
      request = { ...request, executable: request.shell ? mapCommandResourcePaths(request.executable, mounts) : request.executable,
        arguments: request.arguments?.map(argument => mapCommandResourcePaths(argument, mounts)) };
    }
    request.signal?.throwIfAborted();
    const startedAt = Date.now();
    const releaseDependencies = retainDependencyUses(request.dependencyUses);
    let execution: Awaited<ReturnType<typeof adapter.start>>;
    try { execution = await adapter.start({ ...request, cwd, projectDir, projectTarget, constraints, requestId, env }); }
    catch (error) { releaseDependencies(); throw error; }
    const child = execution.process, processPid = execution.processPid;
    observeProcess(child);
    let managed: ManagedExecutionProcess;
    const cleanup = retryableCleanup(async () => {
      try { await execution.cleanup(); } catch (error) { managed.control?.cleanupFailed(); throw error; }
      releaseDependencies();
      request.signal?.removeEventListener("abort", abort);
      managedExecutions.delete(managed);
      managed.control?.unregister();
    });
    const terminate = retryableCleanup(async () => {
      try { await execution.terminate(); } catch (error) { managed.control?.cleanupFailed(); throw error; }
      await cleanup();
    });
    const abort = () => { void terminate().catch(() => {}); };
    let stopped = false;
    managed = { child, processPid, nativeSources: execution.nativeSources, requestId, backend, startedAt,
      timeoutMs: constraints.timeoutMs ?? 300_000, wasStopped: () => stopped, cleanup, terminate };
    const extension = [...principal.chain].reverse().find(ref => ref.kind === "app" || ref.kind === "plugin");
    if (projectDir) managed.control = processManager.register({ projectDir, kind: "command", label: capability.operation,
      backend, startedAt, sessionId: principal.sessionId, target: execution.processTarget ?? (adapter.layout.filesystem === "host"
        ? { kind: "native", pid: processPid ?? child.pid } : { kind: "runtime" }),
      ...(extension ? { extension: { kind: extension.kind as "app" | "plugin", id: extension.id } } : {}),
      activity: () => ({ busy: child.exitCode === null && child.signalCode === null }),
      stop: () => { stopped = true; return terminate(); } });
    managedExecutions.set(managed, projectDir ? projectIdentity(projectDir) : undefined);
    request.signal?.addEventListener("abort", abort, { once: true });
    if (request.signal?.aborted) { await terminate(); request.signal.throwIfAborted(); }
    this.broker.record({
      type: "started",
      requestId,
      parentRequestId: principal.requestId === requestId ? undefined : principal.requestId,
      principal,
      capability: capability.capability,
      operation: capability.operation,
      resource: capability.resource,
      runner: backend,
      pid: processPid ?? child.pid,
      reason: request.reason
    });
    // Windows consumes the ready frame and pauses the pipe. Give callers an
    // opportunity to attach their output listeners before resuming delivery.
    setImmediate(() => child.stdout.resume());
    return managed;
  }

  private resolveCwd(cwd: string | undefined, constraints: ExecutionConstraints, projectDir?: string): string | undefined {
    if (!cwd) return constraints.cwd;
    const candidate = resolve(cwd);
    if (canUseExecutionCwd(constraints, candidate, projectDir)) return candidate;
    throw new Error("执行工作目录超出授权范围");
  }
}

function collectProcess(
  child: SandboxProcess,
  options: { requestId: string; backend: RunnerBackend; startedAt: number; timeoutMs: number; maxOutputBytes: number; cleanup: () => Promise<void>; terminate: () => Promise<void>; signal?: AbortSignal; identity?: { projectDir: string; sessionId?: string } },
  onComplete: (result: CommandExecutionResult) => void,
  signal?: AbortSignal,
  onData?: (data: Buffer) => void
): Promise<CommandExecutionResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let capturedBytes = 0;
    let timedOut = false;
    let settled = false;
    const append = (target: "stdout" | "stderr", chunk: Buffer | string) => {
      const value = String(chunk);
      const remaining = Math.max(0, options.maxOutputBytes - capturedBytes);
      const next = Buffer.byteLength(value, "utf8") > remaining ? Buffer.from(value).subarray(0, remaining).toString("utf8") : value;
      capturedBytes += Buffer.byteLength(next, "utf8");
      if (next) onData?.(Buffer.from(next));
      if (target === "stdout") stdout += next;
      else stderr += next;
      if (next.length !== value.length) truncated = true;
    };
    child.stdout?.on("data", (chunk) => append("stdout", chunk));
    child.stderr?.on("data", (chunk) => append("stderr", chunk));
    const timeout = activeTimer(() => {
      timedOut = true;
      void options.terminate().catch(rejectPromise);
    }, options.timeoutMs, options.identity);
    const onAbort = () => { void options.terminate().catch(rejectPromise); };
    const abortSignal = signal ?? options.signal;
    if (abortSignal?.aborted) onAbort();
    else abortSignal?.addEventListener("abort", onAbort, { once: true });
    // A descendant can keep the root's output pipes open after it exits.
    // Retire the execution boundary on exit, then finish draining on close.
    const onExit = () => { timeout.dispose(); void options.cleanup().catch(rejectPromise); };
    child.once("exit", onExit);
    const onError = async (error: Error) => {
      if (settled) return;
      settled = true;
      timeout.dispose();
      abortSignal?.removeEventListener("abort", onAbort);
      try { await options.cleanup(); } catch { /* preserve the process error */ }
      rejectPromise(error);
    };
    child.once("error", onError);
    const onClose = async (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      timeout.dispose();
      abortSignal?.removeEventListener("abort", onAbort);
      try {
        await options.cleanup();
        const result = {
          requestId: options.requestId,
          code,
          signal,
          stdout,
          stderr,
          timedOut,
          timeoutMs: options.timeoutMs,
          truncated,
          backend: options.backend,
          durationMs: Date.now() - options.startedAt
        };
        onComplete(result);
        resolvePromise(result);
      } catch (error) {
        rejectPromise(error);
      }
    };
    child.once("close", onClose);
    child.stdout?.resume();
    const state = processStates.get(child);
    if (state?.error) void onError(state.error);
    else if (state?.closed) setImmediate(() => { void onClose(...state.closed!); });
    else if (child.exitCode !== null || child.signalCode !== null) onExit();
  });
}

function pathInside(root: string, path: string | undefined): boolean {
  if (!path) return false;
  const relativePath = relative(resolve(root), resolve(path));
  return relativePath === "" || relativePath !== ".." && !relativePath.startsWith(".." + sep) && !isAbsolute(relativePath);
}
