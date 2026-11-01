import { spawn } from "node:child_process";
import { installedWslDistributions, resolveContainerEngine, wslDistributionVersion, wslExecutable, type ContainerEngine } from "./container-engine.ts";
import { effectiveRunnerConfig } from "../runner-config.ts";
import { RunnerUnavailableError } from "./types.ts";
import { runContainerCommand } from "./container-command.ts";

let preparation: Promise<ContainerEngine | undefined> | undefined;

/** Engine state stays outside projects. Node/Python still come from installation runtime. */
export function prepareWslEngine(): Promise<ContainerEngine | undefined> {
  if (preparation) return preparation;
  const current = prepareWslEngineOnce();
  preparation = current;
  void current.finally(() => {
    if (preparation === current) preparation = undefined;
  }).catch(() => {});
  return current;
}

async function prepareWslEngineOnce(): Promise<ContainerEngine | undefined> {
  if (process.platform !== "win32") return resolveContainerEngine();
  let engine = resolveContainerEngine();
  if (!engine) {
    const configured = effectiveRunnerConfig().wslDistribution;
    if (configured) throw new RunnerUnavailableError("container", "所选 WSL 发行版不存在：" + configured);
    // WSL itself may require Windows administrator setup/reboot. Report that step clearly.
    await executeWsl(["--install", "--distribution", "Ubuntu", "--no-launch"], "", 300000);
    installedWslDistributions(true);
    engine = resolveContainerEngine();
  }
  if (!engine?.distribution) throw new RunnerUnavailableError("container", "请先安装并启用 WSL 2（wsl --install），完成 Windows 要求的重启后再准备环境。");
  if (wslDistributionVersion(engine.distribution) !== 2)
    throw new RunnerUnavailableError("container", "项目隔离需要 WSL 2，请先运行 wsl --set-version \"" + engine.distribution + "\" 2，再准备环境");
  const running = await runContainerCommand(engine, ["info", "--format", "{{.Containerd.Address}}"], 15000);
  if (running.code === 0 && running.stdout?.trim() === "/run/containerd/containerd.sock") return engine;
  const boot = await executeWsl(["--distribution", engine.distribution, "--user", "root", "--exec", "/bin/sh", "-s"], systemdScript, 30000);
  if (boot.includes("PINORY_RESTART_REQUIRED")) {
    await executeWsl(["--terminate", engine.distribution], "", 30000);
    await executeWsl(["--distribution", engine.distribution, "--user", "root", "--exec", "/bin/true"], "", 60000);
  }
  await executeWsl(["--distribution", engine.distribution, "--user", "root", "--exec", "/bin/sh", "-s"], setupScript, 300000);
  return engine;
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
  "install -d -m 0700 /var/lib/pinory/docker",
  "cat > /etc/systemd/system/pinory-docker.service <<'PINORY_UNIT'",
  "[Unit]",
  "Description=Pinory project container engine",
  "After=network-online.target containerd.service",
  "Requires=containerd.service",
  "Wants=network-online.target",
  "[Service]",
  "Type=notify",
  "RuntimeDirectory=pinory",
  "RuntimeDirectoryMode=0700",
  "ExecStartPre=/bin/sh -c 'ip link show pinory0 >/dev/null 2>&1 || ip link add name pinory0 type bridge'",
  "ExecStart=/usr/bin/dockerd --host=unix:///run/pinory/docker.sock --data-root=/var/lib/pinory/docker --exec-root=/run/pinory/exec --pidfile=/run/pinory/docker.pid --bridge=pinory0 --containerd=/run/containerd/containerd.sock --containerd-namespace=pinory --containerd-plugins-namespace=pinory-plugins --group=root",
  "Restart=on-failure",
  "TimeoutStartSec=120",
  "TimeoutStopSec=30",
  "Delegate=yes",
  "KillMode=process",
  "[Install]",
  "WantedBy=multi-user.target",
  "PINORY_UNIT",
  "systemctl daemon-reload",
  "systemctl reset-failed pinory-docker.service",
  "systemctl enable pinory-docker.service",
  "systemctl restart pinory-docker.service",
  "docker --host unix:///run/pinory/docker.sock info --format '{{.ServerVersion}}'",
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
