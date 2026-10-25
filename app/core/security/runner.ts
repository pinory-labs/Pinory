import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import type { CapabilityRequest, ExecutionConstraints, PrincipalContext } from "./types.ts";
import { startWindowsJob, hasBundledWindowsJob } from "./windows-job.ts";
import { effectiveRunnerConfig } from "./runner-config.ts";
import { getPinoryShellConfig } from "./shell-config.ts";
import { canAccessExecutionDirectory, extensionStorageAccess, planExtensionDataAccess } from "./directory-access.ts";
import { activeTimer } from "../user-wait.ts";
import { mapCommandResourcePaths } from "../command-paths.ts";

export type RunnerBackend =
  | "local"
  | "restricted-local"
  | "linux-cgroup"
  | "linux-namespace"
  | "linux-sandbox"
  | "macos-sandbox"
  | "container"
  | "windows-sandbox"
  | "isolated-strict";

export type RunnerCapability = {
  backend: RunnerBackend;
  available: boolean;
  enforced: string[];
  reason?: string;
};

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
  readOnlyMounts?: Array<{ source: string; target: string }>;
  /** Host-selected program paths translated only inside a virtual filesystem. */
  mapReadOnlyPaths?: boolean;
  /** Host-selected writable data mounts. Never accept mounts from worker RPC. */
  writableMounts?: Array<{ source: string; target: string }>;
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
  truncated: boolean;
  backend: RunnerBackend;
  durationMs: number;
};

export type ManagedExecutionProcess = {
  child: ChildProcessWithoutNullStreams;
  /** PID of the user command inside a supervisor, when applicable. */
  processPid?: number;
  requestId: string;
  backend: RunnerBackend;
  startedAt: number;
  /** Stop the process tree and release the platform controller. */
  terminate: () => Promise<void>;
  /** Release the platform controller after the process has exited. */
  cleanup: () => Promise<void>;
};

export class RunnerUnavailableError extends Error {
  readonly backend: RunnerBackend;

  constructor(backend: RunnerBackend, reason?: string) {
    super(`Pinory 执行后端不可用：${backend}${reason ? `（${reason}）` : ""}`);
    this.name = "RunnerUnavailableError";
    this.backend = backend;
  }
}

type PlatformProcessControl = { cleanup: () => Promise<void> };
const noopControl: PlatformProcessControl = { cleanup: async () => {} };

type PreparedCommand = {
  executable: string;
  arguments: string[];
  shell: boolean;
  stdin?: string;
  container?: { runtime: string; name: string };
};

type ContainerRuntime = { name: "docker" | "podman"; executable: string };

export class ExecutionRunner {
  private readonly broker: CapabilityBroker;

  constructor(broker: CapabilityBroker) {
    this.broker = broker;
  }

