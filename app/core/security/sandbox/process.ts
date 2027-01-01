import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { getPinoryShellConfig, pinoryShellEnvironment } from "../shell-config.ts";
import { retryableCleanup } from "./lifecycle.ts";
import type { ExecutionConstraints } from "../types.ts";
import { RunnerUnavailableError, type SandboxProcess, type SandboxStartContext, type SandboxExecution } from "./types.ts";

export type PlatformProcessControl = { cleanup(): Promise<void> };
export type PreparedCommand = { executable: string; arguments: string[]; shell: boolean; stdin?: string; keepStdinOpen?: boolean; env?: NodeJS.ProcessEnv };
export const noopControl: PlatformProcessControl = { cleanup: async () => {} };

export async function prepareShellCommand(request: SandboxStartContext): Promise<PreparedCommand> {
  if (!request.shell) return { executable: request.executable, arguments: request.arguments ?? [], shell: false, stdin: request.stdin };
  const config = await getPinoryShellConfig();
  const commandText = [request.executable, ...(request.arguments ?? [])].join(" ");
  const env = process.platform === "win32" ? { PATH: pinoryShellEnvironment(request.env ?? process.env).PATH } : undefined;
  if (config.commandTransport === "env") {
    const { SHELL_COMMAND_ENV_VAR } = await import("@earendil-works/pi-coding-agent");
    return { executable: config.shell, arguments: config.args, stdin: request.stdin, shell: false,
      env: { ...env, [SHELL_COMMAND_ENV_VAR]: commandText } };
  }
  return config.commandTransport === "stdin"
    ? { executable: config.shell, arguments: config.args, stdin: commandText, shell: false, env }
    : { executable: config.shell, arguments: [...config.args, commandText], stdin: request.stdin, shell: false, env };
}

export async function startManagedProcess(context: SandboxStartContext, command: PreparedCommand, options: {
  launch?: () => Promise<{ child: ChildProcessWithoutNullStreams; targetPid?: number }>;
  control?: (child: ChildProcessWithoutNullStreams, targetPid?: number) => PlatformProcessControl | Promise<PlatformProcessControl>;
} = {}): Promise<SandboxExecution> {
  context.signal?.throwIfAborted();
  const started = options.launch ? await options.launch() : { child: spawn(command.executable, command.arguments, {
    cwd: context.cwd, env: command.env ? { ...context.env, ...command.env } : context.env, shell: command.shell, detached: process.platform !== "win32",
    windowsHide: true, stdio: ["pipe", "pipe", "pipe"]
  }) as ChildProcessWithoutNullStreams, targetPid: undefined };
  const { child, targetPid } = started;
  observeProcess(child);
  child.stdout.pause();
  if (command.stdin !== undefined) {
    child.stdin.on("error", () => {});
    if (command.keepStdinOpen) child.stdin.write(command.stdin);
    else child.stdin.end(command.stdin);
  }
  const abort = () => terminateProcessTree(child);
  context.signal?.addEventListener("abort", abort, { once: true });
  let control: PlatformProcessControl = noopControl;
  try {
    control = await (options.control?.(child, targetPid) ?? (child.pid && process.platform !== "win32" ? createProcessGroupControl(child.pid) : noopControl));
    context.signal?.throwIfAborted();
  } catch (error) {
    terminateProcessTree(child);
    await control.cleanup().catch(() => {});
    await waitForChildExit(child, 5000).catch(() => {});
    throw error;
  } finally { context.signal?.removeEventListener("abort", abort); }
  const cleanup = retryableCleanup(() => control.cleanup());
  return { process: child, processPid: targetPid, cleanup,
    terminate: retryableCleanup(async () => {
      const running = child.exitCode === null && child.signalCode === null;
      if (running) terminateProcessTree(child);
      await cleanup();
      if (running) await waitForChildExit(child, 5000);
    })
  };
}

export function combineControls(...controls: PlatformProcessControl[]): PlatformProcessControl {
  return { cleanup: async () => {
    const results = await Promise.allSettled(controls.map(control => control.cleanup()));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  } };
}

