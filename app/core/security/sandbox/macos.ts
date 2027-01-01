import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { agentDir, hostStateDir } from "../../paths.ts";
import { nativeCanonicalPath, pathInside } from "../resources.ts";
import type { ExecutionConstraints } from "../types.ts";
import { RunnerUnavailableError, type SandboxAdapter, type SandboxStartContext } from "./types.ts";
import { hostLayout } from "./native.ts";
import { prepareShellCommand, startManagedProcess } from "./process.ts";

export const macosAdapter: SandboxAdapter = {
  id: "macos-sandbox", label: "macOS 系统隔离", platforms: ["darwin"], isolation: "sandbox", priority: 20,
  setup: "使用系统 sandbox-exec，无需容器镜像；点击检测确认当前 macOS 可以运行。",
  layout: { ...hostLayout, compiledWorker: true, mountHostRuntime: true },
  features: () => ({ filesystem: true, network: true, memory: false, processes: false }),
  detect: () => { const available = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");
    return { available, reason: available ? undefined : "sandbox-exec 不可用" }; },
  start: async context => {
    const command = await prepareShellCommand(context);
    const profile = buildMacSandboxProfile(context.cwd, context.constraints, context.readOnlyMounts, context.writableMounts, context.projectDir);
    return startManagedProcess(context, { executable: "/usr/bin/sandbox-exec", arguments: ["-p", profile, command.executable, ...command.arguments], shell: false, stdin: command.stdin, env: command.env });
  }
};

export function buildMacSandboxProfile(cwd: string | undefined, constraints: ExecutionConstraints, mounts?: SandboxStartContext["readOnlyMounts"], writableMounts?: SandboxStartContext["writableMounts"], projectDir = cwd): string {
  const quote = (value: string) => value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow file-read* (subpath \"/usr\") (subpath \"/System\") (subpath \"/Library\"))"
  ];
  for (const root of [projectDir, cwd, ...(constraints.roots ?? [])].filter(Boolean)) {
    const directory = resolve(root as string);
    lines.push(`(allow file-read* (subpath "${quote(directory)}"))`);
    lines.push(`(allow file-write* (subpath "${quote(directory)}"))`);
  }
  for (const mount of writableMounts ?? []) {
    if (cwd && resolve(mount.source) === resolve(cwd, ".pi")) continue;
    lines.push(`(allow file-read* (subpath "${quote(resolve(mount.source))}"))`);
    lines.push(`(allow file-write* (subpath "${quote(resolve(mount.source))}"))`);
  }
  for (const mount of mounts ?? []) {
    lines.push(`(allow file-read* (subpath "${quote(resolve(mount.source))}"))`);
    lines.push(`(deny file-write* (subpath "${quote(resolve(mount.source))}"))`);
  }
  const packagePath = constraints.extensionStorage?.packagePath;
  if (packagePath && (!projectDir || !pathInside(projectDir, packagePath))) lines.push(`(deny file-write* (subpath "${quote(resolve(packagePath))}"))`);
  // Apply credential denials after the broad workspace and explicit mount grants.
  for (const path of [hostStateDir, resolve(agentDir, "auth.json"), resolve(agentDir, "models.json"),
    ...(projectDir ? [resolve(projectDir, ".pi", "auth.json")] : [])]) {
    for (const target of new Set([path, nativeCanonicalPath(path)]))
      lines.push(`(deny file-read* file-write* (subpath "${quote(target)}"))`);
  }
  if (constraints.network === "proxy") throw new RunnerUnavailableError("macos-sandbox", "未配置代理网络边界");
  if (constraints.network === "allow") lines.push("(allow network*)");
  return lines.join(" ");
}

