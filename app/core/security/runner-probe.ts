import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installedWslDistributions } from "./sandbox/container-engine.ts";
import { prepareWslEngine } from "./sandbox/wsl-engine.ts";
import { runContainerCommand } from "./sandbox/container-command.ts";
import { projectContainers } from "./sandbox/project-containers.ts";
import { hostStateDir, projectRoot } from "../paths.ts";
import { effectiveRunnerConfig, parseRunnerProbeTarget, runnerConfigStore } from "./runner-config.ts";
import { ExecutionRunner, RunnerUnavailableError, getRunnerCapabilities, resolveBackend, resolveContainerRuntime } from "./runner.ts";
import { getSandboxAdapter } from "./sandbox/registry.ts";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { installRuntimeDistribution, runtimeExecutableTarget, runtimeInstallationDirectory, runtimeVersions } from "../../../resources/extension-runtime/runtime-manager.mjs";
import { containerNodeRuntime, ensureContainerImage, SUPERVISOR_IMAGE_VERSION } from "./sandbox/docker.ts";
import { resolveRuntimeLayout } from "../../../resources/extension-runtime/runtime-environment.mjs";
import { readJsonFile, writeJsonAtomic } from "../json-file.ts";

let preparation: { state: "idle" | "preparing" | "ready" | "failed"; message: string; updatedAt: number } =
  { state: "idle", message: "尚未准备隔离环境", updatedAt: Date.now() };
let preparationConfigKey: string | undefined;
let preparationRevision = 0;
const preparationFile = join(hostStateDir, "security-runner-readiness.json");
type PersistedPreparation = { schema: 1; configKey: string; checkedAt: number };
let persistedPreparationLoaded = false;
let persistedPreparation: PersistedPreparation | undefined;
function preparationMessage(message: string): void {
  preparation = { state: "preparing", message, updatedAt: Date.now() };
}

export function runnerConfigurationStatus() {
  const effective = effectiveRunnerConfig();
  const backends = getRunnerCapabilities();
  let backend: string | undefined, reason: string | undefined;
  try { backend = resolveBackend("isolated-strict", {}, projectRoot); }
  catch (error) { reason = error instanceof RunnerUnavailableError ? error.reason ?? error.message : error instanceof Error ? error.message : String(error); }
  const configKey = runnerPreparationConfigKey(effective);
  const verified = hasVerifiedPreparation(configKey);
  const currentPreparation = preparation.state === "preparing" || preparation.state === "failed"
    ? preparation
    : verified && backend
      ? { state: "ready" as const, message: "隔离环境最近一次检测通过。", updatedAt: readPersistedPreparation()?.checkedAt ?? preparation.updatedAt }
      : preparation.state === "ready"
        ? { state: "idle" as const, message: preparationConfigKey !== configKey ? "隔离环境配置已变化，请重新检测。" : reason ?? "隔离后端当前不可用，请重新检测。", updatedAt: Date.now() }
        : preparation;
  return { config: runnerConfigStore.read(), effective, strictConfigured: Boolean(backend), backend,
    backends, reason, runtimeAvailable: Boolean(resolveContainerRuntime()), preparation: currentPreparation, platform: process.platform, buildDirectory: projectRoot, wslDistributions: installedWslDistributions(), environments: projectContainers.status() };
}

export function isSandboxRunnerPrepared(): boolean {
  let configKey: string;
  try { configKey = runnerPreparationConfigKey(effectiveRunnerConfig()); }
  catch { return false; }
  if (!hasVerifiedPreparation(configKey)) return false;
  try { resolveBackend("isolated-strict", {}, projectRoot); return true; }
  catch { return false; }
}

export function invalidateSandboxRunnerPreparation(): void {
  preparationRevision++;
  preparation = { state: "idle", message: "隔离环境配置已变化，请重新检测。", updatedAt: Date.now() };
  preparationConfigKey = undefined;
  persistedPreparation = undefined;
  persistedPreparationLoaded = true;
  try { rmSync(preparationFile, { force: true }); } catch { /* A stale record cannot match the new configuration key. */ }
}

