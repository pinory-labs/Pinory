import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ExecutionConstraints } from "../types.ts";
import { effectiveRunnerConfig } from "../runner-config.ts";
import { normalizeEnvironmentKey } from "./environment.ts";
import { RunnerUnavailableError, type SandboxAdapter, type SandboxStartContext } from "./types.ts";
import { startManagedProcess, createProcessGroupControl, combineControls } from "./process.ts";
import { containerInvocation, resolveContainerEngine, pathInWsl, type ContainerEngine } from "./container-engine.ts";
import { projectContainers, containerTaskSupervisor, containerTaskCleanup } from "./project-containers.ts";
import { runtimeExecutableTarget, runtimeExecutablePath, runtimeVersions } from "../../../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeInstallation } from "../../../../resources/extension-runtime/runtime-environment.mjs";
import { runtimeDir } from "../../paths.ts";
import { projectRoot } from "../../paths.ts";
import { assertContainerEngineReady, runContainerCommand } from "./container-command.ts";

export const resolveContainerRuntime = resolveContainerEngine;
// Chromium and other browser workloads use shared memory for renderer
// processes. Docker's 64 MiB default can exhaust independently of the
// container's overall memory budget. Increase the demand-allocated limit as a
// common container default, not a browser-specific exception.
export const DEFAULT_CONTAINER_SHARED_MEMORY_BYTES = 512 * 1024 * 1024;
function containerRuntime(language: "node" | "python") {
  const installed = resolveRuntimeInstallation(runtimeDir, language, "linux", process.arch);
  const version = installed?.version ?? runtimeVersions[language];
  return { version, component: language + "/" + version + "/linux-" + process.arch,
    executable: installed?.executable ?? runtimeExecutablePath({ runtime: runtimeDir }, language, version, "linux", process.arch),
    target: runtimeExecutableTarget(language, version, "linux", process.arch) };
}
function hostDockerSource(source: string): string {
  let data = process.env.PINORY_HOST_DATA_DIR, runtime = process.env.PINORY_HOST_RUNTIME_DIR;
  if ((!data || !runtime) && process.env.HOSTNAME) {
    try {
      const mounts = JSON.parse(execFileSync("docker", ["inspect", process.env.HOSTNAME], { encoding: "utf8", timeout: 5000 }))[0]?.Mounts ?? [];
      data ||= mounts.find((item: { Destination?: string }) => item.Destination === "/data")?.Source;
      runtime ||= mounts.find((item: { Destination?: string }) => item.Destination === "/app/runtime")?.Source;
    } catch { /* The normal host process does not need path translation. */ }
  }
  const appMirror = process.env.PINORY_HOST_APP_DIR?.startsWith("/app/runtime") && runtime
    ? runtime.replace(/[\\/]$/, "") + process.env.PINORY_HOST_APP_DIR.slice("/app/runtime".length)
    : process.env.PINORY_HOST_APP_DIR;
  const mappings: Array<[string, string | undefined]> = [["/app/runtime", runtime], ["/app", appMirror], ["/data", data]];
  for (const [containerPath, hostPath] of mappings) {
    if (!hostPath || (source !== containerPath && !source.startsWith(containerPath + (containerPath === "/app" ? "/" : "/")))) continue;
    return hostPath.replace(/[\\/]$/, "") + source.slice(containerPath.length);
  }
  return source;
}
export const containerNodeRuntime = () => containerRuntime("node");
export const containerPythonRuntime = () => containerRuntime("python");

let imagePreparation: Promise<void> | undefined;