  async run(request: CommandExecutionRequest): Promise<CommandExecutionResult> {
    const managed = await this.start(request);
    const principal = request.authorization?.request.principal ?? request.principal;
    return await collectProcess(managed.child, {
      requestId: managed.requestId,
      backend: managed.backend,
      startedAt: managed.startedAt,
      timeoutMs: request.authorization?.result.snapshot.effectiveConstraints.timeoutMs ?? request.constraints?.timeoutMs ?? 300_000,
      maxOutputBytes: request.authorization?.result.snapshot.effectiveConstraints.maxOutputBytes ?? request.constraints?.maxOutputBytes ?? 4 * 1024 * 1024,
      cleanup: managed.cleanup,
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
        type: result.timedOut ? "failed" : result.code === 0 ? "completed" : "failed",
        requestId: managed.requestId,
        principal,
        capability: capability.capability,
        operation: capability.operation,
        resource: capability.resource,
        runner: managed.backend,
        pid: managed.processPid ?? managed.child.pid,
        durationMs: result.durationMs,
        errorCode: result.timedOut ? "TIMEOUT" : result.code === 0 ? undefined : `EXIT_${result.code ?? "SIGNAL"}`
      });
    }, request.signal, request.onData);
  }

  async start(request: CommandExecutionRequest): Promise<ManagedExecutionProcess> {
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
        shell: request.shell ? (process.platform === "win32" ? "powershell" : "sh") : undefined
      },
      constraints: request.constraints,
      reason: request.reason
    };
    const decision = request.authorization?.result ?? this.broker.assert(capability);
    if (decision.effect !== "allow") throw new RunnerUnavailableError(requestedBackend, "执行授权未生效");
    const constraints = decision.snapshot.effectiveConstraints;
    const backend = resolveBackend(constraints.runner ?? requestedBackend, constraints, request.cwd ?? constraints.cwd);
    if (constraints.network === "proxy") throw new RunnerUnavailableError(backend, "代理网络边界尚未配置");
    if ((constraints.maxMemoryBytes !== undefined || constraints.maxProcesses !== undefined)
      && backend !== "container" && !(process.platform === "win32" && backend === "restricted-local")
      && !(process.platform === "linux" && ["linux-cgroup", "linux-namespace", "linux-sandbox"].includes(backend))) {
      throw new RunnerUnavailableError(backend, "所选后端不能实施请求的内存或进程数限制");
    }
    if (backend === "container" && !resolveContainerRuntime()) {
      throw new RunnerUnavailableError(backend, "找不到 Docker/Podman runtime，已拒绝降级到宿主机");
    }
    if (backend === "container" && !resolveContainerImage(constraints)) {
      throw new RunnerUnavailableError(backend, "未配置可信的 PINORY_CONTAINER_IMAGE，已拒绝降级到宿主机");
    }
    if (backend === "windows-sandbox") {
      throw new RunnerUnavailableError(backend, "Windows Sandbox 尚未配置生命周期后端，已拒绝降级到宿主机");
    }
    if ((backend === "linux-cgroup" || backend === "linux-namespace" || backend === "linux-sandbox") && process.platform !== "linux") {
      throw new RunnerUnavailableError(backend, "只支持 Linux");
    }
    if (backend === "macos-sandbox" && process.platform !== "darwin") {
      throw new RunnerUnavailableError(backend, "只支持 macOS");
    }

    const cwd = this.resolveCwd(request.cwd ?? constraints.cwd, constraints);
    if (constraints.extensionStorage) {
      const data = planExtensionDataAccess(constraints.extensionStorage.data, backend);
      const mergeMounts = (mounts: Array<{ source: string; target: string }>) => [...new Map(mounts.map(mount => [mount.target, mount])).values()];
      request = { ...request, readOnlyMounts: mergeMounts([...(request.readOnlyMounts ?? []), ...data.readOnlyMounts]),
        writableMounts: mergeMounts([...(request.writableMounts ?? []), ...data.writableMounts]) };
    }
    const env = buildEnvironment(request.env, constraints.allowedEnvironment, backend);
    const command = await prepareCommand(request, backend, cwd, constraints, requestId);
    request.signal?.throwIfAborted();
    const startedAt = Date.now();
    let child: ChildProcessWithoutNullStreams;
    let processPid: number | undefined;
    if (process.platform === "win32" && backend === "restricted-local") {
      try {
        const started = await startWindowsJob({
          executable: command.executable, arguments: command.arguments, cwd, env,
          maxProcesses: constraints.maxProcesses, maxMemoryBytes: constraints.maxMemoryBytes,
          signal: request.signal,
          readyToken: `PINORY_JOB_READY_${randomUUID()}`
        });
        child = started.child;
        processPid = started.targetPid;
      } catch (error) {
        throw new RunnerUnavailableError(backend, String(error));
      }
    } else child = spawn(command.executable, command.arguments, {
      cwd,
      env,
      shell: command.shell,
      detached: process.platform !== "win32",
      windowsHide: true,
      // Long-lived managed processes (MCP and channel workers) need a live
      // stdin even when no bootstrap payload is supplied.
      stdio: ["pipe", "pipe", "pipe"]
    }) as ChildProcessWithoutNullStreams;
    if (command.stdin !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(command.stdin);
    }
    observeProcess(child);
    const abortStartup = () => terminateProcessTree(child);
    request.signal?.addEventListener("abort", abortStartup, { once: true });
    const controlPromise = attachPlatformControl(child, backend, requestId, constraints, command, processPid);
    // Windows launches the target suspended inside its Job. Other sandbox
    // commands establish their file/network boundary before executing the target.
    try {
      await controlPromise;
      request.signal?.throwIfAborted();
    } catch (error) {
      terminateProcessTree(child);
      await controlPromise.then(control => control.cleanup(), () => {}).catch(() => {});
      await waitForChildExit(child, 5000);
      throw error;
    } finally { request.signal?.removeEventListener("abort", abortStartup); }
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
    let cleaning: Promise<void> | undefined;
    const cleanup = () => cleaning ??= (async () => {
      try {
        const control = await controlPromise;
        await control.cleanup();
      } catch (error) {
        if (child.exitCode === null && child.signalCode === null) throw error;
      }
    })();
    return {
      child,
      processPid,
      requestId,
      backend,
      startedAt,
      cleanup,
      terminate: async () => {
        const running = child.exitCode === null && child.signalCode === null;
        if (running) terminateProcessTree(child);
        await cleanup();
        // `kill()` and Job Object cleanup are asynchronous on Windows. Do not
        // release a caller-owned cwd or profile until Node has observed the
        // child exit, otherwise Windows can still report the directory busy.
        if (running) await waitForChildExit(child, 5000);
      }
    };
  }

  private resolveCwd(cwd: string | undefined, constraints: ExecutionConstraints): string | undefined {
    if (!cwd) return constraints.cwd;
    const candidate = resolve(cwd);
    if (canAccessExecutionDirectory(constraints, candidate)) return candidate;
    throw new Error("执行工作目录超出授权范围");
  }
}

