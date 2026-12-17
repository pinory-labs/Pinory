import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { findExecutable } from "./process.ts";
import { effectiveRunnerConfig } from "../runner-config.ts";
import { RunnerUnavailableError } from "./types.ts";

export type ContainerEngine = { name: "docker" | "podman"; executable: string; distribution?: string };
export type ContainerRuntime = ContainerEngine | string;
export const wslDockerSocket = "unix:///var/run/docker.sock";

export type ContainerEngineHoldChild = {
  stdin: { on(event: "error", listener: (...args: unknown[]) => void): unknown; end(): unknown; unref?: () => void };
  once(event: "error" | "exit", listener: (...args: unknown[]) => void): unknown;
  unref(): void;
};

type ContainerEngineHold = { child: ContainerEngineHoldChild; references: number; closed: boolean };

/** Share one WSL keepalive process between the backend and active project leases. */
export class ContainerEngineHoldPool {
  private holds = new Map<string, ContainerEngineHold>();
  private readonly start: (engine: ContainerEngine) => ContainerEngineHoldChild | undefined;

  constructor(start: (engine: ContainerEngine) => ContainerEngineHoldChild | undefined = startContainerEngineHold) {
    this.start = start;
  }

  hold(engine: ContainerEngine): () => void {
    if (!engine.distribution) return () => {};
    const key = containerEngineKey(engine);
    let hold = this.holds.get(key);
    if (!hold || hold.closed) {
      const child = this.start(engine);
      if (!child) return () => {};
      hold = { child, references: 0, closed: false };
      const current = hold;
      const close = () => {
        current.closed = true;
        if (this.holds.get(key) === current) this.holds.delete(key);
      };
      this.holds.set(key, current);
      child.stdin.on("error", () => {});
      child.once("error", close);
      child.once("exit", close);
      child.unref();
      child.stdin.unref?.();
    }
    const current = hold;
    current.references++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      current.references = Math.max(0, current.references - 1);
      if (current.references !== 0) return;
      if (this.holds.get(key) === current) this.holds.delete(key);
      if (!current.closed) {
        current.closed = true;
        try { current.child.stdin.end(); } catch { /* The WSL process may already have exited. */ }
      }
    };
  }

  isHeld(engine: ContainerEngine): boolean {
    const hold = this.holds.get(containerEngineKey(engine));
    return Boolean(hold && !hold.closed && hold.references > 0);
  }
}

function containerEngineKey(engine: ContainerEngine): string {
  return JSON.stringify([engine.name, engine.executable, engine.distribution ?? ""]);
}

function startContainerEngineHold(engine: ContainerEngine): ContainerEngineHoldChild | undefined {
  if (!engine.distribution) return;
  return spawn(engine.executable, ["--distribution", engine.distribution, "--user", "root", "--cd", "/", "--exec", "/bin/cat"],
    { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] }) as unknown as ContainerEngineHoldChild;
}

const sharedContainerEngineHoldPool = new ContainerEngineHoldPool();
export const holdContainerEngine = (engine: ContainerEngine): (() => void) => sharedContainerEngineHoldPool.hold(engine);
export const containerEngineIsHeld = (engine: ContainerEngine): boolean => sharedContainerEngineHoldPool.isHeld(engine);

export function isContainerEngineUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Cannot connect to the Docker daemon|error during connect|failed to connect to (?:the )?Docker daemon|docker\.sock.*(?:connection refused|no such file)|(?:connection refused|no such file).*docker\.sock|spawn .*wsl(?:\.exe)?.*(?:ENOENT|EACCES)|(?:容器引擎|项目环境).*引擎超时|Docker \/ Podman.*未就绪/i.test(message);
}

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

