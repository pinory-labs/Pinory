import { existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { join, resolve } from "node:path";
import type { ExecutionConstraints } from "../types.ts";
import { DEFAULT_SUPERVISOR_IMAGE, effectiveRunnerConfig } from "../runner-config.ts";
export { DEFAULT_SUPERVISOR_IMAGE } from "../runner-config.ts";
import { RunnerUnavailableError, type SandboxAdapter, type SandboxStartContext } from "./types.ts";
import { startManagedProcess, createProcessGroupControl, combineControls } from "./process.ts";
import { containerInvocation, isContainerEngineUnavailable, resolveContainerEngine, pathInWsl, type ContainerEngine } from "./container-engine.ts";
import { projectContainers, PROJECT_CONTAINER_READY_FILE } from "./project-containers.ts";
import { containerTaskSupervisor, containerTaskCleanup, supervisorControlRoot, supervisorSharedMemoryRoot } from "./task-supervisor.ts";
import { dependencyImageSourceRoot, extensionDependencyTargetRoot } from "./extension-data-storage.ts";
import { dependencyBuildRoot, imageInit } from "./dependency-images.ts";
import { dependencyStorage } from "./dependency-storage.ts";
import { ExecutionPathMapper } from "../../../../resources/extension-runtime/execution-paths.mjs";
import { runtimeExecutableTarget, runtimeExecutablePath, runtimeVersions } from "../../../../resources/extension-runtime/runtime-manager.mjs";
import { resolveRuntimeInstallation } from "../../../../resources/extension-runtime/runtime-environment.mjs";
import { agentDir, buildDir, docsDir, projectRoot, resourcesDir, runtimeDir } from "../../paths.ts";
import { assertContainerEngineReady, runContainerCommand } from "./container-command.ts";
import type { RunContainerCommand } from "./container-command.ts";
import { createSupervisorPolicy, encodeSupervisorInput } from "./supervisor-policy.ts";
import { invalidateWslEngine } from "./wsl-engine.ts";
import { DockerNativeSources } from '../../system/docker-native-sources.ts';
import { nativeSourceOwnerPath, type NativeSourceBinding } from '../../system/native-source-view.ts';
import type { BinaryReader } from '../binary-storage.ts';
import { runProjectTask } from '../../project-execution-gate.ts';
import { assertDetachedWorkspace, botContainerCpuCores, botContainerSourcePath, botWorkspaceRoot, botWorkspaceStagingTarget } from './task-workspace.ts';
import { botRetainedFilesTarget } from '../../bots/storage-paths.ts';

export const resolveContainerRuntime = resolveContainerEngine;
/** Image contract required by the in-container Supervisor architecture. */
export const SUPERVISOR_IMAGE_LABEL = "io.pinory.supervisor";
export const SUPERVISOR_IMAGE_VERSION = "6";
// Chromium and other browser workloads use shared memory for renderer
// processes. Docker's 64 MiB default can exhaust independently of the
// container's overall memory budget. Increase the demand-allocated limit as a
// common container default, not a browser-specific exception.
export const DEFAULT_CONTAINER_SHARED_MEMORY_BYTES = 512 * 1024 * 1024;
// WSL launches this through Windows CreateProcess. Keep the trusted script
// well below its command-line limit, independent of TS transpiler output.
const supervisorBootstrap = "eval(require('node:zlib').inflateRawSync(Buffer.from(process.argv.splice(1,1)[0],'base64')).toString('utf8'))";
const supervisorPayload = deflateRawSync(containerTaskSupervisor).toString("base64");
function containerRuntime(language: "node" | "python") {
  const installed = resolveRuntimeInstallation(runtimeDir, language, "linux", process.arch);
  const version = installed?.version ?? runtimeVersions[language];
  return { version, component: language + "/" + version + "/linux-" + process.arch,
    executable: installed?.executable ?? runtimeExecutablePath({ runtime: runtimeDir }, language, version, "linux", process.arch),
    target: runtimeExecutableTarget(language, version, "linux", process.arch) };
}
function hostDockerSourceMapper(): (source: string) => string {
  let data = process.env.PINORY_HOST_DATA_DIR, runtime = process.env.PINORY_HOST_RUNTIME_DIR;
  // The deployment entrypoint supplies these paths. Only a containerized
  // host may need the fallback; a native Linux hostname is not a container.
  if ((!data || !runtime) && process.env.HOSTNAME && existsSync("/.dockerenv")) {
    try {
      const mounts = JSON.parse(execFileSync("docker", ["inspect", process.env.HOSTNAME], { encoding: "utf8", timeout: 5000 }))[0]?.Mounts ?? [];
      data ||= mounts.find((item: { Destination?: string }) => item.Destination === "/data")?.Source;
      runtime ||= mounts.find((item: { Destination?: string }) => item.Destination === "/app/runtime")?.Source;
    } catch { /* The normal host process does not need path translation. */ }
  }
  const appRoot = process.env.PINORY_HOST_APP_DIR;
  const appMirror = appRoot && runtime
    ? new ExecutionPathMapper("mapped", [{ source: "/app/runtime", target: runtime }]).mapPath(appRoot, "host", "execution") ?? appRoot
    : appRoot;
  const mappings = [
    ...(runtime ? [{ source: "/app/runtime", target: runtime }] : []),
    ...(appMirror ? [{ source: "/app", target: appMirror }] : []),
    ...(data ? [{ source: "/data", target: data }] : [])
  ];
  const mapper = new ExecutionPathMapper("mapped", mappings);
  return source => mapper.mapPath(source, "host", "execution") ?? source;
}

function assertDockerMountSource(source: string): void {
  // Docker's --mount key/value grammar uses commas as field separators and
  // has no portable escaping for a comma inside source=. Reject it before the
  // source reaches either the native engine or the WSL path mapper.
  if (source.includes(",") || /[\r\n\0]/.test(source))
    throw new RunnerUnavailableError("container", "容器挂载路径不能包含逗号、换行或空字符：" + source);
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
    ["FILE_PROTOCOL_BUILDER_IMAGE", "PINORY_DOCKER_FILE_PROTOCOL_BUILDER_IMAGE"],
    ["FILE_PROTOCOL_GOPROXY", "PINORY_DOCKER_GO_PROXY"],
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
    const inspect = await inspectSupervisorImage(runtime, image, run);
    if (inspect.timedOut) throw new RunnerUnavailableError("container", "检查隔离镜像超时");
    if (inspect.code === 0) {
      if (inspect.stdout?.trim() === SUPERVISOR_IMAGE_VERSION) return;
      if (image !== DEFAULT_SUPERVISOR_IMAGE)
        throw new RunnerUnavailableError("container", `隔离镜像缺少 Pinory Supervisor v${SUPERVISOR_IMAGE_VERSION} 合同，请配置正确的镜像`);
    } else if (!isMissingImage(inspect.stderr)) {
      throw new RunnerUnavailableError("container", "无法检查隔离镜像：" + inspect.stderr.trim());
    }

    if (image === DEFAULT_SUPERVISOR_IMAGE) {
      const context = runtime.distribution ? await pathInWsl(projectRoot, runtime.distribution) : projectRoot;
      const dockerfile = `${context}/docker/security-runner.Dockerfile`;
      const build = await run(runtime, ["build", ...runnerImageBuildArguments(), "-f", dockerfile, "-t", image, context], 1200000);
      if (build.code !== 0 || build.timedOut)
        throw new RunnerUnavailableError("container", "Pinory 隔离镜像自动构建失败：" + build.stderr.trim());
    } else {
      const pull = await run(runtime, ["pull", image], 600000);
      if (pull.code !== 0 || pull.timedOut)
        throw new RunnerUnavailableError("container", "自定义隔离镜像拉取失败：" + pull.stderr.trim());
    }

    const prepared = await inspectSupervisorImage(runtime, image, run);
    if (prepared.timedOut) throw new RunnerUnavailableError("container", "检查隔离镜像版本超时");
    if (prepared.code !== 0 || prepared.stdout?.trim() !== SUPERVISOR_IMAGE_VERSION)
      throw new RunnerUnavailableError("container", `准备后的隔离镜像未提供 Pinory Supervisor v${SUPERVISOR_IMAGE_VERSION} 合同`);
  })();
  imagePreparations.set(key, preparation);
  void preparation.catch(() => { if (imagePreparations.get(key) === preparation) imagePreparations.delete(key); });
  return preparation;
}

