import { spawn } from "node:child_process";
import { containerEngineIsHeld, holdContainerEngine, resolveContainerEngine, resolveRunningWslDockerEngine, resolveWslDockerEngine, wslDistributionVersionAsync, wslExecutable, type ContainerEngine } from "./container-engine.ts";
import { effectiveRunnerConfig } from "../runner-config.ts";
import { RunnerUnavailableError } from "./types.ts";
import { runContainerCommand, WSL_DOCKER_STARTUP_TIMEOUT_MS } from "./container-command.ts";

let preparation: Promise<ContainerEngine | undefined> | undefined;
let preparingConfiguration: string | undefined;
let prewarming: Promise<ContainerEngine | undefined> | undefined;
let prewarmingConfiguration: string | undefined;
let readyEngine: ContainerEngine | undefined;
let processEngineHold: { engine: ContainerEngine; release: () => void } | undefined;
let prewarmEngineHold: { engine: ContainerEngine; release: () => void } | undefined;
let shuttingDown = false;

/** Reuse the distribution's single Docker daemon; competing daemons overwrite bridge rules. */
export function prepareWslEngine(): Promise<ContainerEngine | undefined> {
  if (prewarming) return prewarming.then(() => prepareWslEngine());
  const config = effectiveRunnerConfig();
  if (process.platform === "win32" && config.runtime === "podman")
    return Promise.reject(new RunnerUnavailableError("container", "Windows 项目隔离使用 WSL Docker Engine，请选择 Docker 或自动选择"));
  const configuration = JSON.stringify([config.runtime, config.wslDistribution ?? ""]);
  if (preparation) {
    const current = preparation;
    const currentConfiguration = preparingConfiguration;
    return current.then(engine => currentConfiguration === configuration ? engine : prepareWslEngine());
  }
  const current = (async () => {
    const selected = await resolveWslDockerEngine(config);
    if (readyEngine && sameEngine(readyEngine, selected) && containerEngineIsHeld(readyEngine)) return readyEngine;
    if (processEngineHold && !sameEngine(processEngineHold.engine, selected)) {
      processEngineHold.release();
      processEngineHold = undefined;
    }
    readyEngine = undefined;
    return prepareWslEngineOnce(selected, config);
  })().then(engine => {
    if (engine) {
      readyEngine = engine;
      if (!processEngineHold || !sameEngine(processEngineHold.engine, engine) || !containerEngineIsHeld(engine)) {
        processEngineHold?.release();
        processEngineHold = { engine, release: holdContainerEngine(engine) };
      }
    }
    return engine;
  });
  preparation = current;
  preparingConfiguration = configuration;
  void current.finally(() => {
    if (preparation === current) {
      preparation = undefined;
      preparingConfiguration = undefined;
    }
  }).catch(() => {});
  return current;
}

/** Warm an already configured WSL Docker engine without installing or changing anything. */
export function prewarmWslEngine(): Promise<boolean> {
  if (process.platform !== "win32" || shuttingDown) return Promise.resolve(false);
  if (preparation) return preparation.then(() => prewarmWslEngine());
  let config: ReturnType<typeof effectiveRunnerConfig>;
  try { config = effectiveRunnerConfig(); } catch { return Promise.resolve(false); }
  const configuration = JSON.stringify([config.runtime, config.wslDistribution ?? ""]);
  if (prewarming) return prewarmingConfiguration === configuration
    ? prewarming.then(Boolean)
    : prewarming.then(() => prewarmWslEngine());

  const current = prewarmWslEngineOnce(config);
  prewarming = current;
  prewarmingConfiguration = configuration;
  void current.finally(() => {
    if (prewarming === current) {
      prewarming = undefined;
      prewarmingConfiguration = undefined;
    }
  }).catch(() => {});
  return current.then(Boolean);
}

/** Joining an existing warmup must not start a stopped distro or install Docker. */
export async function resolveWslEngineForStop(
  resolveRunning = resolveRunningWslDockerEngine,
  ready = waitForRunningWslDocker
): Promise<ContainerEngine | undefined> {
  const engine = await resolveRunning();
  if (!engine?.distribution) return;
  if (await ready(engine)) return engine;
  // The last WSL client can exit during a failed probe. Only a fresh negative
  // result for this exact distribution proves that its containers stopped.
  if (!await resolveRunning({ runtime: engine.name, wslDistribution: engine.distribution })) return;
  throw new RunnerUnavailableError("container", "WSL 正在运行，但 Docker 尚未就绪，无法确认项目容器状态");
}