type ProbeResult = { ready: boolean; stage: string; message: string; backend?: string };
let inFlight: Promise<ProbeResult> | undefined;
export function checkSandboxRunner(): Promise<ProbeResult> {
  if (inFlight) return inFlight;
  const configKey = runnerPreparationConfigKey(effectiveRunnerConfig());
  const revision = preparationRevision;
  preparation = { state: "preparing", message: "正在准备隔离环境…", updatedAt: Date.now() };
  return inFlight = probe().then(result => {
    if (revision !== preparationRevision || configKey !== runnerPreparationConfigKey(effectiveRunnerConfig())) {
      result = { ready: false, stage: "configuration", message: "检测期间隔离环境配置发生变化，请重新检测。" };
    }
    preparation = { state: result.ready ? "ready" : "failed", message: result.message, updatedAt: Date.now() };
    preparationConfigKey = result.ready ? configKey : undefined;
    if (result.ready) {
      const record = { schema: 1 as const, configKey, checkedAt: Date.now() };
      try { writeJsonAtomic(preparationFile, record); persistedPreparation = record; persistedPreparationLoaded = true; }
      catch { /* The live process can use this check even if its durable record cannot be written. */ }
    } else {
      persistedPreparation = undefined;
      persistedPreparationLoaded = true;
      try { rmSync(preparationFile, { force: true }); } catch { /* The failed check remains authoritative in memory. */ }
    }
    return result;
  }, error => {
    preparation = { state: "failed", message: error instanceof Error ? error.message : String(error), updatedAt: Date.now() };
    preparationConfigKey = undefined;
    persistedPreparation = undefined;
    persistedPreparationLoaded = true;
    try { rmSync(preparationFile, { force: true }); } catch { /* The failed check remains authoritative in memory. */ }
    throw error;
  }).finally(() => { inFlight = undefined; });
}

function runnerPreparationConfigKey(config: ReturnType<typeof effectiveRunnerConfig>): string {
  let workerSignature = "missing";
  try {
    const worker = statSync(join(projectRoot, "build", "server", "security-worker.mjs"));
    workerSignature = `${worker.mtimeMs}:${worker.size}`;
  } catch { /* A missing worker cannot validate an isolation environment. */ }
  return createHash("sha256").update(JSON.stringify({
    runtime: config.runtime, image: config.image, backend: config.backend, network: config.network,
    dnsServers: config.dnsServers, probeTarget: config.probeTarget, wslDistribution: config.wslDistribution,
    platform: process.platform, arch: process.arch, projectRoot, supervisorImageVersion: SUPERVISOR_IMAGE_VERSION, workerSignature
  })).digest("hex");
}

function hasVerifiedPreparation(configKey: string): boolean {
  if (preparation.state === "failed") return false;
  return preparation.state === "ready" && preparationConfigKey === configKey
    || readPersistedPreparation()?.configKey === configKey;
}

function readPersistedPreparation(): PersistedPreparation | undefined {
  if (persistedPreparationLoaded) return persistedPreparation;
  persistedPreparationLoaded = true;
  try {
    const value = readJsonFile(preparationFile) as Partial<PersistedPreparation> | undefined;
    if (value?.schema === 1 && typeof value.configKey === "string" && Number.isSafeInteger(value.checkedAt))
      persistedPreparation = value as PersistedPreparation;
  } catch { /* An unreadable readiness record never authorizes isolation. */ }
  return persistedPreparation;
}

