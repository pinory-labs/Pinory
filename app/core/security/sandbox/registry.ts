import type { ExecutionConstraints } from "../types.ts";
import { effectiveRunnerConfig } from "../runner-config.ts";
import { RunnerUnavailableError, type RunnerBackend, type RunnerCapability, type SandboxAdapter } from "./types.ts";
import { localAdapter, nativeAdapter } from "./native.ts";
import { windowsAdapter } from "./windows.ts";
import { linuxAdapter, cgroupAdapter, namespaceAdapter } from "./linux.ts";
import { macosAdapter } from "./macos.ts";
import { dockerAdapter } from "./docker.ts";

// Server and bundled Pi extensions run in the same host and must see one registry.
const shared = globalThis as typeof globalThis & { __pinorySandboxAdapters?: Map<string, SandboxAdapter> };
const adapters = shared.__pinorySandboxAdapters ??= new Map<string, SandboxAdapter>();

/** Register trusted host code once at startup. Duplicate identifiers never replace a boundary. */
export function registerSandboxAdapter(adapter: SandboxAdapter): () => void {
  if (!/^[a-z][a-z0-9-]*$/.test(adapter.id) || adapter.id === "isolated-strict" || adapters.has(adapter.id))
    throw new Error(`Invalid or duplicate sandbox adapter: ${adapter.id}`);
  if (adapter.isolation === "sandbox" && (!adapter.features().filesystem || !adapter.features().network))
    throw new Error(`Sandbox adapter ${adapter.id} must enforce file and network boundaries`);
  adapters.set(adapter.id, adapter);
  return () => { if (adapters.get(adapter.id) === adapter) adapters.delete(adapter.id); };
}

for (const adapter of [process.platform === "win32" ? { ...windowsAdapter, id: localAdapter.id, label: localAdapter.label } : localAdapter,
  process.platform === "win32" ? windowsAdapter : nativeAdapter,
  cgroupAdapter, namespaceAdapter, linuxAdapter, macosAdapter, dockerAdapter]) {
  if (!adapters.has(adapter.id)) registerSandboxAdapter(adapter);
}

export function getSandboxAdapter(id: RunnerBackend): SandboxAdapter {
  const adapter = adapters.get(id);
  if (!adapter) throw new RunnerUnavailableError(id, "未注册此适配器，无法执行");
  return adapter;
}

export function sandboxLayout(id: RunnerBackend) { return getSandboxAdapter(id).layout; }
export function hasSandboxAdapter(id: RunnerBackend): boolean { return adapters.has(id); }
export function isStrictSandbox(id: RunnerBackend): boolean {
  if (id === "isolated-strict") return true;
  const adapter = adapters.get(id), features = adapter?.features();
  return adapter?.isolation === "sandbox" && Boolean(features?.filesystem && features.network);
}

export function assertSandboxConstraints(adapter: SandboxAdapter, constraints: ExecutionConstraints): void {
  if (!adapter.platforms.includes(process.platform)) throw new RunnerUnavailableError(adapter.id, "当前操作系统不支持此运行环境");
  const detected = adapter.detect(constraints);
  if (!detected.available) throw new RunnerUnavailableError(adapter.id, detected.reason ?? adapter.setup);
  const features = adapter.features();
  if (constraints.network === "proxy") throw new RunnerUnavailableError(adapter.id, "代理网络边界尚未配置");
  if (constraints.network === "deny" && !features.network) throw new RunnerUnavailableError(adapter.id, "此环境不能禁止网络访问，请选择隔离环境");
  if (constraints.maxMemoryBytes !== undefined && !features.memory || constraints.maxProcesses !== undefined && !features.processes)
    throw new RunnerUnavailableError(adapter.id, "此环境不能实施请求的内存或进程数限制");
}

export function resolveBackend(requested: RunnerBackend, constraints: ExecutionConstraints, cwd?: string): RunnerBackend {
  if (requested !== "isolated-strict") { getSandboxAdapter(requested); return requested; }
  const selected = effectiveRunnerConfig().backend;
  if (selected && selected !== "auto") {
    if (selected !== "container")
      throw new RunnerUnavailableError(selected, "三端项目隔离统一使用 Docker 容器，请将隔离后端设为 container");
    const adapter = getSandboxAdapter(selected);
    if (!isStrictSandbox(selected)) throw new RunnerUnavailableError(selected, "项目要求隔离环境，此适配器无法提供文件和网络隔离");
    assertSandboxConstraints(adapter, constraints);
    return selected;
  }
  const adapter = getSandboxAdapter("container");
  if (adapter.requiresCwd && !cwd) throw new RunnerUnavailableError("container", "容器 Runner 要求指定项目工作目录");
  assertSandboxConstraints(adapter, constraints);
  return adapter.id;
}

export function getRunnerCapabilities(): RunnerCapability[] {
  const capabilities = [...adapters.values()].map(adapter => {
    const features = adapter.features();
    const detection = adapter.platforms.includes(process.platform) ? adapter.detect({}) : { available: false, reason: "不适用于当前操作系统" };
    return { backend: adapter.id, label: adapter.label, isolation: adapter.isolation, setup: adapter.setup, platforms: adapter.platforms, selectable: adapter.selectable ?? adapter.isolation === "sandbox",
      ...detection, enforced: ["broker", "environment-filter", "timeout", "output-limit", "process-tree-cleanup",
        ...(features.filesystem ? ["workspace-boundary"] : []), ...(features.network ? ["network-boundary"] : []),
        ...(features.memory ? ["memory-limit"] : []), ...(features.processes ? ["process-count-limit"] : [])] };
  });
  let available = false, reason: string | undefined;
  try { resolveBackend("isolated-strict", {}, process.cwd()); available = true; }
  catch (error) { reason = error instanceof Error ? error.message : String(error); }
  return [...capabilities,
    { backend: "windows-sandbox", label: "Windows Sandbox", isolation: "sandbox", available: false, selectable: false, enforced: [], platforms: ["win32"], setup: "尚未接入 Windows Sandbox 虚拟桌面。", reason: "未实现此适配器" },
    { backend: "isolated-strict", label: "Docker 容器隔离", isolation: "sandbox", available, selectable: false, enforced: ["workspace-boundary", "network-boundary"], platforms: ["win32", "darwin", "linux"], setup: "Windows、Linux 和 macOS 的项目隔离统一使用 Docker 容器。", reason }
  ];
}
