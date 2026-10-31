import { RunnerUnavailableError } from "./types.ts";
import { runContainerCommand, type RunContainerCommand } from "./container-command.ts";
import type { ContainerRuntime } from "./container-engine.ts";

const containerMissing = /no such container|container .* (?:does not exist|not found)/i;
const containerRemovalInProgress = /removal of container .* is already in progress/i;

/** `docker run --rm` may race the supervisor's final `rm -f`; wait for its removal to finish. */
export async function removeContainer(runtime: ContainerRuntime, name: string,
  run: RunContainerCommand = runContainerCommand, wait: (ms: number) => Promise<void> = delay): Promise<void> {
  const deadline = Date.now() + 15_000;
  let lastError = "";
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    const result = await run(runtime, ["rm", "-f", name], Math.min(5_000, remaining));
    if (result.code === 0 || containerMissing.test(result.stderr)) return;
    lastError = result.timedOut ? "container removal command timed out" : result.stderr || `exit ${result.code}`;
    if (!result.timedOut && !containerRemovalInProgress.test(lastError))
      throw new RunnerUnavailableError("container", `无法确认容器清理完成：${lastError}`);
    // A timed-out CLI does not prove that the daemon failed to remove it.
    const inspected = await run(runtime, ["inspect", "--type", "container", name], Math.min(5000, Math.max(1, deadline - Date.now())));
    if (inspected.code !== 0 && containerMissing.test(inspected.stderr)) return;
    if (inspected.code !== 0) {
      const detail = inspected.timedOut ? "容器引擎无响应（状态检测超时）" : inspected.stderr || `exit ${inspected.code}`;
      throw new RunnerUnavailableError("container", `无法确认容器清理完成：${lastError}；${detail}。请先恢复 Docker / Podman；尚未确认任务停止，不会将容器标记为已清理。`);
    }
    await wait(Math.min(150, Math.max(1, deadline - Date.now())));
  }
  throw new RunnerUnavailableError("container", `容器清理超时，无法确认任务已经停止：${lastError}`);
}

function delay(ms: number): Promise<void> {
  return new Promise(resolveDelay => setTimeout(resolveDelay, ms));
}
