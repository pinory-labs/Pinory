import { spawn } from "node:child_process";
import { RunnerUnavailableError } from "./types.ts";
import { containerInvocation, type ContainerRuntime } from "./container-engine.ts";

export type ContainerCommandResult = { code: number | null; stderr: string; stdout?: string; timedOut?: boolean };
export type RunContainerCommand = (runtime: ContainerRuntime, args: string[], timeoutMs: number) => Promise<ContainerCommandResult>;

/** All lifecycle probes are bounded and consume no project commands. */
export const runContainerCommand: RunContainerCommand = async (runtime, args, timeoutMs) => {
  const command = await containerInvocation(runtime, args);
  return await new Promise((resolve, reject) => {
    const child = spawn(command.executable, command.arguments, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "", stdout = "", settled = false;
    const finish = (result: ContainerCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, stdout });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* The client may already have exited. */ }
      child.stderr.destroy();
      child.stdout.destroy();
      finish({ code: null, stderr, timedOut: true });
    }, timeoutMs);
    child.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-8192); });
    child.stdout.on("data", chunk => { stdout = (stdout + String(chunk)).slice(-1024 * 1024); });
    child.once("error", error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", code => finish({ code, stderr }));
  });
};

/** Do not launch a container when its engine cannot even answer a host probe. */
export async function assertContainerEngineReady(runtime: ContainerRuntime, run: RunContainerCommand = runContainerCommand): Promise<void> {
  try {
    const result = await run(runtime, ["info"], typeof runtime !== "string" && runtime.distribution ? 60000 : 5000);
    if (result.code === 0) return;
    const detail = result.timedOut ? "容器引擎检测超时，没有响应" : result.stderr.trim() || `exit ${result.code}`;
    throw new Error(detail);
  } catch (cause) {
    throw new RunnerUnavailableError("container", `Docker / Podman 容器引擎未就绪：${cause instanceof Error ? cause.message : String(cause)}。请启动或恢复容器引擎后重试；检测通过前不会启动项目任务。`);
  }
}
