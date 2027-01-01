import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { clearFileHandoffs } from "./apps/file-handoffs.ts";
import { AppConnectionBusy, assertAppPackageReloadable, invalidateAppConnections, reloadAppConnections, suspendProjectAppRuntimes } from "./apps/service.ts";
import { browserService } from "./browser-service-port.ts";
import { controlPlane } from "./control-plane/index.ts";
import { hasActiveExtensionWork } from "./extension-ai.ts";
import { setExtensionLifecycleCoordinator } from "./extension-lifecycle-coordinator.ts";
import { disposeExtensionModules } from "./extension-module-host.ts";
import { reconcileProjectPluginServices, scheduleExtensionServices, scheduleProjectEntryServices, scheduleProjectPluginServicesReconcile, stopProjectExtensionServices, stopProjectPluginServicesForProject } from "./extension-service-supervisor.ts";
import type { McpServerPlan } from "./mcp-plan.ts";
import { invalidateSharedMcpRuntimesForScope } from "./mcp-runtime-coordinator.ts";
import { stopMcpRuntimes } from "./mcp-runtime-registry.ts";
import { pathKey } from "./path-utils.ts";
import { agentDir } from "./paths.ts";
import { beginProjectTransition, registerProjectContainerTransitionHandler } from "./project-execution-gate.ts";
import { findProject, listProjects } from "./project-store.ts";
import { readProjectRuntimeSettings, writeProjectRuntimeSettings, type ProjectRuntimeSettings } from "./project-settings.ts";
import { currentRequestIdentity } from "./request-identity.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import type { ResourceImportScope } from "./resource-import.ts";
import { loadedRpcManager, loadMcpCache, loadMcpPlan, loadPiCodingAgent, loadRpcManager } from "./runtime-loader.ts";
import { secretUnlocks } from "./secret-unlock.ts";
import { currentSecurityContext } from "./security/context.ts";
import { stopManagedExecutions } from "./security/runner.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";
import { botContainerRoot } from "./security/sandbox/task-workspace.ts";
import { userInputs } from "./user-input.ts";
import { restoreHosting } from "./platform/hosting.ts";

export type ExtensionLifecyclePorts = {
  invalidateSecrets(extensionId: string, kind: ExtensionKind, projectDir?: string): Promise<void>;
  resourceChanged?: (projectDir?: string) => void;
  projectExecutionModeChanged?: (projectDir: string) => void;
};
let ports: ExtensionLifecyclePorts | undefined;