async function waitForRunningWslDocker(engine: ContainerEngine): Promise<boolean> {
  if (readyEngine && sameEngine(readyEngine, engine) && containerEngineIsHeld(engine)) return true;
  if (prewarming) {
    const warmed = await prewarming;
    return sameEngine(engine, warmed);
  }
  // A distro started outside Pinory may still be booting. Probe without
  // acquiring a process-lifetime lease just to stop a retained container.
  return probeWslDocker(engine);
}

function probeWslDocker(engine: ContainerEngine): Promise<boolean> {
  return waitForWslDockerAvailability(
    timeoutMs => runContainerCommand(engine, ["version", "--format", "{{.Server.Version}}"], timeoutMs),
    { shouldStop: () => shuttingDown }
  );
}

/** Release the WSL keepalive during backend shutdown, after project leases stop. */
export function releaseWslEngine(): void {
  shuttingDown = true;
  readyEngine = undefined;
  prewarmEngineHold?.release();
  prewarmEngineHold = undefined;
  processEngineHold?.release();
  processEngineHold = undefined;
}

/** Called after a Docker command proves the previously healthy daemon stopped responding. */
export function invalidateWslEngine(runtime?: ContainerEngine): void {
  if (!runtime || !readyEngine || sameEngine(readyEngine, runtime)) readyEngine = undefined;
}

function sameEngine(left: ContainerEngine, right?: ContainerEngine): boolean {
  return Boolean(right && left.name === right.name && left.executable === right.executable && left.distribution === right.distribution);
}

async function prewarmWslEngineOnce(config: ReturnType<typeof effectiveRunnerConfig>): Promise<ContainerEngine | undefined> {
  let engine: ContainerEngine | undefined;
  try { engine = await resolveWslDockerEngine(config); } catch { return; }
  if (!engine?.distribution) {
    readyEngine = undefined;
    processEngineHold?.release();
    processEngineHold = undefined;
    return;
  }
  if (readyEngine && sameEngine(readyEngine, engine) && containerEngineIsHeld(engine)) return engine;
  if (readyEngine && !sameEngine(readyEngine, engine)) readyEngine = undefined;
  if (processEngineHold && !sameEngine(processEngineHold.engine, engine)) {
    processEngineHold.release();
    processEngineHold = undefined;
  }
  try { if (await wslDistributionVersionAsync(engine.distribution) !== 2) return; }
  catch { return; }

  const release = holdContainerEngine(engine);
  prewarmEngineHold = { engine, release };
  let retained = false;
  try {
    const ready = await probeWslDocker(engine);
    if (!ready || shuttingDown) return;

    processEngineHold?.release();
    processEngineHold = { engine, release };
    prewarmEngineHold = undefined;
    readyEngine = engine;
    retained = true;
    return engine;
  } catch {
    return;
  } finally {
    if (!retained) {
      if (prewarmEngineHold?.release === release) prewarmEngineHold = undefined;
      release();
    }
  }
}

type EngineProbeResult = { code: number | null; stderr: string; timedOut?: boolean };

