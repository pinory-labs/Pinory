import { packageMountTarget } from "./sandbox/mount-identity.ts";
import { sandboxLayout } from "./sandbox/registry.ts";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { SandboxMount } from "./sandbox/types.ts";
import { dirname, join, resolve } from "node:path";
import { appDir, buildDir } from "../paths.ts";
import { extensionSdkMounts } from "./sandbox/sdk-mounts.ts";
import { ExecutionRunner, RunnerUnavailableError, resolveBackend, type AuthorizedExecution, type ManagedExecutionProcess } from "./runner.ts";
import type { CapabilityBroker } from "./broker.ts";
import { WorkerRpc, type RpcHandler } from "./worker-rpc.ts";
import { executionProjectPath } from "./sandbox/environment.ts";
import type { DependencyUse } from "../extension-dependency-lifecycle.ts";

export type WorkerPlan = {
  executable: string; args: string[]; cwd: string; mounts: SandboxMount[];
  writableMounts?: Array<{ source: string; target: string }>;
  dependencyUses?: readonly DependencyUse[];
  projectDir: string; pluginPath?: string; backend: import("./runner.ts").RunnerBackend;
};

/** Host-owned extension code and its shared dependencies; data mounts are allocated separately. */
export function planExtensionCodeMounts(pluginPath: string, backend: import("./runner.ts").RunnerBackend,
  packageIdentity = pluginPath, dependencyModulesPath?: string, packageFingerprint?: string): WorkerPlan["mounts"] {
  const filesystem = sandboxLayout(backend).filesystem;
  const packageTarget = filesystem === "mapped" ? packageMountTarget(packageIdentity) : pluginPath;
  const token = backend === "container" && packageFingerprint ? randomUUID() : undefined;
  return [{ source: pluginPath, target: packageTarget, ...(token ? { preparedArtifact: { token, fingerprint: packageFingerprint } } : {}) },
    ...(dependencyModulesPath ? [{ source: dependencyModulesPath,
      ...(token ? { preparedArtifact: { token } } : {}),
      // Prepared packages contain this mountpoint. Keeping dependencies under
      // their package also preserves npm file:/workspace links to vendor files.
      target: filesystem === "mapped" ? `${packageTarget}/node_modules` : join(packageTarget, "node_modules") }] : []),
    ...extensionSdkMounts(filesystem)];
}

export function planRunnerWorker(projectDir: string, authorization: AuthorizedExecution, pluginPath?: string,
  workerPackagePath?: string, dependencyModulesPath?: string, packageFingerprint?: string): WorkerPlan {
  const constraints = authorization.result.snapshot.effectiveConstraints;
  const backend = resolveBackend(constraints.runner ?? "restricted-local", constraints, projectDir);
  const virtual = sandboxLayout(backend).filesystem === "mapped";
  const compiled = join(buildDir, "server", "security-worker.mjs");
  const source = join(appDir, "core", "security", "worker-entry.ts");
  if (sandboxLayout(backend).compiledWorker && !existsSync(compiled)) throw new RunnerUnavailableError(backend, "请先构建 security-worker 运行代码");
  const useCompiled = sandboxLayout(backend).compiledWorker || !existsSync(source);
  const entry = useCompiled ? compiled : source;
  const mounts: SandboxMount[] = [{ source: dirname(entry), target: "/pinory/worker" }];
  // Linux container dependencies belong to its image. Windows pnpm junctions
  // and native modules must never be treated as portable Linux dependencies.
  if (pluginPath) mounts.push(...planExtensionCodeMounts(workerPackagePath ?? pluginPath, backend, pluginPath, dependencyModulesPath, packageFingerprint));
  // Non-virtual platforms retain their host paths, read-only in the macOS profile.
  if (!virtual) for (const mount of mounts) mount.target = mount.source;
  return {
    executable: sandboxLayout(backend).nodeExecutable,
    args: [...(useCompiled ? [] : ["--experimental-strip-types"]), virtual ? "/pinory/worker/security-worker.mjs" : entry],
    cwd: resolve(constraints.cwd ?? projectDir), mounts,
    // Every entry retains the host-selected project identity and path mapping.
    projectDir: executionProjectPath(projectDir, sandboxLayout(backend).filesystem) ?? resolve(projectDir),
    pluginPath: pluginPath ? virtual ? packageMountTarget(pluginPath) : workerPackagePath ?? pluginPath : undefined, backend
  };
}

