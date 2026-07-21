import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { agentDir } from "../core/paths.ts";
import { createPluginHostApi, type PluginProjectServiceStartRequest, type PluginProjectServiceStopRequest } from "../core/plugin-host-api.ts";
import { discoverPluginResources } from "../core/plugin-discovery.ts";
import { readPluginEnableState, readPluginManifest } from "../core/plugin-manifest.ts";
import type { UiPluginManifest, UiPluginProjectService, UiProject } from "../core/types.ts";

export type ProjectPluginServiceReason = "startup" | "reload" | "shutdown" | "project-delete";

type ProjectServiceModule = {
  [name: string]: unknown;
};

type LoadedProjectService = {
  pluginId: string;
  serviceId: string;
  cwd: string;
  entryPath: string;
  modulePromise?: Promise<ProjectServiceModule>;
  startPromise?: Promise<void>;
  stopPromise?: Promise<void>;
  stopName?: string;
  stopping?: boolean;
};

declare global {
  var __piAgentUiProjectPluginServices: Map<string, LoadedProjectService> | undefined;
}

let reconcileQueue: Promise<void> = Promise.resolve();
const projectServiceModuleGenerations = new Map<string, number>();
const queuedProjectServiceStartResolvers: Array<() => void> = [];
let activeProjectServiceStarts = 0;
const startupProjectServiceDelayMs = 2500;
const projectServiceStartConcurrency = 2;
const projectServiceStartGapMs = 250;
// This is not a plugin startup timeout. It only limits how long a service
// start can hold one supervisor concurrency slot before other plugins proceed.
const projectServiceStartSlotWaitMs = 5000;
const projectServiceStopStartWaitMs = 3000;
const projectServiceStopWaitMs = 5000;

export function scheduleProjectPluginServicesReconcile(
  projects: UiProject[],
  reason: ProjectPluginServiceReason
): void {
  const snapshot = projects.map((project) => ({ ...project }));
  const timer = setTimeout(() => {
    void reconcileProjectPluginServices(snapshot, reason).catch((error: unknown) => {
      console.warn(`[PiAgentUI] project plugin supervisor failed: ${formatError(error)}`);
    });
  }, projectServiceScheduleDelay(reason));
  timer.unref();
}

export function scheduleProjectEntryServices(project: UiProject, reason: ProjectPluginServiceReason): void {
  const snapshot = { ...project };
  const timer = setTimeout(() => {
    void reconcileProjectEntryServices(snapshot, reason).catch((error: unknown) => {
      console.warn(`[PiAgentUI] project entry services failed: ${formatError(error)}`);
    });
  }, projectServiceScheduleDelay(reason));
  timer.unref();
}

export function reconcileProjectPluginServices(
  projects: UiProject[],
  reason: ProjectPluginServiceReason
): Promise<void> {
  const next = reconcileQueue.catch(() => {}).then(() => runProjectPluginServicesReconcile(projects, reason));
  reconcileQueue = next.catch((error: unknown) => {
    console.warn(`[PiAgentUI] project plugin supervisor failed: ${formatError(error)}`);
  });
  return next;
}

export async function stopProjectPluginServicesForProject(
  projectDir: string,
  reason: ProjectPluginServiceReason
): Promise<void> {
  await stopLoadedProjectPlugins(projectDir, reason);
}

export async function stopProjectPluginServicesForPlugin(
  projectDir: string,
  pluginId: string,
  reason: ProjectPluginServiceReason
): Promise<void> {
  await stopPluginProjectServices(projectDir, pluginId, reason, true);
}

export async function stopAllProjectPluginServices(
  projects: UiProject[],
  reason: ProjectPluginServiceReason
): Promise<void> {
  await Promise.allSettled(projects.map((project) => stopLoadedProjectPlugins(project.path, reason)));
}

async function reconcileProjectEntryServices(project: UiProject, reason: ProjectPluginServiceReason): Promise<void> {
  await reconcileProjectServices(resolve(project.path), reason);
}

async function runProjectPluginServicesReconcile(
  projects: UiProject[],
  reason: ProjectPluginServiceReason
): Promise<void> {
  const seen = new Set<string>();
  for (const project of projects) {
    const projectDir = resolve(project.path);
    const key = projectDir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    await reconcileProjectServices(projectDir, reason);
  }
}