export function invalidateContainerImage(runtime: ContainerEngine, image: string): void {
  imagePreparations.delete(JSON.stringify([runtime.name, runtime.executable, runtime.distribution ?? "", image]));
}

function inspectSupervisorImage(runtime: ContainerEngine, image: string, run: RunContainerCommand) {
  return run(runtime, ["image", "inspect", "--format", `{{index .Config.Labels "${SUPERVISOR_IMAGE_LABEL}"}}`, image], 15000);
}

function isMissingImage(stderr: string): boolean {
  return /no such (?:image|object)|image .* (?:not found|does not exist)|image not known/i.test(stderr);
}

async function prepareContainerEngine() {
  const engine = process.platform === "win32"
    ? await (await import("./wsl-engine.ts")).prepareWslEngine()
    : resolveContainerRuntime();
  if (!engine) throw new RunnerUnavailableError("container", "找不到可用的容器引擎，请准备环境");
  return engine;
}

async function prepareContainerRuntime(engine: ContainerEngine, image: string, signal?: AbortSignal) {
  await ensureContainerImage(engine, image);
  if (!existsSync(containerNodeRuntime().executable)) throw new RunnerUnavailableError("container", "runtime 中缺少 Linux Node，请先准备环境并检测");
  // Windows has already verified the engine when preparing the WSL socket.
  if (process.platform !== "win32") await assertContainerEngineReady(engine);
  signal?.throwIfAborted();
}