export class RunnerWorker {
  private readonly managed: ManagedExecutionProcess;
  readonly rpc: WorkerRpc;
  private closeListener?: (error: Error) => void;
  private closeError?: Error;
  get onclose(): ((error: Error) => void) | undefined { return this.closeListener; }
  set onclose(listener: ((error: Error) => void) | undefined) {
    this.closeListener = listener;
    if (listener && this.closeError) queueMicrotask(() => listener(this.closeError!));
  }
  onstderr?: (chunk: string) => void;
  private closing?: Promise<void>;
  private intentionalClose = false;
  private exit?: { code: number | null; signal: NodeJS.Signals | null };
  private processClosed: Promise<void>;
  private unavailableArtifact = false;
  private artifactOutput = "";
  private resolveProcessClosed!: () => void;
  private constructor(managed: ManagedExecutionProcess, handler: RpcHandler, limit: number, artifactToken?: string) {
    this.managed = managed;
    if (managed.nativeSources) managed.nativeSources.onRevoke = async () => {
      this.intentionalClose = true;
      this.notifyClosed(Object.assign(new Error('Worker shared access was revoked'), {code:'SOURCE_REVOKED'}));
      await this.close();
    };
    this.processClosed = new Promise(resolve => { this.resolveProcessClosed = resolve; });
    managed.child.once("exit", (code, signal) => { this.exit = { code, signal }; });
    if (managed.child.exitCode !== null || managed.child.signalCode !== null)
      this.exit = { code: managed.child.exitCode, signal: managed.child.signalCode };
    this.rpc = new WorkerRpc(managed.child.stdout, managed.child.stdin, handler, limit, () => this.waitForDisconnectError());
    this.rpc.onclose = error => {
      if (!this.intentionalClose) this.notifyClosed(this.withProcessContext(error));
      void this.close();
    };
    managed.child.stderr.on("data", chunk => {
      if (artifactToken && !this.unavailableArtifact) {
        this.artifactOutput = (this.artifactOutput + String(chunk)).slice(-256);
        this.unavailableArtifact = this.artifactOutput.includes("PINORY_ARTIFACT_UNAVAILABLE:" + artifactToken);
      }
      this.onstderr?.(String(chunk));
    });
    managed.child.once("close", (code, signal) => {
      if (!this.exit) this.exit = { code, signal };
      this.resolveProcessClosed();
      this.rpc.close(this.disconnectedError());
    });
    managed.child.once("error", error => this.rpc.close(error));
  }
  private notifyClosed(error: Error): void {
    if (this.closeError) return;
    this.closeError = error;
    this.closeListener?.(error);
  }
  private disconnectedError(): Error {
    if (this.intentionalClose) return new Error("Worker RPC closed");
    if (this.unavailableArtifact) return Object.assign(new Error("Prepared extension artifact is no longer available"),
      { code: "PREPARED_ARTIFACT_UNAVAILABLE" });
    const exit = this.exit ?? (this.managed.child.exitCode !== null || this.managed.child.signalCode !== null
      ? { code: this.managed.child.exitCode, signal: this.managed.child.signalCode } : undefined);
    if (!exit) {
      const error = new Error(`Worker output closed while its process was still running (backend=${this.managed.backend}, pid=${this.pid ?? "unknown"})`);
      error.name = "WorkerTransportClosedError";
      Object.assign(error, { code: "WORKER_OUTPUT_CLOSED", backend: this.managed.backend, pid: this.pid });
      return error;
    }
    const error = new Error(`Worker process exited (code=${exit.code ?? "unknown"}, signal=${exit.signal ?? "none"})`);
    error.name = "WorkerProcessExitedError";
    Object.assign(error, { code: "WORKER_PROCESS_EXITED", exitCode: exit.code, signal: exit.signal,
      backend: this.managed.backend, pid: this.pid });
    return error;
  }
  private withProcessContext(error: Error): Error {
    const details = error as Error & { code?: unknown; backend?: unknown; pid?: unknown };
    if (details.backend && details.pid) return error;
    const enriched = new Error(error.message, { cause: error });
    enriched.name = error.name;
    Object.assign(enriched, {
      ...(typeof details.code === "string" ? { code: details.code } : { code: "WORKER_TRANSPORT_ERROR" }),
      backend: this.managed.backend,
      pid: this.pid
    });
    return enriched;
  }
  private async waitForDisconnectError(): Promise<Error> {
    if (this.intentionalClose) return new Error("Worker RPC closed");
    await Promise.race([this.processClosed, new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 1000); timer.unref();
    })]);
    return this.disconnectedError();
  }
  get pid(): number | undefined { return this.managed.processPid ?? this.managed.child.pid; }
  get processControl() { return this.managed.control; }
  get nativeSources() { return this.managed.nativeSources; }
  static async start(broker: CapabilityBroker, authorization: AuthorizedExecution, plan: WorkerPlan, handler: RpcHandler): Promise<RunnerWorker> {
    const constraints = { ...authorization.result.snapshot.effectiveConstraints, runner: plan.backend };
    const pinnedAuthorization = { ...authorization, result: { ...authorization.result,
      snapshot: { ...authorization.result.snapshot, effectiveConstraints: constraints } } };
    const managed = await new ExecutionRunner(broker).start({
      executable: plan.executable, arguments: plan.args, cwd: plan.cwd, readOnlyMounts: plan.mounts, writableMounts: plan.writableMounts,
      authorization: pinnedAuthorization, constraints, persistentService: true, dependencyUses: plan.dependencyUses
    });
    return new RunnerWorker(managed, handler, Math.min(16 * 1024 * 1024, authorization.result.snapshot.effectiveConstraints.maxOutputBytes ?? 4 * 1024 * 1024),
      plan.mounts.find(mount => mount.preparedArtifact)?.preparedArtifact?.token);
  }
  close(): Promise<void> {
    this.intentionalClose = true;
    if (!this.closing) this.closing = this.managed.terminate().finally(() => this.rpc.close());
    return this.closing;
  }
}