export async function waitForWslDockerAvailability(
  probe: (timeoutMs: number) => Promise<EngineProbeResult>,
  options: { timeoutMs?: number; intervalMs?: number; shouldStop?: () => boolean } = {}
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? WSL_DOCKER_STARTUP_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? 250;
  const shouldStop = options.shouldStop ?? (() => false);
  const deadline = Date.now() + timeoutMs;
  while (!shouldStop()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    // A cold WSL transport may itself take several seconds to start. Killing
    // it every three seconds just restarts that work instead of letting Docker
    // answer. Retry quick daemon failures within the same overall deadline.
    const result = await probe(remaining);
    if (result.code === 0 && !result.timedOut) return true;
    if (/docker(?:\.exe)?: (?:not found|command not found)|command not found|The program ['"]docker['"] is currently not installed/i.test(result.stderr)) return false;
    const pause = Math.min(intervalMs, deadline - Date.now());
    if (pause > 0) await new Promise(resolvePause => setTimeout(resolvePause, pause));
  }
  return false;
}

async function prepareWslEngineOnce(engine: ContainerEngine | undefined, config: ReturnType<typeof effectiveRunnerConfig>): Promise<ContainerEngine | undefined> {
  if (process.platform !== "win32") return resolveContainerEngine(config);
  if (!engine) {
    const configured = config.wslDistribution;
    if (configured) throw new RunnerUnavailableError("container", "所选 WSL 发行版不存在：" + configured);
    // WSL itself may require Windows administrator setup/reboot. Report that step clearly.
    await executeWsl(["--install", "--distribution", "Ubuntu", "--no-launch"], "", 300000);
    engine = await resolveWslDockerEngine(config);
  }
  if (!engine?.distribution) throw new RunnerUnavailableError("container", "请先安装并启用 WSL 2（wsl --install），完成 Windows 要求的重启后再准备环境。");
  if (await wslDistributionVersionAsync(engine.distribution) !== 2)
    throw new RunnerUnavailableError("container", "项目隔离需要 WSL 2，请先运行 wsl --set-version \"" + engine.distribution + "\" 2，再准备环境");
  const running = await runContainerCommand(engine, ["version", "--format", "{{.Server.Version}}"], WSL_DOCKER_STARTUP_TIMEOUT_MS);
  if (running.code === 0 && !running.timedOut) return engine;
  // A slow WSL launch or a transport failure is not evidence that Docker needs
  // installation or that this distribution may be restarted under active users.
  if (!wslDockerNeedsSetup(running)) throw new RunnerUnavailableError("container",
    running.timedOut ? "WSL Docker 检查超时；未修改或重启现有环境，请稍后重试"
      : "WSL Docker 检查失败：" + (running.stderr.trim() || running.stdout?.trim() || `exit ${running.code}`));
  const boot = await executeWsl(["--distribution", engine.distribution, "--user", "root", "--exec", "/bin/sh", "-s"], systemdScript, 30000);
  if (boot.includes("PINORY_RESTART_REQUIRED")) {
    await executeWsl(["--terminate", engine.distribution], "", 30000);
    await executeWsl(["--distribution", engine.distribution, "--user", "root", "--exec", "/bin/true"], "", 60000);
  }
  await executeWsl(["--distribution", engine.distribution, "--user", "root", "--exec", "/bin/sh", "-s"], setupScript, 300000);
  return engine;
}

export function wslDockerNeedsSetup(result: EngineProbeResult & { stdout?: string }): boolean {
  if (result.timedOut || result.code === 0) return false;
  return /docker(?:\.exe)?: (?:not found|command not found)|The program ['"]docker['"] is currently not installed|Cannot connect to the Docker daemon|failed to connect to (?:the )?Docker daemon|docker\.sock.*(?:connection refused|no such file)/i
    .test(result.stderr + "\n" + (result.stdout ?? ""));
}

const systemdScript = [
  "set -eu",
  "[ \"$(ps -p 1 -o comm=)\" = systemd ] && exit 0",
  "command -v systemctl >/dev/null 2>&1 || { echo 'The selected WSL distribution requires systemd support.' >&2; exit 1; }",
  "config=/etc/wsl.conf; output=$(mktemp); test -f \"$config\" || touch \"$config\"",
  "awk 'BEGIN {boot=0;written=0} /^[[:space:]]*\\[/ {if(boot&&!written){print \"systemd=true\";written=1} boot=($0 ~ /^[[:space:]]*\\[boot\\][[:space:]]*$/)} boot&&/^[[:space:]]*systemd[[:space:]]*=/ {if(!written)print \"systemd=true\";written=1;next} {print} END {if(!written){if(!boot)print \"[boot]\";print \"systemd=true\"}}' \"$config\" > \"$output\"",
  "install -m 0644 \"$output\" \"$config\"; rm -f \"$output\"",
  "echo PINORY_RESTART_REQUIRED", ""
].join("\n");
const setupScript = [
  "set -eu",
  "if ! command -v dockerd >/dev/null 2>&1; then",
  "  command -v apt-get >/dev/null 2>&1 || { echo 'Automatic preparation requires an Ubuntu/Debian WSL distribution.' >&2; exit 1; }",
  "  export DEBIAN_FRONTEND=noninteractive",
  "  apt-get update",
  "  apt-get install -y docker.io",
  "fi",
  "command -v systemctl >/dev/null 2>&1 && [ \"$(ps -p 1 -o comm=)\" = systemd ] || { echo 'Enable systemd in /etc/wsl.conf ([boot] systemd=true), restart this WSL distribution, and retry.' >&2; exit 1; }",
  "systemctl enable --now docker.service",
  "docker --host unix:///var/run/docker.sock info --format '{{.ServerVersion}}'",
  ""
].join("\n");

function executeWsl(args: string[], input: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(wslExecutable(), args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => { child.kill(); reject(new RunnerUnavailableError("container", "WSL 环境准备超时；请检查网络和 WSL 状态。")); }, timeoutMs);
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + String(chunk)).slice(-12000); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new RunnerUnavailableError("container", "WSL 环境准备失败（退出码 " + code + "）：" + output.trim())); });
  });
}
