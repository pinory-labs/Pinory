import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { projectRoot } from "../paths.ts";
import { effectiveRunnerConfig, runnerConfigStore } from "./runner-config.ts";
import { getRunnerCapabilities, resolveContainerRuntime } from "./runner.ts";

export function runnerConfigurationStatus() {
  const backends = getRunnerCapabilities();
  const backend = ["container", "linux-sandbox", "macos-sandbox"].find(name => backends.some(item => item.backend === name && item.available));
  return { config: runnerConfigStore.read(), effective: effectiveRunnerConfig(), strictConfigured: Boolean(backend), backend,
    runtimeAvailable: Boolean(resolveContainerRuntime()), platform: process.platform, buildDirectory: projectRoot };
}

async function command(executable: string, args: string[], timeoutMs = 15_000): Promise<string> {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("检测超时，请确认容器引擎已启动")); }, timeoutMs);
    child.stdout.on("data", chunk => { stdout = (stdout + String(chunk)).slice(-8192); });
    child.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-8192); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => { clearTimeout(timer); code === 0 ? resolveCommand(stdout.trim()) : reject(new Error(stderr.trim() || `检测命令失败 (${code})`)); });
  });
}

let inFlight: Promise<{ ready: boolean; stage: string; message: string }> | undefined;
export function checkContainerRunner() {
  return inFlight ??= probe().finally(() => { inFlight = undefined; });
}
async function probe() {
  let stage = "runtime";
  const runtime = resolveContainerRuntime();
  if (!runtime) return { ready: false, stage, message: "找不到容器程序。安装并启动 Docker Desktop 或 Podman 后，用新的终端启动 Pinory，再检测。" };
  const image = effectiveRunnerConfig().image;
  if (!image || !/^[a-zA-Z0-9][a-zA-Z0-9._/@:-]*$/.test(image)) return { ready: false, stage: "image", message: "先构建镜像，填写镜像名称并保存。" };
  const name = `pinory-probe-${randomUUID()}`;
  try {
    stage = "engine";
    await command(runtime.executable, ["info", "--format", "{{.OSType}}"]);
    stage = "image";
    await command(runtime.executable, ["image", "inspect", image]);
    stage = "execution";
    const result = await command(runtime.executable, ["run", "--rm", "--pull=never", "--name", name, "--read-only", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65532:65532", "--pids-limit", "16", "--memory", "256m", image, "node", "-e", "process.stdout.write('PINORY_ISOLATION_OK')"], 20_000);
    if (result !== "PINORY_ISOLATION_OK") throw new Error("镜像没有返回预期结果，请使用项目提供的 Dockerfile 构建");
    return { ready: true, stage: "execution", message: "检测通过，可以选择“隔离环境”并保存项目权限。" };
  } catch (error) {
    return { ready: false, stage, message: `${({ engine: "容器引擎尚未就绪", image: "镜像不存在或不可读取", execution: "隔离命令无法运行" } as Record<string, string>)[stage] ?? "检测失败"}：${error instanceof Error ? error.message : String(error)}` };
  } finally {
    if (stage === "execution") await command(runtime.executable, ["rm", "-f", name], 5000).catch(() => {});
  }
}