/** Core holds the existing project container while serving an admitted read.
 * No package handler, dependency preparation or task mount is involved. */
export function withDockerFileDownload<T>(projectDir: string, source: NativeSourceBinding, path: string,
  signal: AbortSignal, use: (reader: BinaryReader) => Promise<T>, verify: () => void) {
  return runProjectTask(projectDir, async () => {
    verify();
    const image = resolveContainerImage({});
    if (!image) throw new RunnerUnavailableError("container", "未配置容器镜像");
    const engine = await prepareContainerEngine();
    await prepareContainerRuntime(engine, image, signal);
    const owner = randomUUID(), stop = new AbortController();
    const combined = AbortSignal.any([signal, stop.signal]);
    const constraints: ExecutionConstraints = { network: "allow", containerImage: image };
    const executable = containerNodeRuntime().target;
    const command = prepareContainerCommand({ projectDir, cwd: projectDir, executable, constraints, env: {}, requestId: owner },
      projectDir, constraints, engine);
    const lease = await projectContainers.acquire(projectDir, engine, command.specification, combined);
    const sources = new DockerNativeSources({ engine, container: lease.name, node: executable, image,
      owner, hostPath: hostDockerSourceMapper(), stop: async () => stop.abort() });
    try {
      verify();
      return await use(await sources.download(source, path, combined));
    } finally {
      try { await sources.close(); } finally { lease.release(); }
    }
  }, signal);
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
    let engine: ContainerEngine | undefined, image: string | undefined;
    try {
    assertDetachedWorkspace(context);
    engine = await prepareContainerEngine();
    if (resolveContainerUser(context.constraints).split(":", 1)[0] === "0" && context.constraints.maxProcesses !== undefined)
      throw new RunnerUnavailableError("container", "当前宿主 socket 部署支持项目级进程总上限，不支持单任务进程上限");
    image = resolveContainerImage(context.constraints);
    if (!image) throw new RunnerUnavailableError("container", "未配置容器镜像");
    await prepareContainerRuntime(engine, image, context.signal);
    const command = prepareContainerCommand(context, context.cwd, context.constraints, engine);
    // The project container is the stable outer boundary. Every workload gets
    // a fresh Supervisor policy inside it, so changing an App's files/network
    // view does not rebuild the project container or affect other tasks.
    const policy = createSupervisorPolicy({ ...context, executable: command.task[0]!, arguments: command.task.slice(1),
      cwd: command.workdir, projectDir: command.project, projectTarget: "/workspace",
      writableMounts: context.workspace ? [] : [{ source: command.project, target: "/workspace" }, ...(context.writableMounts ?? [])],
      env: containerTaskEnvironment(context.env),
      },
      { mountSource: mount => context.workspace
        ? botContainerSourcePath(mount.source, context.workspace.sourceProject)
        : containerSourcePath(mount.source, command.project), dnsServers: effectiveRunnerConfig().dnsServers });
    if (command.supervisorUser !== command.user) policy.taskUser = command.user;
    if (context.workspace && process.env.PINORY_TRACE_BOT_STARTUP === "1") {
      policy.traceStartup = true;
      policy.env.PINORY_TRACE_BOT_STARTUP = "1";
    }
    const lease = await projectContainers.acquire(command.project, command.runtime, command.specification, context.signal,
      context.persistentService ? "service" : "task",
      { fixedResourceLimits: Boolean(context.workspace),sourceProject:context.workspace?.sourceProject });
    const task = randomUUID();
    const nativeSources = context.persistentService ? new DockerNativeSources({ engine: command.runtime, container: lease.name,
      node: containerNodeRuntime().target, image: image!, owner: task, hostPath: hostDockerSourceMapper(),
      stop: async () => { await execution.terminate(); } }) : undefined;
    if (nativeSources) policy.nativeSourceOwner = task;
    const checkpointPython = Object.keys(context.workspace?.retainedStorage?.keys ?? {}).length ? containerPythonRuntime() : undefined;
    const invocation = await containerInvocation(command.runtime, ["exec", "--interactive", "--workdir", "/workspace",
      "--user", command.supervisorUser, lease.name, containerNodeRuntime().target,
      "-e", supervisorBootstrap, supervisorPayload, task, ...(checkpointPython ?
        [existsSync(checkpointPython.executable) ? checkpointPython.target : "/usr/bin/python3"] : [])]);
    const cleanup = async () => {
      const usedNativeView = nativeSources?.beginClose();
      const result = await runContainerCommand(command.runtime, ["exec", "--user", command.supervisorUser, lease.name,
        containerNodeRuntime().target, "-e", containerTaskCleanup, task,
        ...(nativeSources && !usedNativeView ? ['empty-native-owner'] : [])], 10000);
      let containerStopped = false;
      if (result.code !== 0 || result.timedOut) {
        const state = await runContainerCommand(command.runtime, ["inspect", "--format", "{{.State.Running}}", lease.name], 5000);
        containerStopped = state.code === 0 && state.stdout?.trim() === "false" || /no such (?:container|object)/i.test(state.stderr);
        if (!containerStopped)
          throw new RunnerUnavailableError("container", "无法确认任务进程已停止：" + (result.timedOut ? "任务清理超时" : result.stderr));
      }
      await nativeSources?.close();
      if (usedNativeView && !containerStopped) {
        const ownerPath = nativeSourceOwnerPath(task);
        const script = "const fs=require('node:fs'),cp=require('node:child_process'),p=process.argv[1];const targets=fs.readFileSync('/proc/self/mountinfo','utf8').split('\\n').map(l=>l.split(' ')[4]).filter(t=>t&&t.startsWith(p+'/')).sort((a,b)=>b.length-a.length);for(const t of targets)cp.execFileSync('umount',['-l',t]);if(fs.existsSync(p)){fs.chownSync(p,0,0);fs.rmSync(p,{recursive:true,force:true})}";
        const removed = await runContainerCommand(command.runtime, ['exec', '--user', '0:0', lease.name, containerNodeRuntime().target, '-e', script, ownerPath], 10_000);
        if (removed.code !== 0 || removed.timedOut) throw new RunnerUnavailableError('container', '不能确认原生来源视图已释放：'
          + (removed.timedOut ? '清理命令超时' : removed.stderr.trim() || `exit ${removed.code}`));
      }
      lease.release();
    };
    let execution: import('./types.ts').SandboxExecution;
    try {
      // The task cwd may exist only in a container volume. Docker/WSL itself
      // must start from the real host project; policy.cwd controls the child.
      execution = await startManagedProcess({ ...context, cwd: command.project }, { ...invocation, shell: false, stdin: encodeSupervisorInput(policy, context.stdin), keepStdinOpen: context.stdin === undefined }, { control: child =>
        process.platform !== "win32" && child.pid ? combineControls({ cleanup }, createProcessGroupControl(child.pid)) : { cleanup } });
      return { ...execution, nativeSources, processTarget: { kind: "container", engine: command.runtime,
        container: lease.name, taskId: task, user: command.user, node: containerNodeRuntime().target } };
    } catch (error) { await cleanup().catch(() => {}); throw error; }
    } catch (error) {
      if (engine && image && isContainerImageUnavailable(error)) invalidateContainerImage(engine, image);
      if (process.platform === "win32" && engine && isContainerEngineUnavailable(error)) invalidateWslEngine(engine);
      throw error;
    }
  }
};

