import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createExtensionModuleService } from "../core/extension-module-host.ts";
import { agentDir } from "../core/paths.ts";
import { authorizeExecutionAsync } from "../core/execution-policy.ts";
import { readProjectRuntimeSettings } from "../core/project-settings.ts";
import { RunnerUnavailableError } from "../core/security/runner.ts";
import { discoverExtensionResources, extensionConfigState } from "../core/extension-discovery.ts";
import { findExtensionResource } from "../core/extension-index.ts";
import type { UiExtensionProjectService, UiProject } from "../core/types.ts";
import { createExtensionServiceWorker, type ExtensionServiceWorker } from "./extension-service-worker.ts";
import { getRunnerCapabilities } from "../core/security/runner.ts";
import type { AuthorizedExecution } from "../core/security/runner.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { pathKey } from "../core/path-utils.ts";
import { extensionBackgroundEnabled, reconcileExtensionBackground, removeExtensionBackground, requestExtensionRegistration } from "../core/extension-background.ts";
import { extensionRevision } from "../core/extension-diagnostics.ts";

export type ProjectPluginServiceReason = "startup" | "reload" | "permission-change" | "shutdown" | "project-delete";

type LoadedProjectService = {
  extensionKind: ExtensionKind;
  pluginId: string;
  pluginName?: string;
  serviceId: string;
  cwd: string;
  entryPath: string;
  pluginPath?: string;
  worker?: ExtensionServiceWorker;
  network?: "allow" | "deny";
  startPromise?: Promise<void>;
  stopName?: string;
  stopping?: boolean;
  idle?: boolean;
  fingerprint?: string;
  http?: { apiId: string; handler: string; backend: boolean };
};

declare global {
  var __pinoryProjectPluginServices: Map<string, LoadedProjectService> | undefined;
}

let reconcileQueue: Promise<void> = Promise.resolve();
const queuedProjectServiceStartResolvers: Array<() => void> = [];
let activeProjectServiceStarts = 0;
const startupProjectServiceDelayMs = 2500;
const projectServiceStartConcurrency = 2;
const projectServiceStartGapMs = 250;
// This is not a plugin startup timeout. It only limits how long a service
// start can hold one supervisor concurrency slot before other plugins proceed.
const projectServiceStartSlotWaitMs = 5000;
const projectServiceStopStartWaitMs = 3000;
const scheduledInitializers = new Map<string, string>();
const projectServiceEpochs = new Map<string, object>();
function projectServiceEpoch(projectDir: string): object {
  const key = pathKey(projectDir);
  if (!projectServiceEpochs.has(key)) projectServiceEpochs.set(key, {});
  return projectServiceEpochs.get(key)!;
}

export function scheduleProjectPluginServicesReconcile(
  projects: UiProject[],
  reason: ProjectPluginServiceReason
): void {
  const snapshot = projects.map((project) => ({ ...project }));
  const epochs = snapshot.map(project => projectServiceEpoch(project.path));
  const timer = setTimeout(() => {
    void reconcileProjectPluginServices(snapshot.filter((project, index) => projectServiceEpoch(project.path) === epochs[index]), reason).catch((error: unknown) => {
      console.warn(`[Pinory] project plugin supervisor failed: ${formatError(error)}`);
    });
  }, projectServiceScheduleDelay(reason));
  timer.unref();
}

export function scheduleProjectEntryServices(project: UiProject, reason: ProjectPluginServiceReason): void {
  const snapshot = { ...project };
  const epoch = projectServiceEpoch(snapshot.path);
  const timer = setTimeout(() => {
    if (projectServiceEpoch(snapshot.path) !== epoch) return;
    void reconcileProjectEntryServices(snapshot, reason).catch((error: unknown) => {
      console.warn(`[Pinory] project entry services failed: ${formatError(error)}`);
    });
  }, projectServiceScheduleDelay(reason));
  timer.unref();
}

/** Resume only this package's explicitly enabled background services after reload. */
export function scheduleExtensionServices(project: UiProject, id: string, kind: ExtensionKind): void {
  const epoch = projectServiceEpoch(project.path);
  const timer = setTimeout(() => {
    if (projectServiceEpoch(project.path) !== epoch) return;
    void reconcileProjectServices(project.path, "reload", { id, kind }).catch(error => {
      console.warn(`[Pinory] extension services failed: ${id}: ${formatError(error)}`);
    });
  }, projectServiceScheduleDelay("reload"));
  timer.unref();
}