async function reconcileProjectServices(projectDir: string, reason: ProjectPluginServiceReason): Promise<void> {
  if (!existsSync(projectDir)) {
    await stopLoadedProjectPlugins(projectDir, reason);
    return;
  }

  const expected = new Set<string>();
  for (const resource of discoverPluginResources({ cwd: projectDir, agentDir, includeDisabled: true })) {
    const manifest = readPluginManifest(resource.path);
    if (!shouldRunProjectServices(projectDir, manifest)) {
      await stopPluginProjectServices(projectDir, manifest.id, reason);
      continue;
    }

    for (const [serviceId, service] of Object.entries(manifest.projectServices)) {
      expected.add(projectServiceKey(projectDir, manifest.id, serviceId));
      await startProjectService({
        projectDir,
        pluginId: manifest.id,
        pluginPath: resource.path,
        serviceId,
        service
      });
    }
  }

  const registry = projectServiceRegistry();
  const projectKey = normalizedProjectKey(projectDir);
  await Promise.allSettled(
    [...registry.values()]
      .filter((service) => normalizedProjectKey(service.cwd) === projectKey && !expected.has(serviceKey(service)))
      .map((service) => stopLoadedProjectService(service, reason))
  );
}

function shouldRunProjectServices(projectDir: string, manifest: UiPluginManifest): boolean {
  if (manifest.lifecycle !== "project") return false;
  if (Object.keys(manifest.projectServices).length === 0) return false;
  return readPluginEnableState(projectDir, agentDir, manifest.id).loadEnabled;
}

async function startProjectService(options: {
  projectDir: string;
  pluginId: string;
  pluginPath: string;
  serviceId: string;
  service: UiPluginProjectService;
}): Promise<void> {
  const key = projectServiceKey(options.projectDir, options.pluginId, options.serviceId);
  const registry = projectServiceRegistry();
  const existing = registry.get(key);
  if (existing) {
    queueProjectServiceStart(existing, options.service.start, options.projectDir);
    return;
  }

  const loaded: LoadedProjectService = {
    pluginId: options.pluginId,
    serviceId: options.serviceId,
    cwd: resolve(options.projectDir),
    entryPath: resolveProjectServiceEntry(options.pluginPath, options.service.entry),
    stopName: options.service.stop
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
      if (projectServiceRegistry().get(serviceKey(service)) === service) {
        projectServiceRegistry().delete(serviceKey(service));
      }
      console.warn(`[PiAgentUI] project plugin service start failed: ${service.pluginId}.${service.serviceId}: ${formatError(error)}`);
      throw error;
    });
  service.startPromise = actualStart;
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
  const moduleValue = await loadProjectServiceModule(service);
  if (projectServiceRegistry().get(serviceKey(service)) !== service || service.stopping) return;
  await callProjectServiceStart(moduleValue, service.pluginId, service.serviceId, startName, projectDir);
}

function loadProjectServiceModule(service: LoadedProjectService): Promise<ProjectServiceModule> {
  if (!service.modulePromise) {
    const moduleUrl = new URL(pathToFileURL(service.entryPath).href);
    moduleUrl.searchParams.set("v", `${statSync(service.entryPath).mtimeMs}-${projectServiceModuleGenerations.get(service.entryPath) ?? 0}`);
    service.modulePromise = import(moduleUrl.href)
      .then((moduleValue) => moduleValue as ProjectServiceModule)
      .catch((error: unknown) => {
        bumpProjectServiceModuleGeneration(service.entryPath);
        throw error;
      });
  }
  return service.modulePromise;
}

