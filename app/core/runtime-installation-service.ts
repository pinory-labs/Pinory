import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { resolveRuntimeLayout } from "../../resources/extension-runtime/runtime-environment.mjs";
import { executeProcess, fetchRuntimeDistribution, runtimeProxyEnvironment } from "../../resources/extension-runtime/runtime-manager.mjs";
import { installRuntimeComponent, installedRuntimeComponent, resolveRuntimeComponentVersion,
  runtimeComponent, runtimeComponentBuildTarget, runtimeComponentCanInstall, runtimeComponents,
  runtimeComponentSupports } from "../../resources/extension-runtime/runtime-catalog.mjs";
import { projectRoot, runtimeDir } from "./paths.ts";
import { sourceSettings } from "./platform/download-sources.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { authorizeRuntimeCatalogDownload, authorizeRuntimeCatalogInstallation } from "./runtime-installation.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { sandboxLayout } from "./security/runner.ts";

type RuntimeAction = "catalog" | "status" | "install";
export type RuntimeManagementRequest = { action: RuntimeAction; component?: string; version?: string; buildTarget?: string; jobId?: string };
type RuntimeTarget = { platform: string; arch: string; backend: string };
type JobStatus = "authorizing" | "resolving" | "installing" | "ready" | "failed";
type RuntimeInstallJob = {
  id: string; projectDir: string; component: string; requirement: string; target: RuntimeTarget; buildTarget?: string;
  status: JobStatus; createdAt: number; updatedAt: number; version?: string; error?: string;
  progress?: { received: number; total?: number };
};
type RuntimeRegistry = { jobs: Map<string, RuntimeInstallJob>; active: Map<string, string> };
const runtimeState = globalThis as typeof globalThis & { __pinoryRuntimeInstallations?: RuntimeRegistry };
const registry = runtimeState.__pinoryRuntimeInstallations ??= { jobs: new Map(), active: new Map() };
const maxJobs = 256, terminalRetentionMs = 24 * 60 * 60_000;

type Caller = { projectDir: string; sessionId?: string; signal?: AbortSignal };

export async function manageRuntime(caller: Caller, request: RuntimeManagementRequest): Promise<unknown> {
  const parent = currentSecurityContext();
  if (parent && resolve(parent.projectDir) !== resolve(caller.projectDir)) throw new Error("运行组件操作属于另一个项目");
  if (parent?.extensionCallId || parent?.chain?.some(item => ["app", "plugin", "skill"].includes(item.kind)))
    throw new Error("共享运行组件管理仅供项目 Agent 使用，App、插件和 Skill 不能借此修改宿主 runtime");
  caller = { ...caller, signal: caller.signal && parent?.signal ? AbortSignal.any([caller.signal, parent.signal]) : caller.signal ?? parent?.signal };
  return withSecurityContext({ ...parent, projectDir: caller.projectDir, sessionId: caller.sessionId ?? parent?.sessionId,
    signal: caller.signal }, async () => {
    caller.signal?.throwIfAborted();
    if (request.action === "catalog") return runtimeCatalog(caller.projectDir);
    if (request.action === "status") return runtimeStatus(caller.projectDir, request);
    if (request.action === "install") {
      if (parent?.constraints?.readOnly) throw new Error("当前调用只允许读取，不能安装共享运行组件");
      return requestRuntimeInstall(caller, request, parent);
    }
    throw new Error("Invalid runtime action");
  });
}

function runtimeCatalog(projectDir: string) {
  const target = resolveRuntimeTarget(projectDir);
  return { target: { platform: target.platform, arch: target.arch }, components: runtimeComponents.map(component => ({
    id: component.id, name: component.description, category: component.category,
    supported: runtimeComponentCanInstall(component.id, target.platform, target.arch),
    ...(component.buildTargets ? { buildTargets: component.buildTargets } : {}),
  })) };
}

function runtimeStatus(projectDir: string, request: RuntimeManagementRequest) {
  if (request.jobId) {
    const job = registry.jobs.get(request.jobId);
    if (!job || resolve(job.projectDir) !== resolve(projectDir)) throw new Error("Runtime installation job not found");
    return snapshotJob(job);
  }
  const { component, target, requirement, buildTarget } = parseRequest(projectDir, request);
  const installed = installedRuntimeComponent(component, runtimeDir, target.platform, target.arch, requirement, buildTarget);
  const job = latestJob(projectDir, component, requirement, target, buildTarget);
  return { component, requirement, target: { platform: target.platform, arch: target.arch },
    ...(buildTarget ? { buildTarget } : {}),
    status: installed ? "ready" : job && job.status !== "ready" ? job.status : "missing", ...(installed ? { version: installed.version } : {}),
    ...(job ? { job: snapshotJob(job) } : {}) };
}