export function reconcileProjectPluginServices(
  projects: UiProject[],
  reason: ProjectPluginServiceReason
): Promise<void> {
  const epochs = new Map(projects.map(project => [pathKey(project.path), projectServiceEpoch(project.path)]));
  const next = reconcileQueue.catch(() => {}).then(() => runProjectPluginServicesReconcile(projects, reason, epochs));
  reconcileQueue = next.catch((error: unknown) => {
    console.warn(`[Pinory] project plugin supervisor failed: ${formatError(error)}`);
  });
  return next;
}

export async function stopProjectPluginServicesForProject(
  projectDir: string,
  reason: ProjectPluginServiceReason,
  options: { preservePendingStarts?: boolean } = {}
): Promise<void> {
  projectServiceEpochs.set(pathKey(projectDir), {});
  clearScheduledInitializers(projectDir);
  await stopLoadedProjectPlugins(projectDir, reason, options.preservePendingStarts);
  if (reason !== "shutdown") await removeExtensionBackground({ projectDir });
}

export async function stopProjectPluginServicesForPlugin(
  projectDir: string,
  pluginId: string,
  reason: ProjectPluginServiceReason
): Promise<void> {
  await stopProjectExtensionServices(projectDir, pluginId, "plugin", reason);
}

export async function stopProjectExtensionServices(projectDir: string, id: string, kind: ExtensionKind, reason: ProjectPluginServiceReason): Promise<void> {
  clearScheduledInitializers(projectDir, id, kind);
  await stopExtensionProjectServices(projectDir, id, reason, true, kind);
  if (reason !== "shutdown" && reason !== "permission-change") await removeExtensionBackground({ projectDir, extensionId: id, extensionKind: kind });
}

function clearScheduledInitializers(projectDir: string, id?: string, kind?: ExtensionKind) {
  for (const key of scheduledInitializers.keys()) if (key.startsWith(`${normalizedProjectKey(projectDir)}|`)
    && (!id || key.startsWith(`${normalizedProjectKey(projectDir)}|${kind}|${id}|`))) scheduledInitializers.delete(key);
}

export async function stopAllProjectPluginServices(
  projects: UiProject[],
  reason: ProjectPluginServiceReason
): Promise<void> {
  await Promise.allSettled(projects.map((project) => stopProjectPluginServicesForProject(project.path, reason)));
}

async function reconcileProjectEntryServices(project: UiProject, reason: ProjectPluginServiceReason): Promise<void> {
  await reconcileProjectServices(resolve(project.path), reason);
}