async function callProjectServiceStart(
  moduleValue: ProjectServiceModule,
  pluginId: string,
  serviceId: string,
  startName: string,
  projectDir: string
): Promise<void> {
  const start = moduleValue[startName];
  if (typeof start !== "function") {
    throw new Error(`${pluginId}.${serviceId} start export not found: ${startName}`);
  }
  const request: PluginProjectServiceStartRequest = {
    cwd: projectDir,
    projectDir,
    pluginId,
    serviceId,
    piagentui: createPluginHostApi({ pluginId, cwd: projectDir })
  };
  await start(request);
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
    console.warn(`[PiAgentUI] project plugin service start still running: ${pluginId}.${serviceId}`);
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

async function stopPluginProjectServices(
  projectDir: string,
  pluginId: string,
  reason: ProjectPluginServiceReason,
  failOnError = false
): Promise<void> {
  const projectKey = normalizedProjectKey(projectDir);
  const results = await Promise.allSettled(
    [...projectServiceRegistry().values()]
      .filter((service) => normalizedProjectKey(service.cwd) === projectKey && service.pluginId === pluginId)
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
  reason: ProjectPluginServiceReason
): Promise<void> {
  const projectKey = normalizedProjectKey(projectDir);
  await Promise.allSettled(
    [...projectServiceRegistry().values()]
      .filter((service) => normalizedProjectKey(service.cwd) === projectKey)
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
    if (startStatus === "timeout" && failOnTimeout) {
      throw new Error(`Project service is still starting: ${service.pluginId}.${service.serviceId}`);
    }
    if (startStatus === "rejected") {
      if (registry.get(key) === service) registry.delete(key);
      return;
    }

    const moduleValue = await waitForProjectServiceModuleBeforeStop(service);
    if (!moduleValue) {
      if (failOnTimeout) throw new Error(`Project service module did not finish loading: ${service.pluginId}.${service.serviceId}`);
      if (registry.get(key) === service) registry.delete(key);
      return;
    }
    if (!service.stopName) {
      if (failOnTimeout) throw new Error(`Project service has no stop handler: ${service.pluginId}.${service.serviceId}`);
      if (registry.get(key) === service) registry.delete(key);
      return;
    }
    const stop = moduleValue[service.stopName];
    if (typeof stop !== "function") {
      if (failOnTimeout) throw new Error(`Project service stop export not found: ${service.pluginId}.${service.serviceId}.${service.stopName}`);
      if (registry.get(key) === service) registry.delete(key);
      return;
    }
    const request: PluginProjectServiceStopRequest = {
      cwd: service.cwd,
      projectDir: service.cwd,
      pluginId: service.pluginId,
      serviceId: service.serviceId,
      reason: serviceStopReason(reason),
      piagentui: createPluginHostApi({ pluginId: service.pluginId, cwd: service.cwd })
    };
    service.stopPromise ??= Promise.resolve(stop(request));
    await withTimeout(
      service.stopPromise,
      projectServiceStopWaitMs,
      `Project service stop timed out: ${service.pluginId}.${service.serviceId}`
    );
    bumpProjectServiceModuleGeneration(service.entryPath);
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
    console.warn(`[PiAgentUI] project plugin service stop skipped waiting for slow start: ${service.pluginId}.${service.serviceId}`);
  }
  return status;
}

async function waitForProjectServiceModuleBeforeStop(
  service: LoadedProjectService
): Promise<ProjectServiceModule | undefined> {
  if (!service.modulePromise) return undefined;
  let moduleValue: ProjectServiceModule | undefined;
  let settled = false;
  service.modulePromise
    .then((value) => {
      moduleValue = value;
      settled = true;
    })
    .catch(() => {
      settled = true;
    });
  await Promise.race([
    service.modulePromise.catch(() => undefined),
    delay(projectServiceStopStartWaitMs)
  ]);
  if (!settled) {
    console.warn(`[PiAgentUI] project plugin service stop skipped waiting for slow import: ${service.pluginId}.${service.serviceId}`);
  }
  return moduleValue;
}

function resolveProjectServiceEntry(pluginPath: string, entry: string): string {
  if (/^[A-Za-z]:[\\/]/.test(entry) || entry.startsWith("\\\\") || entry.startsWith("/")) return entry;
  const root = existsSync(pluginPath) && statSync(pluginPath).isDirectory() ? pluginPath : dirname(pluginPath);
  return resolve(root, entry);
}

function projectServiceRegistry(): Map<string, LoadedProjectService> {
  if (!globalThis.__piAgentUiProjectPluginServices) {
    globalThis.__piAgentUiProjectPluginServices = new Map();
  }
  return globalThis.__piAgentUiProjectPluginServices;
}

function serviceKey(service: LoadedProjectService): string {
  return projectServiceKey(service.cwd, service.pluginId, service.serviceId);
}

function projectServiceKey(projectDir: string, pluginId: string, serviceId: string): string {
  return `${normalizedProjectKey(projectDir)}|${pluginId}|${serviceId}`;
}

function normalizedProjectKey(projectDir: string): string {
  return resolve(projectDir).toLowerCase();
}

function bumpProjectServiceModuleGeneration(entryPath: string): void {
  projectServiceModuleGenerations.set(entryPath, (projectServiceModuleGenerations.get(entryPath) ?? 0) + 1);
}

function serviceStopReason(reason: ProjectPluginServiceReason): "reload" | "shutdown" {
  return reason === "reload" ? "reload" : "shutdown";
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

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolvePromise(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        rejectPromise(error);
      }
    );
  });
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
