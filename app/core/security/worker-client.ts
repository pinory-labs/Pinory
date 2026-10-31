import { packageMountTarget } from "./sandbox/mount-identity.ts";
import { sandboxLayout } from "./sandbox/registry.ts";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { appDir, buildDir } from "../paths.ts";
import { extensionSdkMounts } from "./sandbox/sdk-mounts.ts";
import { ExecutionRunner, RunnerUnavailableError, resolveBackend, type AuthorizedExecution, type ManagedExecutionProcess } from "./runner.ts";
import type { CapabilityBroker } from "./broker.ts";
import { WorkerRpc, type RpcHandler } from "./worker-rpc.ts";
import { executionProjectPath } from "./sandbox/environment.ts";

export type WorkerPlan = {
  executable: string; args: string[]; cwd: string; mounts: Array<{ source: string; target: string }>;
  writableMounts?: Array<{ source: string; target: string }>;
  projectDir: string; pluginPath?: string; backend: import("./runner.ts").RunnerBackend;
};

/** Host-owned extension code and its shared dependencies; data mounts are allocated separately. */
export function planExtensionCodeMounts(pluginPath: string, backend: import("./runner.ts").RunnerBackend): WorkerPlan["mounts"] {
  const filesystem = sandboxLayout(backend).filesystem;
  return [{ source: pluginPath, target: filesystem === "mapped" ? packageMountTarget(pluginPath) : pluginPath },
    ...extensionSdkMounts(filesystem)];
}

export function planRunnerWorker(projectDir: string, authorization: AuthorizedExecution, pluginPath?: string): WorkerPlan {
  const constraints = authorization.result.snapshot.effectiveConstraints;
  const backend = resolveBackend(constraints.runner ?? "restricted-local", constraints, projectDir);
  const virtual = sandboxLayout(backend).filesystem === "mapped";
  const compiled = join(buildDir, "server", "security-worker.mjs");
  const source = join(appDir, "core", "security", "worker-entry.ts");
  if (sandboxLayout(backend).compiledWorker && !existsSync(compiled)) throw new RunnerUnavailableError(backend, "请先构建 security-worker 运行代码");
  const useCompiled = sandboxLayout(backend).compiledWorker || !existsSync(source);
  const entry = useCompiled ? compiled : source;
  const mounts = [{ source: dirname(entry), target: "/pinory/worker" }];
  // Linux container dependencies belong to its image. Windows pnpm junctions
  // and native modules must never be treated as portable Linux dependencies.
  if (pluginPath) mounts.push(...planExtensionCodeMounts(pluginPath, backend));
  // Non-virtual platforms retain their host paths, read-only in the macOS profile.
  if (!virtual) for (const mount of mounts) mount.target = mount.source;
  return {
    executable: sandboxLayout(backend).nodeExecutable,
    args: [...(useCompiled ? [] : ["--experimental-strip-types"]), virtual ? "/pinory/worker/security-worker.mjs" : entry],
    cwd: resolve(constraints.cwd ?? projectDir), mounts,
    // Every entry retains the host-selected project identity and path mapping.
    projectDir: executionProjectPath(projectDir, sandboxLayout(backend).filesystem) ?? resolve(projectDir),
    pluginPath: pluginPath ? virtual ? packageMountTarget(pluginPath) : pluginPath : undefined, backend
  };
}

export class RunnerWorker {
  private readonly managed: ManagedExecutionProcess;
  readonly rpc: WorkerRpc;
  onclose?: () => void;
  onstderr?: (chunk: string) => void;
  private closing?: Promise<void>;
  private constructor(managed: ManagedExecutionProcess, handler: RpcHandler, limit: number) {
    this.managed = managed;
    this.rpc = new WorkerRpc(managed.child.stdout, managed.child.stdin, handler, limit);
    this.rpc.onclose = () => { this.onclose?.(); void this.close(); };
    managed.child.stderr.on("data", chunk => this.onstderr?.(String(chunk)));
    managed.child.once("close", () => this.rpc.close());
    managed.child.once("error", error => this.rpc.close(error));
  }
  get pid(): number | undefined { return this.managed.processPid ?? this.managed.child.pid; }
  static async start(broker: CapabilityBroker, authorization: AuthorizedExecution, plan: WorkerPlan, handler: RpcHandler): Promise<RunnerWorker> {
    const constraints = { ...authorization.result.snapshot.effectiveConstraints, runner: plan.backend };
    const pinnedAuthorization = { ...authorization, result: { ...authorization.result,
      snapshot: { ...authorization.result.snapshot, effectiveConstraints: constraints } } };
    const managed = await new ExecutionRunner(broker).start({
      executable: plan.executable, arguments: plan.args, cwd: plan.cwd, readOnlyMounts: plan.mounts, writableMounts: plan.writableMounts,
      authorization: pinnedAuthorization, constraints, persistentService: true
    });
    return new RunnerWorker(managed, handler, Math.min(16 * 1024 * 1024, authorization.result.snapshot.effectiveConstraints.maxOutputBytes ?? 4 * 1024 * 1024));
  }
  close(): Promise<void> {
    if (!this.closing) this.closing = this.managed.terminate().finally(() => this.rpc.close());
    return this.closing;
  }
}