async function runProjectPluginServicesReconcile(
  projects: UiProject[],
  reason: ProjectPluginServiceReason,
  epochs: Map<string, object>
): Promise<void> {
  const seen = new Set<string>();
  for (const project of projects) {
    const projectDir = resolve(project.path);
    const key = pathKey(projectDir);
    if (projectServiceEpoch(projectDir) !== epochs.get(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    await reconcileProjectServices(projectDir, reason);
  }
  await reconcileExtensionBackground();
}

async function reconcileProjectServices(projectDir: string, reason: ProjectPluginServiceReason, target?: { id: string; kind: ExtensionKind }): Promise<void> {
  const epoch = projectServiceEpoch(projectDir);
  if (!existsSync(projectDir)) {
    await stopLoadedProjectPlugins(projectDir, reason);
    return;
  }

  const expected = new Set<string>();
  const resources = target ? [findExtensionResource({ cwd: projectDir, agentDir, id: target.id, kind: target.kind, includeDisabled: true })].filter((resource): resource is NonNullable<typeof resource> => Boolean(resource))
    : discoverExtensionResources({ cwd: projectDir, agentDir, includeDisabled: true });
  for (const resource of resources) {
    if (projectServiceEpoch(projectDir) !== epoch) return;
    const manifest = resource.manifest;
    if (!resource.enabled || resource.error || manifest.lifecycle !== "project"
      || !extensionBackgroundEnabled({ projectDir, extensionId: manifest.id, extensionKind: resource.kind })) continue;
    for (const [serviceId, service] of Object.entries(manifest.projectServices)) {
      if (service.mode === "scheduled") {
        const key = projectServiceKey(projectDir, manifest.id, serviceId, resource.kind);
        const previous = projectServiceRegistry().get(key);
        if (previous) await stopLoadedProjectService(previous, "reload");
        const fingerprint = JSON.stringify([resource.path, extensionRevision(resource.path), extensionConfigState(projectDir, agentDir, resource).effective]);
        expected.add(key);
        if (scheduledInitializers.get(key) !== fingerprint) {
          try {
            await requestExtensionRegistration({ projectDir, extensionId: manifest.id, extensionKind: resource.kind });
            if (projectServiceEpoch(projectDir) !== epoch) return;
            scheduledInitializers.set(key, fingerprint);
          } catch (error) { console.warn(`[Pinory] background registration failed: ${manifest.id}.${serviceId}`, error); }
        }
        continue;
      }
      expected.add(projectServiceKey(projectDir, manifest.id, serviceId, resource.kind));
      await startProjectService({ projectDir, extensionKind: resource.kind, pluginId: manifest.id, pluginName: manifest.name,
        pluginPath: resource.path, serviceId, service, recheckIdle: reason === "reload",
        http: service.api ? { apiId: service.api, handler: manifest.serverApis[service.api]!.handler, backend: Boolean(manifest.serverApis[service.api]!.process) } : undefined });
    }
  }

  const registry = projectServiceRegistry();
  const projectKey = normalizedProjectKey(projectDir);
  const prefix = target ? `${projectKey}|${target.kind}|${target.id}|` : `${projectKey}|`;
  for (const key of scheduledInitializers.keys()) if (key.startsWith(prefix) && !expected.has(key)) scheduledInitializers.delete(key);
  await Promise.allSettled(
    [...registry.values()]
      .filter((service) => normalizedProjectKey(service.cwd) === projectKey && (!target || service.pluginId === target.id && service.extensionKind === target.kind) && !expected.has(serviceKey(service)))
      .map((service) => stopLoadedProjectService(service, reason))
  );
}

async function startProjectService(options: {
  projectDir: string;
  extensionKind: ExtensionKind;
  pluginId: string;
  pluginName?: string;
  pluginPath: string;
  serviceId: string;
  service: UiExtensionProjectService;
  recheckIdle?: boolean;
  http?: LoadedProjectService["http"];
}): Promise<void> {
  const key = projectServiceKey(options.projectDir, options.pluginId, options.serviceId, options.extensionKind);
  const registry = projectServiceRegistry();
  const existing = registry.get(key);
  const resource = findExtensionResource({ cwd: options.projectDir, agentDir, kind: options.extensionKind, id: options.pluginId });
  const fingerprint = JSON.stringify([options.pluginPath, extensionRevision(options.pluginPath),
    resource && extensionConfigState(options.projectDir, agentDir, resource).effective]);
  if (existing) {
    if (existing.idle && existing.fingerprint === fingerprint && !options.recheckIdle) return;
    existing.idle = false; existing.fingerprint = fingerprint;
    existing.pluginName = options.pluginName;
    queueProjectServiceStart(existing, options.service.start, options.projectDir);
    return;
  }

  const loaded: LoadedProjectService = {
    extensionKind: options.extensionKind,
    pluginId: options.pluginId,
    pluginName: options.pluginName,
    serviceId: options.serviceId,
    cwd: resolve(options.projectDir),
    entryPath: resolveProjectServiceEntry(options.pluginPath, options.service.entry),
    pluginPath: existsSync(options.pluginPath) && statSync(options.pluginPath).isDirectory() ? resolve(options.pluginPath) : dirname(resolve(options.pluginPath)),
    network: options.service.network,
    stopName: options.service.stop,
    fingerprint,
    http: options.http
  };
  registry.set(key, loaded);
  queueProjectServiceStart(loaded, options.service.start, options.projectDir);
}

function queueProjectServiceStart(
  service: LoadedProjectService,
  startName: string,
  projectDir: string
): void {
  const previousServiceStart = service.startPromise ?? Promise.resolve();
  const actualStart = runQueuedProjectServiceStart(service, startName, projectDir, previousServiceStart)
    .catch((error: unknown) => {
      if (!service.worker && projectServiceRegistry().get(serviceKey(service)) === service) {
        projectServiceRegistry().delete(serviceKey(service));
      }
      console.warn(`[Pinory] project plugin service start failed: ${service.pluginId}.${service.serviceId}: ${formatError(error)}`);
      throw error;
    });
  service.startPromise = actualStart;
  // Keep the rejection available to shutdown bookkeeping while preventing an
  // unhandled rejection when no caller is waiting on the background start.
  void actualStart.catch(() => {});
}

async function runQueuedProjectServiceStart(
  service: LoadedProjectService,
  startName: string,
  projectDir: string,
  previousServiceStart: Promise<void>
): Promise<void> {
  await previousServiceStart.catch(() => {});
  await acquireProjectServiceStartSlot();
  let startTask: Promise<void> | undefined;
  try {
    if (projectServiceRegistry().get(serviceKey(service)) !== service || service.stopping) return;
    startTask = runProjectServiceStart(service, startName, projectDir);
    void waitForProjectServiceStart(startTask, service.pluginId, service.serviceId)
      .then(() => delay(projectServiceStartGapMs))
      .finally(releaseProjectServiceStartSlot);
    await startTask;
  } finally {
    if (!startTask) releaseProjectServiceStartSlot();
  }
}

async function runProjectServiceStart(
  service: LoadedProjectService,
  startName: string,
  projectDir: string
): Promise<void> {
  assertProjectPluginServiceExecutionAllowed(projectDir, service.pluginId, service.serviceId);
  const authorization = await authorizeProjectServiceStart(service.pluginId, service.serviceId, projectDir, service.network, service.pluginName, service.extensionKind);
  const backend = authorization.result.snapshot.effectiveConstraints.runner;
  if (!service.http && backend && backend !== "local" && backend !== "restricted-local") {
    service.worker ??= await createExtensionServiceWorker({ extensionKind: service.extensionKind,
      projectDir, pluginId: service.pluginId, serviceId: service.serviceId,
      entryPath: service.entryPath, pluginPath: service.pluginPath ?? dirname(service.entryPath),
      startName, stopName: service.stopName, authorization
    });
    observeWorkerExit(service, projectDir);
    if (projectServiceRegistry().get(serviceKey(service)) !== service || service.stopping) { await service.worker.stop("shutdown"); service.worker = undefined; return; }
    const worker = service.worker;
    try {
      const result = await worker.start();
      if (result?.idle) {
        service.worker = undefined;
        service.idle = true;
        await worker.stop("shutdown");
      }
    }
    catch (error) { await worker.stop("shutdown"); service.worker = undefined; throw error; }
    return;
  }
  service.worker ??= await createExtensionModuleService({ projectDir, packagePath: service.pluginPath ?? dirname(service.entryPath),
    extensionId: service.pluginId, extensionKind: service.extensionKind, entry: service.entryPath,
    startName, stopName: service.stopName, serviceId: service.serviceId,
    http: service.http,
    context: { projectDir, background: true, constraints: authorization.result.snapshot.effectiveConstraints,
      chain: [...authorization.request.principal.chain, { kind: service.extensionKind, id: service.pluginId, label: service.pluginName }] } });
  observeWorkerExit(service, projectDir);
  if (projectServiceRegistry().get(serviceKey(service)) !== service || service.stopping) return;
  const worker = service.worker;
  try {
    const result = await worker.start();
    if (result?.idle) {
      service.worker = undefined;
      service.idle = true;
      await worker.stop("shutdown");
    }
  }
  catch (error) {
    await worker.stop("shutdown");
    if (service.worker === worker) service.worker = undefined;
    throw error;
  }
}

function observeWorkerExit(service: LoadedProjectService, projectDir: string): void {
  const worker = service.worker!;
  worker.onclose = () => {
    if (service.worker !== worker) return;
    service.worker = undefined;
    if (service.stopping || projectServiceRegistry().get(serviceKey(service)) !== service) return;
    // Restart receivers, never replay foreground writes whose result is unknown.
    const timer = setTimeout(() => {
      if (!service.stopping && projectServiceRegistry().get(serviceKey(service)) === service && !service.worker) {
        scheduleProjectEntryServices({ path: projectDir } as UiProject, "reload");
      }
    }, 1000);
    timer.unref();
  };
}

/** Preflight the strict backend before creating approvals. Actual plugin import
 * takes place in a Runner worker after authorization. */
export function assertProjectPluginServiceExecutionAllowed(
  projectDir: string,
  pluginId: string,
  serviceId: string
): void {
  if (readProjectRuntimeSettings(projectDir).executionMode === "project-isolated"
    && !getRunnerCapabilities().some(item => item.backend === "isolated-strict" && item.available)) {
    throw new RunnerUnavailableError(
      "isolated-strict",
      `项目插件服务 ${pluginId}:${serviceId} 没有可用的完整隔离后端，已拒绝在宿主进程加载`
    );
  }
}

async function authorizeProjectServiceStart(pluginId: string, serviceId: string, projectDir: string, network?: "allow" | "deny", pluginName?: string, extensionKind: ExtensionKind = "plugin"): Promise<AuthorizedExecution> {
  const chain = [{ kind: "project" as const, id: projectDir }, { kind: extensionKind, id: pluginId, label: pluginName }];
  const resourceKind = extensionKind;
  const source = extensionKind;
  const settings = readProjectRuntimeSettings(projectDir);
  const projectRoots = settings.executionMode === "project-isolated"
    ? [projectDir]
    : undefined;
  if (network === "allow" && settings.executionMode === "project-isolated") {
    await authorizeExecutionAsync({ projectDir, capability: "network-access", source, operation: `${extensionKind}.service.network`,
      resourceKind, resource: `${pluginId}:${serviceId}`, background: true,
      chain,
      constraints: { cwd: projectDir, ...(projectRoots ? { roots: projectRoots } : {}), network: "allow" } });
  }
  return await authorizeExecutionAsync({
    projectDir,
    capability: extensionKind === "app" ? "app-run" : "plugin-run",
    source: "system",
    operation: "service.start",
    resourceKind,
    resource: `${pluginId}:${serviceId}`,
    background: true,
    enabledPluginServiceStart: true,
    chain: [{ kind: "project", id: projectDir }, { kind: "runtime", id: "pinory-runtime", label: "Pinory / Agent" }],
    constraints: { cwd: projectDir, ...(projectRoots ? { roots: projectRoots } : {}), network }
  });
}

async function waitForProjectServiceStart(
  startTask: Promise<void>,
  pluginId: string,
  serviceId: string
): Promise<void> {
  let settled = false;
  startTask
    .then(() => {
      settled = true;
    })
    .catch(() => {
      settled = true;
    });
  await Promise.race([
    startTask.catch(() => {}),
    delay(projectServiceStartSlotWaitMs)
  ]);
  if (!settled) {
    console.warn(`[Pinory] project plugin service start still running: ${pluginId}.${serviceId}`);
  }
}

function acquireProjectServiceStartSlot(): Promise<void> {
  if (activeProjectServiceStarts < projectServiceStartConcurrency) {
    activeProjectServiceStarts += 1;
    return Promise.resolve();
  }
  return new Promise((resolveSlot) => {
    queuedProjectServiceStartResolvers.push(() => {
      activeProjectServiceStarts += 1;
      resolveSlot();
    });
  });
}

function releaseProjectServiceStartSlot(): void {
  if (activeProjectServiceStarts > 0) activeProjectServiceStarts -= 1;
  const next = queuedProjectServiceStartResolvers.shift();
  if (next) next();
}

async function stopExtensionProjectServices(
  projectDir: string,
  pluginId: string,
  reason: ProjectPluginServiceReason,
  failOnError = false,
  kind?: ExtensionKind
): Promise<void> {
  const projectKey = normalizedProjectKey(projectDir);
  const results = await Promise.allSettled(
    [...projectServiceRegistry().values()]
      .filter((service) => normalizedProjectKey(service.cwd) === projectKey && service.pluginId === pluginId && (!kind || service.extensionKind === kind))
      .map((service) => stopLoadedProjectService(service, reason, failOnError))
  );
  if (!failOnError) return;
  const failures = results
    .filter((result): result is PromiseRejectedResult => result.status === "rejected")
    .map((result) => result.reason);
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `Failed to stop project services for plugin ${pluginId}: ${failures.map(formatError).join("; ")}`
    );
  }
}

