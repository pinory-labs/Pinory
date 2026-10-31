import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { findExecutable } from "./process.ts";
import { effectiveRunnerConfig } from "../runner-config.ts";
import { RunnerUnavailableError } from "./types.ts";

export type ContainerEngine = { name: "docker" | "podman"; executable: string; distribution?: string };
export type ContainerRuntime = ContainerEngine | string;
export const wslDockerSocket = "unix:///run/pinory/docker.sock";

export function parseWslDistributions(output: string): string[] {
  return output.replaceAll("\0", "").replace(/^\uFEFF/, "").split(/\r?\n/)
    .map(line => line.replace(/^\s*\*?\s*/, "").trim()).filter(name => Boolean(name) && !/^docker-desktop(?:-data)?$/i.test(name));
}

let distributions: { expires: number; names: string[] } | undefined;
export function installedWslDistributions(refresh = false): string[] {
  if (process.platform !== "win32") return [];
  if (!refresh && distributions && distributions.expires > Date.now()) return [...distributions.names];
  try {
    const buffer = execFileSync(wslExecutable(), ["--list", "--quiet"], { timeout: 5000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const names = parseWslDistributions(buffer.includes(0) ? buffer.toString("utf16le") : buffer.toString("utf8"));
    distributions = { expires: Date.now() + 5000, names };
    return names;
  } catch { return []; }
}

export function parseWslVersion(output: string, distribution: string): number | undefined {
  for (const line of output.replaceAll("\0", "").split(/\r?\n/)) {
    const match = line.match(/^\s*\*?\s*(.*?)\s+\S+\s+(\d+)\s*$/);
    if (match?.[1] === distribution) return Number(match[2]);
  }
}

export function wslDistributionVersion(distribution: string): number | undefined {
  const buffer = execFileSync(wslExecutable(), ["--list", "--verbose"], { timeout: 10000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  return parseWslVersion(buffer.includes(0) ? buffer.toString("utf16le") : buffer.toString("utf8"), distribution);
}

export function wslExecutable(): string {
  const candidate = join(process.env.SystemRoot ?? "C:/Windows", "System32", "wsl.exe");
  return existsSync(candidate) ? candidate : "wsl.exe";
}

export function resolveContainerEngine(): ContainerEngine | undefined {
  const config = effectiveRunnerConfig();
  if (process.platform === "win32") {
    if (config.runtime === "podman") throw new RunnerUnavailableError("container", "Windows 项目隔离使用 WSL Docker Engine，请选择 Docker 或自动选择");
    const names = installedWslDistributions();
    const distribution = config.wslDistribution || names.find(name => /^pinory$/i.test(name)) || names.find(name => /^ubuntu/i.test(name)) || names[0];
    if (!distribution || !names.includes(distribution)) return;
    return { name: "docker", executable: wslExecutable(), distribution };
  }
  const names = config.runtime === "auto" ? ["docker", "podman"] as const : [config.runtime];
  for (const name of names) {
    const executable = findExecutable(name);
    if (executable) return { name: name as ContainerEngine["name"], executable };
  }
}

const pathCache = new Map<string, string>();
export function pathInWsl(path: string, distribution: string): string {
  if (path.startsWith("/")) return path;
  const key = distribution + "\0" + path;
  const previous = pathCache.get(key);
  if (previous) return previous;
  const mapped = execFileSync(wslExecutable(), ["--distribution", distribution, "--user", "root", "--exec", "wslpath", "-a", "-u", path],
    { encoding: "utf8", timeout: 30000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (!mapped.startsWith("/") || /[\r\n,]/.test(mapped)) throw new RunnerUnavailableError("container", "WSL 无法映射宿主路径：" + path);
  pathCache.set(key, mapped);
  return mapped;
}

/** WSL systemd services alone do not retain a distribution. The pipe closes on host exit. */
export function holdContainerEngine(engine: ContainerEngine): () => void {
  if (!engine.distribution) return () => {};
  const child = spawn(engine.executable, ["--distribution", engine.distribution, "--user", "root", "--exec", "/bin/cat"],
    { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
  child.on("error", () => {}); child.stdin.on("error", () => {});
  child.unref();
  (child.stdin as typeof child.stdin & { unref?: () => void }).unref?.();
  let closed = false;
  return () => { if (!closed) { closed = true; child.stdin.end(); } };
}

/** The only host-to-engine transport. Never invoke a Windows Docker Desktop client. */
export function containerInvocation(runtime: ContainerRuntime, arguments_: string[], mapPath = pathInWsl): { executable: string; arguments: string[] } {
  if (typeof runtime === "string") return { executable: runtime, arguments: arguments_ };
  if (!runtime.distribution) return { executable: runtime.executable, arguments: arguments_ };
  const distribution = runtime.distribution;
  const args = arguments_.map((argument, index) => arguments_[index - 1] === "--mount"
    ? argument.replace(/(^|,)source=([^,]+)/, (_match, prefix: string, source: string) => prefix + "source=" + mapPath(source, distribution)) : argument);
  return { executable: runtime.executable, arguments: ["--distribution", distribution, "--user", "root", "--exec", "docker", "--host", wslDockerSocket, ...args] };
}