export function getRunnerCapabilities(): RunnerCapability[] {
  const powershell = process.platform === "win32" && (hasBundledWindowsJob() || Boolean(findPowerShell()));
  const cgroup = process.platform === "linux" && existsSync("/sys/fs/cgroup/cgroup.controllers");
  const sandboxExec = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");
  const containerRuntime = resolveContainerRuntime();
  const containerImage = resolveContainerImage({});
  return [
    { backend: "local", available: true, enforced: ["broker", "environment-filter", "timeout", "output-limit"] },
    {
      backend: "restricted-local",
      available: process.platform !== "win32" || powershell,
      enforced: ["cwd-roots", "environment-filter", "timeout", "output-limit", "process-tree-cleanup"],
      reason: process.platform === "win32" && !powershell ? "Windows PowerShell is required for Job Object lifecycle control" : undefined
    },
    { backend: "linux-cgroup", available: cgroup, enforced: ["cgroup-memory", "cgroup-process-count", "process-group-cleanup"], reason: cgroup ? undefined : "cgroup v2 is unavailable" },
    { backend: "linux-namespace", available: process.platform === "linux" && Boolean(findExecutable("unshare")), enforced: ["user-namespace", "pid-namespace", "network-namespace"], reason: process.platform === "linux" && findExecutable("unshare") ? undefined : "unshare is unavailable" },
    { backend: "linux-sandbox", available: process.platform === "linux" && Boolean(findExecutable("bwrap")), enforced: ["mount-namespace", "pid-namespace", "network-namespace", "workspace-bind"], reason: process.platform === "linux" && findExecutable("bwrap") ? undefined : "bubblewrap (bwrap) is unavailable" },
    { backend: "macos-sandbox", available: sandboxExec, enforced: ["sandbox-profile", "process-group-cleanup"], reason: sandboxExec ? undefined : "sandbox-exec is unavailable" },
    { backend: "container", available: Boolean(containerRuntime && containerImage), enforced: ["read-only-root", "explicit-workspace-bind", "network-boundary", "non-root", "no-new-privileges", "cap-drop", "resource-limits"], reason: containerRuntime && containerImage ? undefined : !containerRuntime ? "Docker/Podman runtime is unavailable" : "PINORY_CONTAINER_IMAGE is not configured" },
    { backend: "windows-sandbox", available: false, enforced: [], reason: "Windows Sandbox integration is not configured" },
    { backend: "isolated-strict", available: Boolean(containerRuntime && containerImage) || process.platform === "linux" && Boolean(findExecutable("bwrap")) || process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec"), enforced: ["platform-sandbox", "workspace-boundary", "network-boundary"], reason: containerRuntime && containerImage ? undefined : process.platform === "linux" && findExecutable("bwrap") ? undefined : process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") ? undefined : "No complete file and network isolation backend is configured" }
  ];
}