export function isContainerImageUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no such image|image .*(?:not found|does not exist)|unable to find image .* locally/i.test(message);
}

export function prepareContainerCommand(request: SandboxStartContext, cwd: string | undefined, constraints: ExecutionConstraints, runtimeOverride?: ContainerEngine): { runtime: ContainerEngine; project: string; specification: string[]; workdir: string; user: string; supervisorUser: string; task: string[] } {
  assertDetachedWorkspace(request);
  const runtime = runtimeOverride ?? resolveContainerRuntime(), image = resolveContainerImage(constraints);
  if (!runtime) throw new RunnerUnavailableError("container", "找不到可用的容器引擎，请准备环境");
  if (!image) throw new RunnerUnavailableError("container", "未配置容器镜像");
  if (!cwd) throw new RunnerUnavailableError("container", "container Runner 要求显式 cwd 和工作区挂载");
  if (constraints.network === "proxy") throw new RunnerUnavailableError("container", "当前隔离环境只支持任务级断网或联网");
  const projectDir = request.projectDir ? resolve(request.projectDir) : undefined;
  const executionCwd = resolve(cwd);
  const workspaceRoot = projectDir ?? executionCwd;
  const user = resolveContainerUser(constraints, workspaceRoot), config = effectiveRunnerConfig();
  if (config.network.toLowerCase() === "host") throw new RunnerUnavailableError("container", "隔离项目不能使用宿主网络，请选择 bridge 或项目专用网络");
  if (config.network.toLowerCase() === "none" && constraints.network === "allow")
    throw new RunnerUnavailableError("container", "容器网络设为 none，无法为联网任务提供网络");
  // The detached supervisor opens the owner's approved handles and can
  // assemble the work overlay. The Bot still runs as the ordinary task uid.
  const supervisorUser = request.workspace ? "0:0" : user;
  const rootSupervisor = supervisorUser.split(":", 1)[0] === "0";
  const images = dependencyStorage(request.workspace?.sourceProject ?? workspaceRoot, "container").images;
  const staging = images && !request.workspace;
  const args = ["--init", "--pull=never", ...(staging ? [] : ["--read-only"]), "--cap-drop=ALL", "--cap-add=CHOWN", "--cap-add=SYS_ADMIN", "--device=/dev/fuse",
    ...(staging && !rootSupervisor ? ["--cap-add=DAC_OVERRIDE"] : []),
    ...(images || rootSupervisor ? ["--cap-add=SETPCAP"] : []), ...(rootSupervisor ? ["--cap-add=NET_ADMIN"] : []),
    ...(rootSupervisor && request.workspace ? ["--cap-add=DAC_OVERRIDE", "--cap-add=FOWNER"] : []),
    ...(rootSupervisor && supervisorUser !== user ? ["--cap-add=SETUID", "--cap-add=SETGID"] : []),
    "--security-opt=no-new-privileges",
    // Bubblewrap is the trusted in-container Supervisor. Docker's default
    // seccomp profile blocks the namespace syscalls it must use; the outer
    // trusted management layer owns these capabilities; every task drops them.
    "--security-opt=seccomp=unconfined",
    // Docker's default AppArmor profile also denies the mount operations used
    // to create task namespaces. The trusted outer Supervisor creates them;
    // task processes remain confined by their own bubblewrap policy.
    "--security-opt=apparmor=unconfined",
    // Project ceilings stay fixed for the lifetime of the environment. Per
    // task limits belong to the Supervisor policy and do not rebuild Docker.
    // Linux counts threads as PIDs. Chromium and the task worker share this
    // budget, so the Bot pool needs the same thread ceiling as project runners.
    "--pids-limit", "1024",
    ...(request.workspace ? ["--memory", "768m", "--memory-swap", "768m", "--cpus", String(botContainerCpuCores)] : []),
    "--shm-size", String(request.workspace ? 32 * 1024 * 1024 : DEFAULT_CONTAINER_SHARED_MEMORY_BYTES),
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev",
    "--tmpfs", `${extensionDependencyTargetRoot}:ro,nosuid,nodev,size=64k`, "--user", "0:0",
    // The configured project network is infrastructure. Per-task allow/deny
    // is enforced in bubblewrap and therefore does not replace this container.
    "--network", request.workspace ? "none" : config.network];
  const mounts = new Map<string, { source: string; readonly: boolean }>();
  if (request.workspace) {
    mounts.set(botWorkspaceStagingTarget, { source: botWorkspaceRoot, readonly: true });
    if (request.workspace.retainedStorage)
      mounts.set(botRetainedFilesTarget, { source: request.workspace.retainedStorage.root, readonly: true });
    mounts.set('/pinory/bot-source-project', { source: request.workspace.sourceProject, readonly: true });
    mounts.set('/pinory/global-agent', { source: agentDir, readonly: true });
    mounts.set('/pinory/resources', { source: resourcesDir, readonly: true });
    // Only managed program directories. Do not bind runtime/Temp or an
    // arbitrary sibling folder on the host.
    for (const component of ["node", "python", "dotnet", "dotnet-aspnetcore", "dotnet-sdk", "go", "rust", "commands"]) {
      const source = join(runtimeDir, component);
      if (existsSync(source)) mounts.set('/pinory/runtime/' + component, { source, readonly: true });
    }
  } else {
    for (const mount of fixedProjectMounts(workspaceRoot)) mounts.set(mount.target, { source: mount.source, readonly: mount.readonly });
  }
  // Task mounts must come from fixed roots; the request cannot add Docker binds.
  for (const entries of [request.readOnlyMounts ?? [], request.writableMounts ?? []]) {
    for (const mount of entries) {
      const detachedMount = request.workspace?.sourceMounts.some(source =>
        source.target === mount.target && resolve(source.source) === resolve(mount.source));
      const invalid = mount.source.includes(",") || mount.target.includes(",") ||
        (request.workspace
          ? !detachedMount || (request.writableMounts ?? []).includes(mount)
          : !isAllowedContainerMountTarget(mount.target, mount.source, projectDir ?? workspaceRoot));
      if (invalid)
        throw new RunnerUnavailableError("container", "无效的容器挂载");
      assertDockerMountSource(mount.source);
      request.workspace
        ? botContainerSourcePath(mount.source, request.workspace.sourceProject)
        : containerSourcePath(mount.source, projectDir ?? workspaceRoot);
    }
  }
  const taskMounts = [...(request.readOnlyMounts ?? []), ...(request.writableMounts ?? [])]
    .map(mount => [mount.target, { source: mount.source }] as const);
  // A task can only use resources already mounted into this project container.
  // Shared originals are not added to this fixed pool. The execution-owned
  // protocol view is published separately after Core authorization.
  const cwdMapper = new ExecutionPathMapper("mapped", [
    { source: workspaceRoot, target: "/workspace" },
    ...taskMounts.map(([target, mount]) => ({ source: mount.source, target }))
  ]);
  const workdir = request.workspace ? '/workspace' : cwdMapper.mapPath(executionCwd, "either", "execution");
  if (!workdir) throw new RunnerUnavailableError("container", "执行目录不在项目或已授权挂载内");
  // Only project-owned and explicitly required runtime resources become
  // Docker binds. Per-task grants may select from these roots, not the host.
  const hostDockerSource = hostDockerSourceMapper();
  for (const [target, mount] of [...mounts].sort(([a], [b]) => a.localeCompare(b))) {
    const dockerSource = hostDockerSource(mount.source);
    assertDockerMountSource(dockerSource);
    const redundant = [...mounts].some(([parent, source]) => target.startsWith(parent + "/") && source.readonly === mount.readonly
      && resolve(source.source, target.slice(parent.length + 1)) === resolve(mount.source));
    if (!redundant) args.push("--mount", "type=bind,source=" + dockerSource + ",target=" + target + (mount.readonly ? ",readonly" : ""));
  }
  // Only the temporary installer tree needs disk-backed Linux semantics. Seal
  // the root before signalling readiness, including on a retained restart.
  const init = [
    ...(staging ? [
      `mkdir -p ${dependencyBuildRoot}`,
      `mount --bind ${dependencyBuildRoot} ${dependencyBuildRoot}`,
      "mount -o remount,bind,ro /",
      `chmod 1777 ${dependencyBuildRoot}`,
      // Startup has no concurrent tasks. Discard interrupted installations only.
      `find ${dependencyBuildRoot} -mindepth 1 -maxdepth 1 -type d -name '????????-????-????-????-????????????' -exec rm -rf --one-file-system -- {} +`,
    ] : []),
    `mkdir -m 1777 ${supervisorControlRoot} ${supervisorSharedMemoryRoot}`,
    ...(request.workspace ? [
      "mkdir -m 700 /tmp/pinory-bot-views",
      "mount --bind /tmp/pinory-bot-views /tmp/pinory-bot-views",
      "mount --make-rshared /tmp/pinory-bot-views",
    ] : []),
    "mkdir -m 1777 /tmp/pinory-native-owners",
    "mount --bind /tmp/pinory-native-owners /tmp/pinory-native-owners",
    "mount --make-rshared /tmp/pinory-native-owners",
    `ready=${PROJECT_CONTAINER_READY_FILE}`,
    images ? `project=${request.workspace ? "/pinory/bot-source-project" : "/workspace"}\n${imageInit}`
      : `touch "$ready"; trap 'exit 0' TERM INT; while :; do sleep 3600 & wait $!; done`
  ];
  args.push("--entrypoint", "/bin/bash", image, "-ec", init.join("\n"));
  const task = request.shell ? ["/bin/sh", "-c", [request.executable, ...(request.arguments ?? []).map(shellQuote)].join(" ")] : [request.executable, ...(request.arguments ?? [])];
  return { runtime, project: projectDir ?? workspaceRoot, specification: args, workdir, user, supervisorUser, task };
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
  // and global data already enter through their specific fixed roots. Other
  // host paths are not in the container. Authorized shared originals enter
  // lazily through the execution-owned native protocol view.
  add(join(buildDir, "server"), "/pinory/worker");
  add(join(resourcesDir, "extension-runtime"), "/pinory/sdk");
  add(join(resourcesDir, "extension-runtime"), "/pinory/extension-runtime");
  return [...mounts.values()];
}