async function probe(): Promise<ProbeResult> {
  let backend: string;
  // Reject invalid settings before preparation, but do not require the Linux
  // runtime to be installed before the operation responsible for installing it.
  const config = effectiveRunnerConfig();
  if (!config.image || config.backend && config.backend !== "auto" && config.backend !== "container") {
    try { resolveBackend("isolated-strict", {}, projectRoot); }
    catch (error) { return { ready: false, stage: "configuration", message: error instanceof RunnerUnavailableError ? error.reason ?? error.message : error instanceof Error ? error.message : String(error) }; }
  }
  try { preparationMessage("正在检查容器引擎和隔离镜像…"); await prepareContainerWorkerRuntime(); }
  catch (error) {
    return { ready: false, stage: "runtime", message: `Linux Runner 环境准备失败：${error instanceof Error ? error.message : String(error)}` };
  }
  try { backend = resolveBackend("isolated-strict", {}, projectRoot); }
  catch (error) { return { ready: false, stage: "configuration", message: error instanceof RunnerUnavailableError ? error.reason ?? error.message : error instanceof Error ? error.message : String(error) }; }
  const adapter = getSandboxAdapter(backend);
  if (adapter.layout.compiledWorker && !existsSync(join(projectRoot, "build", "server", "security-worker.mjs")))
    return { ready: false, stage: "worker", backend, message: "隔离 Worker 尚未构建。开发版启动会自动构建；也可运行 pnpm build:security-worker 后重新检测。" };
  const parent = mkdtempSync(join(tmpdir(), "pinory-sandbox-probe-")), cwd = join(parent, "workspace");
  try {
    mkdirSync(cwd); chmodSync(parent, 0o755); chmodSync(cwd, 0o777);
    const secret = join(parent, "host-only"); writeFileSync(secret, "PINORY_HOST_ONLY");
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([cwd]) });
    const principal = createSystemPrincipal({ projectId: cwd, projectPath: cwd, sessionId: "sandbox-probe", chain: [{ kind: "user", id: "sandbox-probe" }] });
    broker.addGrant({ scope: "session", sessionId: "sandbox-probe", principalId: "sandbox-probe", capability: "process.exec", effect: "allow" });
    const script = `const fs=require('node:fs'),net=require('node:net');
      fs.writeFileSync('inside-probe','ok');let leaked=false;
      try{leaked=fs.readFileSync(${JSON.stringify(secret)},'utf8')==='PINORY_HOST_ONLY'}catch{}
      const socket=net.connect({host:'1.1.1.1',port:53});let done=false;
      const finish=connected=>{if(done)return;done=true;socket.destroy();process.stdout.write(JSON.stringify({leaked,connected}))};
      socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));socket.setTimeout(500,()=>finish(false));`;
    const result = await new ExecutionRunner(broker).run({ executable: adapter.layout.nodeExecutable, arguments: ["-e", script], cwd, principal,
      constraints: { runner: backend, roots: [cwd], network: "deny", timeoutMs: 20_000 },
    });
    if (result.code !== 0 || result.timedOut) throw new Error(result.stderr.trim().slice(-1500) || "测试命令未能完成");
    const value = JSON.parse(result.stdout);
    if (value.leaked !== false || value.connected !== false) throw new Error("文件或网络隔离检查未通过");
    let networkMessage = "";
    const target = parseRunnerProbeTarget(effectiveRunnerConfig().probeTarget);
    if (target) {
      const script = "const net=require('node:net');const host=" + JSON.stringify(target.host) + ";const port=" + target.port + ";"
        + "let done=false;const finish=value=>{if(done)return;done=true;socket.destroy();process.stdout.write(JSON.stringify(value))};"
        + "const socket=net.connect({host,port});socket.once('connect',()=>finish({connected:true}));"
        + "socket.once('error',error=>finish({connected:false,error:error.code||'ERROR'}));"
        + "socket.setTimeout(3000,()=>finish({connected:false,error:'TIMEOUT'}));";
      const networkResult = await new ExecutionRunner(broker).run({ executable: adapter.layout.nodeExecutable, arguments: ["-e", script], cwd, principal,
        constraints: { runner: backend, roots: [cwd], network: "allow", timeoutMs: 10_000 },
      });
      if (networkResult.code !== 0 || networkResult.timedOut)
        return { ready: false, stage: "network", backend, message: "无法执行配置的网络测试：" + (networkResult.stderr.trim().slice(-1000) || "测试进程未完成") };
      const connection = JSON.parse(networkResult.stdout) as { connected: boolean; error?: string };
      if (!connection.connected)
        return { ready: false, stage: "network", backend, message: "沙箱无法连接 " + effectiveRunnerConfig().probeTarget + "（" + (connection.error ?? "连接失败") + "）。请检查管理员配置的容器网络、DNS、路由和目标服务。" };
      networkMessage = "已从沙箱连通 " + effectiveRunnerConfig().probeTarget + "。";
    }
    return { ready: true, stage: "execution", backend,
      message: adapter.label + "检测通过：可以写入工作区，工作区外测试文件无法读取，测试网络连接未建立。" + networkMessage + "现在可以选择“项目隔离”。" };
  } catch (error) {
    return { ready: false, stage: "execution", backend, message: `${adapter.label}检测失败：${error instanceof Error ? error.message : String(error)}。${adapter.setup}` };
  } finally { await projectContainers.removeProject(cwd); rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

async function prepareContainerWorkerRuntime(): Promise<void> {
  const config = effectiveRunnerConfig();
  if (config.backend && config.backend !== "auto" && config.backend !== "container") return;
  if (process.platform === "win32") await prepareWslEngine();
  const runtime = resolveContainerRuntime();
  if (!runtime || !config.image) return;
  preparationMessage("正在检查隔离镜像版本；首次安装或升级可能需要几分钟…");
  await ensureContainerImage(runtime, config.image);
  const inspected = await runContainerCommand(runtime, ["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", config.image], 15000);
  if (inspected.code !== 0) throw new Error(inspected.stderr.trim() || `找不到容器镜像 ${config.image}`);
  const [os, imageArch] = (inspected.stdout ?? "").trim().split("/");
  const arch = ({ amd64: "x64", arm64: "arm64" } as Record<string, string>)[imageArch ?? ""];
  if (os !== "linux" || !arch) throw new Error(`容器镜像平台 ${(inspected.stdout ?? "").trim()} 不受支持`);
  if (arch !== process.arch) throw new Error(`容器镜像架构 ${imageArch} 与当前 runtime 目标 ${process.arch} 不一致`);
  const layout = resolveRuntimeLayout(projectRoot);
  preparationMessage("正在准备隔离环境所需的 Linux Node runtime…");
  let selected = containerNodeRuntime();
  if (!existsSync(selected.executable)) {
    const { sourceSettings } = await import("../platform/download-sources.ts");
    const policy = sourceSettings().effective;
    if (!policy) throw new Error("Host download policy not synced. Reconnect and retry.");
    await installRuntimeDistribution({ language: "node", version: runtimeVersions.node, platform: "linux", arch, layout, policy });
    selected = containerNodeRuntime();
  }
  const directory = runtimeInstallationDirectory(layout, "node", selected.version, "linux", arch);
  if (directory.includes(",")) throw new Error("runtime 路径包含逗号，Docker 无法安全挂载");
  const target = runtimeExecutableTarget("node", selected.version, "linux", arch);
  // When Pinory itself runs in a container with the Docker socket mounted,
  // Docker resolves bind sources on the host, not inside Pinory. Resolve the
  // host-side source of our /app/runtime mount before starting the probe.
  let bindDirectory = directory;
  const containerId = process.env.HOSTNAME?.trim();
  if (containerId) {
    const mount = await runContainerCommand(runtime, ["inspect", containerId, "--format", "{{range .Mounts}}{{if eq .Destination \"/app/runtime\"}}{{.Source}}{{end}}{{end}}"], 15000);
    if (mount.code === 0 && mount.stdout?.trim()) {
      const runtimeSource = mount.stdout.trim();
      const relativeDirectory = directory.startsWith("/app/runtime/") ? directory.slice("/app/runtime/".length) : undefined;
      if (relativeDirectory) bindDirectory = runtimeSource.replace(/[\\/]$/, "") + "/" + relativeDirectory;
    }
  }
  preparationMessage("正在执行文件和网络隔离测试…");
  const result = await runContainerCommand(runtime, ["run", "--rm", "--pull=never", "--network=none", "--mount",
    `type=bind,source=${bindDirectory},target=/pinory/runtime/node/${selected.version}/linux-${arch},readonly`,
    "--entrypoint", target, config.image, "--version"], 30000);
  if (result.code !== 0 || !new RegExp(`^v?${selected.version.replaceAll(".", "\\.")}\\s*$`).test((result.stdout ?? "").trim()))
    throw new Error(result.stderr.trim() || `runtime 中的 Linux Node 无法在 ${config.image} 中启动（${(result.stdout ?? "").trim()}）`);
}