function buildEnvironment(requested: Record<string, string> | undefined, allowed: string[] | undefined, backend: RunnerBackend): NodeJS.ProcessEnv {
  const allow = new Set((allowed ?? [
    "PATH", "PATHEXT", "COMSPEC", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE",
    "APPDATA", "LOCALAPPDATA", "LANG", "LANGUAGE", "LC_ALL", "TERM", "CI", "NO_COLOR"
  ]).map(normalizeEnvironmentKey));
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && allow.has(normalizeEnvironmentKey(key)) && !isSecretEnvironmentName(key)) env[key] = value;
  }
  for (const [key, value] of Object.entries(requested ?? {})) {
    // Explicit variables approved in the capability snapshot may include a
    // broker token or a configured API key. They are distinct from inherited
    // host secrets, which are filtered in the loop above.
    if (allow.has(normalizeEnvironmentKey(key))) env[key] = value;
  }
  // Children started by an authorized worker inherit the same platform
  // controller (Job Object, cgroup/process group, or sandbox). Plugin-side
  // launchers use these markers to reject an unmanaged escape path.
  env.PINORY_RUNNER_MANAGED = "1";
  env.PINORY_RUNNER_BACKEND = backend;
  env.PINORY_REQUIRE_RUNNER = "1";
  return env;
}

function normalizeEnvironmentKey(key: string): string {
  return process.platform === "win32" ? key.toLowerCase() : key;
}

function isSecretEnvironmentName(name: string): boolean {
  return /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i.test(name) || /PINORY.*BROKER/i.test(name);
}

