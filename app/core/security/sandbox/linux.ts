import { existsSync } from "node:fs";
import type { SandboxAdapter, SandboxStartContext } from "./types.ts";
import { RunnerUnavailableError } from "./types.ts";
import { nativeAdapter, hostLayout } from "./native.ts";
import { isExtensionPackageDirectory, extensionStorageAccess } from "../directory-access.ts";
import { findExecutable, prepareShellCommand, startManagedProcess, createLinuxCgroupControl, createProcessGroupControl, combineControls, noopControl } from "./process.ts";

async function prepare(context: SandboxStartContext, backend: string) {
  const request = context, { cwd, constraints } = context;
  const command = await prepareShellCommand(context);
  if (backend === "linux-sandbox") {
    const bwrap = findExecutable("bwrap");
    if (!bwrap) throw new RunnerUnavailableError(backend, "bubblewrap (bwrap) 不存在");
    const args = ["--die-with-parent", "--new-session", "--unshare-all", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"];
    for (const systemPath of ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc/ld.so.cache", "/etc/alternatives", "/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ssl/certs"])
      if (existsSync(systemPath)) args.push("--ro-bind", systemPath, systemPath);
    if (cwd) args.push(isExtensionPackageDirectory(constraints, cwd) || extensionStorageAccess(constraints, cwd) === "read" ? "--ro-bind" : "--bind", cwd, "/workspace", "--chdir", "/workspace");
    for (const mount of request.writableMounts ?? []) args.push("--bind", mount.source, mount.target);
    for (const mount of request.readOnlyMounts ?? []) args.push("--ro-bind", mount.source, mount.target);
    if (constraints.network === "proxy") throw new RunnerUnavailableError(backend, "未配置代理网络边界");
    if (constraints.network === "allow") args.push("--share-net");
    return { executable: bwrap, arguments: [...args, "--", command.executable, ...command.arguments], shell: false, stdin: command.stdin, env: command.env };
  }
  if (backend === "linux-namespace") {
    const unshare = findExecutable("unshare");
    if (!unshare) throw new RunnerUnavailableError(backend, "unshare 不存在");
    const args = ["--user", "--map-root-user", "--mount", "--pid", "--fork", "--mount-proc"];
    if (constraints.network !== "allow") args.push("--net");
    return { executable: unshare, arguments: [...args, "--", command.executable, ...command.arguments], shell: false, stdin: command.stdin, env: command.env };
  }
  return command;
}

function makeLinuxAdapter(id: string, executable?: string): SandboxAdapter {
  const isolated = id === "linux-sandbox";
  return { ...nativeAdapter, id, platforms: ["linux"], isolation: isolated ? "sandbox" : "host", priority: 20,
    label: isolated ? "Linux 轻量隔离" : `Linux ${id === "linux-cgroup" ? "资源限制" : "命名空间"}`,
    setup: isolated ? "安装 bubblewrap（Ubuntu / Debian：sudo apt install bubblewrap），然后点击检测。" : "需要 Linux 及相应系统权限。",
    layout: isolated ? { ...hostLayout, filesystem: "mapped", compiledWorker: true, mountHostRuntime: true } : hostLayout,
    features: () => ({ filesystem: isolated, network: id === "linux-namespace" || isolated,
      memory: existsSync("/sys/fs/cgroup/cgroup.controllers"), processes: existsSync("/sys/fs/cgroup/cgroup.controllers") }),
    detect: () => {
      const available = process.platform === "linux" && (executable ? Boolean(findExecutable(executable)) : existsSync("/sys/fs/cgroup/cgroup.controllers"));
      return { available, reason: available ? undefined : executable ? `${executable} 不可用` : "cgroup v2 不可用" };
    },
    start: async context => startManagedProcess(context, await prepare(context, id), { control: child => {
      if (!child.pid) return noopControl;
      const group = createProcessGroupControl(child.pid);
      if (id === "linux-cgroup" || context.constraints.maxMemoryBytes !== undefined || context.constraints.maxProcesses !== undefined)
        return combineControls(createLinuxCgroupControl(child.pid, context.requestId, context.constraints, id), group);
      return group;
    } })
  };
}
export const linuxAdapter = makeLinuxAdapter("linux-sandbox", "bwrap");
export const cgroupAdapter = makeLinuxAdapter("linux-cgroup");
export const namespaceAdapter = makeLinuxAdapter("linux-namespace", "unshare");