export async function installedWslDistributionsAsync(refresh = false): Promise<string[]> {
  if (process.platform !== "win32") return [];
  if (!refresh && distributions && distributions.expires > Date.now()) return [...distributions.names];
  try {
    const output = await runWslCommandBuffer(["--list", "--quiet"], 5000);
    const names = parseWslDistributions(decodeWslOutput(output));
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

export async function wslDistributionVersionAsync(distribution: string): Promise<number | undefined> {
  const output = await runWslCommandBuffer(["--list", "--verbose"], 10000);
  return parseWslVersion(decodeWslOutput(output), distribution);
}

type WslEngineSelection = Pick<ReturnType<typeof effectiveRunnerConfig>, "runtime" | "wslDistribution">;

function selectWslDockerEngine(config: WslEngineSelection, names: string[]): ContainerEngine | undefined {
  const distribution = config.wslDistribution || names.find(name => /^pinory$/i.test(name)) || names.find(name => /^ubuntu/i.test(name)) || names[0];
  if (!distribution || !names.includes(distribution)) return;
  return { name: "docker", executable: wslExecutable(), distribution };
}

export async function resolveWslDockerEngine(config = effectiveRunnerConfig()): Promise<ContainerEngine | undefined> {
  if (process.platform !== "win32" || config.runtime === "podman") return;
  return selectWslDockerEngine(config, await installedWslDistributionsAsync());
}

/** A stopped distribution cannot have a running container. Never boot it to stop one. */
export async function resolveRunningWslDockerEngine(
  config: WslEngineSelection = effectiveRunnerConfig(), run = runWslCommandBuffer
): Promise<ContainerEngine | undefined> {
  if (config.runtime === "podman") throw new RunnerUnavailableError("container", "Windows 项目隔离需要 WSL Docker Engine");
  try {
    const running = parseWslDistributions(decodeWslOutput(await run(["--list", "--running", "--quiet"], 5000)));
    if (!running.length) return;
    if (config.wslDistribution) return selectWslDockerEngine(config, running);
    // Select against all installed distributions first. Another running distro is not a fallback.
    const installed = parseWslDistributions(decodeWslOutput(await run(["--list", "--quiet"], 5000)));
    const engine = selectWslDockerEngine(config, installed);
    if (!engine?.distribution) throw new RunnerUnavailableError("container", "找不到配置的 WSL 发行版");
    return running.includes(engine.distribution) ? engine : undefined;
  } catch (error) {
    if (error instanceof RunnerUnavailableError) throw error;
    throw new RunnerUnavailableError("container", "无法确认 WSL 发行版的运行状态");
  }
}

export async function resolveContainerEngineAsync(config = effectiveRunnerConfig()): Promise<ContainerEngine | undefined> {
  if (process.platform === "win32") {
    if (config.runtime === "podman") throw new RunnerUnavailableError("container", "Windows 项目隔离使用 WSL Docker Engine，请选择 Docker 或自动选择");
    return resolveWslDockerEngine(config);
  }
  return resolveContainerEngine(config);
}

function decodeWslOutput(buffer: Buffer): string {
  return buffer.includes(0) ? buffer.toString("utf16le") : buffer.toString("utf8");
}

function runWslCommandBuffer(arguments_: string[], timeoutMs: number, input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(wslExecutable(), arguments_, { windowsHide: true, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    let stderr = "", settled = false;
    const finish = (error?: Error, output?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(output ?? Buffer.alloc(0));
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* WSL may already have exited. */ }
      finish(new Error("WSL command timed out"));
    }, timeoutMs);
    child.stdout!.on("data", chunk => stdout.push(Buffer.from(chunk)));
    child.stderr!.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-4096); });
    child.once("error", error => finish(error));
    child.once("close", code => code === 0
      ? finish(undefined, Buffer.concat(stdout))
      : finish(new Error(stderr.trim() || `WSL command exited with code ${code}`)));
    if (input !== undefined) {
      child.stdin!.on("error", () => {});
      child.stdin!.end(input);
    }
  });
}

export function wslExecutable(): string {
  const candidate = join(process.env.SystemRoot ?? "C:/Windows", "System32", "wsl.exe");
  return existsSync(candidate) ? candidate : "wsl.exe";
}

