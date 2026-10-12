import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { appDir, buildDir, projectRoot } from "../paths.ts";
import { ExecutionRunner, RunnerUnavailableError, resolveBackend, type AuthorizedExecution, type ManagedExecutionProcess } from "./runner.ts";
import type { CapabilityBroker } from "./broker.ts";
import { WorkerRpc, type RpcHandler } from "./worker-rpc.ts";
import { mapExtensionDataDirectories } from "../../../resources/extension-runtime/extension-data.ts";

export type WorkerPlan = {
  executable: string; args: string[]; cwd: string; mounts: Array<{ source: string; target: string }>;
  writableMounts?: Array<{ source: string; target: string }>;
  projectDir: string; pluginPath?: string;
};

/** Host-owned extension code and its shared dependencies; data mounts are allocated separately. */
export function planExtensionCodeMounts(pluginPath: string, backend: import("./runner.ts").RunnerBackend): WorkerPlan["mounts"] {
  const mounts = [{ source: pluginPath, target: "/pinory/resources/extensions/plugin" }];
  const runtime = join(projectRoot, "resources", "extension-runtime");
  if (existsSync(runtime)) mounts.push({ source: runtime, target: "/pinory/resources/extension-runtime" });
  if (backend !== "container") mounts.push({ source: join(projectRoot, "node_modules"), target: "/pinory/node_modules" });
  if (backend === "macos-sandbox") mounts.push({ source: dirname(process.execPath), target: dirname(process.execPath) });
  if (backend !== "container" && backend !== "linux-sandbox") for (const mount of mounts) mount.target = mount.source;
  return mounts;
}

export function planRunnerWorker(projectDir: string, authorization: AuthorizedExecution, pluginPath?: string): WorkerPlan {
  const constraints = authorization.result.snapshot.effectiveConstraints;
  const backend = resolveBackend(constraints.runner ?? "restricted-local", constraints, projectDir);
  if (backend === "windows-sandbox") throw new RunnerUnavailableError(backend, "Windows Sandbox 生命周期后端尚未配置");
  const virtual = backend === "container" || backend === "linux-sandbox";
  const compiled = join(buildDir, "server", "security-worker.js");
  const source = join(appDir, "core", "security", "worker-entry.ts");
  if ((virtual || backend === "macos-sandbox") && !existsSync(compiled)) throw new RunnerUnavailableError(backend, "请先构建 security-worker 运行代码");
  const useCompiled = virtual || backend === "macos-sandbox" || !existsSync(source);
  const entry = useCompiled ? compiled : source;
  const mounts = [{ source: dirname(entry), target: "/pinory/runtime" }];
  // Linux container dependencies belong to its image. Windows pnpm junctions
  // and native modules must never be treated as portable Linux dependencies.
  if (pluginPath) mounts.push(...planExtensionCodeMounts(pluginPath, backend));
  else if (backend !== "container") mounts.push({ source: join(projectRoot, "node_modules"), target: "/pinory/node_modules" });
  // Non-virtual platforms retain their host paths, read-only in the macOS profile.
  if (!virtual) for (const mount of mounts) mount.target = mount.source;
  if (backend === "macos-sandbox" && !pluginPath) mounts.push({ source: dirname(process.execPath), target: dirname(process.execPath) });
  return {
    executable: backend === "container" ? "node" : process.execPath,
    args: ["--experimental-strip-types", "--experimental-default-type=module", virtual ? "/pinory/runtime/security-worker.js" : entry],
    cwd: resolve(constraints.cwd ?? projectDir), mounts,
    // Project identity is not permission to mount its root. Data-only workers
    // retain a logical project identifier even when that directory is absent.
    projectDir: virtual ? mapExtensionDataDirectories({ project: projectDir }, [
      { source: constraints.cwd ?? projectDir, target: "/workspace" }
    ]).project ?? "/pinory/project" : resolve(projectDir),
    pluginPath: pluginPath ? virtual ? "/pinory/resources/extensions/plugin" : pluginPath : undefined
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
    const managed = await new ExecutionRunner(broker).start({
      executable: plan.executable, arguments: plan.args, cwd: plan.cwd, readOnlyMounts: plan.mounts, writableMounts: plan.writableMounts,
      authorization, constraints: authorization.result.snapshot.effectiveConstraints
    });
    return new RunnerWorker(managed, handler, Math.min(16 * 1024 * 1024, authorization.result.snapshot.effectiveConstraints.maxOutputBytes ?? 4 * 1024 * 1024));
  }
  close(): Promise<void> {
    if (!this.closing) this.closing = this.managed.terminate().finally(() => this.rpc.close());
    return this.closing;
  }
}