async function stopLoadedProjectPlugins(
  projectDir: string,
  reason: ProjectPluginServiceReason,
  preservePendingStarts = false
): Promise<void> {
  const projectKey = normalizedProjectKey(projectDir);
  await Promise.allSettled(
    [...projectServiceRegistry().values()]
      .filter((service) => normalizedProjectKey(service.cwd) === projectKey && (!preservePendingStarts || service.worker))
      .map((service) => stopLoadedProjectService(service, reason))
  );
}

async function stopLoadedProjectService(
  service: LoadedProjectService,
  reason: ProjectPluginServiceReason,
  failOnTimeout = false
): Promise<void> {
  const registry = projectServiceRegistry();
  const key = serviceKey(service);
  service.stopping = true;
  try {
    const startStatus = await waitForProjectServiceBeforeStop(service);
    if (service.idle && !service.worker) {
      if (registry.get(key) === service) registry.delete(key);
      return;
    }
    if (service.worker) {
      try { await service.worker.stop(serviceStopReason(reason)); }
      catch (error) { service.stopping = false; if (failOnTimeout) throw error; console.warn(`[Pinory] project service stop failed: ${formatError(error)}`); return; }
      if (registry.get(key) === service) registry.delete(key);
      return;
    }
    if (startStatus === "timeout" && failOnTimeout) {
      throw new Error(`Project service is still starting: ${service.pluginId}.${service.serviceId}`);
    }
    if (startStatus === "rejected") {
      if (registry.get(key) === service) registry.delete(key);
      return;
    }

    if (failOnTimeout) throw new Error(`Project service has no running worker or stop handler: ${service.pluginId}.${service.serviceId}`);
    if (registry.get(key) === service) registry.delete(key);
  } catch (error) {
    service.stopping = false;
    throw error;
  }
}