/** Composition supplies infrastructure; Core owns stop order and refresh policy. */
export function initializeExecutionLifecycle(value: ExtensionLifecyclePorts): void {
  ports = value;
  restoreHosting();
  setExtensionLifecycleCoordinator({
    async assertReloadable(options) {
      const projects = options.scope === "global" ? listProjects() : [controlPlane().projects.findByPath(options.projectDir)].filter(project => project !== undefined);
      const { hasBusyRpcSessions } = await loadRpcManager();
      if (hasBusyRpcSessions(projects.map(project => project.path), options.initiatingSessionId ?? currentSecurityContext()?.sessionId))
        throw new AppConnectionBusy("相关项目有正在运行的对话或任务，请完成后重载");
      assertAppPackageReloadable(options.extensionPath, { discardDraftForViewId: options.reason === "reload" ? options.discardDraftForViewId : undefined });
      if (hasActiveExtensionWork(options.extensionId, options.extensionKind, options.scope === "project" ? options.projectDir : undefined)) throw new AppConnectionBusy("扩展发起的 Agent 工作尚未结束");
    },
    stop: (options) => stopExtensionResourcesForMutation(options.projectDir, options.scope, options.extensionId, options.extensionPath, options.extensionKind, options.reason),
    async refresh(options) {
      if (options.reason === "reload") {
        // Reload retires code and metadata. The next real caller discovers tools
        // under its own project identity; reloading is not a cross-project probe.
        const { invalidateMcpToolCaches } = await loadMcpCache();
        invalidateMcpToolCaches({
          pluginPath: options.extensionPath, pluginId: options.extensionId,
          extensionKind: options.extensionKind, projectPath: options.scope === "project" ? options.projectDir : undefined
        });
        const projects = options.scope === "global" ? listProjects() : [controlPlane().projects.findByPath(options.projectDir)].filter(project => project !== undefined);
        for (const project of projects) scheduleExtensionServices(project, options.extensionId, options.extensionKind);
        ports?.resourceChanged?.(options.scope === "project" ? options.projectDir : undefined);
        return;
      }
      return refreshExtensionAfterMutation(options.projectDir, options.scope, options.extensionId, options.extensionPath, true, options.extensionKind);
    },
    async restore(options) {
      await stopExtensionResourcesForMutation(options.projectDir, options.scope, options.extensionId, options.extensionPath, options.extensionKind);
      await refreshExtensionAfterMutation(options.projectDir, options.scope, options.extensionId, options.extensionPath, true, options.extensionKind);
    },
    async refreshResourceCatalog(options) {
      ports?.resourceChanged?.(options.scope === "project" ? options.projectDir : undefined);
      if (options.scope === "global") await invalidateRpcSessions();
      else await invalidateRpcSessionsForProject(options.projectDir);
    }
  });

  registerProjectContainerTransitionHandler(async (projectDir, apply, reason) => {
    if (reason === "idle-stop") {
      // Idle stop is admitted only after project work and container leases drain.
      // Keep host-side sessions and extension registrations intact; the retained
      // container can be started in place when the next task needs it.
      await apply();
      return;
    }
    // Configuration changes must drain long-lived workers before the old
    // boundary is removed.
    await quiesceProjectExecutionServices(projectDir, { preservePendingStarts: true });
    await apply();
    const project = controlPlane().projects.findByPath(projectDir);
    if (project) scheduleProjectPluginServicesReconcile([project], "reload");
  });
}

export async function destroyAllRpcSessions(): Promise<void> {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return;
  const { destroyAllRpcSessions: destroySessions } = await managerPromise;
  await destroySessions();
}

export async function invalidateRpcSessions(): Promise<void> {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return;
  const { invalidateRpcSessions: invalidateSessions } = await managerPromise;
  await invalidateSessions();
}

/** Stop idle project services only after submitted work has drained at the gate. */
export async function quiesceProjectExecutionServices(projectDir: string, options: {
  closing?: boolean;
  retireActiveContainer?: boolean;
  preservePendingStarts?: boolean;
} = {}): Promise<void> {
  const { closing = false, retireActiveContainer = false, preservePendingStarts = false } = options;
  if (closing) clearFileHandoffs(projectDir);
  if (preservePendingStarts) await suspendProjectAppRuntimes(projectDir);
  else invalidateAppConnections(undefined, projectDir);
  await invalidateSharedMcpRuntimesForScope(pathKey(projectDir), { preservePendingStarts });
  await browserService().stop(projectDir, preservePendingStarts);
  await stopProjectPluginServicesForProject(projectDir, "reload", { preservePendingStarts });
  await disposeExtensionModules(undefined, projectDir, { preservePendingStarts });
  await invalidateRpcSessionsForProject(projectDir);
  await stopManagedExecutions(projectDir, { preservePendingStarts });
  // Retire only this process's active generation. A retained container is
  // checked against the new boundary when acquired; saving settings must not
  // start an engine merely to inspect a project that has never used Docker.
  if (retireActiveContainer) await projectContainers.closeProject(projectDir);
}

/** Stop compute without invoking retirement or removing the retained workspace. */
export async function stopHostedProject(projectDir:string) {
  const results=await Promise.allSettled([
    quiesceProjectExecutionServices(projectDir,{closing:true}),
    projectContainers.stopProject(projectDir),
    projectContainers.stopProject(botContainerRoot(projectDir)),
  ]);
  const failed=results.find(result=>result.status==="rejected");
  if(failed)throw failed.reason;
}

/** Remove both environments before deleting the registered source or its files. */
export async function removeProjectExecutionEnvironments(projectDir: string, stateDirectory?: string): Promise<void> {
  await projectContainers.removeProject(botContainerRoot(projectDir, stateDirectory));
  await projectContainers.removeProject(projectDir);
}