/** Ensure the configured sandbox image exists before the first isolated task. */
export function ensureContainerImage(runtime: ContainerEngine, image: string): Promise<void> {
  return imagePreparation ??= (async () => {
    const inspect = await runContainerCommand(runtime, ["image", "inspect", image], 15000);
    if (inspect.code === 0) return;
    if (inspect.timedOut) throw new RunnerUnavailableError("container", "检查隔离镜像超时");
    const context = runtime.distribution ? pathInWsl(projectRoot, runtime.distribution) : projectRoot;
    const dockerfile = `${context}/docker/security-runner.Dockerfile`;
    const pull = await runContainerCommand(runtime, ["pull", image], 600000);
    if (pull.code !== 0 || pull.timedOut) {
      const build = await runContainerCommand(runtime, ["build", "-f", dockerfile, "-t", image, context], 1200000);
      if (build.code !== 0 || build.timedOut)
        throw new RunnerUnavailableError("container", "隔离镜像拉取和自动构建都失败：" + (build.stderr || pull.stderr).trim());
    }
  })().finally(() => { imagePreparation = undefined; });
}

export const dockerAdapter: SandboxAdapter = {
  id: "container", label: process.platform === "win32" ? "WSL / Docker Engine" : "Docker / Podman",
  platforms: ["win32", "darwin", "linux"], isolation: "sandbox", priority: 10, requiresCwd: true,
  setup: process.platform === "win32" ? "启用 WSL 2 后点击准备环境，Pinory 将自动准备引擎和镜像。" : "安装 Docker Engine 或 Podman，点击准备环境构建镜像并检测。",
  get layout() {
    return { filesystem: "mapped" as const, dependencies: "environment" as const, runtimePlatform: "linux" as const,
      nodeExecutable: containerNodeRuntime().target, compiledWorker: true, mountHostRuntime: false,
      runtimeComponents: [containerNodeRuntime().component, containerPythonRuntime().component, "commands"] };
  },
  features: () => ({ filesystem: true, network: true, memory: true, processes: true }),
  detect: constraints => {
    const runtime = resolveContainerRuntime(), image = resolveContainerImage(constraints), node = containerNodeRuntime();
    return { available: Boolean(runtime && image && existsSync(node.executable)), reason: !runtime
      ? process.platform === "win32" ? "未找到可用的 WSL 发行版，请准备环境" : "未找到 Docker / Podman"
      : !image ? "请先配置容器镜像" : !existsSync(node.executable) ? "runtime 中缺少 Linux Node，请准备环境并检测" : undefined };
  },
  start: async context => {
    const engine = resolveContainerRuntime();
    if (!engine) throw new RunnerUnavailableError("container", "找不到可用的容器引擎，请准备环境");
    const image = resolveContainerImage(context.constraints);
    if (!image) throw new RunnerUnavailableError("container", "未配置容器镜像");
    await ensureContainerImage(engine, image);
    if (!existsSync(containerNodeRuntime().executable)) throw new RunnerUnavailableError("container", "runtime 中缺少 Linux Node，请先准备环境并检测");
    await assertContainerEngineReady(engine);
    context.signal?.throwIfAborted();
    const command = prepareContainerCommand(context, context.cwd, context.constraints);
    const lease = await projectContainers.acquire(command.project, command.runtime, command.specification, context.signal,
      context.persistentService ? "service" : "task");
    const task = randomUUID();
    const invocation = containerInvocation(command.runtime, ["exec", "--interactive", "--workdir", command.workdir,
      "--user", command.user, ...command.environment, lease.name, containerNodeRuntime().target,
      "-e", containerTaskSupervisor, task, ...command.task]);
    const cleanup = async () => {
      const result = await runContainerCommand(command.runtime, ["exec", "--user", command.user, lease.name,
        containerNodeRuntime().target, "-e", containerTaskCleanup, task], 10000);
      if (result.code !== 0 || result.timedOut) {
        const state = await runContainerCommand(command.runtime, ["inspect", "--format", "{{.State.Running}}", lease.name], 5000);
        if (!(state.code === 0 && state.stdout?.trim() === "false") && !/no such (?:container|object)/i.test(state.stderr))
          throw new RunnerUnavailableError("container", "无法确认任务进程已停止：" + (result.timedOut ? "任务清理超时" : result.stderr));
      }
      lease.release();
    };
    try {
      return await startManagedProcess(context, { ...invocation, shell: false, stdin: context.stdin }, { control: child =>
        process.platform !== "win32" && child.pid ? combineControls({ cleanup }, createProcessGroupControl(child.pid)) : { cleanup } });
    } catch (error) { await cleanup().catch(() => {}); throw error; }
  }
};

