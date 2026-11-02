import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ExecutionConstraints } from "../types.ts";
import { DEFAULT_SUPERVISOR_IMAGE, effectiveRunnerConfig } from "../runner-config.ts";
export { DEFAULT_SUPERVISOR_IMAGE } from "../runner-config.ts";
import { RunnerUnavailableError, type SandboxAdapter, type SandboxStartContext } from "./types.ts";
import { startManagedProcess, createProcessGroupControl, combineControls } from "./process.ts";
import { containerInvocation, resolveContainerEngine, pathInWsl, type ContainerEngine } from "./container-engine.ts";
import { projectContainers, containerTaskSupervisor, containerTaskCleanup } from "./project-containers.ts";
import { runtimeExecutableTarget, runtimeExecutablePath, runtimeVersions } from "../../../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeInstallation } from "../../../../resources/extension-runtime/runtime-environment.mjs";
import { agentDir, buildDir, docsDir, projectRoot, resourcesDir, runtimeDir } from "../../paths.ts";
import { assertContainerEngineReady, runContainerCommand } from "./container-command.ts";
import type { RunContainerCommand } from "./container-command.ts";
import { createSupervisorPolicy, encodeSupervisorInput } from "./supervisor-policy.ts";

export const resolveContainerRuntime = resolveContainerEngine;
/** Image contract required by the in-container Supervisor architecture. */
export const SUPERVISOR_IMAGE_LABEL = "io.pinory.supervisor";
export const SUPERVISOR_IMAGE_VERSION = "2";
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

const imagePreparations = new Map<string, Promise<void>>();

/** Use the same source overrides for automatic Runner and release builds. */
export function runnerImageBuildArguments(env: NodeJS.ProcessEnv = process.env): string[] {
  const args: string[] = [];
  for (const [argument, variable] of [
    ["NODE_IMAGE", "PINORY_DOCKER_NODE_IMAGE"],
    ["RUNNER_BASE_IMAGE", "PINORY_DOCKER_RUNNER_BASE_IMAGE"],
    ["DEBIAN_MIRROR", "PINORY_DOCKER_DEBIAN_MIRROR"],
    ["DEBIAN_SECURITY_MIRROR", "PINORY_DOCKER_DEBIAN_SECURITY_MIRROR"]
  ]) {
    const value = env[variable!]?.trim();
    if (value) args.push("--build-arg", argument + "=" + value);
  }
  return args;
}

/** Ensure the configured sandbox image exists before the first isolated task. */
export function ensureContainerImage(runtime: ContainerEngine, image: string, run: RunContainerCommand = runContainerCommand): Promise<void> {
  const key = JSON.stringify([runtime.name, runtime.executable, runtime.distribution ?? "", image]);
  const previous = imagePreparations.get(key);
  if (previous) return previous;
  const preparation = (async () => {
    const inspect = await run(runtime, ["image", "inspect", image], 15000);
    let needsPreparation = inspect.code !== 0;
    if (inspect.code === 0) {
      const label = await inspectSupervisorLabel(runtime, image, run);
      if (label === SUPERVISOR_IMAGE_VERSION) return;
      if (image !== DEFAULT_SUPERVISOR_IMAGE)
        throw new RunnerUnavailableError("container", `隔离镜像缺少 Pinory Supervisor v${SUPERVISOR_IMAGE_VERSION} 合同，请配置正确的镜像`);
      needsPreparation = true;
    } else if (inspect.timedOut) {
      throw new RunnerUnavailableError("container", "检查隔离镜像超时");
    } else if (!isMissingImage(inspect.stderr)) {
      throw new RunnerUnavailableError("container", "无法检查隔离镜像：" + inspect.stderr.trim());
    }

    if (needsPreparation && image === DEFAULT_SUPERVISOR_IMAGE) {
      const context = runtime.distribution ? pathInWsl(projectRoot, runtime.distribution) : projectRoot;
      const dockerfile = `${context}/docker/security-runner.Dockerfile`;
      const build = await run(runtime, ["build", ...runnerImageBuildArguments(), "-f", dockerfile, "-t", image, context], 1200000);
      if (build.code !== 0 || build.timedOut)
        throw new RunnerUnavailableError("container", "Pinory 隔离镜像自动构建失败：" + build.stderr.trim());
    } else if (needsPreparation) {
      const pull = await run(runtime, ["pull", image], 600000);
      if (pull.code !== 0 || pull.timedOut)
        throw new RunnerUnavailableError("container", "自定义隔离镜像拉取失败：" + pull.stderr.trim());
    }

    const preparedLabel = await inspectSupervisorLabel(runtime, image, run);
    if (preparedLabel !== SUPERVISOR_IMAGE_VERSION)
      throw new RunnerUnavailableError("container", `准备后的隔离镜像未提供 Pinory Supervisor v${SUPERVISOR_IMAGE_VERSION} 合同`);
  })();
  imagePreparations.set(key, preparation);
  void preparation.finally(() => {
    if (imagePreparations.get(key) === preparation) imagePreparations.delete(key);
  }).catch(() => {});
  return preparation;
}

