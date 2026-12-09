import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createExtensionModuleService } from "./extension-module-host.ts";
import { agentDir } from "./paths.ts";
import { authorizeExecutionAsync, ExecutionPolicyError } from "./execution-policy.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { RunnerUnavailableError } from "./security/runner.ts";
import { discoverIndexedExtensionResources } from "./extension-index.ts";
import { extensionConfigState } from "./extension-discovery.ts";
import { findExtensionResource } from "./extension-index.ts";
import type { UiExtensionProjectService, UiProject } from "./types.ts";
import { createExtensionServiceWorker, type ExtensionServiceWorker } from "./extension-worker-host.ts";
import { getRunnerCapabilities } from "./security/runner.ts";
import type { AuthorizedExecution } from "./security/runner.ts";
import type { ExtensionKind, ProjectServiceStatus } from "../shared/extension-runtime.ts";
import { pathKey } from "./path-utils.ts";
import { extensionBackgroundEnabled, reconcileExtensionBackground, removeExtensionBackground, requestExtensionRegistration } from "./extension-background.ts";
import { beginExtensionDiagnostic, extensionRevision } from "./extension-diagnostics.ts";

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
  revision?: string;
  runningSince?: number;
  restartAttempts?: number;
  restartTimer?: ReturnType<typeof setTimeout>;
  failed?: boolean;
  blocked?: boolean;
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
const projectServiceRestartDelaysMs = [1000, 2000, 4000];
const projectServiceStableRunMs = 60_000;
const scheduledInitializers = new Map<string, string>();
const projectServiceEpochs = new Map<string, object>();
const enteredServiceEpochs = new WeakSet<object>();
const reconcileFailures = new WeakSet<object>();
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
  if (reason === "startup") {
    if (enteredServiceEpochs.has(epoch)) return;
    enteredServiceEpochs.add(epoch);
  }
  const timer = setTimeout(() => {
    if (projectServiceEpoch(snapshot.path) !== epoch) return;
    void reconcileProjectEntryServices(snapshot, reason).catch((error: unknown) => {
      if (reason === "startup") enteredServiceEpochs.delete(epoch);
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
  const next = reconcileQueue.then(() => runProjectPluginServicesReconcile(projects, reason, epochs));
  reconcileQueue = next.catch(() => {});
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

type ServiceTarget = { id: string; kind: ExtensionKind; serviceId?: string };

export function projectServiceStatus(projectDir: string): ProjectServiceStatus {
  const key = normalizedProjectKey(projectDir);
  return {
    reconcileFailed: reconcileFailures.has(projectServiceEpoch(projectDir)),
    failures: [...projectServiceRegistry().values()].filter(service => service.failed && normalizedProjectKey(service.cwd) === key)
      .map(({ extensionKind, pluginId, serviceId }) => ({ kind: extensionKind, extensionId: pluginId, serviceId })),
  };
}

async function reconcileProjectServices(projectDir: string, reason: ProjectPluginServiceReason, target?: ServiceTarget): Promise<void> {
  const epoch = projectServiceEpoch(projectDir);
  try {
    const succeeded = await reconcileServices(projectDir, reason, target);
    if (!succeeded) reconcileFailures.add(epoch);
    else if (!target) reconcileFailures.delete(epoch);
  } catch (error) {
    reconcileFailures.add(epoch);
    beginExtensionDiagnostic(projectDir, projectDir, "service-reconcile", "", target?.id ?? "project")("failed");
    throw error;
  }
}

async function reconcileServices(projectDir: string, reason: ProjectPluginServiceReason, target?: ServiceTarget): Promise<boolean> {
  const epoch = projectServiceEpoch(projectDir);
  if (!existsSync(projectDir)) {
    await stopLoadedProjectPlugins(projectDir, reason);
    return true;
  }

  const expected = new Set<string>();
  let succeeded = true;
  const resources = target ? [findExtensionResource({ cwd: projectDir, agentDir, id: target.id, kind: target.kind, includeDisabled: true })].filter((resource): resource is NonNullable<typeof resource> => Boolean(resource))
    : discoverIndexedExtensionResources({ cwd: projectDir, agentDir, includeDisabled: true });
  // A package revision is shared by all of its declared services. Computing it
  // once here avoids walking the same package once per service during startup
  // while keeping the revision fresh for every reconciliation.
  const revisions = new Map<string, string>();
  const revisionFor = (path: string) => {
    const key = pathKey(path);
    let revision = revisions.get(key);
    if (revision === undefined) {
      revision = extensionRevision(path);
      revisions.set(key, revision);
    }
    return revision;
  };
  for (const resource of resources) {
    if (projectServiceEpoch(projectDir) !== epoch) return true;
    const manifest = resource.manifest;
    if (!resource.enabled || resource.error || manifest.lifecycle !== "project"
      || !extensionBackgroundEnabled({ projectDir, extensionId: manifest.id, extensionKind: resource.kind })) continue;
    const effectiveConfig = extensionConfigState(projectDir, agentDir, resource).effective;
    for (const [serviceId, service] of Object.entries(manifest.projectServices)) {
      if (target?.serviceId && serviceId !== target.serviceId) continue;
      const revision = revisionFor(resource.path);
      if (service.mode === "scheduled") {
        const key = projectServiceKey(projectDir, manifest.id, serviceId, resource.kind);
        const previous = projectServiceRegistry().get(key);
        if (previous) await stopLoadedProjectService(previous, "reload", true);
        const fingerprint = JSON.stringify([resource.path, revision, effectiveConfig]);
        expected.add(key);
        if (scheduledInitializers.get(key) !== fingerprint) {
          try {
            await requestExtensionRegistration({ projectDir, extensionId: manifest.id, extensionKind: resource.kind });
            if (projectServiceEpoch(projectDir) !== epoch) return true;
            scheduledInitializers.set(key, fingerprint);
          } catch (error) {
            succeeded = false;
            beginExtensionDiagnostic(projectDir, resource.path, "service-reconcile", revision, serviceId)("failed");
            console.warn(`[Pinory] background registration failed: ${manifest.id}.${serviceId}: ${formatError(error)}`);
          }
        }
        continue;
      }
      expected.add(projectServiceKey(projectDir, manifest.id, serviceId, resource.kind));
      await startProjectService({ projectDir, extensionKind: resource.kind, pluginId: manifest.id, pluginName: manifest.name,
        pluginPath: resource.path, serviceId, service, recheckIdle: reason === "reload",
        revision, effectiveConfig,
        http: service.api ? { apiId: service.api, handler: manifest.serverApis[service.api]!.handler, backend: Boolean(manifest.serverApis[service.api]!.process) } : undefined });
    }
  }

  const registry = projectServiceRegistry();
  const projectKey = normalizedProjectKey(projectDir);
  const prefix = target ? `${projectKey}|${target.kind}|${target.id}|` : `${projectKey}|`;
  const matches = (key: string) => target?.serviceId ? key === prefix + target.serviceId : key.startsWith(prefix);
  for (const key of scheduledInitializers.keys()) if (matches(key) && !expected.has(key)) scheduledInitializers.delete(key);
  const stopped = await Promise.allSettled(
    [...registry.values()]
      .filter((service) => matches(serviceKey(service)) && !expected.has(serviceKey(service)))
      .map((service) => stopLoadedProjectService(service, reason, true))
  );
  const stopErrors = stopped.flatMap(result => result.status === "rejected" ? [result.reason] : []);
  if (stopErrors.length) throw new AggregateError(stopErrors, "Failed to stop inactive project services");
  return succeeded;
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
  revision?: string;
  effectiveConfig: unknown;
  http?: LoadedProjectService["http"];
}): Promise<void> {
  const key = projectServiceKey(options.projectDir, options.pluginId, options.serviceId, options.extensionKind);
  const registry = projectServiceRegistry();
  const existing = registry.get(key);
  const fingerprint = JSON.stringify([options.pluginPath, options.revision ?? extensionRevision(options.pluginPath),
    options.effectiveConfig]);
  if (existing) {
    if (existing.fingerprint === fingerprint) {
      if (existing.restartTimer || existing.startPromise || existing.worker
        || (existing.failed && !(existing.blocked && options.recheckIdle)) || (existing.idle && !options.recheckIdle)) return;
      existing.failed = false;
      existing.blocked = false;
      existing.idle = false;
      queueProjectServiceStart(existing, options.service.start, options.projectDir);
      return;
    }
    await stopLoadedProjectService(existing, "reload", true);
    if (registry.has(key)) return;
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
    revision: options.revision,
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
  const actualStart = runQueuedProjectServiceStart(service, startName, projectDir)
    .then(() => { if (service.worker) service.runningSince = performance.now(); })
    .catch((error: unknown) => {
      if (trackedService(service) && !service.worker && !service.restartTimer && !service.failed) {
        if (error instanceof ExecutionPolicyError || error instanceof RunnerUnavailableError) {
          service.blocked = true;
          failProjectService(service);
        }
        else scheduleServiceRestart(service);
      }
      console.warn(`[Pinory] project plugin service start failed: ${service.pluginId}.${service.serviceId}: ${formatError(error)}`);
      throw error;
    }).finally(() => { if (service.startPromise === actualStart) service.startPromise = undefined; });
  service.startPromise = actualStart;
  // Keep the rejection available to shutdown bookkeeping while preventing an
  // unhandled rejection when no caller is waiting on the background start.
  void actualStart.catch(() => {});
}

async function runQueuedProjectServiceStart(
  service: LoadedProjectService,
  startName: string,
  projectDir: string
): Promise<void> {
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
    observeWorkerExit(service);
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
    catch (error) { if (service.worker === worker) { service.worker = undefined; await worker.stop("shutdown"); } throw error; }
    return;
  }
  service.worker ??= await createExtensionModuleService({ projectDir, packagePath: service.pluginPath ?? dirname(service.entryPath),
    extensionId: service.pluginId, extensionKind: service.extensionKind, entry: service.entryPath,
    startName, stopName: service.stopName, serviceId: service.serviceId,
    http: service.http,
    context: { projectDir, background: true, constraints: authorization.result.snapshot.effectiveConstraints,
      chain: [...authorization.request.principal.chain, { kind: service.extensionKind, id: service.pluginId, label: service.pluginName }] } });
  observeWorkerExit(service);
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
    if (service.worker === worker) { service.worker = undefined; await worker.stop("shutdown"); }
    throw error;
  }
}

function observeWorkerExit(service: LoadedProjectService): void {
  const worker = service.worker!;
  worker.onclose = () => {
    if (service.worker !== worker) return;
    service.worker = undefined;
    if (!trackedService(service)) return;
    if (service.runningSince !== undefined && performance.now() - service.runningSince >= projectServiceStableRunMs) service.restartAttempts = 0;
    service.runningSince = undefined;
    scheduleServiceRestart(service);
  };
}

function trackedService(service: LoadedProjectService): boolean {
  return !service.stopping && projectServiceRegistry().get(serviceKey(service)) === service;
}

function failProjectService(service: LoadedProjectService): void {
  service.failed = true;
  beginExtensionDiagnostic(service.cwd, service.pluginPath ?? dirname(service.entryPath), "service", service.revision ?? "", service.serviceId)("failed");
}

function scheduleServiceRestart(service: LoadedProjectService): void {
  const attempt = service.restartAttempts ?? 0;
  const delayMs = projectServiceRestartDelaysMs[attempt];
  if (delayMs === undefined) { failProjectService(service); return; }
  service.restartAttempts = attempt + 1;
  service.restartTimer = setTimeout(() => {
    void (async () => {
      await service.startPromise?.catch(() => {});
      service.restartTimer = undefined;
      if (!trackedService(service) || service.worker) return;
      await reconcileProjectServices(service.cwd, "reload", { id: service.pluginId, kind: service.extensionKind, serviceId: service.serviceId });
    })().catch(error => {
      if (trackedService(service)) failProjectService(service);
      console.warn(`[Pinory] project service restart failed: ${service.pluginId}.${service.serviceId}: ${formatError(error)}`);
    });
  }, delayMs);
  service.restartTimer.unref();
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
  if (network === "allow") {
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
  clearTimeout(service.restartTimer);
  service.restartTimer = undefined;
  try {
    const startStatus = await waitForProjectServiceBeforeStop(service);
    if ((service.idle || service.failed || service.restartAttempts) && !service.worker && startStatus !== "timeout") {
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