export function prepareContainerCommand(request: SandboxStartContext, cwd: string | undefined, constraints: ExecutionConstraints): { runtime: ContainerEngine; project: string; specification: string[]; workdir: string; user: string; environment: string[]; task: string[] } {
  const runtime = resolveContainerRuntime(), image = resolveContainerImage(constraints);
  if (!runtime) throw new RunnerUnavailableError("container", "找不到可用的容器引擎，请准备环境");
  if (!image) throw new RunnerUnavailableError("container", "未配置容器镜像");
  if (!cwd) throw new RunnerUnavailableError("container", "container Runner 要求显式 cwd 和工作区挂载");
  if (constraints.network === "proxy") throw new RunnerUnavailableError("container", "尚未配置代理网络边界");
  const projectDir = request.projectDir ? resolve(request.projectDir) : undefined;
  const executionCwd = resolve(cwd);
  const workspaceRoot = projectDir ?? executionCwd;
  const user = resolveContainerUser(constraints), config = effectiveRunnerConfig();
  const args = ["--init", "--pull=never", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--pids-limit", String(Math.max(1, Math.floor(constraints.maxProcesses ?? 256))),
    "--shm-size", String(DEFAULT_CONTAINER_SHARED_MEMORY_BYTES),
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev", "--user", user,
    "--network", constraints.network === "allow" ? config.network : "none"];
  const mounts = new Map<string, { source: string; readonly: boolean }>();
  mounts.set("/workspace", { source: workspaceRoot, readonly: false });
  // The common Runner has already merged the fixed project view, runtime and
  // extension data mounts. The adapter only validates and serializes them;
  // it never discovers or adds an extension-specific bind here.
  for (const [entries, readonly] of [[request.readOnlyMounts ?? [], true], [request.writableMounts ?? [], false]] as const) {
    for (const mount of entries) {
      if (mount.source.includes(",") || mount.target.includes(",") || !isAllowedContainerMountTarget(mount.target, mount.source, projectDir ?? workspaceRoot))
        throw new RunnerUnavailableError("container", "无效的容器挂载");
      mounts.set(mount.target, { source: mount.source, readonly });
    }
  }
  const workingMount = [...mounts].filter(([, mount]) => isPathInside(mount.source, executionCwd))
    .sort(([, a], [, b]) => b.source.length - a.source.length)[0];
  if (!workingMount) throw new RunnerUnavailableError("container", "执行目录不在项目或已授权挂载内");
  const cwdRelative = relative(workingMount[1].source, executionCwd).replaceAll("\\", "/");
  const workdir = workingMount[0] + (cwdRelative ? "/" + cwdRelative : "");
  for (const [target, mount] of [...mounts].sort(([a], [b]) => a.localeCompare(b))) {
    const redundant = [...mounts].some(([parent, source]) => target.startsWith(parent + "/") && source.readonly === mount.readonly
      && resolve(source.source, target.slice(parent.length + 1)) === resolve(mount.source));
    if (!redundant) args.push("--mount", "type=bind,source=" + hostDockerSource(mount.source) + ",target=" + target + (mount.readonly ? ",readonly" : ""));
  }
  if (constraints.network === "allow" && config.network.toLowerCase() !== "host") for (const server of config.dnsServers) args.push("--dns", server);
  if (constraints.maxMemoryBytes !== undefined) args.push("--memory", String(Math.max(1, Math.floor(constraints.maxMemoryBytes))));
  args.push("--entrypoint", "/bin/sh", image, "-c", "trap 'exit 0' TERM INT; while :; do sleep 3600 & wait $!; done");
  const node = containerNodeRuntime(), python = containerPythonRuntime();
  const environment = ["--env", "PATH=/pinory/runtime/" + node.component + "/bin:/pinory/runtime/" + python.component + "/bin:/pinory/runtime/commands:/usr/local/bin:/usr/bin:/bin"];
  for (const [key, value] of Object.entries(request.env)) if (value !== undefined && isContainerEnvironmentKey(key, constraints.allowedEnvironment))
    environment.push("--env", key + "=" + value);
  const task = request.shell ? ["/bin/sh", "-c", [request.executable, ...(request.arguments ?? []).map(shellQuote)].join(" ")] : [request.executable, ...(request.arguments ?? [])];
  return { runtime, project: projectDir ?? workspaceRoot, specification: args, workdir, user, environment, task };
}


function isPathInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}
export function isAllowedContainerMountTarget(target: string, source?: string, cwd?: string): boolean {
  if (target === "/workspace") return Boolean(source && cwd && relative(resolve(cwd), resolve(source)) === "");
  if (target.startsWith("/pinory/")) return !target.split("/").some(part => part === "." || part === "..");
  if (target === "/workspace/.pi" || target.startsWith("/workspace/.pi/") || target === "/workspace/resources" || target.startsWith("/workspace/resources/"))
    return !target.split("/").some(part => part === "." || part === "..");
  if (!source || !cwd || !target.startsWith("/workspace/")) return false;
  const targetRelative = target.slice("/workspace/".length);
  if (!targetRelative || targetRelative.split("/").some(part => !part || part === "." || part === "..")) return false;
  const sourceRelative = relative(resolve(cwd), resolve(source));
  return Boolean(sourceRelative) && !isAbsolute(sourceRelative) && sourceRelative !== ".." && !sourceRelative.startsWith(".." + sep)
    && target === "/workspace/" + sourceRelative.split(sep).join("/");
}
export function resolveContainerImage(constraints: ExecutionConstraints): string | undefined {
  const image = (constraints.containerImage ?? effectiveRunnerConfig().image)?.trim();
  return image && /^[a-zA-Z0-9][a-zA-Z0-9._/@:-]*$/.test(image) ? image : undefined;
}
function resolveContainerUser(constraints: ExecutionConstraints): string {
  // NAS deployments run Docker through the host socket. Their persistent
  // project directories may be 0700 root-owned, which UID 65532 cannot even
  // traverse. The container still receives only the explicitly authorized
  // mounts, so use container root for this host-socket transport only.
  const hostSocketDeployment = Boolean(process.env.PINORY_HOST_DATA_DIR)
    || (existsSync("/var/run/docker.sock") && process.env.PINORY_RUNTIME_DIR === "/app/runtime");
  const defaultUser = hostSocketDeployment ? "0:0" : "65532:65532";
  const user = (constraints.containerUser ?? process.env.PINORY_CONTAINER_USER ?? defaultUser).trim();
  return /^\d+(?::\d+)?$/.test(user) ? user : "65532:65532";
}
function isContainerEnvironmentKey(key: string, allowed: string[] | undefined): boolean {
  if (["LANG", "LANGUAGE", "LC_ALL", "TERM", "CI", "NO_COLOR", "PINORY_RUNNER_MANAGED", "PINORY_RUNNER_BACKEND", "PINORY_REQUIRE_RUNNER", "PINORY_PROJECT_DIR"].includes(key.toUpperCase())) return true;
  return Boolean(allowed?.some(item => normalizeEnvironmentKey(item) === normalizeEnvironmentKey(key))
    && !/^(?:PATH|PATHEXT|COMSPEC|SystemRoot|WINDIR|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(key));
}
function shellQuote(value: string): string { return "'" + value.replaceAll("'", "'\"'\"'") + "'"; }