async function inspectSupervisorLabel(runtime: ContainerEngine, image: string, run: RunContainerCommand): Promise<string | undefined> {
  const result = await run(runtime, ["image", "inspect", "--format", `{{index .Config.Labels "${SUPERVISOR_IMAGE_LABEL}"}}`, image], 15000);
  if (result.timedOut) throw new RunnerUnavailableError("container", "检查隔离镜像版本超时");
  return result.code === 0 ? result.stdout?.trim() || undefined : undefined;
}

function isMissingImage(stderr: string): boolean {
  return /no such (?:image|object)|image .* (?:not found|does not exist)|image not known/i.test(stderr);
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
  // The inner Supervisor can enforce process counts with RLIMIT_NPROC. A
  // per-task RSS limit needs delegated cgroup v2, which Docker and Podman do
  // not provide consistently to this unprivileged project container.
  features: () => ({ filesystem: true, network: true, memory: false, processes: resolveContainerUser({}).split(":", 1)[0] !== "0" }),
  detect: constraints => {
    const runtime = resolveContainerRuntime(), image = resolveContainerImage(constraints), node = containerNodeRuntime();
    return { available: Boolean(runtime && image && existsSync(node.executable)), reason: !runtime
      ? process.platform === "win32" ? "未找到可用的 WSL 发行版，请准备环境" : "未找到 Docker / Podman"
      : !image ? "请先配置容器镜像" : !existsSync(node.executable) ? "runtime 中缺少 Linux Node，请准备环境并检测" : undefined };
  },
  start: async context => {
    const engine = process.platform === "win32"
      ? await (await import("./wsl-engine.ts")).prepareWslEngine()
      : resolveContainerRuntime();
    if (!engine) throw new RunnerUnavailableError("container", "找不到可用的容器引擎，请准备环境");
    if (resolveContainerUser(context.constraints).split(":", 1)[0] === "0" && context.constraints.maxProcesses !== undefined)
      throw new RunnerUnavailableError("container", "当前宿主 socket 部署支持项目级进程总上限，不支持单任务进程上限");
    const image = resolveContainerImage(context.constraints);
    if (!image) throw new RunnerUnavailableError("container", "未配置容器镜像");
    await ensureContainerImage(engine, image);
    if (!existsSync(containerNodeRuntime().executable)) throw new RunnerUnavailableError("container", "runtime 中缺少 Linux Node，请先准备环境并检测");
    await assertContainerEngineReady(engine);
    context.signal?.throwIfAborted();
    const command = prepareContainerCommand(context, context.cwd, context.constraints);
    // The project container is the stable outer boundary. Every workload gets
    // a fresh Supervisor policy inside it, so changing an App's files/network
    // view does not rebuild the project container or affect other tasks.
    const policy = createSupervisorPolicy({ ...context, executable: command.task[0]!, arguments: command.task.slice(1),
      cwd: command.workdir, projectDir: command.project, projectTarget: "/workspace",
      writableMounts: [{ source: command.project, target: "/workspace" }, ...(context.writableMounts ?? [])],
      env: containerTaskEnvironment(context.env),
      },
      { mountSource: mount => containerSourcePath(mount.source, command.project), dnsServers: effectiveRunnerConfig().dnsServers });
    const lease = await projectContainers.acquire(command.project, command.runtime, command.specification, context.signal,
      context.persistentService ? "service" : "task");
    const task = randomUUID();
    const invocation = containerInvocation(command.runtime, ["exec", "--interactive", "--workdir", "/workspace",
      "--user", command.user, lease.name, containerNodeRuntime().target,
      "-e", containerTaskSupervisor, task]);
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
      return await startManagedProcess(context, { ...invocation, shell: false, stdin: encodeSupervisorInput(policy, context.stdin), keepStdinOpen: context.stdin === undefined }, { control: child =>
        process.platform !== "win32" && child.pid ? combineControls({ cleanup }, createProcessGroupControl(child.pid)) : { cleanup } });
    } catch (error) { await cleanup().catch(() => {}); throw error; }
  }
};