async function waitForProjectServiceBeforeStop(service: LoadedProjectService): Promise<"fulfilled" | "rejected" | "timeout"> {
  if (!service.startPromise) return "fulfilled";
  const status = await Promise.race([
    service.startPromise.then(() => "fulfilled" as const, () => "rejected" as const),
    delay(projectServiceStopStartWaitMs).then(() => "timeout" as const)
  ]);
  if (status === "timeout") {
    console.warn(`[Pinory] project plugin service stop skipped waiting for slow start: ${service.pluginId}.${service.serviceId}`);
  }
  return status;
}

function resolveProjectServiceEntry(pluginPath: string, entry: string): string {
  if (/^[A-Za-z]:[\\/]/.test(entry) || entry.startsWith("\\\\") || entry.startsWith("/")) return entry;
  const root = existsSync(pluginPath) && statSync(pluginPath).isDirectory() ? pluginPath : dirname(pluginPath);
  return resolve(root, entry);
}

function projectServiceRegistry(): Map<string, LoadedProjectService> {
  if (!globalThis.__pinoryProjectPluginServices) {
    globalThis.__pinoryProjectPluginServices = new Map();
  }
  return globalThis.__pinoryProjectPluginServices;
}

function serviceKey(service: LoadedProjectService): string {
  return projectServiceKey(service.cwd, service.pluginId, service.serviceId, service.extensionKind);
}

function projectServiceKey(projectDir: string, pluginId: string, serviceId: string, extensionKind: ExtensionKind = "plugin"): string {
  return `${normalizedProjectKey(projectDir)}|${extensionKind}|${pluginId}|${serviceId}`;
}

function normalizedProjectKey(projectDir: string): string {
  return pathKey(projectDir);
}

function serviceStopReason(reason: ProjectPluginServiceReason): "reload" | "shutdown" {
  return reason === "reload" || reason === "permission-change" ? "reload" : "shutdown";
}

function projectServiceScheduleDelay(reason: ProjectPluginServiceReason): number {
  return reason === "startup" ? startupProjectServiceDelayMs : 0;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    const timer = setTimeout(resolveDelay, ms);
    timer.unref();
  });
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
