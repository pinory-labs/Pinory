import type { SandboxAdapter } from "./types.ts";
import { prepareShellCommand, startManagedProcess } from "./process.ts";

export const hostLayout = { filesystem: "host", dependencies: "host", nodeExecutable: process.execPath,
  compiledWorker: false, mountHostRuntime: false } as const;
export const nativeAdapter: SandboxAdapter = {
  id: "restricted-local", label: "本机运行", platforms: ["linux", "darwin", "win32"], isolation: "host", priority: 0,
  setup: "直接使用本机运行环境；文件和网络沿用本机权限。", layout: hostLayout,
  features: () => ({ filesystem: false, network: false, memory: false, processes: false }),
  detect: () => ({ available: true }),
  start: async context => startManagedProcess(context, await prepareShellCommand(context))
};
export const localAdapter: SandboxAdapter = { ...nativeAdapter, id: "local", label: "本机直接运行" };