/** Convert an approved host path to the equivalent path in the project pool. */
export function containerSourcePath(source: string, project: string): string {
  if (source === dependencyImageSourceRoot || source.startsWith(dependencyImageSourceRoot + "/")) {
    if (source.split("/").some(part => part === "." || part === "..")) throw new RunnerUnavailableError("container", "无效的项目扩展缓存路径");
    return source;
  }
  const roots: Array<[string, string]> = [
    [resolve(project), "/workspace"], [resolve(join(agentDir, "skills")), "/pinory/global-skills"],
    [resolve(join(resourcesDir, "extension-runtime")), "/pinory/sdk"], [resolve(agentDir), "/pinory/global-agent"],
    [resolve(resourcesDir), "/pinory/resources"], [resolve(docsDir), "/pinory/docs"],
    [resolve(runtimeDir), "/pinory/runtime"], [resolve(buildDir, "server"), "/pinory/worker"]
  ];
  const mapped = new ExecutionPathMapper("mapped", roots.map(([source, target]) => ({ source, target })))
    .mapPath(source, "host", "execution");
  if (!mapped) throw new RunnerUnavailableError("container", "目录不属于当前项目容器已挂载的项目或运行资源；共享文件请通过 Pinory 文件接口访问");
  return mapped;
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
  if (target === "/workspace") return Boolean(source && cwd
    && new ExecutionPathMapper("mapped", [{ source: resolve(cwd), target: "/workspace" }])
      .mapPath(resolve(source), "host", "execution") === "/workspace");
  if (target.startsWith("/pinory/")) return !target.split("/").some(part => part === "." || part === "..");
  if (target === "/workspace/.pi" || target.startsWith("/workspace/.pi/") || target === "/workspace/resources" || target.startsWith("/workspace/resources/"))
    return !target.split("/").some(part => part === "." || part === "..");
  if (!source || !cwd || !target.startsWith("/workspace/")) return false;
  const targetRelative = target.slice("/workspace/".length);
  if (!targetRelative || targetRelative.split("/").some(part => !part || part === "." || part === "..")) return false;
  return new ExecutionPathMapper("mapped", [{ source: resolve(cwd), target: "/workspace" }])
    .mapPath(resolve(source), "host", "execution") === target;
}
export function resolveContainerImage(constraints: ExecutionConstraints): string | undefined {
  const image = (constraints.containerImage ?? effectiveRunnerConfig().image)?.trim();
  return image && /^[a-zA-Z0-9][a-zA-Z0-9._/@:-]*$/.test(image) ? image : undefined;
}
export function resolveContainerUser(constraints: ExecutionConstraints, project = process.cwd(), platform = process.platform,
  ownerStat: (path: string) => { uid: number; gid: number } = statSync): string {
  // NAS deployments run Docker through the host socket. Their persistent
  // project directories may be 0700 root-owned, so use container root there.
  const hostSocketDeployment = Boolean(process.env.PINORY_HOST_DATA_DIR)
    || (existsSync("/var/run/docker.sock") && process.env.PINORY_RUNTIME_DIR === "/app/runtime");
  let projectOwner: string | undefined;
  if (platform === "linux" || platform === "darwin") {
    try {
      const owner = ownerStat(project);
      if (Number.isSafeInteger(owner.uid) && Number.isSafeInteger(owner.gid)) projectOwner = `${owner.uid}:${owner.gid}`;
    } catch { /* Fall back to the established unprivileged container identity. */ }
  }
  // Native POSIX binds retain numeric ownership. Running the Supervisor as the
  // project owner lets the child keep normal filesystem semantics without
  // chowning or copying the project. Windows WSL mounts keep their fixed UID.
  const defaultUser = hostSocketDeployment ? "0:0" : projectOwner ?? "65532:65532";
  const user = (constraints.containerUser ?? process.env.PINORY_CONTAINER_USER ?? defaultUser).trim();
  return /^\d+(?::\d+)?$/.test(user) ? user : "65532:65532";
}
function shellQuote(value: string): string { return "'" + value.replaceAll("'", "'\"'\"'") + "'"; }