function requestRuntimeInstall(caller: Caller, request: RuntimeManagementRequest,
  parent: ReturnType<typeof currentSecurityContext>) {
  const { component, target, requirement, buildTarget } = parseRequest(caller.projectDir, request);
  const installed = installedRuntimeComponent(component, runtimeDir, target.platform, target.arch, requirement, buildTarget);
  if (installed) return { component, requirement, version: installed.version, target: { platform: target.platform, arch: target.arch },
    ...(buildTarget ? { buildTarget } : {}), status: "ready" };
  if (!runtimeComponentCanInstall(component, target.platform, target.arch))
    throw new Error(`Runtime component ${component} requires a Pinory host running ${target.platform}-${target.arch} for installation`);
  pruneJobs();
  const key = jobKey(caller.projectDir, component, requirement, target, buildTarget);
  const activeId = registry.active.get(key);
  const active = activeId ? registry.jobs.get(activeId) : undefined;
  if (active && !isTerminal(active.status)) return { ...snapshotJob(active), reused: true };
  const job: RuntimeInstallJob = { id: randomUUID(), projectDir: caller.projectDir, component, requirement, target, buildTarget,
    status: "authorizing", createdAt: Date.now(), updatedAt: Date.now() };
  registry.jobs.set(job.id, job);
  registry.active.set(key, job.id);
  while (registry.jobs.size > maxJobs) {
    const candidate = [...registry.jobs.values()].find(item => isTerminal(item.status));
    if (!candidate) break;
    registry.jobs.delete(candidate.id);
  }
  const jobContext = { ...parent, projectDir: caller.projectDir, sessionId: caller.sessionId ?? parent?.sessionId,
    signal: undefined };
  void withSecurityContext(jobContext, () => runInstallJob(job, key)).catch(error => finishFailed(job, key, error));
  return snapshotJob(job);
}

async function runInstallJob(job: RuntimeInstallJob, key: string) {
  const component = runtimeComponent(job.component);
  if (!component) throw new Error("Unknown managed runtime component");
  const policy = sourceSettings().effective;
  const group = job.component.startsWith("dotnet") ? "dotnet" : job.component;
  const rule = policy.runtime[group];
  const sources = rule ? rule.mode === "auto" ? rule.sources : [rule.source] : [];
  const mirrors = sources.map(id => new URL(policy.catalog[id]!.base).origin);
  const download = createWhitelistedDownload([...component.origins, ...mirrors]);
  await authorizeRuntimeCatalogDownload(job.projectDir, job.component);
  job.status = "resolving"; job.updatedAt = Date.now();
  const existingToolchain = job.buildTarget && installedRuntimeComponent(job.component, runtimeDir, job.target.platform, job.target.arch, job.requirement);
  job.version = existingToolchain ? existingToolchain.version : await resolveRuntimeComponentVersion({ id: job.component, requirement: job.requirement,
    platform: job.target.platform, arch: job.target.arch, download });
  if (installedRuntimeComponent(job.component, runtimeDir, job.target.platform, job.target.arch, `=${job.version}`, job.buildTarget)) {
    finishReady(job, key);
    return;
  }
  await authorizeRuntimeCatalogInstallation(job.projectDir, job.component, job.version, job.target.platform, job.target.arch);
  job.status = "installing"; job.updatedAt = Date.now();
  await installRuntimeComponent({ id: job.component, version: job.version, platform: job.target.platform, arch: job.target.arch, buildTarget: job.buildTarget,
    layout: resolveRuntimeLayout(projectRoot, process.env), env: process.env, run: executeProcess, download, policy,
    onProgress: progress => { job.progress = progress; job.updatedAt = Date.now(); } });
  const installed = installedRuntimeComponent(job.component, runtimeDir, job.target.platform, job.target.arch, `=${job.version}`, job.buildTarget);
  if (!installed) throw new Error("Runtime installation did not publish a verified ready manifest");
  finishReady(job, key);
}

function finishReady(job: RuntimeInstallJob, key: string) {
  job.status = "ready"; job.error = undefined; job.updatedAt = Date.now();
  if (registry.active.get(key) === job.id) registry.active.delete(key);
}