async function prepareCommand(
  request: CommandExecutionRequest,
  backend: RunnerBackend,
  cwd: string | undefined,
  constraints: ExecutionConstraints,
  requestId: string
): Promise<PreparedCommand> {
  if (request.mapReadOnlyPaths && (backend === "container" || backend === "linux-sandbox")) {
    const mounts = request.readOnlyMounts ?? [];
    request = { ...request, executable: request.shell ? mapCommandResourcePaths(request.executable, mounts) : request.executable,
      arguments: request.arguments?.map(argument => mapCommandResourcePaths(argument, mounts)) };
  }
  if (backend === "container") return prepareContainerCommand(request, cwd, constraints, requestId);
  const command = request.shell ? await prepareShellCommand(request) : {
    executable: request.executable,
    arguments: request.arguments ?? [],
    stdin: request.stdin
  };
  if (backend === "linux-sandbox") {
    const bwrap = findExecutable("bwrap");
    if (!bwrap) throw new RunnerUnavailableError(backend, "bubblewrap (bwrap) 不存在");
    const args = ["--die-with-parent", "--new-session", "--unshare-all", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"];
    for (const systemPath of ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ld.so.cache", "/etc/alternatives", "/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ssl/certs"])
      if (existsSync(systemPath)) args.push("--ro-bind", systemPath, systemPath);
    if (cwd) args.push(extensionStorageAccess(constraints, cwd) === "read" ? "--ro-bind" : "--bind", cwd, "/workspace", "--chdir", "/workspace");
    for (const mount of request.readOnlyMounts ?? []) args.push("--ro-bind", mount.source, mount.target);
    for (const mount of request.writableMounts ?? []) args.push("--bind", mount.source, mount.target);
    if (constraints.network === "proxy") throw new RunnerUnavailableError(backend, "未配置代理网络边界");
    if (constraints.network === "allow") args.push("--share-net");
    return { executable: bwrap, arguments: [...args, "--", command.executable, ...command.arguments], shell: false, stdin: command.stdin };
  }
  if (backend === "linux-namespace") {
    const unshare = findExecutable("unshare");
    if (!unshare) throw new RunnerUnavailableError(backend, "unshare 不存在");
    const args = ["--user", "--map-root-user", "--mount", "--pid", "--fork", "--mount-proc"];
    if (constraints.network !== "allow") args.push("--net");
    return { executable: unshare, arguments: [...args, "--", command.executable, ...command.arguments], shell: false, stdin: command.stdin };
  }
  if (backend !== "macos-sandbox") return { ...command, shell: false };
  if (!existsSync("/usr/bin/sandbox-exec")) throw new RunnerUnavailableError(backend, "sandbox-exec 不存在");
  const profile = buildMacSandboxProfile(cwd, constraints, request.readOnlyMounts, request.writableMounts);
  return {
    executable: "/usr/bin/sandbox-exec",
    arguments: ["-p", profile, command.executable, ...command.arguments],
    shell: false,
    stdin: command.stdin
  };
}

async function prepareShellCommand(request: CommandExecutionRequest): Promise<Pick<PreparedCommand, "executable" | "arguments" | "stdin">> {
  const config = await getPinoryShellConfig();
  const commandText = [request.executable, ...(request.arguments ?? [])].join(" ");
  if (config.commandTransport === "stdin") {
    return { executable: config.shell, arguments: config.args, stdin: commandText };
  }
  return { executable: config.shell, arguments: [...config.args, commandText], stdin: request.stdin };
}

function buildMacSandboxProfile(cwd: string | undefined, constraints: ExecutionConstraints, mounts?: CommandExecutionRequest["readOnlyMounts"], writableMounts?: CommandExecutionRequest["writableMounts"]): string {
  const quote = (value: string) => value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow file-read* (subpath \"/usr\") (subpath \"/System\") (subpath \"/Library\"))"
  ];
  for (const root of [cwd, ...(constraints.roots ?? [])].filter(Boolean)) {
    const directory = resolve(root as string);
    lines.push(`(allow file-read* (subpath "${quote(directory)}"))`);
    lines.push(`(allow file-write* (subpath "${quote(directory)}"))`);
  }
  for (const mount of mounts ?? []) {
    lines.push(`(allow file-read* (subpath "${quote(resolve(mount.source))}"))`);
    lines.push(`(deny file-write* (subpath "${quote(resolve(mount.source))}"))`);
  }
  for (const mount of writableMounts ?? []) {
    lines.push(`(allow file-read* (subpath "${quote(resolve(mount.source))}"))`);
    lines.push(`(allow file-write* (subpath "${quote(resolve(mount.source))}"))`);
  }
  if (constraints.network === "proxy") throw new RunnerUnavailableError("macos-sandbox", "未配置代理网络边界");
  if (constraints.network === "allow") lines.push("(allow network*)");
  return lines.join(" ");
}

function prepareContainerCommand(
  request: CommandExecutionRequest,
  cwd: string | undefined,
  constraints: ExecutionConstraints,
  requestId: string
): PreparedCommand {
  const runtime = resolveContainerRuntime();
  const image = resolveContainerImage(constraints);
  if (!runtime) throw new RunnerUnavailableError("container", "找不到 Docker/Podman runtime");
  if (!image) throw new RunnerUnavailableError("container", "未配置可信的 PINORY_CONTAINER_IMAGE");
  if (!cwd) throw new RunnerUnavailableError("container", "container Runner 要求显式 cwd 和工作区挂载");
  if (constraints.network === "proxy") throw new RunnerUnavailableError("container", "container Runner 尚未配置代理网络边界");
  const name = `pinory-${requestId.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 48)}-${randomUUID().slice(0, 8)}`;
  const user = resolveContainerUser(constraints);
  const args = [
    "run", "--rm", "--interactive", "--pull=never", "--name", name,
    "--label", `com.pinory.request=${requestId.replace(/[^a-zA-Z0-9_.-]/g, "-")}`,
    "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--pids-limit", String(Math.max(1, Math.floor(constraints.maxProcesses ?? 256))),
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev",
    "--mount", `type=bind,source=${cwd},target=/workspace${extensionStorageAccess(constraints, cwd) === "read" ? ",readonly" : ""}`,
    "--workdir", "/workspace", "--user", user,
    "--network", constraints.network === "allow" ? "bridge" : "none"
  ];
  for (const mount of request.readOnlyMounts ?? []) {
    if (mount.source.includes(",") || mount.target.includes(",") || !mount.target.startsWith("/pinory/")) {
      throw new RunnerUnavailableError("container", "无效的只读 runtime 挂载");
    }
    args.push("--mount", `type=bind,source=${mount.source},target=${mount.target},readonly`);
  }
  for (const mount of request.writableMounts ?? []) {
    if (mount.source.includes(",") || mount.target.includes(",") || !mount.target.startsWith("/pinory/")) {
      throw new RunnerUnavailableError("container", "无效的数据可写挂载");
    }
    args.push("--mount", `type=bind,source=${mount.source},target=${mount.target}`);
  }
  if (constraints.maxMemoryBytes !== undefined) {
    args.push("--memory", String(Math.max(1, Math.floor(constraints.maxMemoryBytes))));
  }
  const hostEnv = buildEnvironment(request.env, constraints.allowedEnvironment, "container");
  for (const [key, value] of Object.entries(hostEnv)) {
    if (value === undefined || !isContainerEnvironmentKey(key, constraints.allowedEnvironment)) continue;
    args.push("--env", `${key}=${value}`);
  }
  args.push(image);
  if (request.shell) {
    args.push("/bin/sh", "-lc", [request.executable, ...(request.arguments ?? []).map(shellQuote)].join(" "));
  } else {
    args.push(request.executable, ...(request.arguments ?? []));
  }
  return { executable: runtime.executable, arguments: args, shell: false, container: { runtime: runtime.executable, name } };
}

export function resolveContainerRuntime(): ContainerRuntime | undefined {
  const configured = effectiveRunnerConfig().runtime;
  if (configured && configured !== "auto" && configured !== "docker" && configured !== "podman") return undefined;
  const candidates = configured === "docker" ? ["docker"] : configured === "podman" ? ["podman"] : ["docker", "podman"];
  for (const name of candidates) {
    const executable = findExecutable(name);
    if (executable) return { name: name as ContainerRuntime["name"], executable };
  }
  return undefined;
}

function resolveContainerImage(constraints: ExecutionConstraints): string | undefined {
  const image = (constraints.containerImage ?? effectiveRunnerConfig().image)?.trim();
  if (!image || !/^[a-zA-Z0-9][a-zA-Z0-9._/@:-]*$/.test(image)) return undefined;
  return image;
}

function resolveContainerUser(constraints: ExecutionConstraints): string {
  const user = (constraints.containerUser ?? process.env.PINORY_CONTAINER_USER ?? "65532:65532").trim();
  return /^\d+(?::\d+)?$/.test(user) ? user : "65532:65532";
}

function isContainerEnvironmentKey(key: string, allowed: string[] | undefined): boolean {
  if (["LANG", "LANGUAGE", "LC_ALL", "TERM", "CI", "NO_COLOR", "PINORY_RUNNER_MANAGED", "PINORY_RUNNER_BACKEND", "PINORY_REQUIRE_RUNNER"].includes(key.toUpperCase())) return true;
  return Boolean(allowed?.some((item) => normalizeEnvironmentKey(item) === normalizeEnvironmentKey(key))
    && !/^(?:PATH|PATHEXT|COMSPEC|SystemRoot|WINDIR|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(key));
}

function shellQuote(value: string): string {
  return value === "" ? "''" : `'${value.replaceAll("'", "'\\\"'\\\"'")}'`;
}

async function attachPlatformControl(
  child: ChildProcess,
  backend: RunnerBackend,
  requestId: string,
  constraints: ExecutionConstraints,
  command: PreparedCommand,
  processPid?: number
): Promise<PlatformProcessControl> {
  if (!child.pid) return noopControl;
  if (backend === "container" && command.container) {
    const container = createContainerControl(command.container.runtime, command.container.name);
    return process.platform === "win32" ? container : combineControls(container, createProcessGroupControl(child.pid));
  }
  if (process.platform === "win32" && backend === "restricted-local") {
    // The child is the supervisor. Closing it releases KILL_ON_JOB_CLOSE.
    return { cleanup: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await waitForChildExit(child, 5000);
      // Job termination is asynchronous; supervisor exit alone does not mean
      // the real target has released its working directory or profile handles.
      if (processPid) await waitForWindowsTargetExit(processPid);
    } };
  }
  if (process.platform === "linux" && (backend === "linux-cgroup" || ((backend === "linux-sandbox" || backend === "linux-namespace") && (constraints.maxMemoryBytes !== undefined || constraints.maxProcesses !== undefined)))) {
    const cgroup = createLinuxCgroupControl(child.pid, requestId, constraints, backend);
    const processGroup = createProcessGroupControl(child.pid);
    return combineControls(cgroup, processGroup);
  }
  if (process.platform !== "win32" && (backend === "restricted-local" || backend === "linux-namespace" || backend === "linux-sandbox" || backend === "macos-sandbox")) {
    return createProcessGroupControl(child.pid);
  }
  return noopControl;
}

function combineControls(...controls: PlatformProcessControl[]): PlatformProcessControl {
  return {
    cleanup: async () => {
      for (const control of controls) await control.cleanup();
    }
  };
}

export function resolveBackend(requested: RunnerBackend, constraints: ExecutionConstraints, cwd?: string): RunnerBackend {
  if (requested !== "isolated-strict") return requested;
  if (cwd && resolveContainerRuntime() && resolveContainerImage(constraints)) return "container";
  const capabilities = getRunnerCapabilities();
  if (capabilities.some((item) => item.backend === "linux-sandbox" && item.available)) return "linux-sandbox";
  if (capabilities.some((item) => item.backend === "macos-sandbox" && item.available)) return "macos-sandbox";
  throw new RunnerUnavailableError("isolated-strict", "当前平台没有可用的完整 sandbox 后端，已拒绝降级到宿主机");
}

function createContainerControl(runtime: string, name: string): PlatformProcessControl {
  return {
    cleanup: async () => {
      await new Promise<void>((resolveCleanup) => {
        const cleanup = spawn(runtime, ["rm", "-f", name], { windowsHide: true, stdio: "ignore" });
        const timer = setTimeout(() => { try { cleanup.kill(); } catch { /* already exited */ } resolveCleanup(); }, 5000);
        cleanup.once("error", () => { clearTimeout(timer); resolveCleanup(); });
        cleanup.once("close", () => { clearTimeout(timer); resolveCleanup(); });
      });
    }
  };
}

function findExecutable(name: string): string | undefined {
  const result = spawnSync(process.platform === "win32" ? "where.exe" : "which", [name], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) return undefined;
  return String(result.stdout).split(/\r?\n/).map((line) => line.trim()).find(Boolean);
}

const processStates = new WeakMap<ChildProcess, { closed?: [number | null, NodeJS.Signals | null]; error?: Error }>();
function observeProcess(child: ChildProcess): void {
  const state: { closed?: [number | null, NodeJS.Signals | null]; error?: Error } = {};
  processStates.set(child, state);
  child.once("error", error => { state.error = error; });
  child.once("close", (code, signal) => { state.closed = [code, signal]; });
}

function collectProcess(
  child: ChildProcess,
  options: { requestId: string; backend: RunnerBackend; startedAt: number; timeoutMs: number; maxOutputBytes: number; cleanup: () => Promise<void>; signal?: AbortSignal; identity?: { projectDir: string; sessionId?: string } },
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
      terminateProcessTree(child);
    }, options.timeoutMs, options.identity);
    const onAbort = () => { terminateProcessTree(child); };
    const abortSignal = signal ?? options.signal;
    if (abortSignal?.aborted) onAbort();
    else abortSignal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", async (error) => {
      timeout.dispose();
      abortSignal?.removeEventListener("abort", onAbort);
      try { await options.cleanup(); } catch { /* preserve the process error */ }
      rejectPromise(error);
    });
    const onClose = async (code: number | null, signal: NodeJS.Signals | null) => {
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
    if (state?.error) { timeout.dispose(); rejectPromise(state.error); }
    else if (state?.closed) setImmediate(() => { void onClose(...state.closed!); });
  });
}