export function prepareContainerCommand(request: SandboxStartContext, cwd: string | undefined, constraints: ExecutionConstraints): { runtime: ContainerEngine; project: string; specification: string[]; workdir: string; user: string; task: string[] } {
  const runtime = resolveContainerRuntime(), image = resolveContainerImage(constraints);
  if (!runtime) throw new RunnerUnavailableError("container", "找不到可用的容器引擎，请准备环境");
  if (!image) throw new RunnerUnavailableError("container", "未配置容器镜像");
  if (!cwd) throw new RunnerUnavailableError("container", "container Runner 要求显式 cwd 和工作区挂载");
  if (constraints.network === "proxy") throw new RunnerUnavailableError("container", "当前隔离环境只支持任务级断网或联网");
  const projectDir = request.projectDir ? resolve(request.projectDir) : undefined;
  const executionCwd = resolve(cwd);
  const workspaceRoot = projectDir ?? executionCwd;
  const user = resolveContainerUser(constraints), config = effectiveRunnerConfig();
  if (config.network.toLowerCase() === "host") throw new RunnerUnavailableError("container", "隔离项目不能使用宿主网络，请选择 bridge 或项目专用网络");
  if (config.network.toLowerCase() === "none" && constraints.network === "allow")
    throw new RunnerUnavailableError("container", "容器网络设为 none，无法为联网任务提供网络");
  const rootSupervisor = user.split(":", 1)[0] === "0";
  const args = ["--init", "--pull=never", "--read-only", "--cap-drop=ALL",
    ...(rootSupervisor ? ["--cap-add=SYS_ADMIN", "--cap-add=NET_ADMIN", "--cap-add=SETPCAP"] : []), "--security-opt=no-new-privileges",
    // Bubblewrap is the trusted in-container Supervisor. Docker's default
    // seccomp profile blocks the namespace syscalls it must use; the outer
    // container has no capabilities and no-new-privileges in the normal
    // deployment. Host-socket deployments run the trusted Supervisor as root
    // with only the namespace capabilities it needs; the task drops them.
    "--security-opt=seccomp=unconfined",
    // Project ceilings stay fixed for the lifetime of the environment. Per
    // task limits belong to the Supervisor policy and do not rebuild Docker.
    "--pids-limit", "1024",
    "--shm-size", String(DEFAULT_CONTAINER_SHARED_MEMORY_BYTES),
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev", "--user", user,
    // The configured project network is infrastructure. Per-task allow/deny
    // is enforced in bubblewrap and therefore does not replace this container.
    "--network", config.network];
  const mounts = new Map<string, { source: string; readonly: boolean }>();
  mounts.set("/workspace", { source: workspaceRoot, readonly: false });
  for (const mount of fixedProjectMounts(workspaceRoot)) mounts.set(mount.target, { source: mount.source, readonly: mount.readonly });
  // Task mounts must come from fixed roots; the request cannot add Docker binds.
  for (const entries of [request.readOnlyMounts ?? [], request.writableMounts ?? []]) {
    for (const mount of entries) {
      if (mount.source.includes(",") || mount.target.includes(",") || !isAllowedContainerMountTarget(mount.target, mount.source, projectDir ?? workspaceRoot))
        throw new RunnerUnavailableError("container", "无效的容器挂载");
      containerSourcePath(mount.source, projectDir ?? workspaceRoot);
    }
  }
  const taskMounts = [...(request.readOnlyMounts ?? []), ...(request.writableMounts ?? [])]
    .map(mount => [mount.target, { source: mount.source }] as const);
  // Host-root mounts are only Supervisor source material. They must never
  // make an arbitrary host cwd executable; cwd remains project or explicitly
  // authorized package/data/share only.
  const workingMount = [["/workspace", { source: workspaceRoot } ] as const, ...taskMounts]
    .filter(([, mount]) => isPathInside(mount.source, executionCwd))
    .sort(([, a], [, b]) => b.source.length - a.source.length)[0];
  if (!workingMount) throw new RunnerUnavailableError("container", "执行目录不在项目或已授权挂载内");
  const cwdRelative = relative(workingMount[1].source, executionCwd).replaceAll("\\", "/");
  const workdir = workingMount[0] + (cwdRelative ? "/" + cwdRelative : "");
  // Only fixed project resources become Docker binds. Per-task mounts are
  // re-exposed by Supervisor from the host-root pool, so adding or removing a
  // share never changes the long-lived project's Docker specification.
  for (const [target, mount] of [...mounts].sort(([a], [b]) => a.localeCompare(b))) {
    const redundant = [...mounts].some(([parent, source]) => target.startsWith(parent + "/") && source.readonly === mount.readonly
      && resolve(source.source, target.slice(parent.length + 1)) === resolve(mount.source));
    if (!redundant) args.push("--mount", "type=bind,source=" + hostDockerSource(mount.source) + ",target=" + target + (mount.readonly ? ",readonly" : ""));
  }
  args.push("--entrypoint", "/bin/sh", image, "-c", "trap 'exit 0' TERM INT; while :; do sleep 3600 & wait $!; done");
  const task = request.shell ? ["/bin/sh", "-c", [request.executable, ...(request.arguments ?? []).map(shellQuote)].join(" ")] : [request.executable, ...(request.arguments ?? [])];
  return { runtime, project: projectDir ?? workspaceRoot, specification: args, workdir, user, task };
}


function isPathInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

/**
 * Build the stable resource pool for a project generation. It deliberately
 * includes the superset of installed extension/runtime data; Supervisor
 * policies hide anything the current identity is not allowed to use.
 */
function fixedProjectMounts(project: string): Array<{ source: string; target: string; readonly: boolean }> {
  const mounts = new Map<string, { source: string; target: string; readonly: boolean }>();
  mounts.set("/workspace", { source: project, target: "/workspace", readonly: false });
  const add = (source: string, target: string, readonly = true) => { if (existsSync(source)) mounts.set(target, { source, target, readonly }); };
  add(resourcesDir, "/pinory/resources");
  add(agentDir, "/pinory/global-agent", false);
  add(join(agentDir, "skills"), "/pinory/global-skills");
  add(docsDir, "/pinory/docs");
  // Runtime binaries are a fixed, read-only dependency of every task. The
  // Supervisor exposes them to the child process but never grants write access.
  add(runtimeDir, "/pinory/runtime", true);
  add(runtimeDir, "/pinory/shared-runtime", true);
  // Do not bind the whole userdata tree into every project container. Project
  // and global data already enter through their specific fixed roots; other
  // approved host paths use the host-root pool and are rebound per task.
  add(join(buildDir, "server"), "/pinory/worker");
  add(join(resourcesDir, "extension-runtime"), "/pinory/sdk");
  add(join(resourcesDir, "extension-runtime"), "/pinory/extension-runtime");
  for (const [source, target] of hostRootMounts()) add(source, target, false);
  return [...mounts.values()];
}