export class ProjectExecutionModePermissionError extends Error {
  constructor() { super("执行模式由账号系统管理员设置"); }
}

/** Project members share the approval policy; only administrative callers may change the execution boundary. */
export async function applyProjectExecutionSettings(projectId: string, patch: Partial<Pick<ProjectRuntimeSettings, "executionMode" | "approvalMode" | "approvalTimeoutMs">>, signal?: AbortSignal): Promise<ProjectRuntimeSettings> {
  if (patch.executionMode !== undefined && currentRequestIdentity()?.provider === "oidc") {
    throw new ProjectExecutionModePermissionError();
  }
  const project = findProject(projectId);
  if (!project) throw new Error("项目不存在");
  const transition = patch.executionMode === undefined ? undefined : beginProjectTransition(project.path, signal);
  let reload = false;
  try {
    if (transition) {
      await transition.ready;
      signal?.throwIfAborted();
      const current = findProject(projectId);
      if (!current || pathKey(current.path) !== pathKey(project.path)) throw new Error("项目已更改，请重试");
      const previous = readProjectRuntimeSettings(project.path);
      if (patch.executionMode !== previous.executionMode) {
        reload = true;
        await quiesceProjectExecutionServices(project.path);
        if (previous.executionMode === "project-isolated") await projectContainers.stopProject(project.path);
      }
    }
    signal?.throwIfAborted();
    const settings = writeProjectRuntimeSettings(project.path, patch);
    if (reload && settings.executionMode === "project-isolated") projectContainers.beginIsolation(project.path);
    getSecurityRuntime(project.path, settings);
    if (reload) ports?.projectExecutionModeChanged?.(project.path);
    return settings;
  } finally {
    if (transition) {
      try {
        if (reload) {
          const current = findProject(projectId);
          if (current) scheduleProjectPluginServicesReconcile([current], "reload");
        }
      } finally { transition.release(); }
    }
  }
}

export async function invalidateRpcSessionsForProject(projectDir: string): Promise<void> {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return;
  const { invalidateRpcSessionsForCwd: invalidateSessions } = await managerPromise;
  await invalidateSessions(projectDir);
}

export async function refreshProjectMcpToolCaches(projectDir: string, extensionPaths?: string[], force = false) {
  const { SettingsManager } = await loadPiCodingAgent();
  const { collectMcpServerPlans } = await loadMcpPlan();
  const { refreshMcpToolCaches } = await loadMcpCache();
  const settingsManager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
  const plans = await collectMcpServerPlans({
    cwd: projectDir,
    agentDir,
    settingsManager,
    includeCachedTools: false
  });
  const changedPlans = filterMcpPlansByExtensionPaths(plans, extensionPaths);
  return refreshMcpToolCaches(changedPlans, { force });
}

export async function forceRefreshProjectMcpToolCaches(projectDir: string) {
  const { SettingsManager } = await loadPiCodingAgent();
  const { collectMcpServerPlans } = await loadMcpPlan();
  const { refreshMcpToolCaches } = await loadMcpCache();
  const settingsManager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
  const plans = await collectMcpServerPlans({
    cwd: projectDir,
    agentDir,
    settingsManager,
    includeCachedTools: false
  });
  for (const plan of plans) {
    const stopped = await stopMcpRuntimes(
      { cwd: projectDir, pluginId: plan.pluginId, pluginPath: plan.pluginPath },
      "mcp-tools-refresh"
    );
    const failed = stopped.filter((worker) => worker.status === "crashed");
    if (failed.length > 0) {
      throw new Error(`Failed to stop MCP workers before refresh: ${failed.map((worker) => `${worker.serverName}: ${worker.lastError ?? "unknown error"}`).join("; ")}`);
    }
  }
  return refreshMcpToolCaches(plans, { force: true });
}