function terminateProcessTree(child: ChildProcess): void {
  if (child.pid && process.platform !== "win32") {
    try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }
    return;
  }
  child.kill();
}

function createProcessGroupControl(pid: number): PlatformProcessControl {
  return {
    cleanup: async () => {
      if (process.platform === "win32") return;
      try { process.kill(-pid, "SIGTERM"); } catch { return; }
      await new Promise((resolveCleanup) => setTimeout(resolveCleanup, 100));
      try { process.kill(-pid, "SIGKILL"); } catch { /* group already exited */ }
    }
  };
}


function findPowerShell(): string | undefined {
  const systemRoot = process.env.SystemRoot;
  const candidates = [
    systemRoot ? join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "",
    systemRoot ? join(systemRoot, "System32", "pwsh.exe") : "",
    "powershell.exe"
  ].filter(Boolean);
  return candidates.find((candidate) => candidate === "powershell.exe" || existsSync(candidate));
}


function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolveExit) => {
    const timer = setTimeout(resolveExit, timeoutMs);
    child.once("close", () => { clearTimeout(timer); resolveExit(); });
    child.once("error", () => { clearTimeout(timer); resolveExit(); });
  });
}

async function waitForWindowsTargetExit(pid: number): Promise<void> {
  const deadline = Date.now() + 5000;
  for (;;) {
    try { process.kill(pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    if (Date.now() >= deadline) throw new Error("Windows Job target has not finished terminating");
    await new Promise(resolveExit => setTimeout(resolveExit, 10));
  }
}

function createLinuxCgroupControl(pid: number, requestId: string, constraints: ExecutionConstraints, backend: "linux-cgroup" | "linux-sandbox" | "linux-namespace" = "linux-cgroup"): PlatformProcessControl {
  const root = "/sys/fs/cgroup";
  if (!existsSync(join(root, "cgroup.controllers"))) throw new RunnerUnavailableError(backend, "cgroup v2 不可用");
  const safeId = requestId.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
  const directory = join(root, `pinory-${safeId}`);
  try {
    mkdirSync(directory);
    if (constraints.maxMemoryBytes) writeFileSync(join(directory, "memory.max"), String(Math.max(1, Math.floor(constraints.maxMemoryBytes))));
    if (constraints.maxProcesses) writeFileSync(join(directory, "pids.max"), String(Math.max(1, Math.floor(constraints.maxProcesses))));
    writeFileSync(join(directory, "cgroup.procs"), String(pid));
  } catch (error) {
    try { rmSync(directory, { recursive: true, force: true }); } catch { /* best effort */ }
    throw new RunnerUnavailableError(backend, `无法建立 cgroup：${String(error)}`);
  }
  return {
    cleanup: async () => {
      try { process.kill(-pid, "SIGTERM"); } catch { /* process group already exited */ }
      await new Promise((resolveCleanup) => setTimeout(resolveCleanup, 100));
      try { process.kill(-pid, "SIGKILL"); } catch { /* group already exited */ }
      try { rmSync(directory, { recursive: true, force: true }); } catch { /* process exit may still be settling */ }
    }
  };
}