/**
 * The outer project container receives stable host roots as Supervisor source
 * material. They are hidden from every task and only an explicitly granted
 * file/share is rebound into the task namespace. This is what lets a new
 * project share appear without recreating the project container.
 */
function hostRootMounts(): Array<[string, string]> {
  if (process.platform === "win32") {
    const roots: Array<[string, string]> = [];
    for (let code = 65; code <= 90; code++) {
      const letter = String.fromCharCode(code);
      const source = letter + ":\\";
      if (existsSync(source)) roots.push([resolve(source), "/pinory/host-roots/" + letter.toLowerCase()]);
    }
    return roots;
  }
  return [["/", "/pinory/host-roots/root"]];
}

/** Convert an approved host path to the equivalent path in the project pool. */
export function containerSourcePath(source: string, project: string): string {
  const normalized = resolve(source);
  const roots: Array<[string, string]> = [
    [resolve(project), "/workspace"], [resolve(join(agentDir, "skills")), "/pinory/global-skills"],
    [resolve(join(resourcesDir, "extension-runtime")), "/pinory/sdk"], [resolve(agentDir), "/pinory/global-agent"],
    [resolve(resourcesDir), "/pinory/resources"], [resolve(docsDir), "/pinory/docs"],
    [resolve(runtimeDir), "/pinory/runtime"], [resolve(buildDir, "server"), "/pinory/worker"],
    // The project and global roots above have stable aliases. All other
    // userdata paths must use the per-drive/root source pool; there is no
    // broad /pinory/userdata bind in the outer container.
    ...hostRootMounts()
  ];
  for (const [root, target] of roots) {
    const rest = relative(root, normalized);
    if (rest === "" || rest !== ".." && !rest.startsWith(".." + sep) && !isAbsolute(rest))
      return target + (rest ? "/" + rest.replaceAll("\\", "/") : "");
  }
  throw new RunnerUnavailableError("container", "目录尚未进入项目资源池");
}

/** Keep host-specific environment paths out of the Linux task namespace. */
export function containerTaskEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Windows environment names and values must never enter the Linux worker.
  // In particular, `Path` and `ProgramFiles(x86)` are not valid POSIX names
  // and would make the Supervisor reject an otherwise valid task policy.
  const blocked = new Set(["path", "pathext", "comspec", "systemroot", "windir", "userprofile", "appdata", "localappdata",
    "programfiles", "programfiles(x86)", "programw6432", "temp", "tmp", "tmpdir", "home", "pinory_home", "pinory_runtime_dir",
    "pinory_runtime_home", "pinory_cache_dir", "pinory_resources_dir", "pi_coding_agent_dir", "pinory_agent_dir", "pinory_project_dir"]);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (!value || blocked.has(key.toLowerCase()) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || value.includes("\0")) continue;
    env[key] = value;
  }
  env.PATH = "/pinory/runtime/" + containerNodeRuntime().component + "/bin:/pinory/runtime/" + containerPythonRuntime().component
    + "/bin:/pinory/runtime/commands:/usr/local/bin:/usr/bin:/bin";
  env.HOME = "/tmp";
  env.TMP = env.TEMP = env.TMPDIR = "/tmp";
  env.PINORY_HOME = "/tmp";
  env.PINORY_RUNTIME_DIR = "/pinory/runtime";
  env.PINORY_RUNTIME_HOME = "/tmp";
  env.PINORY_CACHE_DIR = "/tmp/.cache";
  env.PINORY_RESOURCES_DIR = "/pinory/resources";
  env.PI_CODING_AGENT_DIR = "/pinory/global-agent";
  env.PINORY_PROJECT_DIR = "/workspace";
  return env;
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
function shellQuote(value: string): string { return "'" + value.replaceAll("'", "'\"'\"'") + "'"; }
