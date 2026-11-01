import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { hostStateDir } from "../paths.ts";

export type RunnerConfig = { runtime: "auto" | "docker" | "podman"; image: string; backend?: string; network: string; dnsServers: string[]; probeTarget: string; wslDistribution?: string };
export const DEFAULT_SUPERVISOR_IMAGE = "pinory-security-runner:supervisor-v2";
export const defaultRunnerConfig: RunnerConfig = { runtime: "auto", image: DEFAULT_SUPERVISOR_IMAGE, network: "bridge", dnsServers: [], probeTarget: "" };

export function validateRunnerConfig(value: unknown): RunnerConfig {
  const input = value as Partial<RunnerConfig> | null;
  if (!input || !["auto", "docker", "podman"].includes(input.runtime ?? "")) throw new Error("请选择 Docker、Podman 或自动选择");
  if (typeof input.image !== "string") throw new Error("请填写镜像名称");
  const image = input.image.trim();
  if (image.length > 255 || image && !/^[a-zA-Z0-9][a-zA-Z0-9._/@:-]*$/.test(image)) throw new Error("镜像名称格式不正确");
  if (input.backend !== undefined && (typeof input.backend !== "string" || !/^[a-z][a-z0-9-]*$/.test(input.backend))) throw new Error("运行环境名称格式不正确");
  const network = input.network ?? defaultRunnerConfig.network;
  if (typeof network !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(network)) throw new Error("Docker 网络名称格式不正确");
  const dnsServers = input.dnsServers ?? defaultRunnerConfig.dnsServers;
  if (!Array.isArray(dnsServers) || dnsServers.length > 4 || dnsServers.some(server => typeof server !== "string" || !isIP(server.trim())))
    throw new Error("DNS 服务器必须是最多 4 个 IPv4 或 IPv6 地址");
  const probeTarget = normalizeProbeTarget(input.probeTarget ?? "");
  if (input.wslDistribution !== undefined && typeof input.wslDistribution !== "string") throw new Error("WSL 发行版名称必须是文本");
  const wslDistribution = input.wslDistribution?.trim();
  if (wslDistribution !== undefined && (wslDistribution.length > 80 || /[\x00-\x1f]/.test(wslDistribution) || /^docker-desktop(?:-data)?$/i.test(wslDistribution))) throw new Error("请选择普通 WSL 发行版，不能使用 Docker Desktop");
  return { runtime: input.runtime!, image, ...(input.backend ? { backend: input.backend } : {}), network,
    dnsServers: dnsServers.map(server => server.trim()), probeTarget, ...(wslDistribution ? { wslDistribution } : {}) };
}

export class RunnerConfigStore {
  private cached?: RunnerConfig;
  private signature?: string;
  readonly file: string;
  constructor(file: string) { this.file = file; }
  read(): RunnerConfig {
    try {
      const stat = statSync(this.file);
      const signature = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
      if (!this.cached || signature !== this.signature) {
        this.cached = validateRunnerConfig(JSON.parse(readFileSync(this.file, "utf8")));
        this.signature = signature;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.cached = { ...defaultRunnerConfig }; this.signature = undefined;
    }
    return { ...this.cached };
  }
  save(value: unknown): RunnerConfig {
    const config = validateRunnerConfig(value);
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, this.file);
    this.cached = config;
    this.signature = undefined;
    return { ...config };
  }
}

export const runnerConfigStore = new RunnerConfigStore(join(hostStateDir, "security-runner.json"));
export function effectiveRunnerConfig() {
  const saved = runnerConfigStore.read();
  const networkOverride = process.env.PINORY_CONTAINER_NETWORK?.trim();
  const dnsOverride = process.env.PINORY_CONTAINER_DNS?.trim();
  const probeTargetOverride = process.env.PINORY_CONTAINER_PROBE_TARGET?.trim();
  const network = networkOverride || saved.network;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(network)) throw new Error("PINORY_CONTAINER_NETWORK 格式不正确");
  const dnsServers = dnsOverride ? dnsOverride.split(/[\s,]+/).filter(Boolean) : saved.dnsServers;
  if (dnsServers.length > 4 || dnsServers.some(server => !isIP(server))) throw new Error("PINORY_CONTAINER_DNS 必须包含最多 4 个 IPv4 或 IPv6 地址");
  const probeTarget = normalizeProbeTarget(probeTargetOverride ?? saved.probeTarget);
  return {
    ...saved,
    runtime: process.env.PINORY_CONTAINER_RUNTIME?.trim().toLowerCase() || saved.runtime,
    image: process.env.PINORY_CONTAINER_IMAGE?.trim() || saved.image,
    network,
    dnsServers,
    probeTarget,
    overridden: { runtime: Boolean(process.env.PINORY_CONTAINER_RUNTIME?.trim()), image: Boolean(process.env.PINORY_CONTAINER_IMAGE?.trim()),
      network: Boolean(networkOverride), dnsServers: Boolean(dnsOverride), probeTarget: Boolean(probeTargetOverride) }
  };
}

export function parseRunnerProbeTarget(value: string): { host: string; port: number } | undefined {
  const target = normalizeProbeTarget(value);
  if (!target) return;
  const match = target.match(/^\[([^\]]+)\]:(\d+)$|^([^:]+):(\d+)$/)!;
  return { host: match[1] ?? match[3]!, port: Number(match[2] ?? match[4]) };
}

function normalizeProbeTarget(value: unknown): string {
  if (typeof value !== "string") throw new Error("网络测试地址格式应为 hostname:port 或 [IPv6]:port");
  const target = value.trim();
  if (!target) return "";
  const match = target.match(/^\[([^\]]+)\]:(\d+)$|^([^:]+):(\d+)$/);
  if (!match) throw new Error("网络测试地址格式应为 hostname:port 或 [IPv6]:port");
  const host = match[1] ?? match[3]!;
  const port = Number(match[2] ?? match[4]);
  const ipv6 = Boolean(match[1]);
  if (port < 1 || port > 65535 || (ipv6 ? isIP(host) !== 6 : !isIP(host) && !/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?))*$/.test(host)))
    throw new Error("网络测试地址格式应为 hostname:port 或 [IPv6]:port");
  return (ipv6 ? "[" + host + "]" : host) + ":" + port;
}