function filterMcpPlansByExtensionPaths(plans: McpServerPlan[], extensionPaths: string[] | undefined): McpServerPlan[] {
  if (!extensionPaths || extensionPaths.length === 0) return plans;
  const changedPathKeys = new Set(extensionPaths.map((path) => pathKey(path)));
  return plans.filter((plan) => changedPathKeys.has(pathKey(plan.pluginPath)));
}

export async function stopExtensionResourcesForMutation(
  projectDir: string,
  scope: ResourceImportScope,
  pluginId: string,
  pluginPath: string,
  extensionKind: "app" | "plugin" = "plugin",
  reason?: "reload" | "storage-clear"
): Promise<void> {
  if (reason === "storage-clear") {
    assertAppPackageReloadable(pluginPath, { projectDir });
    if (hasActiveExtensionWork(pluginId, extensionKind, projectDir)) throw new Error("扩展的任务尚未结束，请稍后清理");
  }
  if (extensionKind === "app") {
    if (reason === "reload") await reloadAppConnections(pluginPath);
    else invalidateAppConnections(pluginId, scope === "global" ? undefined : projectDir);
  }
  const stoppedWorkers = await stopMcpRuntimes({ pluginId, pluginPath, extensionKind, cwd: scope === "project" ? projectDir : undefined }, "extension-replace");
  const failedWorkers = stoppedWorkers.filter((worker) => worker.status === "crashed");
  if (failedWorkers.length > 0) {
    throw new Error(`Failed to stop MCP workers: ${failedWorkers.map((worker) => `${worker.serverName}: ${worker.lastError ?? "unknown error"}`).join("; ")}`);
  }
  const projects = scope === "global" ? listProjects() : [controlPlane().projects.findByPath(projectDir)].filter(project => project !== undefined);
  for (const project of projects) await browserService().revoke(project.path, pluginId, extensionKind);
  await Promise.all(projects.map((project) => stopProjectExtensionServices(project.path, pluginId, extensionKind, "reload")));
  await disposeExtensionModules(pluginPath, scope === "project" ? projectDir : undefined);
  secretUnlocks().cancelRequester(pluginId, scope === "project" ? projectDir : undefined);
  userInputs.cancelWhere(request => request.extensionId === pluginId && request.extensionKind === extensionKind && projects.some(project => project.id === request.projectId));
  await ports!.invalidateSecrets(pluginId, extensionKind, scope === "project" ? projectDir : undefined);
  if (reason !== "storage-clear") await Promise.all(projects.map(project => invalidateRpcSessionsForProject(project.path)));
}

export async function refreshExtensionAfterMutation(
  projectDir: string,
  scope: ResourceImportScope,
  pluginId: string,
  pluginPath: string,
  requireMcpSuccess = false,
  extensionKind: ExtensionKind = "plugin"
) {
  ports?.resourceChanged?.(scope === "project" ? projectDir : undefined);
  await disposeExtensionModules(pluginPath, scope === "project" ? projectDir : undefined);
  const projects = scope === "global" ? listProjects() : [controlPlane().projects.findByPath(projectDir)].filter(project => project !== undefined);
  const cacheResults = (await Promise.all(projects.map((project) => refreshProjectMcpToolCaches(project.path, [pluginPath], true)))).flat();
  if (cacheResults.length === 0) {
    const { invalidateMcpToolCaches } = await loadMcpCache();
    invalidateMcpToolCaches({
      projectPath: scope === "project" ? projectDir : undefined,
      pluginId,
      pluginPath,
      extensionKind
    });
  }
  if (requireMcpSuccess) assertMcpRefreshSucceeded(cacheResults);
  await Promise.all(projects.map(project => invalidateRpcSessionsForProject(project.path)));
  await reconcileProjectPluginServices(projects, "reload");
  for (const project of projects) scheduleProjectEntryServices(project, "reload");
  return cacheResults;
}

function assertMcpRefreshSucceeded(results: Awaited<ReturnType<typeof refreshProjectMcpToolCaches>>): void {
  const failed = results.filter((result) => !result.success);
  if (failed.length === 0) return;
  throw new Error(failed.map((result) => `${result.pluginId}/${result.serverName}: ${result.error ?? "MCP tools/list failed"}`).join("; "));
}