function finishFailed(job: RuntimeInstallJob, key: string, cause: unknown) {
  job.status = "failed";
  const runtimePath = runtimeDir.replaceAll("\\", "/");
  const runtimePathPattern = new RegExp(runtimePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  job.error = (cause instanceof Error ? cause.message : String(cause)).replaceAll("\\", "/").replace(runtimePathPattern, "runtime").slice(0, 1200);
  job.updatedAt = Date.now();
  if (registry.active.get(key) === job.id) registry.active.delete(key);
}

function parseRequest(projectDir: string, request: RuntimeManagementRequest) {
  if (typeof request.component !== "string") throw new Error("A runtime component ID is required");
  const component = runtimeComponent(request.component);
  if (!component) throw new Error("Runtime component is not in the Pinory allowlist");
  const target = resolveRuntimeTarget(projectDir);
  if (!runtimeComponentSupports(component.id, target.platform, target.arch))
    throw new Error(`Runtime component ${component.id} does not support ${target.platform}-${target.arch}`);
  const requirement = request.version ?? "*";
  if (typeof requirement !== "string" || !requirement.trim() || requirement.length > 64)
    throw new Error("Runtime version requirement must be a short version or compatible range");
  return { component: component.id, target, requirement, buildTarget: runtimeComponentBuildTarget(component.id, request.buildTarget) };
}

function resolveRuntimeTarget(projectDir: string): RuntimeTarget {
  const settings = readProjectRuntimeSettings(projectDir);
  const security = getSecurityRuntime(projectDir, settings);
  const current = currentSecurityContext()?.constraints;
  const defaultRunner = security.broker.getPolicy().runner?.defaultBackend;
  const selected = current?.runner ?? (settings.executionMode === "project-isolated" ? "isolated-strict" : defaultRunner ?? "restricted-local");
  const backend = selected === "isolated-strict" ? "container" : selected;
  const platform = sandboxLayout(backend).runtimePlatform ?? process.platform;
  return { platform, arch: process.arch, backend: selected };
}

export function createWhitelistedDownload(origins: readonly string[],
  fetchSource: (url: URL, options: RequestInit) => Promise<Response> =
    (url, options) => fetchRuntimeDistribution(url, options, runtimeProxyEnvironment())) {
  const allowed = new Set(origins);
  return async (input: RequestInfo | URL, init: RequestInit = {}) => {
    let url = new URL(input instanceof Request ? input.url : String(input));
    if (init.redirect && !["manual","error"].includes(init.redirect)) throw new Error("Runtime downloads must validate every redirect");
    for (let attempt = 0; attempt < 6; attempt++) {
      if (url.protocol !== "https:" || url.username || url.password || !allowed.has(url.origin))
        throw new Error(`Runtime source is not registered for this component: ${url.origin}`);
      const response = await fetchSource(url, { ...init, redirect: "manual" });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (init.redirect === "error") throw new Error("Runtime mirror must serve the requested file directly");
      if (!location) throw new Error("Runtime source returned a redirect without a location");
      url = new URL(location, url);
    }
    throw new Error("Runtime source exceeded the redirect limit");
  };
}

function latestJob(projectDir: string, component: string, requirement: string, target: RuntimeTarget, buildTarget?: string) {
  return [...registry.jobs.values()].filter(job => resolve(job.projectDir) === resolve(projectDir) && job.component === component
    && job.requirement === requirement && job.target.platform === target.platform && job.target.arch === target.arch && job.buildTarget === buildTarget)
    .sort((left, right) => right.createdAt - left.createdAt)[0];
}

function jobKey(projectDir: string, component: string, requirement: string, target: RuntimeTarget, buildTarget?: string) {
  return JSON.stringify([resolve(projectDir), component, requirement, target.platform, target.arch, buildTarget]);
}

function pruneJobs() {
  const cutoff = Date.now() - terminalRetentionMs;
  for (const [id, job] of registry.jobs) if (isTerminal(job.status) && job.updatedAt < cutoff) registry.jobs.delete(id);
}

function isTerminal(status: JobStatus) {
  return status === "ready" || status === "failed";
}

function snapshotJob(job: RuntimeInstallJob) {
  return { id: job.id, component: job.component, requirement: job.requirement, target: { platform: job.target.platform, arch: job.target.arch },
    status: job.status, createdAt: job.createdAt, updatedAt: job.updatedAt,
    ...(job.buildTarget ? { buildTarget: job.buildTarget } : {}), ...(job.version ? { version: job.version } : {}), ...(job.error ? { error: job.error } : {}),
    ...(job.progress ? { progress: { ...job.progress } } : {}) };
}
