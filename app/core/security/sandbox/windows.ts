import { randomUUID } from "node:crypto";
import { startWindowsJob, hasBundledWindowsJob } from "../windows-job.ts";
import type { SandboxAdapter } from "./types.ts";
import { RunnerUnavailableError } from "./types.ts";
import { hostLayout } from "./native.ts";
import { findPowerShell, prepareShellCommand, startManagedProcess, waitForChildExit, waitForWindowsTargetExit } from "./process.ts";

/** A Job controls descendants and resources; it does not isolate files or network. */
export const windowsAdapter: SandboxAdapter = {
  id: "restricted-local", label: "Windows 本机运行", platforms: ["win32"], isolation: "host", priority: 0,
  setup: "无需 Docker。使用 Windows 进程管理；需要文件和网络隔离时选择 Docker。", layout: hostLayout,
  features: () => ({ filesystem: false, network: false, memory: true, processes: true }),
  detect: () => ({ available: process.platform === "win32" && (hasBundledWindowsJob() || Boolean(findPowerShell())) }),
  start: async context => {
    const command = await prepareShellCommand(context);
    return startManagedProcess(context, command, {
      launch: async () => {
        try { return await startWindowsJob({ executable: command.executable, arguments: command.arguments,
          cwd: context.cwd, env: command.env ? { ...context.env, ...command.env } : context.env, maxProcesses: context.constraints.maxProcesses,
          maxMemoryBytes: context.constraints.maxMemoryBytes, signal: context.signal, readyToken: `PINORY_JOB_READY_${randomUUID()}` }); }
        catch (error) { throw new RunnerUnavailableError(context.constraints.runner ?? "restricted-local", String(error)); }
      },
      control: (child, targetPid) => ({ cleanup: async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await waitForChildExit(child, 5000);
        if (targetPid) await waitForWindowsTargetExit(targetPid);
      } })
    });
  }
};