export function resolveContainerEngine(config = effectiveRunnerConfig()): ContainerEngine | undefined {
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
const pendingPathMaps = new Map<string, Promise<string>>();
export async function pathInWsl(path: string, distribution: string): Promise<string> { return (await pathInWslMany([path], distribution))[0]!; }

/** Convert host paths in one asynchronous WSL launch and share concurrent lookups. */
export function pathInWslMany(paths: readonly string[], distribution: string): Promise<string[]> {
  return mapWslPaths(paths, distribution);
}

export async function mapWslPaths(
  paths: readonly string[],
  distribution: string,
  run: (arguments_: string[], timeoutMs: number, input?: string) => Promise<Buffer> = runWslCommandBuffer
): Promise<string[]> {
  const result = new Array<string>(paths.length);
  const pendingPaths: string[] = [], pendingKeys = new Set<string>();
  const keysByIndex = new Array<string | undefined>(paths.length);
  for (let index = 0; index < paths.length; index++) {
    const path = paths[index]!;
    if (path.startsWith("/")) { result[index] = path; continue; }
    const key = distribution + "\0" + path;
    keysByIndex[index] = key;
    const cached = pathCache.get(key);
    if (cached) { result[index] = cached; continue; }
    if (/[\r\n\0]/.test(path)) throw new RunnerUnavailableError("container", "WSL 路径不能包含换行或空字符");
    if (pendingPathMaps.has(key)) continue;
    if (pendingKeys.has(key)) continue;
    pendingKeys.add(key);
    pendingPaths.push(path);
  }
  if (pendingPaths.length) {
    const script = "while IFS= read -r pinory_path; do wslpath -a -u -- \"$pinory_path\" || exit; done";
    const keys = pendingPaths.map(path => distribution + "\0" + path);
    const batch = run(["--distribution", distribution, "--user", "root", "--exec", "/bin/sh", "-c", script],
      30000, pendingPaths.join("\n") + "\n").then(output => {
      const mappedPaths = decodeWslOutput(output).replaceAll("\r", "").split("\n");
      if (mappedPaths.at(-1) === "") mappedPaths.pop();
      if (mappedPaths.length !== pendingPaths.length)
        throw new RunnerUnavailableError("container", "WSL 返回的宿主路径映射数量不正确");
      for (let index = 0; index < pendingPaths.length; index++) {
        const mapped = mappedPaths[index]!;
        const path = pendingPaths[index]!;
        if (!mapped.startsWith("/") || /[\r\n,]/.test(mapped)) throw new RunnerUnavailableError("container", "WSL 无法映射宿主路径：" + path);
        pathCache.set(keys[index]!, mapped);
      }
    });
    for (const key of keys) {
      const mapping = batch.then(() => pathCache.get(key)!);
      pendingPathMaps.set(key, mapping);
      void mapping.finally(() => { if (pendingPathMaps.get(key) === mapping) pendingPathMaps.delete(key); }).catch(() => {});
    }
  }

  const resolved = await Promise.all(keysByIndex.map(async (key, index) => {
    if (!key) return result[index]!;
    const cached = pathCache.get(key);
    if (cached) return cached;
    const pending = pendingPathMaps.get(key);
    if (!pending) throw new RunnerUnavailableError("container", "WSL 路径映射未能启动");
    return pending;
  }));
  return resolved;
}

/** The only host-to-engine transport. Never invoke a Windows Docker Desktop client. */
export async function containerInvocation(runtime: ContainerRuntime, arguments_: string[], mapPaths = pathInWslMany): Promise<{ executable: string; arguments: string[] }> {
  if (typeof runtime === "string") return { executable: runtime, arguments: arguments_ };
  if (!runtime.distribution) return { executable: runtime.executable, arguments: arguments_ };
  const distribution = runtime.distribution;
  const bindMounts = arguments_.map((argument, index) => ({ argument, index }))
    .filter(({ argument, index }) => arguments_[index - 1] === "--mount" && /(?:^|,)type=bind(?:,|$)/.test(argument));
  const sources = bindMounts.map(({ argument }) => {
    const source = argument.match(/(?:^|,)source=([^,]+)/)?.[1];
    if (!source) throw new RunnerUnavailableError("container", "WSL bind mount 缺少宿主路径");
    if (source.includes(",") || /[\r\n\0]/.test(source))
      throw new RunnerUnavailableError("container", "WSL bind mount 路径不能包含逗号、换行或空字符");
    return source;
  });
  const mapped = sources.length ? await mapPaths(sources, distribution) : [];
  if (mapped.length !== sources.length) throw new RunnerUnavailableError("container", "WSL 路径映射结果不完整");
  const args = [...arguments_];
  for (let index = 0; index < bindMounts.length; index++) {
    const { argument, index: position } = bindMounts[index]!;
    args[position] = argument.replace(/(^|,)source=([^,]+)/, (_match, prefix: string) => prefix + "source=" + mapped[index]);
  }
  return { executable: runtime.executable, arguments: ["--distribution", distribution, "--user", "root", "--cd", "/", "--exec", "docker", "--host", wslDockerSocket, ...args] };
}
