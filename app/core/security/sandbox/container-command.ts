import { spawn } from "node:child_process";
import { RunnerUnavailableError } from "./types.ts";
import { containerInvocation, type ContainerRuntime } from "./container-engine.ts";

// WSL can report Running well before the Docker socket accepts requests.
export const WSL_DOCKER_STARTUP_TIMEOUT_MS = 60_000;

export type ContainerCommandResult = { code: number | null; stderr: string; stdout?: string; timedOut?: boolean };
export type RunContainerCommand = (runtime: ContainerRuntime, args: string[], timeoutMs: number) => Promise<ContainerCommandResult>;

/** All lifecycle probes are bounded and consume no project commands. */
export const runContainerCommand: RunContainerCommand = async (runtime, args, timeoutMs) => {
  const startedAt = performance.now();
  const command = await containerInvocation(runtime, args);
  return await new Promise((resolve, reject) => {
    const child = spawn(command.executable, command.arguments, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const stderrChunks: Buffer[] = [], stdoutChunks: Buffer[] = [];
    let stderrBytes = 0, stdoutBytes = 0, settled = false;
    const decode = (chunks: Buffer[]) => {
      const buffer = Buffer.concat(chunks);
      return buffer.toString(typeof runtime !== "string" && runtime.distribution && buffer.includes(0) ? "utf16le" : "utf8");
    };
    const finish = (result: ContainerCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (process.env.PINORY_TRACE_CONTAINER_COMMANDS === "1") console.info("[Pinory] container command", {
        operation: args[0], durationMs: Math.round(performance.now() - startedAt), code: result.code, timedOut: result.timedOut === true
      });
      resolve({ ...result, stderr: decode(stderrChunks), stdout: decode(stdoutChunks) });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* The client may already have exited. */ }
      child.stderr.destroy();
      child.stdout.destroy();
      finish({ code: null, stderr: "", timedOut: true });
    }, timeoutMs);
    child.stderr.on("data", chunk => {
      stderrChunks.push(Buffer.from(chunk)); stderrBytes += chunk.length;
      while (stderrBytes > 8192) {
        const excess = stderrBytes - 8192, first = stderrChunks[0]!;
        if (first.length <= excess) { stderrBytes -= stderrChunks.shift()!.length; }
        else { stderrChunks[0] = first.subarray(excess); stderrBytes -= excess; }
      }
    });
    child.stdout.on("data", chunk => {
      stdoutChunks.push(Buffer.from(chunk)); stdoutBytes += chunk.length;
      while (stdoutBytes > 1024 * 1024) {
        const excess = stdoutBytes - 1024 * 1024, first = stdoutChunks[0]!;
        if (first.length <= excess) { stdoutBytes -= stdoutChunks.shift()!.length; }
        else { stdoutChunks[0] = first.subarray(excess); stdoutBytes -= excess; }
      }
    });
    child.once("error", error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", code => finish({ code, stderr: "" }));
  });
};

/** Do not launch a container when its engine cannot even answer a host probe. */
export async function assertContainerEngineReady(runtime: ContainerRuntime, run: RunContainerCommand = runContainerCommand): Promise<void> {
  try {
    const engine = typeof runtime === "string" ? runtime : runtime.name;
    // Reading Docker's server version checks the actual daemon without collecting
    // host and storage statistics. Keep Podman's system-service semantics.
    const args = engine === "docker" ? ["version", "--format", "{{.Server.Version}}"] : ["info"];
    const result = await run(runtime, args, typeof runtime !== "string" && runtime.distribution ? WSL_DOCKER_STARTUP_TIMEOUT_MS : 5000);
    if (result.code === 0) return;
    const detail = result.timedOut ? "容器引擎检测超时，没有响应" : result.stderr.trim() || `exit ${result.code}`;
    throw new Error(detail);
  } catch (cause) {
    throw new RunnerUnavailableError("container", `Docker / Podman 容器引擎未就绪：${cause instanceof Error ? cause.message : String(cause)}。请启动或恢复容器引擎后重试；检测通过前不会启动项目任务。`);
  }
}