export function findExecutable(name: string, searchPath = process.env.PATH ?? ""): string | undefined {
  const suffixes = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")] : [""];
  const directories = isAbsolute(name) ? [""] : searchPath.split(delimiter).filter(Boolean);
  for (const directory of directories) for (const suffix of suffixes) {
    const file = directory ? join(directory.replace(/^"|"$/g, ""), name + suffix) : name + suffix;
    try { if (statSync(file).isFile()) { accessSync(file, process.platform === "win32" ? constants.F_OK : constants.X_OK); return file; } } catch { /* Continue searching PATH. */ }
  }
  return undefined;
}

export const processStates = new WeakMap<SandboxProcess, { closed?: [number | null, NodeJS.Signals | null]; error?: Error }>();
export function observeProcess(child: SandboxProcess): void {
  if (processStates.has(child)) return;
  const state: { closed?: [number | null, NodeJS.Signals | null]; error?: Error } = {};
  processStates.set(child, state);
  child.once("error", error => { state.error = error; });
  child.once("close", (code, signal) => { state.closed = [code, signal]; });
}

export function terminateProcessTree(child: ChildProcess): void {
  if (child.pid && process.platform !== "win32") {
    try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }
    return;
  }
  child.kill();
}

export function createProcessGroupControl(pid: number): PlatformProcessControl {
  const signal = (name: NodeJS.Signals) => {
    try { process.kill(-pid, name); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw error;
    }
  };
  return {
    cleanup: async () => {
      if (process.platform === "win32") return;
      if (!signal("SIGTERM")) return;
      await new Promise((resolveCleanup) => setTimeout(resolveCleanup, 100));
      signal("SIGKILL");
    }
  };
}


export function findPowerShell(): string | undefined {
  const systemRoot = process.env.SystemRoot;
  const candidates = [
    systemRoot ? join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "",
    systemRoot ? join(systemRoot, "System32", "pwsh.exe") : "",
    "powershell.exe"
  ].filter(Boolean);
  return candidates.find((candidate) => candidate === "powershell.exe" || existsSync(candidate));
}


export function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  if (processStates.get(child as SandboxProcess)?.error) return Promise.resolve();
  return new Promise((resolveExit, rejectExit) => {
    const clear = () => {
      clearTimeout(timer);
      child.off("exit", exited);
      child.off("error", failed);
    };
    const exited = () => { clear(); resolveExit(); };
    const failed = (error: Error) => { clear(); child.pid ? rejectExit(error) : resolveExit(); };
    const timer = setTimeout(() => { clear(); rejectExit(new Error("Process did not exit before the cleanup deadline")); }, timeoutMs);
    child.once("exit", exited);
    child.once("error", failed);
  });
}

export async function waitForWindowsTargetExit(pid: number): Promise<void> {
  const deadline = Date.now() + 5000;
  for (;;) {
    try { process.kill(pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    if (Date.now() >= deadline) throw new Error("Windows Job target has not finished terminating");
    await new Promise(resolveExit => setTimeout(resolveExit, 10));
  }
}

export function createLinuxCgroupControl(pid: number, requestId: string, constraints: ExecutionConstraints, backend: string = "linux-cgroup"): PlatformProcessControl {
  const root = "/sys/fs/cgroup";
  if (!existsSync(join(root, "cgroup.controllers"))) throw new RunnerUnavailableError(backend, "cgroup v2 不可用");
  const safeId = requestId.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80);
  const directory = join(root, `pinory-${safeId}`);
  try {
    mkdirSync(directory);
    if (constraints.maxMemoryBytes) writeFileSync(join(directory, "memory.max"), String(Math.max(1, Math.floor(constraints.maxMemoryBytes))));
    if (constraints.maxProcesses) writeFileSync(join(directory, "pids.max"), String(Math.max(1, Math.floor(constraints.maxProcesses))));
    writeFileSync(join(directory, "cgroup.procs"), String(pid));
  } catch (error) {
    try { rmSync(directory, { recursive: true, force: true }); } catch { /* best effort */ }
    throw new RunnerUnavailableError(backend, `无法建立 cgroup：${String(error)}`);
  }
  return {
    cleanup: async () => {
      try { process.kill(-pid, "SIGTERM"); } catch { /* process group already exited */ }
      await new Promise((resolveCleanup) => setTimeout(resolveCleanup, 100));
      try { process.kill(-pid, "SIGKILL"); } catch { /* group already exited */ }
      try { rmSync(directory, { recursive: true, force: true }); } catch { /* process exit may still be settling */ }
    }
  };
}
