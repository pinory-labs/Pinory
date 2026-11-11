import { agentAllowsCapability } from "../shared/agents.ts";
import { projectSecretAuthorization } from "../core/security/secret-authorization.ts";
import { closeControlPlane } from "../core/control-plane/index.ts";
import { findProjectOrDefault } from "../core/project-store.ts";
import { HttpError, readJsonBody, readRequiredQueryString, sendJson, sendText, sendHtml, contentType, readIntegerQuery, readString, readOptionalString, readBoolean, readOptionalBoolean, readStringArray } from "./http.ts";
import { PromptSettingsError, readPromptSettings, savePromptSettings } from "../core/prompt-settings.ts";
import { listUiThemes, readUiThemeSelection, writeUiThemeSelection } from "../core/ui-themes.ts";
import { runExtensionConfigPanelProcess } from "../core/extension-config-panel.ts";
import { extensionPackageDisplayPath } from "../core/extension-display-path.ts";
import { readSettingsRecord, readExtensionBackgroundState, setExtensionEntry } from "../core/extension-settings.ts";
import { writeJsonAtomic } from "../core/json-file.ts";
import { chatProtocolDefaults } from "../shared/chat-protocol-defaults.ts";
import { createServer, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import { invalidateBrowserViewers } from "../builtin-apps/browser/panel.ts";
import { handleAttachmentApi } from "./attachment-api.ts";
import { readFileAssociations, updateFileAssociations } from "../core/apps/file-associations.ts";
import { appOpensFile } from "../shared/file-associations.ts";
import { clearFileHandoffs } from "../core/apps/file-handoffs.ts";
import { discoverApps } from "../core/apps/registry.ts";
import { handleSpeechApi } from "./speech-api.ts";
import { handleAppApi } from "./app-api.ts";
import { createRequestLifetime } from "./request-lifecycle.ts";
import { handleLaunchMetadata } from "./platform-api.ts";
import { decorateAppLaunchHtml } from "../core/apps/launch.ts";
import { handleResourceUninstallApi } from "./resource-uninstall-api.ts";
import { getAppConnectionById, invalidateAppConnections, assertAppPackageReloadable, reloadAppConnections, suspendProjectAppRuntimes } from "../core/apps/service.ts";
import { hasActiveExtensionWork } from "../core/extension-ai.ts";
import { currentSecurityContext } from "../core/security/context.ts";
import { upgradeAppEvents } from "./app-event-bridge.ts";
import { upgradeExtensionBusiness } from "./extension-websocket-bridge.ts";
import { revokeBrowserPlugin, stopBrowserServices } from "../builtin-apps/browser/service.ts";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize, resolve } from "node:path";
import type { SessionEntry, Skill } from "@earendil-works/pi-coding-agent";
import { dispatchAgentCommand } from "./agent-command.ts";
import { readCapabilityModelDetails } from "../shared/media-capabilities.ts";
import { fetchProviderModelCatalog, saveDefaultChatModel } from "../core/model-config.ts";
import { registerConfiguredVirtualModels } from "../core/model-routing.ts";
import { assertCapabilityModelProtocols, deleteProviderConfig, normalizeDeveloperRoleMode, normalizeMaxTokensField, normalizeRuntimeModelInput, normalizeSessionAffinityFormat, normalizeThinkingCompatFormat, normalizeThinkingLevelMap, readModelsConfig, saveCapabilityModelsConfig, saveProviderConfig, testProviderModel, type ModelConfigScope, type UiCapabilityModelConfig, type UiModelCapabilityGroups, type UiModelCapabilityKind, type UiModelConfigModel, type UiModelsConfig } from "../core/model-config.ts";
import { inputCountingStatuses } from "../core/input-counting-status.ts";
import { SseWriter } from "./sse-writer.ts";
import { flushSecurityAuditLogs } from "../core/security/audit.ts";
import {
  agentDir,
  appHomeDir,
  globalModelsFile,
  globalSettingsFile,
  hostStateDir,
  projectRoot,
  resourceExtensionsDir,
  resourcePromptsDir,
  resourcesDir,
  resourceSkillsDir,
  resourceThemesDir,
  piCli,
  piPackageDir,
  projectSessionDir
} from "../core/paths.ts";
import {
  addProject,
  deleteProject,
  findProject,
  listProjectFiles,
  listProjects,
  listSessions,
  readSessionFileInfo,
  renameProject
} from "../core/project-store.ts";
import {
  extensionPluginName,
  isExtensionAllowedByPluginSettings,
  readPluginConfigState,
  readPluginEnableState,
  readPluginManifest,
  normalizePluginConfigPatch,
  setPluginEnabled,
  setPluginConfig
} from "../core/plugin-manifest.ts";
import { discoverPluginResources } from "../core/plugin-discovery.ts";
import type { McpServerPlan } from "../core/mcp-plan.ts";
import { isExecutionMode } from "../shared/execution-mode.ts";
import { isApprovalMode, isApprovalTimeoutMs, readProjectRuntimeSettings, writeProjectRuntimeSettings } from "../core/project-settings.ts";
import { assertResourceScopeAllowed } from "../core/resource-scope.ts";
import { previewResourceImport, type ResourceImportKind, type ResourceImportScope } from "../core/resource-import.ts";
import { PluginTransactionError } from "../core/plugin-transaction.ts";
import { importManagedResource, setExtensionLifecycleCoordinator } from "../core/extension-lifecycle-coordinator.ts";
import { cleanupOrphanedMcpWorkers, listMcpRuntimes, stopMcpRuntimes } from "../core/mcp-runtime-registry.ts";
import { controlPlane } from "../core/control-plane/index.ts";
import { withRequestIdentity } from "../core/request-identity.ts";
import { inProjectAgent, listProjectAgents, readProjectAgent, resolveProjectAgent } from "../core/project-agents.ts";
import { workspaceShellPolicy } from "../core/workspace-policy.ts";
import { handleProjectAgentsApi } from "./project-agents-api.ts";
import { currentProjectAgent } from "../core/agent-context.ts";
import { OwnerAuthentication } from "./owner-auth.ts";
import { isSameOrInsideDirectory, normalizePathInput, pathKey } from "../core/path-utils.ts";
import { pathInside } from "../core/security/resources.ts";
import { createPinoryEnvironment, ensurePinoryRuntimeDirs } from "../core/runtime-env.ts";
import { agentResources } from "../core/agent-resources.ts";
import { ExecutionPathContext } from "../core/security/execution-path-context.ts";
import { getSessionReplayEvents, sessionEventCursor, onSequencedSessionEvent, type SequencedSessionEvent } from "../core/session-events.ts";
import type { BootstrapResponse, HealthResponse, JsonValue, UiConfigSummary, UiMessagePage, UiProject, UiPromptFile, UiResourceItem, UiSkillItem } from "../core/types.ts";
import { projectSessionTreeForTransport } from "../core/history-images.ts";
import {
  loadedRpcManager,
  loadMcpCache,
  loadMcpPlan,
  loadPiAi,
  loadPiCodingAgent,
  loadResourcePolicy,
  loadRpcManager,
  loadSessionReader,
  preloadFoundationReady,
  preloadRuntime
} from "./runtime-loader.ts";
import {
  reconcileProjectPluginServices,
  scheduleProjectEntryServices,
  scheduleExtensionServices,
  scheduleProjectPluginServicesReconcile,
  stopAllProjectPluginServices,
  stopProjectExtensionServices,
  stopProjectPluginServicesForProject
} from "./plugin-supervisor.ts";
import { disposeExtensionModules } from "../core/extension-module-host.ts";
import { callExtensionServerApi, callExtensionHttpApi, invalidateExtensionServerApiModules } from "./extension-server-api.ts";
import { createMessagePage, prepareSessionPathMessageProjection, projectSessionPathMessagePage, type SessionPathMessageProjection } from "./session-message-projection.ts";
import { SessionReadCache } from "./session-read-cache.ts";
import { findEnabledExtensionUiPanel, resolveExtensionUiPanelMedia } from "../core/extension-ui-panels.ts";
import { resolveExtensionPanelAsset } from "../core/extension-assets.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { isAppSandboxPath, requiresApiAuthentication } from "./api-auth-policy.ts";
import { applyGitReviewAction, readGitReviewDiff, readGitReviewSummary, type GitReviewAction } from "../core/git-review.ts";
import { emptyTurnReview, readLatestTurnReview, readLatestTurnReviewDiff } from "../core/turn-review.ts";
import { SecretBroker, SecretBrokerError, configureSecretBroker, secretBroker } from "../core/secret-broker.ts";
import { SecretUnlockRequests, SecretUnlockError, configureSecretUnlocks, secretUnlocks } from "../core/secret-unlock.ts";
import { userInputs } from "../core/user-input.ts";
import { UserWaitError } from "../core/user-wait.ts";
import { SecretProviderRegistry } from "../core/secret-provider-registry.ts";
import { setFileConnectionCredentialResolver, invalidateFileConnectionCredentials } from '../core/file-connections.ts';
import { collectCapabilityCatalog, publicCapability, type CapabilityCatalogEntry } from "../core/capability-catalog.ts";
import { readWebAccessSettings } from "../core/web-settings.ts";
import { rejectDisallowedWebHost, rejectDisallowedWebUpgrade } from "./web-host-policy.ts";
import { getSecurityRuntime } from "../core/security/runtime.ts";
import { decideExtensionPermission } from "../core/security/permission-settings.ts";
import { authorizeExecutionAsync } from "../core/execution-policy.ts";
import { ExecutionRunner, stopManagedExecutions } from "../core/security/runner.ts";
import { runnerConfigStore, validateRunnerConfig } from "../core/security/runner-config.ts";
import { projectContainers } from "../core/security/sandbox/project-containers.ts";
import { runnerConfigurationStatus, checkSandboxRunner } from "../core/security/runner-probe.ts";
import { invalidateSharedMcpRuntimesForScope } from "../core/mcp-runtime-coordinator.ts";
import { beginProjectTransition, registerProjectContainerTransitionHandler } from "../core/project-execution-gate.ts";

const host = process.env.PINORY_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.PINORY_PORT ?? "30143", 10);
const webAccess = readWebAccessSettings(globalSettingsFile);
const uiPanelSessionOwnershipCacheTtlMs = 30_000;
const uiPanelSessionOwnershipCacheLimit = 512;
const uiPanelSessionOwnershipCache = new Map<string, { projectPath: string; expiresAt: number }>();
const defaultMessageLimit = 200;
const maxMessageLimit = 1000;
const sessionReadCache = new SessionReadCache<SessionReadCacheValue>(8, 64 * 1024 * 1024);
const piPackageVersion = readPiPackageVersion();
const runtimePreloadDelayMs = 1200;
const projectPluginStartupDelayMs = 5000;
let runtimePreloadScheduled = false;

type SessionReadCacheValue =
  | { kind: "tree"; leafId: string | null; tree: JsonValue }
  | {
      kind: "messages";
      leafId: string | null;
      tree: JsonValue;
      header: { id: string; cwd: string; timestamp: string } | null;
      sessionName: string;
      contextSettings: { thinkingLevel: string; model: JsonValue | null };
      pathProjection: SessionPathMessageProjection;
    };

type ModelAuthOperationState = {
  operationId: string;
  providerId: string;
  status: "running" | "waiting_for_prompt" | "succeeded" | "failed";
  events: Array<Record<string, unknown>>;
  prompt?: Record<string, unknown>;
  promptResolve?: (value: string) => void;
  promptReject?: (error: Error) => void;
  error?: string;
  controller: AbortController;
  createdAt: number;
};

const modelAuthOperations = new Map<string, ModelAuthOperationState>();
const modelAuthOperationTtlMs = 10 * 60 * 1000;

const secretProviderRegistry = new SecretProviderRegistry(provider => {
  secretBroker().revokeProvider(provider);
  secretUnlocks().cancelProvider(provider);
  void invalidateFileConnectionCredentials(provider).catch(error=>console.error('File connection credential revocation failed',error));
});
configureSecretUnlocks(new SecretUnlockRequests(secretProviderRegistry));
setFileConnectionCredentialResolver(async(projectDir,reference,signal)=>{
  signal?.throwIfAborted();
  const [username,password]=await Promise.all([secretProviderRegistry.resolve(projectDir,reference,{field:'username'}),secretProviderRegistry.resolve(projectDir,reference,{field:'secret'})]);
  signal?.throwIfAborted();return {username,password};
});

setExtensionLifecycleCoordinator({
  async assertReloadable(options) {
    assertAppPackageReloadable(options.extensionPath);
    if (hasActiveExtensionWork(options.extensionId, options.extensionKind, options.scope === "project" ? options.projectDir : undefined)) throw new Error("扩展发起的 Agent 工作尚未结束");
    const projects = options.scope === "global" ? listProjects() : listProjects().filter(project => pathKey(project.path) === pathKey(options.projectDir));
    const { hasBusyRpcSessions } = await loadRpcManager();
    if (hasBusyRpcSessions(projects.map(project => project.path), currentSecurityContext()?.sessionId)) throw new Error("相关项目有正在运行的对话或任务，请完成后重载");
  },
  stop: (options) => stopExtensionResourcesForMutation(options.projectDir, options.scope, options.extensionId, options.extensionPath, options.extensionKind, options.reason),
  async refresh(options) {
    if (options.reason === "reload") {
      // Reload retires code and metadata. The next real caller discovers tools
      // under its own project identity; reloading is not a cross-project probe.
      const { invalidateMcpToolCaches } = await loadMcpCache();
      invalidateMcpToolCaches({ pluginPath: options.extensionPath, pluginId: options.extensionId,
        extensionKind: options.extensionKind, projectPath: options.scope === "project" ? options.projectDir : undefined });
      const projects = options.scope === "global" ? listProjects() : listProjects().filter(project => pathKey(project.path) === pathKey(options.projectDir));
      for (const project of projects) scheduleExtensionServices(project, options.extensionId, options.extensionKind);
      return;
    }
    return refreshExtensionAfterMutation(options.projectDir, options.scope, options.extensionId, options.extensionPath, true, options.extensionKind);
  },
  async restore(options) {
    await stopExtensionResourcesForMutation(options.projectDir, options.scope, options.extensionId, options.extensionPath, options.extensionKind);
    await refreshExtensionAfterMutation(options.projectDir, options.scope, options.extensionId, options.extensionPath, true, options.extensionKind);
  },
  async refreshResourceCatalog(options) {
    if (options.scope === "global") await invalidateRpcSessions();
    else await invalidateRpcSessionsForProject(options.projectDir);
  }
});

ensurePinoryRuntimeDirs();
Object.assign(process.env, createPinoryEnvironment());
process.env.PINORY_SECRET_BROKER_URL ??= `http://127.0.0.1:${port}`;
configureSecretBroker(new SecretBroker((projectPath, secretRef, options) => secretProviderRegistry.resolve(projectPath, secretRef, options), undefined, undefined, projectSecretAuthorization, {
  async ensure(runtime, pending) {
    try {
      return await secretUnlocks().ensure({ key: pending.id, projectId: runtime.projectId, projectPath: runtime.projectPath,
        pluginId: runtime.pluginId, sessionId: runtime.sessionId, provider: pending.secretRef.provider, target: { secretRef: pending.secretRef }, timeoutMs: pending.timeoutMs });
    } catch (error) {
      if (error instanceof SecretUnlockError) throw new SecretBrokerError(410, error.message);
      throw new SecretBrokerError(503, "Secret Provider unlock status is unavailable");
    }
  },
  cancel: id => secretUnlocks().cancel(id)
}));

let backgroundStarted = false;
const ownerAuth = new OwnerAuthentication(controlPlane().identity, join(hostStateDir, "owner-setup-code"), startOwnerServices, request => {
  // An opaque App frame has no owner cookie. Its live capability remains bound
  // to the owner session that opened it, including expiry and revocation.
  const view = new URL(request.url ?? "/", "http://localhost").pathname.match(/^\/api\/apps\/view\/([^/]+)\//);
  if (!view) return undefined;
  try { return getAppConnectionById(view[1]!).ownerSessionId; } catch { return undefined; }
});
// Refuse unconverted host metadata before accepting any request or starting jobs.
listProjects();
let shuttingDown = false;
let shutdownTask: Promise<void> | undefined;
let ownerServicesStart: Promise<void> | undefined;
let wslPrewarm: Promise<unknown> | undefined;
const server = createServer(async (request, response) => {
  if (shuttingDown) {
    sendJson(response, 503, { error: "Pinory is shutting down" }, { Connection: "close" });
    return;
  }
  try {
    const identity = ownerAuth.authenticate(request);
    if (identity) await withRequestIdentity({ ...identity, ownerSessionId: identity.sessionId }, () => route(request, response));
    else await route(request, response);
  } catch (error) {
    console.error("Unhandled request error", {
      method: request.method,
      url: request.url,
      error
    });
    if (response.headersSent || response.writableEnded) {
      if (!response.writableEnded) response.destroy(error instanceof Error ? error : undefined);
      return;
    }
    if (error instanceof SecretBrokerError) {
      sendJson(response, error.statusCode, { error: error.message }, noStoreHeaders());
      return;
    }
    if (error instanceof HttpError) {
      sendJson(response, error.statusCode, { error: error.message }, /^\/api\/(secrets|interactions)\//.test(request.url ?? "") ? noStoreHeaders() : {});
      return;
    }
    if (error instanceof PluginTransactionError) {
      sendJson(response, 500, { error: error.message, transaction: error.transaction });
      return;
    }
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : String(error)
    }, /^\/api\/(secrets|interactions)\//.test(request.url ?? "") ? noStoreHeaders() : {});
  }
});

try {
  await cleanupOrphanedMcpWorkers();
} catch (error) {
  console.warn(`[Pinory] MCP orphan cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
}

server.on("upgrade", (request, socket, head) => {
  if (shuttingDown) { socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n"); return; }
  rejectDisallowedWebUpgrade(request, socket, webAccess);
  if (socket.destroyed) return;
  const identity = ownerAuth.authenticate(request);
  if (!identity) { socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return; }
  ownerAuth.track(identity, socket);
  withRequestIdentity({ ...identity, ownerSessionId: identity.sessionId }, () => {
    if (!upgradeAppEvents(request, socket, head)
      && !upgradeExtensionBusiness(request, socket, head, { findProject, authenticated: request => Boolean(ownerAuth.authenticate(request)) })) socket.destroy();
  });
});
server.listen(port, host, () => {
  console.log(`Pinory server listening on http://${host}:${port}`);
  if (!ownerAuth.identity.initialized) console.log(`[Pinory] 请设置本机所有者。远程初始化码保存在 ${join(hostStateDir, "owner-setup-code")}`);
  else startOwnerServices();
});

function startOwnerServices(): void {
  if (shuttingDown || backgroundStarted || !ownerAuth.identity.initialized) return;
  backgroundStarted = true;
  ownerServicesStart = withRequestIdentity(ownerAuth.identity.ownerIdentity(), async () => {
    scheduleWslEnginePrewarm();
    await (await import("../core/extension-background.ts")).startExtensionBackground();
    if (!shuttingDown) scheduleStartupProjectPluginServices();
  }).catch(error => { backgroundStarted = false; console.warn("Background scheduling unavailable", error); });
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

function scheduleWslEnginePrewarm(): void {
  if (process.platform !== "win32" || !listProjects().some(project => project.executionMode === "project-isolated")) return;
  const timer = setTimeout(() => {
    if (shuttingDown) return;
    wslPrewarm = import("../core/security/sandbox/wsl-engine.ts")
      .then(module => shuttingDown ? false : module.prewarmWslEngine())
      .then(warmed => { if (warmed) console.info("[Pinory] WSL Docker engine is warm for isolated projects"); })
      .catch(error => console.info(`[Pinory] WSL Docker prewarm skipped: ${error instanceof Error ? error.message : String(error)}`));
  }, 0);
  timer.unref();
}

function scheduleRuntimePreload(delayMs = runtimePreloadDelayMs): void {
  if (shuttingDown || runtimePreloadScheduled) return;
  runtimePreloadScheduled = true;
  const timer = setTimeout(() => {
    if (!shuttingDown) preloadRuntime();
  }, delayMs);
  timer.unref();
}

function scheduleStartupProjectPluginServices(): void {
  const timer = setTimeout(() => {
    if (shuttingDown) return;
    void preloadFoundationReady()
      .catch(() => {})
      .then(() => { if (!shuttingDown) scheduleProjectPluginServicesReconcile(listProjects(), "startup"); });
  }, projectPluginStartupDelayMs);
  timer.unref();
}

async function destroyAllRpcSessions(): Promise<void> {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return;
  const { destroyAllRpcSessions: destroySessions } = await managerPromise;
  await destroySessions();
}

async function invalidateRpcSessions(): Promise<void> {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return;
  const { invalidateRpcSessions: invalidateSessions } = await managerPromise;
  await invalidateSessions();
}

/** Stop idle project services only after submitted work has drained at the gate. */
async function quiesceProjectExecutionServices(projectDir: string, options: {
  closing?: boolean;
  retireActiveContainer?: boolean;
  preservePendingStarts?: boolean;
} = {}): Promise<void> {
  const { closing = false, retireActiveContainer = false, preservePendingStarts = false } = options;
  if (closing) clearFileHandoffs(projectDir);
  if (preservePendingStarts) await suspendProjectAppRuntimes(projectDir);
  else invalidateAppConnections(undefined, projectDir);
  await invalidateSharedMcpRuntimesForScope(pathKey(projectDir), { preservePendingStarts });
  await stopBrowserServices(projectDir, preservePendingStarts);
  await stopProjectPluginServicesForProject(projectDir, "reload", { preservePendingStarts });
  await disposeExtensionModules(undefined, projectDir, { preservePendingStarts });
  await invalidateRpcSessionsForProject(projectDir);
  await stopManagedExecutions(projectDir, { preservePendingStarts });
  // Retire only this process's active generation. A retained container is
  // checked against the new boundary when acquired; saving settings must not
  // start an engine merely to inspect a project that has never used Docker.
  if (retireActiveContainer) await projectContainers.closeProject(projectDir);
}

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
  const project = listProjects().find(item => pathKey(item.path) === pathKey(projectDir));
  if (project) scheduleProjectPluginServicesReconcile([project], "reload");
});

async function invalidateRpcSessionsForProject(projectDir: string): Promise<void> {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return;
  const { invalidateRpcSessionsForCwd: invalidateSessions } = await managerPromise;
  await invalidateSessions(projectDir);
}

async function applyModelConfigChange(before: ReturnType<typeof readModelsConfig>, after: ReturnType<typeof readModelsConfig>, projectDir?: string) {
  const { classifyModelConfigChange } = await import('../core/model-config-changes.ts');
  const change = classifyModelConfigChange(before, after);
  const managerPromise = loadedRpcManager();
  if (managerPromise) {
    const { applyRpcModelConfigChange } = await managerPromise;
    await applyRpcModelConfigChange(change, projectDir);
  }
  return change.runtimeProviders.length ? 'affected' : change.metadataProviders.length ? 'metadata' : 'none';
}

async function resolveSessionPath(sessionId: string, projectDir: string): Promise<string | null> {
  const { resolveSessionPath: resolvePath } = await loadSessionReader();
  return resolvePath(sessionId, projectDir);
}

async function getLoadedRpcSession(sessionId: string) {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return undefined;
  const { getRpcSession: readRpcSession } = await managerPromise;
  return readRpcSession(sessionId);
}

function assertProjectManagementAllowed(permissionProjectId?: string): void {
  if (workspaceShellPolicy().projectNavigation !== "local-picker") throw new HttpError(403, "项目由部署管理端分配。");
  const projectDir = currentSecurityContext()?.projectDir
    ?? (permissionProjectId ? findProject(permissionProjectId)?.path : undefined);
  if (!projectDir) throw new HttpError(400, "项目管理需要有效的当前权限项目。");
  try { assertResourceScopeAllowed(projectDir, "global", "新建和删除项目"); }
  catch (error) { throw new HttpError(403, error instanceof Error ? error.message : String(error)); }
}

async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const pathname = url.pathname;

  // The private worker channel has its own direct-loopback and runtime-token checks.
  if (pathname.startsWith("/api/_secret-broker/")) {
    if (!isDirectLoopbackRequest(request)) {
      sendJson(response, 403, { error: "Secret broker only accepts direct loopback connections" }, noStoreHeaders());
      return;
    }
    await handleSecretBrokerWorkerRequest(request, response, pathname);
    return;
  }

  if (rejectDisallowedWebHost(request, response, webAccess)) return;
  if (await handleLaunchMetadata({ request, response, url, findProject: id => listProjects().find(project => project.id === id) })) return;

  // Opaque App frames can load their assets, but cannot call host APIs directly.
  if (request.headers.origin === "null" && pathname.startsWith("/api/") && !isAppSandboxPath(pathname)) {
    sendJson(response, 403, { error: "App frames must use the host adapter" }); return;
  }

  if (await ownerAuth.handle(request, response, pathname)) return;
  const ownerSession = ownerAuth.authenticate(request);
  if (requiresApiAuthentication(pathname) && !ownerSession) {
    sendJson(response, 401, { error: "Unauthorized", authRequired: true });
    return;
  }
  if (ownerSession) ownerAuth.track(ownerSession, response);

  const project = findProject(url.searchParams.get("projectId") ?? "");
  if (project && /^\/api\/(?:sessions(?:\/|$)|agent\/)/.test(pathname)) {
    await inProjectAgent(project.path, url.searchParams.get("agentId") ?? undefined, () => authenticatedRoute(request, response, url));
  } else await authenticatedRoute(request, response, url);
}

async function authenticatedRoute(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const pathname = url.pathname;
  if (await handleProjectAgentsApi(request, response, url, { readBody: readJsonBody, send: sendJson })) return;

  if (pathname === "/api/health" && request.method === "GET") {
    sendJson(response, 200, await getHealth());
    return;
  }

  if (["/api/workspace", "/api/workspace/tasks"].includes(pathname)) {
    await (await import("./workspace-api.ts")).handleWorkspaceApi(request, response, url);
    return;
  }

  if (pathname === "/api/bootstrap" && request.method === "GET") {
    const projects = listProjects();
    const requestedProjectId = url.searchParams.get("projectId");
    const activeProject = requestedProjectId
      ? projects.find(project => project.id === requestedProjectId)
      : projects[0];
    if (requestedProjectId && !activeProject) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const health = await getHealth();
    const agents = activeProject ? listProjectAgents(activeProject.path) : [];
    const requestedAgentId = url.searchParams.get("agentId");
    if (requestedAgentId && !agents.some(agent => agent.id === requestedAgentId)) throw new HttpError(404, "Agent 不存在或已删除");
    const activeAgentId = agents.find(agent => agent.id === requestedAgentId)?.id ?? agents.find(agent => agent.isDefault)?.id;
    const sessions = activeProject ? inProjectAgent(activeProject.path, activeAgentId, () => listSessions(activeProject.id)) : [];
    const files = activeProject ? listProjectFiles(activeProject.id) : [];
    if (activeProject) scheduleProjectEntryServices(activeProject, "startup");
    const messagePage = createMessagePage([], undefined, defaultMessageLimit, maxMessageLimit);
    const bootstrap: BootstrapResponse = { health, projects, projectId: activeProject?.id ?? "", sessions, files, messages: messagePage.messages, messagePage };
    const database = controlPlane().database;
    if (!database.sql.prepare("SELECT 1 FROM metadata WHERE key='control_verified'").get()) {
      database.checkIntegrity();
      database.sql.exec("INSERT INTO metadata VALUES ('control_verified','1') ON CONFLICT(key) DO NOTHING");
    }
    sendJson(response, 200, { ...bootstrap, agents, agentId: activeAgentId, shellPolicy: workspaceShellPolicy() });
    scheduleRuntimePreload();
    return;
  }

  if (pathname === "/api/secrets/providers" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" }, noStoreHeaders());
      return;
    }
    sendJson(response, 200, { providers: await secretProviderRegistry.statuses(project.path) }, noStoreHeaders());
    return;
  }

  if (pathname === "/api/secrets/provider/manage" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" }, noStoreHeaders());
      return;
    }
    try {
      const method = readString(body, "method");
      const providerName = readString(body, "provider").trim().toLowerCase();
      const result = await secretProviderRegistry.manage(
        project.path,
        providerName,
        method,
        readOptionalJsonObject(body, "payload") ?? {}
      );
      sendJson(response, 200, result, noStoreHeaders());
    } catch {
      sendJson(response, 400, { error: "Secret provider request failed" }, noStoreHeaders());
    }
    return;
  }

  if (pathname === "/api/interactions/pending" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    sendJson(response, project ? 200 : 404, project ? { requests: userInputs.list(project.id) } : { error: "Project not found" }, noStoreHeaders());
    return;
  }
  const inputMatch = pathname.match(/^\/api\/interactions\/pending\/([^/]+)\/(submit|cancel)$/);
  if (inputMatch && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) { sendJson(response, 404, { error: "Project not found" }, noStoreHeaders()); return; }
    try {
      const id = decodeURIComponent(inputMatch[1]!);
      if (inputMatch[2] === "submit") userInputs.submit(project.id, id, body.values);
      else userInputs.deny(project.id, id);
      sendJson(response, 200, { success: true }, noStoreHeaders());
    } catch (error) {
      sendJson(response, error instanceof UserWaitError ? 410 : 400, { error: error instanceof UserWaitError ? error.message : "请检查必填项和输入长度。" }, noStoreHeaders());
    }
    return;
  }

  if (pathname === "/api/secrets/pending" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" }, noStoreHeaders());
      return;
    }
    const requests = [...secretBroker().listPending(project.id).map(item => ({ ...item, kind: "use" })), ...secretUnlocks().listPending(project.id)]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    sendJson(response, 200, { requests }, noStoreHeaders());
    return;
  }

  const secretConfirmationMatch = pathname.match(/^\/api\/secrets\/pending\/([^/]+)\/(confirm|deny)$/);
  if (secretConfirmationMatch && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" }, noStoreHeaders());
      return;
    }
    const requestId = decodeURIComponent(secretConfirmationMatch[1]!);
    if (secretUnlocks().has(project.id, requestId)) {
      try {
        if (secretConfirmationMatch[2] === "confirm") await secretUnlocks().confirm(project.id, requestId, readOptionalString(body, "password") ?? "");
        else secretUnlocks().deny(project.id, requestId);
      } catch (error) {
        throw new HttpError(error instanceof SecretUnlockError ? 410 : 400, error instanceof SecretUnlockError ? error.message : "保险库解锁失败，请检查主密码。");
      }
      sendJson(response, 200, { success: true }, noStoreHeaders());
      return;
    }
    const fields = body.fields;
    if (fields !== undefined && (!Array.isArray(fields) || !fields.length || fields.length > 2 || fields.some(field => field !== "secret" && field !== "username"))) {
      sendJson(response, 400, { error: "fields 必须是待批准的凭据字段" }); return;
    }
    if (secretConfirmationMatch[2] === "confirm") {
      const pending = secretBroker().getPending(project.id, requestId);
      const scope = readOptionalString(body, "scope") ?? "once";
      if (scope !== "once" && scope !== "task" && scope !== "project") throw new HttpError(400, "无效的凭据授权范围");
      if (scope === "task" && !pending.taskId) throw new HttpError(400, "当前请求没有任务上下文");
      const status = await secretProviderRegistry.approvalStatus(project.path, pending.secretRef);
      if (status.requiresUnlock) {
        const password = readOptionalString(body, "password");
        if (!password) throw new HttpError(400, "请输入保险库主密码。");
        try {
          await secretProviderRegistry.unlockForApproval(project.path, pending.secretRef, password);
        } catch {
          throw new HttpError(400, "保险库解锁失败，请检查主密码。");
        }
      }
      sendJson(response, 200, { request: body.remember===true?secretBroker().setPermission(project.id,requestId,true):secretBroker().confirm(project.id, requestId, scope, fields as Array<"secret" | "username"> | undefined) }, noStoreHeaders());
      return;
    }
    if(body.remember===true)secretBroker().setPermission(project.id,requestId,false);
    else secretBroker().deny(project.id, requestId, fields as Array<"secret" | "username"> | undefined);
    sendJson(response, 200, { success: true }, noStoreHeaders());
    return;
  }

  if (pathname === "/api/agent/new" && request.method === "POST") {
    await handleNewAgentSession(request, response);
    return;
  }

  const agentSessionEventMatch = pathname.match(/^\/api\/agent\/([^/]+)\/events$/);
  if (agentSessionEventMatch && request.method === "GET") {
    await handleAgentSessionEvents(decodeURIComponent(agentSessionEventMatch[1]), request, response, url);
    return;
  }

  const agentSessionMatch = pathname.match(/^\/api\/agent\/([^/]+)$/);
  if (agentSessionMatch && (request.method === "GET" || request.method === "POST")) {
    await handleAgentSessionRequest(request, response, decodeURIComponent(agentSessionMatch[1]), url);
    return;
  }

  if (pathname === "/api/projects" && request.method === "GET") {
    sendJson(response, 200, { projects: listProjects() });
    return;
  }

  if (pathname === "/api/default-cwd" && request.method === "POST") {
    const body = await readJsonBody(request);
    assertProjectManagementAllowed(readOptionalString(body, "permissionProjectId"));
    sendJson(response, 200, { cwd: createDefaultCwd(), home: appHomeDir });
    return;
  }

  if (pathname === "/api/cwd/validate" && request.method === "POST") {
    const body = await readJsonBody(request);
    const cwd = readString(body, "cwd").trim();
    if (!cwd) {
      sendJson(response, 400, { error: "Invalid request" });
      return;
    }
    const normalizedCwd = normalizeCwd(cwd);
    try {
      const stats = statSync(normalizedCwd);
      if (!stats.isDirectory()) {
        sendJson(response, 400, { error: "Invalid request" });
        return;
      }
    } catch {
      sendJson(response, 400, { error: "Invalid request" });
      return;
    }
    sendJson(response, 200, { success: true, cwd: normalizedCwd });
    return;
  }

  if (pathname === "/api/projects" && request.method === "POST") {
    const body = await readJsonBody(request);
    assertProjectManagementAllowed(readOptionalString(body, "permissionProjectId"));
    const project = addProject(readString(body, "path"), readOptionalString(body, "name"));
    scheduleProjectPluginServicesReconcile([project], "reload");
    sendJson(response, 200, { project });
    return;
  }

  if (pathname === "/api/project-name" && request.method === "POST") {
    const body = await readJsonBody(request);
    assertProjectManagementAllowed(readOptionalString(body, "permissionProjectId"));
    const projectId = readString(body, "projectId");
    const projects = renameProject(projectId, readString(body, "name"));
    await invalidateRpcSessions();
    sendJson(response, 200, { projects });
    return;
  }

  if (pathname === "/api/project-delete" && request.method === "POST") {
    const body = await readJsonBody(request);
    const mode = readOptionalString(body, "mode");
    if (mode !== "keepData" && mode !== "deleteData") {
      sendJson(response, 400, { error: "mode 必须是 keepData 或 deleteData" });
      return;
    }
    const projectId = readString(body, "projectId");
    const target = findProject(projectId);
    if (!target) throw new HttpError(404, "项目不存在。");
    assertProjectManagementAllowed(readOptionalString(body, "permissionProjectId"));
    const transition = beginProjectTransition(target.path);
    try {
      await transition.ready;
      // Keep new work queued through resource removal and registry deletion.
      // Quiescing alone is not the end of the project's teardown boundary.
      await quiesceProjectExecutionServices(target.path, { closing: true });
      await projectContainers.removeProject(target.path);
      await destroyAllRpcSessions();
      await flushSecurityAuditLogs();
      const projects = deleteProject(projectId, mode);
      scheduleProjectPluginServicesReconcile(projects, "reload");
      sendJson(response, 200, { projects });
    } finally { transition.release(); }
    return;
  }

  if (await handleAttachmentApi({ request, response, url, findProject })) return;
  if (pathname === "/api/file-associations") {
    if (request.method === "GET") {
      const associations = readFileAssociations(), project = findProject(url.searchParams.get("projectId") ?? "");
      const available = project ? discoverApps(project.path).filter(app => app.enabled && app.available) : [];
      const candidates = Object.fromEntries(Object.keys(associations).map(type => {
        const name = type.startsWith(".") ? "file" + type : type.startsWith("name:") ? type.slice(5) : "file";
        const mimeType = type.includes("/") ? type : contentType(name).split(";")[0]!;
        return [type, available.filter(app => appOpensFile(app, { name, mimeType, type: type === "inode/directory" ? "folder" : "file" })).map(app => app.key)];
      }));
      sendJson(response, 200, { associations, candidates });
    }
    else if (request.method === "PATCH") sendJson(response, 200, { associations: updateFileAssociations((await readJsonBody(request)).patch) });
    else throw new HttpError(405, "Method not allowed");
    return;
  }
  if (await handleSpeechApi({ request, response, url, findProject })) return;

  if (pathname === "/api/project-files" && request.method === "GET") {
    sendJson(response, 200, { files: listProjectFiles(url.searchParams.get("projectId") ?? "") });
    return;
  }

  const secretPendingMatch = pathname.match(/^\/api\/secrets\/pending\/([^/]+)$/);
  if (secretPendingMatch && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) throw new HttpError(404, "Project not found");
    if (secretUnlocks().has(project.id, decodeURIComponent(secretPendingMatch[1]!))) {
      try {
        const pending = secretUnlocks().get(project.id, decodeURIComponent(secretPendingMatch[1]!));
        sendJson(response, 200, { request: pending, providerStatus: { requiresUnlock: true, label: pending.label } }, noStoreHeaders());
      } catch { throw new HttpError(410, "凭据解锁请求已结束。"); }
      return;
    }
    const pending = secretBroker().getPending(project.id, decodeURIComponent(secretPendingMatch[1]!));
    const providerStatus = await secretProviderRegistry.approvalStatus(project.path, pending.secretRef);
    sendJson(response, 200, { request: { ...pending, kind: "use" }, providerStatus }, noStoreHeaders());
    return;
  }

  if (pathname === "/api/review" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    const sessionPath = sessionId ? await resolveSessionPath(sessionId, project.path) : null;
    const sessionInfo = sessionPath ? readSessionFileInfo(sessionPath) : undefined;
    const projectSessionPath = sessionPath && sessionInfo?.cwd && pathKey(sessionInfo.cwd) === pathKey(project.path)
      ? sessionPath
      : null;
    let turn = emptyTurnReview(sessionId);
    if (projectSessionPath) {
      try {
        turn = readLatestTurnReview(project.path, sessionId, projectSessionPath);
      } catch (error) {
        turn = { ...turn, error: error instanceof Error ? error.message : String(error) };
      }
    }
    sendJson(response, 200, { ...await readGitReviewSummary(project.path), turn });
    return;
  }

  if (pathname === "/api/review/turn-diff" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    const sessionPath = sessionId ? await resolveSessionPath(sessionId, project.path) : null;
    const sessionInfo = sessionPath ? readSessionFileInfo(sessionPath) : undefined;
    if (!sessionPath || !sessionInfo?.cwd || pathKey(sessionInfo.cwd) !== pathKey(project.path)) {
      sendJson(response, 404, { error: "Session not found in project" });
      return;
    }
    try {
      sendJson(response, 200, readLatestTurnReviewDiff(
        project.path,
        sessionId,
        sessionPath,
        url.searchParams.get("path") ?? ""
      ));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (pathname === "/api/review/diff" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    try {
      sendJson(response, 200, await readGitReviewDiff(project.path, url.searchParams.get("path") ?? ""));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (pathname === "/api/review/action" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const action = readOptionalString(body, "action");
    if (action !== "stage" && action !== "unstage" && action !== "revert") {
      sendJson(response, 400, { error: "Invalid Git review action" });
      return;
    }
    try {
      const path = readOptionalString(body, "path");
      sendJson(response, 200, await applyGitReviewAction(project.path, action as GitReviewAction, path));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (pathname === "/api/resources" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    sendJson(response, 200, { resources: project ? await listResources(project.path) : [] });
    return;
  }


  if (pathname === "/api/resources/import/preview" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    let preview: ReturnType<typeof previewResourceImport>;
    try {
      preview = previewResourceImport({
        kind: readResourceImportKind(body),
        scope: readResourceImportScope(body),
        sourcePath: readString(body, "sourcePath"),
        projectDir: project.path
      });
    } catch (error) {
      sendJson(response, 400, { error: `导入包校验失败：${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    sendJson(response, 200, {
      preview
    });
    return;
  }

  if (pathname === "/api/resources/import/apply" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const importOptions = {
      kind: readResourceImportKind(body),
      scope: readResourceImportScope(body),
      sourcePath: readString(body, "sourcePath"),
      projectDir: project.path
    };
    let applied;
    try {
      applied = await importManagedResource({
        ...importOptions,
        overwrite: readOptionalBoolean(body, "overwrite") ?? false
      });
    } catch (error) {
      if (error instanceof PluginTransactionError) {
        sendJson(response, 500, { error: error.message, transaction: error.transaction });
        return;
      }
      throw error;
    }
    sendJson(response, 200, {
      preview: applied.preview,
      transaction: applied.transaction,
      mcpToolCache: applied.mcpToolCache,
      resources: await listResources(project.path),
      skills: await listSkills(project.path)
    });
    return;
  }

  if (pathname === "/api/skills" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    sendJson(response, 200, { skills: project ? await listSkills(project.path) : [] });
    return;
  }

  if (pathname === "/api/capabilities" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const capabilities = await listCapabilities(project.path);
    sendJson(response, 200, { capabilities: capabilities.map(publicCapability) });
    return;
  }

  if (pathname === "/api/capabilities/prepare" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const agentId = resolveProjectAgent(project.path, typeof body.agentId === "string" ? body.agentId : undefined).agentId;
    const capabilityIds = [...new Set(readStringArray(body, "capabilityIds"))];
    if (capabilityIds.length === 0 || capabilityIds.length > 8) {
      sendJson(response, 400, { error: "每次发送可选择 1 到 8 个 Skill 或能力" });
      return;
    }
    let catalog = await listCapabilities(project.path, agentId);
    let selected = selectCapabilities(catalog, capabilityIds);
    if (!selected) {
      sendJson(response, 404, { error: "所选 Skill 或能力不存在" });
      return;
    }
    const unavailable = selected.find((item) => item.availability === "unavailable");
    if (unavailable) {
      sendJson(response, 409, { error: `能力不可用：${unavailable.label}` });
      return;
    }

    const enabledPluginIds = new Set<string>();
    const enabledPluginPaths = new Set<string>();
    for (const capability of selected) {
      if (!capability.pluginId || capability.pluginEnabled !== false) continue;
      if (!capability.pluginPath) {
        sendJson(response, 409, { error: `能力所属插件不可用：${capability.label}` });
        return;
      }
      const pluginPathKey = pathKey(capability.pluginPath);
      if (enabledPluginPaths.has(pluginPathKey)) continue;
      updateExtensionEnabled({
        path: capability.pluginPath,
        enabled: true,
        targetScope: "project",
        projectDir: project.path
      });
      enabledPluginPaths.add(pluginPathKey);
      enabledPluginIds.add(capability.pluginId);
    }

    if (enabledPluginPaths.size > 0) {
      catalog = await listCapabilities(project.path, agentId);
      selected = selectCapabilities(catalog, capabilityIds);
      if (!selected) {
        sendJson(response, 409, { error: "插件启用后无法重新解析所选能力" });
        return;
      }
      await invalidateRpcSessionsForProject(project.path);
      scheduleProjectEntryServices(project, "reload");
    }

    const metadataPaths = [...new Set(selected
      .filter((item) => item.pendingToolMetadata)
      .map((item) => item.pluginPath)
      .filter((item): item is string => Boolean(item)))];
    let refreshedMetadata = false;
    if (metadataPaths.length > 0) {
      const refreshResults = await refreshProjectMcpToolCaches(project.path, metadataPaths, false);
      const failed = refreshResults.filter((item) => !item.success && !item.stale);
      if (failed.length > 0) {
        sendJson(response, 409, {
          error: `加载 MCP 工具元数据失败：${failed.map((item) => `${item.pluginId}/${item.serverName}: ${item.error ?? "unknown error"}`).join("; ")}`
        });
        return;
      }
      refreshedMetadata = refreshResults.some((item) => item.success && !item.skipped);
      catalog = await listCapabilities(project.path, agentId);
      selected = selectCapabilities(catalog, capabilityIds);
      if (!selected) {
        sendJson(response, 409, { error: "MCP 工具元数据加载后无法重新解析所选能力" });
        return;
      }
    }

    const unresolved = selected.find((item) => item.availability === "unavailable"
      || item.pendingToolMetadata
      || (item.requiresTools && item.toolNames.length === 0 && !item.usesDeferredToolSearch));
    if (unresolved) {
      sendJson(response, 409, { error: `能力缺少可用工具：${unresolved.label}` });
      return;
    }

    if (enabledPluginPaths.size === 0 && refreshedMetadata) {
      await invalidateRpcSessionsForProject(project.path);
      scheduleProjectEntryServices(project, "reload");
    }

    sendJson(response, 200, {
      capabilities: selected.map((capability) => ({
        ...publicCapability(capability),
        ...(capability.pluginId ? { pluginEnabled: true } : {}),
        toolNames: capability.toolNames
      })),
      enabledPluginIds: [...enabledPluginIds]
    });
    return;
  }

  if (pathname === "/api/skills" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const id = readString(body, "skillId");
    const skill = (await loadProjectSkills(project.path)).find(item => skillUiId(item.filePath, item.name) === id);
    if (!skill) throw new HttpError(404, "Skill not found");
    updateSkillModelInvocation(skill.filePath, readBoolean(body, "disableModelInvocation"));
    sendJson(response, 200, { success: true });
    return;
  }

  if (pathname === "/api/extensions" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const extensionChanges = readExtensionChanges(body);
    const extensionConfigPatches = readExtensionConfigPatches(body);
    const backgroundChanges = readExtensionBackgroundChanges(body);
    const shouldReload = readOptionalBoolean(body, "reload") === true;
    const reloadPaths = readOptionalStringArray(body, "reloadPaths") ?? [];
    for (const path of reloadPaths) assertExtensionScopeWritable(path, project.path, "project");
    const changedPluginsByPath = new Map<string, { id: string; path: string; scope: ResourceImportScope }>();
    for (const mutation of [...extensionChanges, ...extensionConfigPatches]) {
      const key = pathKey(mutation.path);
      const existing = changedPluginsByPath.get(key);
      changedPluginsByPath.set(key, {
        id: existing?.id ?? readPluginManifest(mutation.path).id,
        path: mutation.path,
        scope: existing?.scope === "global" || mutation.targetScope === "global" ? "global" : "project"
      });
    }
    const changedPlugins = [...changedPluginsByPath.values()];
    for (const plugin of changedPlugins) {
      await stopExtensionResourcesForMutation(project.path, plugin.scope, plugin.id, plugin.path);
    }
    for (const change of extensionChanges) {
      updateExtensionEnabled({
        path: change.path,
        enabled: change.enabled,
        targetScope: change.targetScope,
        projectDir: project.path
      });
    }
    for (const patch of extensionConfigPatches) {
      updateExtensionConfig({
        path: patch.path,
        config: patch.config,
        targetScope: patch.targetScope,
        projectDir: project.path
      });
    }
    for (const change of backgroundChanges) {
      assertExtensionScopeWritable(change.path, project.path, change.targetScope);
      const manifest = readPluginManifest(change.path);
      if (!Object.keys(manifest.projectServices).length) throw new Error("插件没有声明后台入口");
      const file = join(change.targetScope === "global" ? agentDir : join(project.path, ".pi"), "settings.json");
      const settings = readSettingsRecord(file);
      setExtensionEntry(settings, "plugins", manifest.id, { backgroundEnabled: change.backgroundEnabled });
      writeJsonAtomic(file, settings);
      await refreshBackgroundSetting(project.path, change.targetScope, manifest.id, "plugin");
    }
    const mcpToolCache: Awaited<ReturnType<typeof refreshProjectMcpToolCaches>> = [];
    for (const plugin of changedPlugins) {
      mcpToolCache.push(...await refreshExtensionAfterMutation(project.path, plugin.scope, plugin.id, plugin.path));
    }
    if (changedPlugins.length === 0 && shouldReload) {
      if (reloadPaths.length) mcpToolCache.push(...await refreshProjectMcpToolCaches(project.path, reloadPaths));
      await invalidateRpcSessionsForProject(project.path);
      await reconcileProjectPluginServices([project], "reload");
      scheduleProjectEntryServices(project, "reload");
    }
    sendJson(response, 200, { resources: await listResources(project.path), mcpToolCache, reloaded: shouldReload || changedPlugins.length > 0 });
    return;
  }

  if (pathname === "/api/extensions/config-panel" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    sendExtensionConfigPanel({
      projectDir: project.path,
      extensionPath: url.searchParams.get("path") ?? ""
    }, response);
    return;
  }

  if (pathname === "/api/extensions/config-panel/rpc" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const result = await runExtensionConfigPanelRpc({
      projectDir: project.path,
      extensionPath: readString(body, "path"),
      method: readString(body, "method"),
      payload: readOptionalJsonObject(body, "payload") ?? {}
    });
    sendJson(response, 200, result as JsonValue);
    return;
  }

  if (pathname === "/api/mcp-tools/refresh" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const mcpToolCache = await forceRefreshProjectMcpToolCaches(project.path);
    await invalidateRpcSessionsForProject(project.path);
    sendJson(response, 200, { mcpToolCache, resources: await listResources(project.path) });
    return;
  }

  const extensionHttp = pathname.match(/^\/api\/extensions\/http\/(app|plugin)\/([^/]+)\/([^/]+)\/([^/]+)(\/.*)?$/);
  if (extensionHttp) {
    const project = findProject(decodeURIComponent(extensionHttp[2]!));
    if (!project) { sendJson(response, 404, { error: "Project not found" }); return; }
    const lifetime = createRequestLifetime(request, response);
    try {
      await callExtensionHttpApi({ projectDir: project.path, extensionKind: extensionHttp[1] as "app" | "plugin",
        extensionId: decodeURIComponent(extensionHttp[3]!), apiId: decodeURIComponent(extensionHttp[4]!),
        request, response, url, businessPath: extensionHttp[5] ?? "/", signal: lifetime.signal });
    } catch (error) {
      if (!lifetime.timedOut) throw error;
      if (!response.headersSent && !response.destroyed) sendJson(response, 504, { error: "Extension HTTP request timed out" });
      else if (!response.destroyed) response.destroy();
    } finally { lifetime.dispose(); }
    return;
  }

  if (pathname === "/api/plugin-api" && request.method === "POST") {
    const body = await readJsonBody(request);
    const projectResolution = findRequestProject(body);
    if (!projectResolution.project) {
      const errorPayload: Record<string, JsonValue> = {
        error: projectResolution.error,
        availableProjects: projectResolution.availableProjects
      };
      if (projectResolution.projectId) errorPayload.projectId = projectResolution.projectId;
      if (projectResolution.cwd) errorPayload.cwd = projectResolution.cwd;
      sendJson(response, projectResolution.status, errorPayload);
      return;
    }
    const project = projectResolution.project;
    const result = await callExtensionServerApi({
      projectDir: project.path,
      extensionId: readString(body, "pluginId"),
      apiId: readString(body, "apiId"),
      extensionKind: body.extensionKind === "app" ? "app" : "plugin",
      body
    });
    sendJson(response, 200, result);
    return;
  }

  const uiPanelPathMatch = pathname.match(/^\/api\/extensions\/ui-panel\/(app|plugin)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)(?:\/(.*))?$/);
  if (uiPanelPathMatch && request.method === "GET") {
    const extensionKind = uiPanelPathMatch[1] as ExtensionKind;
    const projectId = decodeURIComponent(uiPanelPathMatch[2]);
    const sessionId = decodeURIComponent(uiPanelPathMatch[3]);
    const extensionId = decodeURIComponent(uiPanelPathMatch[4]);
    const panelId = decodeURIComponent(uiPanelPathMatch[5]);
    const assetPath = uiPanelPathMatch[6] ? decodeURIComponent(uiPanelPathMatch[6]) : "";
    const project = findProject(projectId);
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    await assertSessionBelongsToProject(project, sessionId);
    if (assetPath) {
      await sendExtensionUiPanelAsset({ projectDir: project.path, extensionId, extensionKind, panelId, assetPath }, response);
    } else {
      await sendExtensionUiPanel({ projectId: project.id, projectDir: project.path, extensionId, extensionKind, panelId, sessionId }, response);
    }
    return;
  }

  if (pathname === "/api/extensions/ui-panel/media" && request.method === "GET") {
    const projectId = readRequiredQueryString(url, "projectId");
    const project = findProject(projectId);
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const sessionId = readRequiredQueryString(url, "sessionId");
    await assertSessionBelongsToProject(project, sessionId);
    const mediaPath = url.searchParams.get("path") ?? undefined;
    if (!mediaPath) {
      throw new HttpError(400, "Extension media path is required");
    }
    const extensionKind = readRequiredQueryString(url, "extensionKind");
    if (extensionKind !== "app" && extensionKind !== "plugin") throw new HttpError(400, "Invalid extension kind");
    await sendExtensionUiPanelMedia({
      projectDir: project.path,
      extensionId: readRequiredQueryString(url, "extensionId"),
      extensionKind,
      panelId: readRequiredQueryString(url, "panelId"),
      sessionId,
      mediaPath
    }, response);
    return;
  }

  if (await handleResourceUninstallApi({ request, response, url, readBody: readJsonBody, findProject, listProjects,
    onChanged: async () => { await invalidateRpcSessions(); }
  })) return;

  if (pathname === "/api/mcp-workers" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    sendJson(response, 200, { workers: listMcpRuntimes(project ? { cwd: project.path } : undefined) });
    return;
  }

  if (pathname === "/api/skills/search" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendJson(response, 200, { results: await searchSkills(readString(body, "query"), readOptionalNumber(body, "limit") ?? 30) });
    return;
  }

  if (pathname === "/api/skills/install" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) throw new HttpError(404, "项目不存在。");
    const rawScope = readOptionalString(body, "scope") ?? "project";
    if (rawScope !== "project" && rawScope !== "global") throw new HttpError(400, "scope 必须是 project 或 global");
    assertResourceScopeAllowed(project.path, rawScope, "Skill 安装");
    await installSkill(readString(body, "package"), rawScope, project.path);
    sendJson(response, 200, { success: true });
    return;
  }

  if (pathname === "/api/config-summary" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    sendJson(response, 200, readConfigSummary(project?.path ?? appHomeDir));
    return;
  }

  if (pathname === "/api/ui-theme" && request.method === "GET") {
    const project = findProject(readRequiredQueryString(url, "projectId"));
    if (!project) throw new HttpError(404, "项目不存在。");
    const directories = { builtin: resourceThemesDir, global: join(agentDir, "themes"), project: join(project.path, ".pi", "themes"), agentDir };
    const selection = readUiThemeSelection(directories, project.path);
    if (url.searchParams.get("catalog") === "1") {
      sendJson(response, 200, { selection, catalog: listUiThemes(directories) });
    } else sendJson(response, 200, { selection });
    return;
  }

  if (pathname === "/api/ui-theme" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    if (Object.keys(body).some(key => !["projectId", "scope", "themeId"].includes(key))) throw new HttpError(400, "主题设置包含未知字段");
    const project = findProject(readString(body, "projectId"));
    if (!project) throw new HttpError(404, "项目不存在。");
    const scope = readString(body, "scope");
    if (scope !== "global" && scope !== "project") throw new HttpError(400, "scope 必须是 global 或 project");
    const themeId = body.themeId === null ? null : readString(body, "themeId");
    const directories = { builtin: resourceThemesDir, global: join(agentDir, "themes"), project: join(project.path, ".pi", "themes"), agentDir };
    const allowGlobal = readProjectRuntimeSettings(project.path).executionMode === "host-unrestricted";
    if (scope === "global" && !allowGlobal) throw new HttpError(403, "隔离项目只能修改当前项目主题。");
    try {
      const selection = writeUiThemeSelection({ directories, projectDir: project.path, scope, themeId, allowGlobal });
      sendJson(response, 200, { selection });
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    return;
  }

  if (pathname === "/api/project-runtime-settings" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    if (Object.keys(body).some(key => !["projectId", "executionMode", "approvalMode", "approvalTimeoutMs"].includes(key))) {
      sendJson(response, 400, { error: "项目执行设置包含未知字段" });
      return;
    }
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const executionMode = readOptionalString(body, "executionMode");
    if (executionMode !== undefined && !isExecutionMode(executionMode)) {
      sendJson(response, 400, { error: "executionMode 必须是 project-isolated 或 host-unrestricted" });
      return;
    }
    const approvalMode = readOptionalString(body, "approvalMode");
    if (approvalMode !== undefined && !isApprovalMode(approvalMode)) {
      sendJson(response, 400, { error: "approvalMode 必须是 smart、manual、off 或 trusted" });
      return;
    }
    const approvalTimeoutMs = readOptionalNumber(body, "approvalTimeoutMs");
    if (approvalTimeoutMs !== undefined && !isApprovalTimeoutMs(approvalTimeoutMs)) {
      sendJson(response, 400, { error: "approvalTimeoutMs 必须是 10000 到 300000 之间的整数" });
      return;
    }
    const previous = readProjectRuntimeSettings(project.path);
    const boundaryChanged = executionMode !== undefined && previous.executionMode !== executionMode;
    const transition = boundaryChanged ? beginProjectTransition(project.path) : undefined;
    let reloaded = false;
    try {
      if (transition) {
        await transition.ready;
        await quiesceProjectExecutionServices(project.path);
        if (previous.executionMode === "project-isolated") await projectContainers.stopProject(project.path);
      }
      const settings = writeProjectRuntimeSettings(project.path, { executionMode, approvalMode, approvalTimeoutMs });
      getSecurityRuntime(project.path, settings);
      if (settings.executionMode === "project-isolated") scheduleWslEnginePrewarm();
      if (previous.executionMode !== settings.executionMode) {
        scheduleProjectPluginServicesReconcile([project], "reload");
        reloaded = true;
      }
      sendJson(response, 200, settings);
    } finally {
      if (transition) {
        if (!reloaded) scheduleProjectPluginServicesReconcile([project], "reload");
        transition.release();
      }
    }
    return;
  }

  if (pathname === "/api/prompt-settings" && ["GET", "PATCH"].includes(request.method ?? "")) {
    const body = request.method === "PATCH" ? await readJsonBody(request) : undefined;
    const projectId = body ? readString(body, "projectId") : readRequiredQueryString(url, "projectId");
    const project = findProject(projectId);
    if (!project) throw new HttpError(404, "项目不存在。");
    const directories = { builtin: resourcePromptsDir, global: agentDir, project: join(project.path, ".pi") };
    const allowGlobal = readProjectRuntimeSettings(project.path).executionMode === "host-unrestricted";
    try {
      if (!body) sendJson(response, 200, { files: displayPromptSettingPaths(project.path, readPromptSettings(directories)) });
      else {
        const result = savePromptSettings(directories, body.changes, { allowGlobal });
        if (result.changed) {
          if (result.globalChanged) await invalidateRpcSessions();
          else await invalidateRpcSessionsForProject(project.path);
        }
        sendJson(response, 200, { files: displayPromptSettingPaths(project.path, result.files) });
      }
    } catch (error) {
      if (error instanceof PromptSettingsError) throw new HttpError(error.statusCode, error.message);
      throw error;
    }
    return;
  }

  if (pathname === "/api/prompt-files" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    sendJson(response, 200, { files: project ? readPromptFiles(project.path) : [] });
    return;
  }

  if (pathname === "/api/active-project" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    sendJson(response, 200, { project, cwd: project.path });
    return;
  }

  if (pathname === "/api/sessions" && request.method === "GET") {
    const projectId = url.searchParams.get("projectId") ?? "";
    const project = findProject(projectId);
    if (project) scheduleProjectEntryServices(project, "startup");
    sendJson(response, 200, { sessions: listSessions(projectId) });
    return;
  }

  if (pathname === "/api/sessions/import" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) throw new HttpError(404, "Project not found");
    try {
      const { importSessionJsonl } = await import("../core/session-transfer.ts");
      const result = importSessionJsonl(readString(body, "content"), project.path, projectSessionDir(project.path));
      const { cacheSessionPath } = await import("../core/session-reader.ts");
      cacheSessionPath(result.sessionId, result.sessionFile);
      sendJson(response, 200, { sessionId: result.sessionId });
    } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : "导入失败"); }
    return;
  }

  const sessionContextMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/context$/);
  if (sessionContextMatch && request.method === "GET") {
    await handleSessionContextRequest(request, url, response, decodeURIComponent(sessionContextMatch[1]));
    return;
  }

  const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (sessionMatch && (request.method === "GET" || request.method === "PATCH" || request.method === "DELETE")) {
    await handleSessionFileRequest(request, response, decodeURIComponent(sessionMatch[1]), url);
    return;
  }

  const sessionExportMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
  if (sessionExportMatch && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) throw new HttpError(404, "Project not found");
    await handleSessionExport(response, decodeURIComponent(sessionExportMatch[1]), project.path, url.searchParams.get("format") === "jsonl" ? "jsonl" : "html");
    return;
  }

  if (pathname === "/api/models" && request.method === "GET") {
    sendJson(response, 200, await readAvailableModels(findProjectOrDefault(url.searchParams.get("projectId"))?.path));
    return;
  }

  if (pathname === "/api/models-config" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    const scope = readModelConfigScope(url.searchParams.get("scope"));
    const config = withProjectCapabilityModelSettings(readModelsConfig(project?.path, scope), scope === "project" ? project?.path : undefined);
    try {
      const auth = await readModelsAuthState();
      const authByProvider = new Map(auth.providers.map((item) => [item.providerId, item]));
      sendJson(response, 200, {
        ...config,
        inputCounting: inputCountingStatuses(),
        providers: config.providers.map((provider) => ({ ...provider, auth: authByProvider.get(provider.name) }))
      });
    } catch {
      sendJson(response, 200, { ...config, inputCounting: inputCountingStatuses() });
    }
    return;
  }

  if (await handleAppApi({ request, response, url, findProject, readBody: readJsonBody,
    onAppStopping: async change => {
      if (change.backgroundOnly) return;
      await stopExtensionResourcesForMutation(change.projectDir, change.scope, change.packageId, change.path, "app");
    },
    onAppsChanged: async change => {
      if (change?.backgroundOnly) { await refreshBackgroundSetting(change.projectDir, change.scope, change.packageId, "app"); return; }
      if (change) await refreshExtensionAfterMutation(change.projectDir, change.scope, change.packageId, change.path, false, "app");
    },
    onResourcesChanged: async project => {
      await invalidateRpcSessionsForProject(project.path);
      invalidateAppConnections(undefined, project.path);
      const current = findProject(project.id);
      if (current) {
        await reconcileProjectPluginServices([current], "reload");
        scheduleProjectEntryServices(current, "reload");
      }
    }
  })) return;


  if (pathname === "/api/security/runner-status" && request.method === "GET") {
    sendJson(response, 200, runnerConfigurationStatus(), noStoreHeaders());
    return;
  }

  if (pathname === "/api/security/runner-config" && request.method === "POST") {
    try {
      const config = validateRunnerConfig(await readJsonBody(request));
      const previous = runnerConfigStore.read();
      if (JSON.stringify(previous) !== JSON.stringify(config)) {
        const projectBoundaryChanged = previous.runtime !== config.runtime || previous.image !== config.image
          || previous.network !== config.network || previous.wslDistribution !== config.wslDistribution;
        const workerPolicyChanged = projectBoundaryChanged || previous.backend !== config.backend
          || JSON.stringify(previous.dnsServers) !== JSON.stringify(config.dnsServers);
        const projects = workerPolicyChanged ? listProjects() : [];
        const transitions = projects.map(project => ({ project, transition: beginProjectTransition(project.path) }));
        try {
          await Promise.all(transitions.map(item => item.transition.ready));
          await Promise.all(projects.map(project => quiesceProjectExecutionServices(project.path, { retireActiveContainer: projectBoundaryChanged })));
          runnerConfigStore.save(config);
        } finally {
          if (workerPolicyChanged) scheduleProjectPluginServicesReconcile(projects, "reload");
          for (const item of transitions) item.transition.release();
        }
      } else {
        runnerConfigStore.save(config);
      }
      scheduleWslEnginePrewarm();
      sendJson(response, 200, runnerConfigurationStatus(), noStoreHeaders());
    } catch (error) { sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) }); }
    return;
  }

  if (pathname === "/api/security/runner-check" && request.method === "POST") {
    sendJson(response, 200, await checkSandboxRunner(), noStoreHeaders());
    return;
  }

  if (pathname === "/api/security/approvals" && request.method === "GET") {
    const requestedProjectId = url.searchParams.get("projectId");
    const project = requestedProjectId ? findProject(requestedProjectId) : listProjects()[0];
    if (requestedProjectId && !project) { sendJson(response, 404, { error: "Project not found" }); return; }
    const queue=project?getSecurityRuntime(project.path,readProjectRuntimeSettings(project.path)).approvals:undefined;
    sendJson(response, 200, { approvals: queue ? [...queue.list(),...queue.deferred()] : [] });
    return;
  }

  if (pathname === "/api/security/grants" && request.method === "GET") {
    const requestedProjectId = url.searchParams.get("projectId");
    const project = requestedProjectId ? findProject(requestedProjectId) : listProjects()[0];
    if (requestedProjectId && !project) { sendJson(response, 404, { error: "Project not found" }); return; }
    sendJson(response, 200, { grants: project ? getSecurityRuntime(project.path, readProjectRuntimeSettings(project.path)).broker.listGrants() : [] });
    return;
  }

  if (pathname === "/api/security/grants/revoke" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) { sendJson(response, 404, { error: "Project not found" }); return; }
    const ids = body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id => typeof id !== "string" || !id || id.length > 128)) {
      sendJson(response, 400, { error: "ids 必须是有效的授权 ID 列表" }); return;
    }
    const runtime = getSecurityRuntime(project.path);
    const revoked = [...new Set(ids as string[])].filter(id => runtime.broker.revokeGrant(id));
    if (revoked.length) invalidateBrowserViewers(project.path);
    sendJson(response, 200, { revoked });
    return;
  }

  const securityApprovalMatch = pathname.match(/^\/api\/security\/approvals\/([^/]+)$/);
  if (securityApprovalMatch && request.method === "POST") {
    const body = await readJsonBody(request);
    const requestedProjectId = readOptionalString(body, "projectId");
    const project = requestedProjectId ? findProject(requestedProjectId) : listProjects()[0];
    if (!project) { sendJson(response, 404, { error: "Project not found" }); return; }
    const runtime = getSecurityRuntime(project.path, readProjectRuntimeSettings(project.path));
    const action = readOptionalString(body, "action") ?? "deny";
    const approvalId = decodeURIComponent(securityApprovalMatch[1]);
    try {
      if(body.remember===true){
        if(action!=="approve"&&action!=="deny")throw new Error('action 必须是 approve 或 deny');
        decideExtensionPermission(project.path,approvalId,action==='approve');
        invalidateBrowserViewers(project.path);
        if(approvalId.startsWith('deferred-')&&action==='approve')await (await import('../core/extension-background.ts')).resumeExtensionPermissions(project.path);
        sendJson(response,200,{success:true});return;
      }
      if (action === "approve") {
        const scope = readOptionalString(body, "scope") ?? "once";
        if (scope !== "once" && scope !== "session" && scope !== "task" && scope !== "project") {
          sendJson(response, 400, { error: "无效的授权范围" }); return;
        }
        const result = runtime.approvals.approve(approvalId, scope);
        if(approvalId.startsWith("deferred-")&&result.effect==="allow")await (await import("../core/extension-background.ts")).resumeExtensionPermissions(project.path);
        sendJson(response, 200, { result });
      } else if (action === "deny") {
        runtime.approvals.deny(approvalId);
        sendJson(response, 200, { success: true });
      } else {
        sendJson(response, 400, { error: "action 必须是 approve 或 deny" });
      }
    } catch (error) {
      sendJson(response, 409, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  const securityGrantMatch = pathname.match(/^\/api\/security\/grants\/([^/]+)$/);
  if (securityGrantMatch && request.method === "DELETE") {
    const requestedProjectId = url.searchParams.get("projectId");
    const project = requestedProjectId ? findProject(requestedProjectId) : listProjects()[0];
    if (!project) { sendJson(response, 404, { error: "Project not found" }); return; }
    const revoked = getSecurityRuntime(project.path, readProjectRuntimeSettings(project.path)).broker.revokeGrant(decodeURIComponent(securityGrantMatch[1]));
    if (revoked) invalidateBrowserViewers(project.path);
    sendJson(response, revoked ? 200 : 404, { revoked });
    return;
  }

  if (pathname === "/api/models-auth" && request.method === "GET") {
    sendJson(response, 200, await readModelsAuthState());
    return;
  }

  if (pathname === "/api/models-auth/login" && request.method === "POST") {
    const body = await readJsonBody(request);
    const operation = await startModelAuthLogin(readString(body, "providerId"));
    sendJson(response, 202, publicModelAuthOperation(operation));
    return;
  }

  const modelAuthOperationMatch = pathname.match(/^\/api\/models-auth\/login\/([^/]+)$/);
  if (modelAuthOperationMatch && request.method === "GET") {
    const operation = modelAuthOperations.get(decodeURIComponent(modelAuthOperationMatch[1]));
    if (!operation) {
      sendJson(response, 404, { error: "OAuth 登录任务不存在或已过期" });
      return;
    }
    sendJson(response, 200, publicModelAuthOperation(operation));
    return;
  }

  const modelAuthPromptMatch = pathname.match(/^\/api\/models-auth\/login\/([^/]+)\/prompt$/);
  if (modelAuthPromptMatch && request.method === "POST") {
    const operation = modelAuthOperations.get(decodeURIComponent(modelAuthPromptMatch[1]));
    if (!operation) {
      sendJson(response, 404, { error: "OAuth 登录任务不存在或已过期" });
      return;
    }
    if (operation.status !== "waiting_for_prompt" || !operation.promptResolve) {
      sendJson(response, 409, { error: "当前没有等待输入的 OAuth 步骤" });
      return;
    }
    const body = await readJsonBody(request);
    const value = readString(body, "value");
    const resolvePrompt = operation.promptResolve;
    operation.prompt = undefined;
    operation.promptResolve = undefined;
    operation.promptReject = undefined;
    operation.status = "running";
    resolvePrompt(value);
    sendJson(response, 200, publicModelAuthOperation(operation));
    return;
  }

  if (pathname === "/api/models-auth/logout" && request.method === "POST") {
    const body = await readJsonBody(request);
    const providerId = readString(body, "providerId");
    const runtime = await createModelRuntime();
    await runtime.logout(providerId);
    await invalidateRpcSessions();
    sendJson(response, 200, { success: true, auth: (await readModelsAuthState()).providers.find((item) => item.providerId === providerId) ?? null });
    return;
  }

  if (pathname === "/api/models-config/provider" && request.method === "POST") {
    const body = await readJsonBody(request);
    const target = resolveModelConfigTarget(body);
    const before = readModelsConfig(target.projectDir, target.scope);
    const config = saveProviderConfig({
      originalName: readOptionalString(body, "originalName"),
      name: readString(body, "name"),
      displayName: readOptionalString(body, "displayName"),
      profile: readOptionalString(body, "profile"),
      baseUrl: readString(body, "baseUrl"),
      api: readString(body, "api"),
      apiKey: readString(body, "apiKey"),
      authHeader: readOptionalBoolean(body, "authHeader"),
      supportsDeveloperRole: readOptionalBoolean(body, "supportsDeveloperRole"),
      ...(typeof body.developerRoleMode === "string" ? { developerRoleMode: readDeveloperRoleMode(body, "developerRoleMode") } : {}),
      models: readModelConfigModels(body, "models")
    }, target.path, target.projectDir);
    const updateScope = await applyModelConfigChange(before, config, target.projectDir);
    const auth = await readModelsAuthState().catch(() => ({ providers: [] }));
    const authByProvider = new Map(auth.providers.map((item) => [item.providerId, item]));
    sendJson(response, 200, { config: { ...config, providers: config.providers.map((provider) => ({ ...provider, auth: authByProvider.get(provider.name) })) }, updateScope });
    return;
  }

  if (pathname === "/api/models-config/provider" && request.method === "DELETE") {
    const body = await readJsonBody(request);
    const target = resolveModelConfigTarget(body);
    const before = readModelsConfig(target.projectDir, target.scope);
    const config = deleteProviderConfig(readString(body, "name"), target.path, target.projectDir);
    const updateScope = await applyModelConfigChange(before, config, target.projectDir);
    const auth = await readModelsAuthState().catch(() => ({ providers: [] }));
    const authByProvider = new Map(auth.providers.map((item) => [item.providerId, item]));
    sendJson(response, 200, { config: { ...config, providers: config.providers.map((provider) => ({ ...provider, auth: authByProvider.get(provider.name) })) }, updateScope });
    return;
  }

  if (pathname === "/api/models-config/capabilities" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    const target = resolveModelConfigTarget(body);
    const before = readModelsConfig(target.projectDir, target.scope);
    let capabilityModels: UiModelCapabilityGroups;
    try {
      capabilityModels = readCapabilityModelGroups(body, "capabilityModels");
      assertCapabilityModelProtocols(capabilityModels);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    const previousDisabled = target.scope === "project" && project ? readProjectRuntimeSettings(project.path).disabledCapabilityTools : [];
    const nextDisabled = readOptionalStringArray(body, "disabledCapabilityTools") ?? previousDisabled;
    if (Object.hasOwn(body, 'defaultChatModel')) {
      const value = body.defaultChatModel;
      if (value !== null && !isRecord(value)) throw new HttpError(400, '默认聊天模型格式无效');
      const provider = value === null ? '' : readString(value, 'provider');
      const modelId = value === null ? '' : readString(value, 'modelId');
      if ((provider || modelId) && !before.providers.some(item => item.name === provider && item.models.some(model => model.id === modelId))) throw new HttpError(400, '默认聊天模型必须是已保存的模型');
      if (provider !== (before.defaultChatModel?.provider ?? '') || modelId !== (before.defaultChatModel?.modelId ?? '')) saveDefaultChatModel(provider, modelId, target.scope === "project" ? target.projectDir : undefined);
    }
    const config = saveCapabilityModelsConfig({
      capabilityModels
    }, target.path, target.projectDir);
    const changedKinds = (Object.keys(capabilityModels) as UiModelCapabilityKind[]).filter(kind => Boolean(before.capabilityModels[kind].models.length) !== Boolean(config.capabilityModels[kind].models.length));
    const managerPromise = loadedRpcManager();
    if (changedKinds.length && managerPromise) {
      const { invalidateRpcSessionsForCapabilities } = await managerPromise;
      await invalidateRpcSessionsForCapabilities(changedKinds);
    }
    if (target.scope === "project" && project) {
      if (JSON.stringify([...previousDisabled].sort()) !== JSON.stringify([...nextDisabled].sort())) {
        writeProjectRuntimeSettings(project.path, { disabledCapabilityTools: nextDisabled });
        await invalidateRpcSessionsForProject(project.path);
      }
    }
    sendJson(response, 200, { config: withProjectCapabilityModelSettings(config, target.scope === "project" ? project?.path : undefined) });
    return;
  }

  if (pathname === "/api/models-config/fetch" && request.method === "POST") {
    const body = await readJsonBody(request);
    const catalog = await fetchProviderModelCatalog(
      readString(body, "baseUrl"),
      readOptionalString(body, "apiKey") ?? "",
      readOptionalString(body, "api") ?? "openai-completions"
    );
    sendJson(response, 200, catalog);
    return;
  }

  if (pathname === "/api/models-config/test" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendJson(response, 200, await testProviderModel({
      ...(body.testKind === 'generation' || body.testKind === 'tools' ? { testKind: body.testKind } : {}),
      provider: readOptionalString(body, "provider") ?? "pinory-model-test",
      profile: readOptionalString(body, "profile"),
      baseUrl: readString(body, "baseUrl"),
      apiKey: readOptionalString(body, "apiKey") ?? "",
      modelId: readString(body, "modelId"),
      api: readOptionalString(body, "api") ?? "openai-completions",
      authHeader: readOptionalBoolean(body, "authHeader") ?? false,
      strictTools: readOptionalBoolean(body, "strictTools") ?? false,
      developerRoleMode: readDeveloperRoleMode(body, "developerRoleMode"),
      maxTokensField: readMaxTokensField(body, "maxTokensField"),
      sessionAffinityFormat: readSessionAffinityFormat(body, "sessionAffinityFormat")
    }));
    return;
  }

  if (request.method === "GET") {
    serveStatic(request, pathname, response);
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

function resolveModelConfigTarget(body: Record<string, unknown>) {
  const project = findProjectOrDefault(readOptionalString(body, "projectId"));
  const scope = readModelConfigScope(body.scope);
  if (scope === "project" && !project) throw new HttpError(400, "项目模型配置需要有效项目");
  if (!project) throw new HttpError(400, "修改模型配置需要有效项目");
  if (scope === "global") {
    try { assertResourceScopeAllowed(project.path, "global", "全局模型配置"); }
    catch (error) { throw new HttpError(403, error instanceof Error ? error.message : String(error)); }
  }
  return { projectDir: scope === "project" ? project?.path : undefined, scope,
    path: scope === "project" && project ? join(project.path, ".pi", "models.json") : globalModelsFile } as const;
}

function readModelConfigScope(value: unknown): ModelConfigScope {
  if (value === undefined || value === null || value === "project") return "project";
  if (value === "global") return "global";
  if (value === "system") throw new HttpError(400, "System model configuration is read-only; choose global or project scope for an override");
  throw new HttpError(400, "Model configuration scope must be global or project");
}

async function getHealth(): Promise<HealthResponse> {
  return {
    ok: true,
    status: "ready",
    piVersion: piPackageVersion,
    agentDir,
  };
}

async function handleSecretBrokerWorkerRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string
): Promise<void> {
  const token = readBearerToken(request.headers.authorization);
  if (!token) {
    sendJson(response, 401, { error: "Secret broker credentials are required" }, noStoreHeaders());
    return;
  }
  if (request.method !== "POST") {
    sendJson(response, 405, { error: "Method not allowed" }, noStoreHeaders());
    return;
  }
  try {
    const body = await readJsonBody(request);
    if (pathname === "/api/_secret-broker/task/start") {
      sendJson(response, 200, { task: secretBroker().startTask(token, body) }, noStoreHeaders());
      return;
    }
    if (pathname === "/api/_secret-broker/task/end") {
      secretBroker().finishTask(token, body);
      sendJson(response, 200, { success: true }, noStoreHeaders());
      return;
    }
    if (pathname === "/api/_secret-broker/request") {
      sendJson(response, 202, { request: secretBroker().createPending(token, body) }, noStoreHeaders());
      return;
    }
    if (pathname === "/api/_secret-broker/consume") {
      const lease = await secretBroker().consume(token, body);
      sendJson(response, 200, lease, noStoreHeaders());
      return;
    }
    if (pathname === "/api/_secret-broker/release") {
      secretBroker().release(token, body);
      sendJson(response, 200, { success: true }, noStoreHeaders());
      return;
    }
    sendJson(response, 404, { error: "Not found" }, noStoreHeaders());
  } catch (error) {
    if (error instanceof SecretBrokerError) {
      sendJson(response, error.statusCode, { error: error.message }, noStoreHeaders());
      return;
    }
    throw error;
  }
}

function isDirectLoopbackRequest(request: IncomingMessage): boolean {
  return isLocalAddress(request.socket.remoteAddress ?? "")
    && !Object.keys(request.headers).some(name => name === "forwarded" || name.startsWith("x-forwarded-"));
}

async function createModelRuntime() {
  const { ModelRuntime } = await loadPiCodingAgent();
  return ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: globalModelsFile,
    allowModelNetwork: false,
    refreshOnCreate: false
  });
}

function pruneModelAuthOperations(): void {
  const cutoff = Date.now() - modelAuthOperationTtlMs;
  for (const [id, operation] of modelAuthOperations) {
    if (operation.createdAt < cutoff && operation.status !== "running" && operation.status !== "waiting_for_prompt") {
      modelAuthOperations.delete(id);
    }
  }
}

async function readModelsAuthState() {
  const runtime = await createModelRuntime();
  const config = readModelsConfig();
  return {
    providers: config.providers.map((provider) => {
      const runtimeProvider = runtime.getProvider(provider.name);
      const oauth = runtimeProvider?.auth.oauth;
      const status = runtime.getProviderAuthStatus(provider.name);
      const oauthConfigured = Boolean(oauth && runtime.isUsingOAuth(provider.name));
      return {
        providerId: provider.name,
        oauthSupported: Boolean(oauth),
        oauthConfigured,
        ...(oauth?.name ? { oauthName: oauth.name } : {}),
        ...(oauth?.loginLabel ? { oauthLoginLabel: oauth.loginLabel } : {}),
        ...(oauth?.isSubscription !== undefined ? { oauthSubscription: oauth.isSubscription } : {}),
        authType: oauthConfigured ? "oauth" : status.configured ? "api_key" : null,
        configured: status.configured,
        ...(status.source ? { source: status.source } : {})
      };
    })
  };
}

function publicModelAuthOperation(operation: ModelAuthOperationState) {
  return {
    operationId: operation.operationId,
    providerId: operation.providerId,
    status: operation.status,
    events: operation.events,
    ...(operation.prompt ? { prompt: operation.prompt } : {}),
    ...(operation.error ? { error: operation.error } : {})
  };
}

function appendModelAuthEvent(operation: ModelAuthOperationState, event: Record<string, unknown>): void {
  operation.events.push(event);
  if (operation.events.length > 50) operation.events.splice(0, operation.events.length - 50);
}

function normalizeAuthPrompt(prompt: Record<string, unknown>): Record<string, unknown> {
  const type = prompt.type;
  if (type === "select" && Array.isArray(prompt.options)) {
    return {
      type,
      message: typeof prompt.message === "string" ? prompt.message : "请选择",
      options: prompt.options.map((item) => ({
        id: typeof item?.id === "string" ? item.id : "",
        label: typeof item?.label === "string" ? item.label : "",
        ...(typeof item?.description === "string" ? { description: item.description } : {})
      }))
    };
  }
  return {
    type: type === "secret" || type === "manual_code" ? type : "text",
    message: typeof prompt.message === "string" ? prompt.message : "请输入",
    ...(typeof prompt.placeholder === "string" ? { placeholder: prompt.placeholder } : {})
  };
}

async function startModelAuthLogin(providerId: string): Promise<ModelAuthOperationState> {
  pruneModelAuthOperations();
  const runtime = await createModelRuntime();
  const { SettingsManager } = await loadPiCodingAgent();
  // Pi's OpenAI ChatGPT OAuth flow requires a stable installation UUID. Keep
  // it in Pi's global settings so every login and runtime instance uses the
  // same device identity without touching models.json.
  const settingsManager = SettingsManager.create(appHomeDir, agentDir, { projectTrusted: true });
  const deviceId = (settingsManager as unknown as { getOrCreateDeviceId?: () => string }).getOrCreateDeviceId?.();
  if (!deviceId) throw new HttpError(500, "Pi OAuth device ID could not be initialized");
  await settingsManager.flush();
  const provider = runtime.getProvider(providerId);
  if (!provider?.auth.oauth) throw new HttpError(400, `供应商 ${providerId} 不支持 Pi OAuth 登录`);
  const operation: ModelAuthOperationState = {
    operationId: randomUUID(),
    providerId,
    status: "running",
    events: [],
    controller: new AbortController(),
    createdAt: Date.now()
  };
  modelAuthOperations.set(operation.operationId, operation);
  const interaction = {
    signal: operation.controller.signal,
    notify: (event: Record<string, unknown>) => {
      appendModelAuthEvent(operation, event);
    },
    prompt: (prompt: Record<string, unknown>) => {
      if (operation.promptResolve) throw new Error("OAuth prompt already pending");
      operation.prompt = normalizeAuthPrompt(prompt);
      operation.status = "waiting_for_prompt";
      return new Promise<string>((resolve, reject) => {
        operation.promptResolve = resolve;
        operation.promptReject = reject;
      });
    }
  };
  void runtime.login(providerId, "oauth", interaction as never, { getDeviceId: () => deviceId })
    .then(() => {
      operation.status = "succeeded";
      operation.prompt = undefined;
      operation.promptResolve = undefined;
      operation.promptReject = undefined;
      void invalidateRpcSessions();
    })
    .catch((error) => {
      operation.status = "failed";
      operation.prompt = undefined;
      operation.promptResolve = undefined;
      operation.promptReject = undefined;
      operation.error = error instanceof Error ? error.message : String(error);
    });
  return operation;
}

function readBearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+([^\s]+)$/i.exec(header.trim());
  return match?.[1];
}

function noStoreHeaders(): OutgoingHttpHeaders {
  return {
    "Cache-Control": "no-store",
    Pragma: "no-cache"
  };
}

function isLocalAddress(address: string): boolean {
  const normalized = address.replace(/^::ffff:/, "");
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost";
}

type AvailableModelItem = {
  id: string;
  name: string;
  provider: string;
  providerDisplayName: string;
  input: string[];
};

type ModelsResponse = {
  models: Record<string, string>;
  modelList: AvailableModelItem[];
  defaultModel: { provider: string; modelId: string } | null;
  thinkingLevels: Record<string, string[]>;
  thinkingLevelMaps: Record<string, Record<string, string | null>>;
};

async function readAvailableModels(projectDir = appHomeDir): Promise<ModelsResponse> {
  const configuredModels = readConfiguredModels(projectDir);
  if (configuredModels.modelList.length > 0) return configuredModels;

  const names = new Map<string, string>();
  const modelList: AvailableModelItem[] = [];
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};
  let defaultModel: ModelsResponse["defaultModel"] = null;

  try {
    const { getSupportedThinkingLevels } = await loadPiAi();
    const { ModelRuntime, SettingsManager } = await loadPiCodingAgent();
    const modelRuntime = await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: globalModelsFile,
      allowModelNetwork: false
    });
    registerConfiguredVirtualModels(modelRuntime, projectDir);
    const available = await modelRuntime.getAvailable();

    for (const model of available) {
      const key = `${model.provider}:${model.id}`;
      names.set(key, model.name);
      modelList.push({
        id: model.id,
        name: model.name,
        provider: model.provider,
        providerDisplayName: model.provider,
        input: normalizeRuntimeModelInput(model.input)
      });

      thinkingLevels[key] = getSupportedThinkingLevels(model);
      if (model.thinkingLevelMap) {
        thinkingLevelMaps[key] = model.thinkingLevelMap;
      }
    }

    const settings = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
    const provider = settings.getDefaultProvider();
    const modelId = settings.getDefaultModel();
    if (provider) {
      defaultModel = { provider, modelId: modelId ?? available[0]?.id ?? "" };
    }
  } catch {
    // Keep the model menu usable even if models.json is temporarily invalid.
  }

  return {
    models: Object.fromEntries(names),
    modelList,
    defaultModel,
    thinkingLevels,
    thinkingLevelMaps
  };
}

function readConfiguredModels(projectDir?: string): ModelsResponse {
  const config = readModelsConfig(projectDir);
  const names = new Map<string, string>();
  const modelList: AvailableModelItem[] = [];
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};
  let defaultModel = config.defaultChatModel ?? null;

  for (const provider of config.providers) {
    for (const model of provider.models) {
      const api = model.api || provider.api;
      if (!api) continue;
      const key = `${provider.name}:${model.id}`;
      const name = model.name || model.id;
      names.set(key, name);
      modelList.push({
        id: model.id,
        name,
        provider: provider.name,
        providerDisplayName: provider.displayName || provider.name,
        input: model.input
      });
      thinkingLevelMaps[key] = chatProtocolDefaults({ profile: provider.profile, baseUrl: model.baseUrl || provider.baseUrl, api }, model).thinkingLevelMap as Record<string, string | null>;
      thinkingLevels[key] = Object.entries(thinkingLevelMaps[key])
        .filter(([, value]) => value !== null)
        .map(([level]) => level);
    }
  }

  if (defaultModel && !modelList.some((model) => model.provider === defaultModel?.provider && model.id === defaultModel?.modelId)) {
    defaultModel = null;
  }
  if (!defaultModel && modelList.length > 0) {
    defaultModel = { provider: modelList[0].provider, modelId: modelList[0].id };
  }

  return {
    models: Object.fromEntries(names),
    modelList,
    defaultModel,
    thinkingLevels,
    thinkingLevelMaps
  };
}

async function handleNewAgentSession(request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const { startRpcSession } = await loadRpcManager();
    const body = await readJsonBody(request);
    const cwd = readOptionalString(body, "cwd");
    const owner = currentProjectAgent();
    if (!owner || !cwd || pathKey(cwd) !== pathKey(owner.projectDir)) throw new HttpError(400, "新会话必须属于请求绑定的项目与 Agent");
    if (!cwd) {
      sendJson(response, 400, { error: "cwd is required" });
      return;
    }
    if (!existsSync(cwd)) {
      sendJson(response, 400, { error: `Directory does not exist: ${cwd}` });
      return;
    }

    const provider = readOptionalString(body, "provider");
    const modelId = readOptionalString(body, "modelId");
    const toolNames = readOptionalStringArray(body, "toolNames");
    const thinkingLevel = readOptionalString(body, "thinkingLevel");
    const createOnly = readOptionalBoolean(body, "createOnly") === true;
    const requestedSessionId = readOptionalString(body, "sessionId");
    const command = omitKeys(body, ["cwd", "provider", "modelId", "toolNames", "thinkingLevel", "createOnly", "sessionId"]);
    const sessionKey = requestedSessionId || `__new__${Date.now()}`;
    const { session, realSessionId } = await startRpcSession(sessionKey, "", cwd, toolNames, requestedSessionId ? { newSessionId: requestedSessionId } : {});

    if (provider && modelId) {
      await session.send({ type: "set_model", provider, modelId });
    }
    if (thinkingLevel) {
      await session.send({ type: "set_thinking_level", level: thinkingLevel });
    }

    if (createOnly) {
      sendJson(response, 200, { success: true, sessionId: realSessionId, sessionPath: session.sessionFile, data: null });
      return;
    }

    const result = await session.send(command);
    sendJson(response, 200, { success: true, sessionId: realSessionId, sessionPath: session.sessionFile, data: result ?? null });
  } catch (error) {
    console.error("New agent session failed", error);
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function handleSessionFileRequest(request: IncomingMessage, response: ServerResponse, sessionId: string, url: URL): Promise<void> {
  try {
    const { SessionManager } = await loadPiCodingAgent();
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    if (request.method === "GET") {
      const filePath = await resolveSessionPath(sessionId, project.path);
      if (!filePath) {
        sendJson(response, 404, { error: "Session not found" });
        return;
      }
      const view = url.searchParams.get("view");
      const data = await readSessionData(sessionId, filePath, url.searchParams.has("includeState"), view, readIntegerQuery(url, "limit"));
      sendJsonNegotiated(request, response, 200, data);
      return;
    }

    const body = request.method === "PATCH" || request.method === "DELETE" ? await readJsonBody(request) : {};
    const filePath = await resolveSessionPath(sessionId, project.path) ?? readSafeSessionPath(body, project.path);
    if (!filePath) {
      sendJson(response, 404, { error: "Session not found" });
      return;
    }

    if (request.method === "PATCH") {
      const name = readString(body, "name").trim();
      const manager = SessionManager.open(filePath, dirname(filePath));
      manager.appendSessionInfo(name);
      sessionReadCache.invalidate(filePath);
      const session = await getLoadedRpcSession(sessionId);
      session?.send({ type: "set_session_name", name }).catch(() => {});
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "DELETE") {
      sessionReadCache.invalidate(filePath);
      const archivedPath = await deleteSessionFile(sessionId, filePath);
      sendJson(response, 200, { ok: true, archivedPath });
      return;
    }

    sendJson(response, 405, { error: "Method not allowed" });
  } catch (error) {
    console.error("Session file request failed", {
      method: request.method,
      sessionId,
      error
    });
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function handleSessionContextRequest(request: IncomingMessage, url: URL, response: ServerResponse, sessionId: string): Promise<void> {
  const project = findProject(url.searchParams.get("projectId") ?? "");
  if (!project) {
    sendJson(response, 404, { error: "Project not found" });
    return;
  }
  try {
    const leafId = url.searchParams.has("leafId") ? url.searchParams.get("leafId") : undefined;
    const cursor = url.searchParams.get("cursor") ?? undefined;
    const limit = readIntegerQuery(url, "limit");
    const chatView = url.searchParams.get("view") === "chat";
    const data = await readSessionContextById(sessionId, project.path, leafId, cursor, limit, !chatView);
    if (chatView) {
      delete data.context.messages;
      delete data.context.entryIds;
      delete data.entryIds;
    }
    sendJsonNegotiated(request, response, 200, data);
  } catch (error) {
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function readSessionContextById(sessionId: string, projectDir: string, leafId: string | null | undefined, cursor: string | undefined, limit: number | undefined, includeEntryIds = true): Promise<{
  context: Record<string, JsonValue>;
  messagePage: UiMessagePage;
  total: number;
  limit: number;
  hasMoreBefore: boolean;
  nextCursor?: string;
  entryIds?: string[];
}> {
  const filePath = await resolveSessionPath(sessionId, projectDir);
  if (!filePath) throw new Error("Session not found");
  return readSessionContextData(filePath, leafId, cursor, limit, includeEntryIds);
}

async function readSessionData(sessionId: string, filePath: string, includeState: boolean, view?: string | null, limit = defaultMessageLimit): Promise<Record<string, JsonValue>> {
  if (view === "tree") {
    const treeSnapshot = await readSessionTreeSnapshot(filePath);
    return { sessionId, tree: treeSnapshot.tree, leafId: treeSnapshot.leafId };
  }
  const projection = await readSessionProjection(filePath);
  const leafId = projection.leafId;
  const contextData = projectSessionContextData(projection, undefined, limit, view !== "chat");
  const context: Record<string, JsonValue> = contextData.context;
  const firstMessage = contextData.firstMessage;
  if (view === "chat") {
    delete context.messages;
    delete context.entryIds;
  }
  const stats = statSync(filePath);
  const info = projection.header
    ? {
        path: filePath,
        id: projection.header.id,
        cwd: projection.header.cwd,
        name: projection.sessionName,
        created: projection.header.timestamp,
        modified: stats.mtime.toISOString(),
        messageCount: contextData.total,
        firstMessage: firstMessage || "(no messages)"
      }
    : null;
  const runningSession = await getLoadedRpcSession(sessionId);
  const agentState = includeState
    ? runningSession?.isAlive()
      ? { running: true, state: await runningSession.send({ type: "get_state" }) ?? null }
      : { running: false }
    : undefined;

  const result: Record<string, JsonValue> = {
    sessionId,
    filePath,
    info: info as JsonValue,
    tree: projection.tree,
    leafId,
    context,
    messagePage: contextData.messagePage,
    ...(view === "chat" ? {} : { entryIds: contextData.entryIds })
  };
  if (agentState !== undefined) {
    result.agentState = agentState as JsonValue;
  }
  return result;
}

async function readSessionContextData(filePath: string, leafId: string | null | undefined, cursor: string | undefined, limit: number | undefined, includeEntryIds = true): Promise<{
  context: Record<string, JsonValue>;
  messagePage: UiMessagePage;
  total: number;
  limit: number;
  hasMoreBefore: boolean;
  nextCursor?: string;
  entryIds?: string[];
  firstMessage?: string;
}> {
  const projection = await readSessionProjection(filePath, leafId);
  return projectSessionContextData(projection, cursor, limit, includeEntryIds);
}

function projectSessionContextData(projection: Extract<SessionReadCacheValue, { kind: "messages" }>, cursor: string | undefined, limit: number | undefined, includeEntryIds = true) {
  const projected = projectSessionPathMessagePage(projection.pathProjection, cursor, limit, maxMessageLimit, includeEntryIds);
  const messagePage = projected.messagePage;
  const pageEntryIds = messagePage.messages.map((message) => message.entryId ?? message.id);
  return {
    context: {
      messages: messagePage.messages,
      entryIds: pageEntryIds,
      thinkingLevel: projection.contextSettings.thinkingLevel,
      model: projection.contextSettings.model ? cloneJsonValue(projection.contextSettings.model) : null
    },
    messagePage,
    total: messagePage.total,
    limit: messagePage.limit,
    hasMoreBefore: messagePage.hasMoreBefore,
    ...(messagePage.nextCursor ? { nextCursor: messagePage.nextCursor } : {}),
    ...(projected.entryIds ? { entryIds: projected.entryIds } : {}),
    firstMessage: projected.firstMessage
  };
}

async function readSessionProjection(filePath: string, leafId?: string | null): Promise<Extract<SessionReadCacheValue, { kind: "messages" }>> {
  const variant = leafId === undefined ? "messages:default" : `messages:${leafId ?? "null"}`;
  const value = await sessionReadCache.get(filePath, variant, () => createSessionProjection(filePath, leafId), (fileSize) => fileSize * 2);
  if (value.kind !== "messages") throw new Error("Session message projection cache mismatch");
  return value;
}

async function readSessionTreeSnapshot(filePath: string): Promise<Extract<SessionReadCacheValue, { kind: "tree" }>> {
  const value = await sessionReadCache.get(filePath, "tree", async () => {
    const { SessionManager } = await loadPiCodingAgent();
    const manager = SessionManager.open(filePath, dirname(filePath));
    const entries = manager.getEntries();
    return {
      kind: "tree" as const,
      leafId: manager.getLeafId() ?? entries[entries.length - 1]?.id ?? null,
      tree: projectSessionTreeForTransport(manager.getTree()) as JsonValue
    };
  }, 64 * 1024);
  if (value.kind !== "tree") throw new Error("Session tree cache mismatch");
  return value;
}

async function createSessionProjection(
  filePath: string,
  requestedLeafId?: string | null
): Promise<Extract<SessionReadCacheValue, { kind: "messages" }>> {
  const { SessionManager } = await loadPiCodingAgent();
  const activeManager = SessionManager.open(filePath, dirname(filePath));
  const entries = activeManager.getEntries();
  const leafId = requestedLeafId === undefined
    ? activeManager.getLeafId() ?? entries[entries.length - 1]?.id ?? null
    : requestedLeafId;
  const context = await buildSessionContextFromEntries(entries, leafId);
  const pathProjection = prepareSessionPathMessageProjection(entries, leafId, context.messages);
  const header = activeManager.getHeader();
  return {
    kind: "messages",
    leafId,
    tree: projectSessionTreeForTransport(activeManager.getTree()) as JsonValue,
    header: header ? { id: header.id, cwd: header.cwd ?? "", timestamp: header.timestamp } : null,
    sessionName: activeManager.getSessionName() ?? "",
    contextSettings: {
      thinkingLevel: context.thinkingLevel,
      model: context.model ? cloneJsonValue(context.model) : null
    },
    pathProjection
  };
}

async function buildSessionContextFromEntries(entries: SessionEntry[], leafId: string | null | undefined) {
  const { buildSessionContext } = await loadPiCodingAgent();
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);
  return buildSessionContext(entries, leafId, byId);
}

function cloneJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

async function handleSessionExport(response: ServerResponse, sessionId: string, projectDir: string, format: "html" | "jsonl" = "html"): Promise<void> {
  const filePath = await resolveSessionPath(sessionId, projectDir);
  if (!filePath) {
    sendJson(response, 404, { error: "Session not found" });
    return;
  }
  if (format === "jsonl") {
    const { SessionManager } = await loadPiCodingAgent();
    const { exportSessionJsonl } = await import("../core/session-transfer.ts");
    const outputPath = join(tmpdir(), `pinory-export-${randomUUID()}.jsonl`);
    try {
      exportSessionJsonl(SessionManager.open(filePath, dirname(filePath)), outputPath);
      response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Content-Disposition": `attachment; filename="pi-session-${sessionId}.jsonl"`, "Cache-Control": "no-store" });
      response.end(readFileSync(outputPath));
    } finally { rmSync(outputPath, { force: true }); }
    return;
  }
  if (!existsSync(piCli)) {
    sendJson(response, 500, { error: "PiAgent CLI not found" });
    return;
  }

  const outputDir = join(tmpdir(), "pinory-export");
  mkdirSync(outputDir, { recursive: true });
  const outputPath = join(outputDir, `${randomUUID()}.html`);
  try {
    await runProcess(process.execPath, [piCli, "--export", filePath, outputPath], projectRoot, projectRoot);
    sendHtmlDownload(response, outputPath, `pi-session-${basename(filePath, ".jsonl")}.html`);
  } finally {
    rmSync(outputPath, { force: true });
  }
}

async function handleAgentSessionRequest(request: IncomingMessage, response: ServerResponse, sessionId: string, url: URL): Promise<void> {
  try {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    if (request.method === "GET") {
      const managerPromise = loadedRpcManager();
      if (!managerPromise) {
        sendJson(response, 200, { running: false });
        return;
      }
      const { getRpcSession } = await managerPromise;
      const session = getRpcSession(sessionId);
      if (!session?.isAlive() || pathKey(session.inner.sessionManager.getCwd()) !== pathKey(project.path)) {
        sendJson(response, 200, { running: false });
        return;
      }
      sendJson(response, 200, { running: true, state: await session.send({ type: "get_state" }) ?? null });
      return;
    }

    const { getRpcSession, startRpcSession } = await loadRpcManager();
    const body = await readJsonBody(request);
    const existing = getRpcSession(sessionId);
    const filePath = await resolveSessionPath(sessionId, project.path);

    if (existing?.isAlive()) {
      if (filePath && (existing.isStaleWithSessionFile(filePath) || existing.shouldReloadBeforeCommand())) {
        await existing.destroy();
      } else {
        sendJson(response, 200, { success: true, data: await dispatchAgentCommand(existing, body) ?? null });
        return;
      }
    }

    if (!filePath) {
      sendJson(response, 404, { error: "Session not found" });
      return;
    }

    const cwd = project.path;
    const { session } = await startRpcSession(sessionId, filePath, cwd);
    sendJson(response, 200, { success: true, data: await dispatchAgentCommand(session, body) ?? null });
  } catch (error) {
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function handleAgentSessionEvents(sessionId: string, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const project = findProject(url.searchParams.get("projectId") ?? "");
  if (!project) {
    sendText(response, 404, "Project not found");
    return;
  }
  const filePath = await resolveSessionPath(sessionId, project.path);
  if (!filePath) {
    const managerPromise = loadedRpcManager();
    if (!managerPromise) {
      sendText(response, 404, "Session not found");
      return;
    }
    const { getRpcSession } = await managerPromise;
    const session = getRpcSession(sessionId);
    if (!session?.isAlive() || pathKey(session.inner.sessionManager.getCwd()) !== pathKey(project.path)) {
      sendText(response, 404, "Session not found");
      return;
    }
  }

  const origin = request.headers.origin;
  response.socket?.setNoDelay(true);
  response.socket?.setKeepAlive(true);
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": typeof origin === "string" ? origin : "*",
    Vary: "Origin",
    "X-Accel-Buffering": "no"
  });
  response.flushHeaders();
  const writer = new SseWriter(response);
  writer.send("retry: 1000\n\n");
  const cursor = sessionEventCursor(sessionId);
  const eventOwner = currentProjectAgent();

  const unsubscribeEvents = onSequencedSessionEvent((event) => {
    if (event.sessionId !== sessionId) return;
    if (eventOwner && (event.event.projectId !== eventOwner.projectId || event.event.agentId !== eventOwner.agentId)) return;
    writeSequencedSessionEvent(writer, event);
  });
  const eventUrl = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const requestedSeq = readLastSessionEventSeq(request, eventUrl);
  const requestedStream = eventUrl.searchParams.get("stream");
  const replayReset = requestedSeq > cursor.latestEventSeq || Boolean(requestedStream && requestedStream !== cursor.eventStreamId) || requestedSeq > 0 && requestedSeq < cursor.discardedThroughSeq;
  const afterSeq = replayReset ? 0 : requestedSeq;
  writer.send(`data: ${JSON.stringify({ type: "connected", sessionId, ...cursor, replayReset })}\n\n`);
  for (const event of getSessionReplayEvents(sessionId, afterSeq, eventUrl.searchParams.get("replay") === "active")) {
    writeSequencedSessionEvent(writer, event, true);
  }
  const heartbeat = setInterval(() => {
    writer.send(`data: ${JSON.stringify({ type: "heartbeat", sessionId })}\n\n`);
  }, 10_000);
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribeEvents();
    writer.dispose();
    response.end();
  };
  response.on("close", cleanup);
}

function writeSequencedSessionEvent(writer: SseWriter, event: SequencedSessionEvent, replayed = false): void {
  const json = event.serializedEvent ?? JSON.stringify(event.event);
  const metadata = JSON.stringify({ sessionId: event.sessionId, eventSeq: event.seq, ...(replayed ? { replayed: true } : {}) });
  writer.send(`id: ${event.seq}\ndata: ${json.slice(0, -1)}${json.length > 2 ? "," : ""}${metadata.slice(1)}\n\n`);
}

function readLastSessionEventSeq(request: IncomingMessage, url: URL): number {
  const after = readIntegerQuery(url, "after");
  const lastEventId = request.headers["last-event-id"];
  const value = Array.isArray(lastEventId) ? lastEventId[0] : lastEventId;
  const afterSeq = after !== undefined ? Math.max(0, after) : 0;
  if (!value) return afterSeq;
  const parsed = Number.parseInt(value, 10);
  const headerSeq = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  return Math.max(afterSeq, headerSeq);
}


function sendHtmlDownload(response: ServerResponse, filePath: string, fileName: string): void {
  const data = readFileSync(filePath);
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Disposition": `attachment; filename="${fileName.replace(/[\"\\;\r\n]/g, "_")}"`,
    "Cache-Control": "no-store"
  });
  response.end(data);
}

function createDefaultCwd(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const baseName = `pi-${date}`;
  const cwd = nextAvailableDefaultCwd(baseName);
  mkdirSync(cwd, { recursive: true });
  return cwd;
}

function nextAvailableDefaultCwd(baseName: string): string {
  const basePath = join(appHomeDir, baseName);
  if (!existsSync(basePath)) return basePath;
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = join(appHomeDir, `${baseName}-${index}`);
    if (!existsSync(candidate)) return candidate;
  }
  return join(appHomeDir, `${baseName}-${randomUUID().slice(0, 8)}`);
}

function normalizeCwd(cwd: string): string {
  const normalizedInput = normalizePathInput(cwd);
  if (normalizedInput === "~") return appHomeDir;
  if (normalizedInput.startsWith("~/") || normalizedInput.startsWith("~\\")) return resolve(appHomeDir, normalizedInput.slice(2));
  return isAbsolute(normalizedInput) ? resolve(normalizedInput) : resolve(normalizedInput);
}

function readSafeSessionPath(body: Record<string, unknown>, projectDir: string): string | null {
  const value = readOptionalString(body, "sessionPath");
  if (!value) return null;
  const resolvedSession = resolve(value);
  if (!pathInside(projectSessionDir(projectDir), resolvedSession)) return null;
  return existsSync(resolvedSession) ? resolvedSession : null;
}

async function deleteSessionFile(sessionId:string,filePath:string):Promise<string> {
  const {archiveSessionFile}=await import('../core/session-deletion.ts');
  return archiveSessionFile(sessionId,filePath,async()=>{await (await getLoadedRpcSession(sessionId))?.destroy();});
}

function acceptsGzip(request: IncomingMessage): boolean {
  const value = request.headers["accept-encoding"];
  const header = Array.isArray(value) ? value.join(",") : value ?? "";
  if (!header) return false;
  const gzip = header.match(/(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*([0-9.]+))?/i);
  return Boolean(gzip && Number(gzip[1] ?? "1") > 0);
}

function sendJsonNegotiated(request: IncomingMessage, response: ServerResponse, statusCode: number, data: unknown, headers: OutgoingHttpHeaders = {}): void {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  const baseHeaders: OutgoingHttpHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Accept-Encoding",
    ...headers
  };
  if (acceptsGzip(request) && body.length >= 1024) {
    const compressed = gzipSync(body, { level: 6 });
    response.writeHead(statusCode, { ...baseHeaders, "Content-Encoding": "gzip", "Content-Length": compressed.length });
    response.end(compressed);
    return;
  }
  response.writeHead(statusCode, { ...baseHeaders, "Content-Length": body.length });
  response.end(body);
}

function serveStatic(request: IncomingMessage, pathname: string, response: ServerResponse): void {
  const launchMatch = pathname.match(/^\/launch\/([a-f0-9]{32})\/$/);
  const normalized = normalize(pathname === "/" || launchMatch ? "/index.html" : pathname).replace(/^([/\\])+/, "");
  const filePath = join(projectRoot, "dist", normalized);
  if (!filePath.startsWith(join(projectRoot, "dist"))) {
    sendJson(response, 403, { error: "Forbidden" });
    return;
  }

  try {
    let data = readFileSync(filePath);
    if (launchMatch) {
      data = Buffer.from(decorateAppLaunchHtml(data.toString("utf8"), new URL(request.url ?? pathname, "http://localhost")));
    }
    const isVersionedAsset = normalized.startsWith("assets/")
      && /-[A-Za-z0-9]{6,}\.[^/]+$/.test(normalized);
    const type = contentType(filePath);
    const compressible = /^(text\/|application\/(?:javascript|json|xml))/.test(type);
    const compressed = compressible && acceptsGzip(request) && data.length >= 1024 ? gzipSync(data, { level: 6 }) : null;
    response.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": isVersionedAsset ? "public, max-age=31536000, immutable" : "no-cache",
      "Vary": "Accept-Encoding",
      ...(compressed ? { "Content-Encoding": "gzip", "Content-Length": compressed.length } : { "Content-Length": data.length })
    });
    response.end(compressed ?? data);
  } catch {
    sendJson(response, 404, { error: "Not found" });
  }
}

async function listResources(projectDir: string): Promise<UiResourceItem[]> {
  const plugins = discoverPluginResources({ cwd: projectDir, agentDir, includeDisabled: true });
  const isolated = readProjectRuntimeSettings(projectDir).executionMode === "project-isolated";
  const extensionEnabled = createResourceEnabledChecker(plugins.filter((plugin) => plugin.enabled).map((plugin) => plugin.path), projectDir);

  const resources = [
    ...readResourceDir(resourceSkillsDir, "builtin", "skill", true),
    ...readResourceDir(join(agentDir, "skills"), "global", "skill", true),
    ...readResourceDir(join(projectDir, ".pi", "skills"), "project", "skill", true),
    ...readResourceDir(resourcePromptsDir, "builtin", "prompt", true),
    ...readResourceDir(join(agentDir, "prompts"), "global", "prompt", true),
    ...readResourceDir(join(projectDir, ".pi", "prompts"), "project", "prompt", true),
    ...readResourceDir(resourceExtensionsDir, "builtin", "extension", extensionEnabled),
    ...readResourceDir(join(agentDir, "extensions"), "global", "extension", extensionEnabled),
    ...readResourceDir(join(projectDir, ".pi", "extensions"), "project", "extension", extensionEnabled)
  ];
  const discoveredPlugins = new Map(
    plugins.map((resource) => [pathKey(resource.path), resource.enabled])
  );
  return resources.map((resource) => withExtensionEnableState(resource, projectDir, discoveredPlugins, isolated));
}

function withExtensionEnableState(resource: UiResourceItem, projectDir: string, discoveredPlugins: Map<string, boolean>, isolated: boolean): UiResourceItem {
  if (resource.type !== "extension") return resource;
  const manifest = readPluginManifest(resource.path);
  const pluginId = manifest.id || extensionPluginName(resource.path);
  const state = readPluginEnableState(projectDir, agentDir, pluginId);
  const extensionLevel = extensionLevelForScope(resource.scope);
  const canEnableGlobally = extensionLevel !== "project";
  const pluginEnabled = discoveredPlugins.get(pathKey(resource.path)) ?? resource.enabled;
  return {
    ...resource,
    displayPath: extensionPackageDisplayPath(extensionRootPath(resource.path), isolated, projectDir),
    enabled: pluginEnabled,
    name: manifest.name ?? resource.name,
    description: manifest.description ?? resource.description,
    extensionLevel,
    canEnableGlobally,
    canEnableForProject: true,
    canUninstall: extensionLevel !== "system",
    systemPlugin: extensionLevel === "system",
    pluginId,
    manifest,
    config: readPluginConfigState(projectDir, pluginId, manifest),
    globalEnabled: state.globalEnabled,
    projectEnabled: state.projectEnabled,
    globalConfigured: state.globalConfigured,
    projectConfigured: state.projectConfigured,
    ...readExtensionBackgroundState(projectDir, agentDir, "plugins", pluginId),
    mcpWorkers: listMcpRuntimes({ cwd: projectDir, pluginId, pluginPath: resource.path }).map((worker) => ({
      serverName: worker.serverName,
      transport: worker.transport,
      pid: worker.pid,
      startedAt: worker.startedAt,
      status: worker.status,
      lastError: worker.lastError,
      recentStderr: worker.recentStderr
    }))
  };
}

function extensionLevelForScope(scope: UiResourceItem["scope"]): "system" | "global" | "project" {
  if (scope === "builtin") return "system";
  return scope;
}

async function listSkills(projectDir: string): Promise<UiSkillItem[]> {
  const skills = await loadProjectSkills(projectDir);
  const packages = (await import("../core/extension-discovery.ts")).discoverExtensionResources({ cwd: projectDir, agentDir });
  const isolated = readProjectRuntimeSettings(projectDir).executionMode === "project-isolated";
  const paths = new ExecutionPathContext(projectDir, {
    isolated,
    resources: agentResources(skills.map(skill => skill.filePath), { agentDir, projectDir })
  });
  return skills
    .map((skill) => { const owner = packages.find(p => isUnderDirectory(skill.filePath, p.path)); return { ...toUiSkill(skill, paths), ...(owner ? { ownerExtensionId: `${owner.kind}:${owner.manifest.id}` } : {}) }; })
    .sort((a, b) => skillScopeOrder(a) - skillScopeOrder(b) || a.name.localeCompare(b.name));
}

async function loadProjectSkills(projectDir: string): Promise<Skill[]> {
  const { DefaultResourceLoader, SettingsManager } = await loadPiCodingAgent();
  const { createPinoryResourceOptions } = await loadResourcePolicy();
  const settingsManager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
  const resourceLoaderOptions = await createPinoryResourceOptions({
    cwd: projectDir,
    agentDir,
    settingsManager,
    catalogOnly: true
  });
  const loader = new DefaultResourceLoader({
    cwd: projectDir,
    agentDir,
    settingsManager,
    ...resourceLoaderOptions
  });
  await loader.reload();
  return loader.getSkills().skills;
}

async function listCapabilities(projectDir: string, agentId?: string): Promise<CapabilityCatalogEntry[]> {
  const { SettingsManager } = await loadPiCodingAgent();
  const settingsManager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
  const catalog = await collectCapabilityCatalog({
    cwd: projectDir,
    agentDir,
    settingsManager,
    skillRoots: [
      resourceSkillsDir,
      join(agentDir, "skills"),
      join(projectDir, ".pi", "skills")
    ]
  });
  const preference = agentId ? readProjectAgent(projectDir, agentId)?.extensions : undefined;
  return catalog.filter(item => agentAllowsCapability(preference, item));
}

function selectCapabilities(catalog: CapabilityCatalogEntry[], ids: string[]): CapabilityCatalogEntry[] | undefined {
  const byId = new Map(catalog.map((item) => [item.id, item]));
  const selected = ids.map((id) => byId.get(id));
  return selected.every((item): item is CapabilityCatalogEntry => item !== undefined) ? selected : undefined;
}

function toUiSkill(skill: Skill, paths: ExecutionPathContext): UiSkillItem {
  const isBuiltIn = isUnderDirectory(skill.filePath, resourcesDir);
  return {
    id: skillUiId(skill.filePath, skill.name),
    name: skill.name,
    description: skill.description,
    filePath: paths.displayPath(skill.filePath),
    displayPath: paths.settingsPath(skill.filePath),
    baseDir: paths.displayPath(skill.baseDir),
    disableModelInvocation: skill.disableModelInvocation,
    sourceInfo: {
      source: isBuiltIn ? "builtin" : skill.sourceInfo.source,
      scope: isBuiltIn ? "builtin" : skill.sourceInfo.scope
    }
  };
}

function skillUiId(filePath: string, name: string): string {
  return createHash("sha256").update(`${pathKey(filePath)}\0${name}`).digest("hex").slice(0, 24);
}

function skillScopeOrder(skill: UiSkillItem): number {
  if (skill.sourceInfo.scope === "project") return 0;
  if (skill.sourceInfo.scope === "user") return 1;
  if (skill.sourceInfo.scope === "builtin") return 2;
  return 2;
}

function updateSkillModelInvocation(filePath: string, disableModelInvocation: boolean): void {
  const resolvedPath = resolve(filePath);
  if (!existsSync(resolvedPath)) {
    throw new Error("Invalid request");
  }
  if (extname(resolvedPath).toLowerCase() !== ".md") {
    throw new Error("Invalid request");
  }
  if (!isManagedSkillPath(resolvedPath)) {
    throw new Error("Invalid request");
  }

  const content = readFileSync(resolvedPath, "utf8");
  const key = "disable-model-invocation";
  const frontmatter = readSimpleFrontmatter(content);
  const alreadyDisabled = Boolean(frontmatter[key]);
  if (alreadyDisabled === disableModelInvocation) return;

  let updated = content;
  if (disableModelInvocation) {
    updated = content.replace(/^---\r?\n/, `---\n${key}: true\n`);
    if (updated === content) {
      updated = `---\n${key}: true\n---\n${content}`;
    }
  } else {
    updated = content.replace(new RegExp(`^${key}\\s*:.*\\r?\\n`, "m"), "");
  }
  writeFileSync(resolvedPath, updated, "utf8");
}

function isManagedSkillPath(filePath: string): boolean {
  const roots = [
    resolve(agentDir),
    ...listProjects().map((project) => resolve(project.path))
  ];
  return roots.some((root) => isSameOrInsideDirectory(root, filePath));
}

function readSimpleFrontmatter(content: string): Record<string, unknown> {
  if (!content.startsWith("---")) return {};
  const lines = content.split(/\r?\n/);
  if (lines[0] !== "---") return {};
  const endIndex = lines.findIndex((line, index) => index > 0 && line === "---");
  if (endIndex === -1) return {};
  const frontmatter: Record<string, unknown> = {};
  for (const line of lines.slice(1, endIndex)) {
    const separatorIndex = line.indexOf(":");
    if (separatorIndex === -1) continue;
    const key = line.slice(0, separatorIndex).trim();
    if (!key) continue;
    const rawValue = line.slice(separatorIndex + 1).trim();
    if (rawValue === "true") {
      frontmatter[key] = true;
    } else if (rawValue === "false") {
      frontmatter[key] = false;
    } else {
      frontmatter[key] = rawValue.replace(/^["']|["']$/g, "");
    }
  }
  return frontmatter;
}

function updateExtensionEnabled(options: {
  path: string;
  enabled: boolean;
  targetScope: "global" | "project";
  projectDir: string;
}): void {
  assertExtensionScopeWritable(options.path, options.projectDir, options.targetScope);
  const baseDir = options.targetScope === "project" ? join(options.projectDir, ".pi") : agentDir;
  const settingsPath = join(baseDir, "settings.json");
  const settings = readSettingsRecord(settingsPath);
  setPluginEnabled(settings, extensionPluginName(options.path), options.enabled);
  if (!options.enabled) {
    const projects = options.targetScope === "global" ? listProjects() : [{ path: options.projectDir }];
    for (const project of projects) void revokeBrowserPlugin(project.path, extensionPluginName(options.path)).catch(error => console.warn("Browser caller cleanup failed", error));
  }

  writeJsonAtomic(settingsPath, settings);
}

function updateExtensionConfig(options: {
  path: string;
  config: Record<string, JsonValue>;
  targetScope: "global" | "project";
  projectDir: string;
}): void {
  assertExtensionScopeWritable(options.path, options.projectDir, options.targetScope);
  const baseDir = options.targetScope === "project" ? join(options.projectDir, ".pi") : agentDir;
  const settingsPath = join(baseDir, "settings.json");
  const settings = readSettingsRecord(settingsPath);
  setPluginConfig(settings, extensionPluginName(options.path), normalizePluginConfigPatch({
    path: options.path,
    targetScope: options.targetScope,
    config: options.config
  }));
  writeJsonAtomic(settingsPath, settings);
}

function assertExtensionScopeWritable(path: string, projectDir: string, targetScope: "global" | "project"): void {
  if (targetScope !== "global") return;
  if (isSameOrInsideDirectory(join(projectDir, ".pi", "extensions"), path)) {
    throw new Error("Invalid request");
  }
}

function sendExtensionConfigPanel(options: {
  projectDir: string;
  extensionPath: string;
}, response: ServerResponse): void {
  const resource = findDeclaredExtension(options.projectDir, options.extensionPath);
  const rootPath = extensionRootPath(resource.path);
  const manifest = readPluginManifest(resource.path);
  const panel = manifest.configPanel;
  if (!panel) throw new Error("插件没有声明配置面板");
  const entryPath = resolve(rootPath, panel.entry);
  if (!isUnderDirectory(entryPath, rootPath) || !existsSync(entryPath)) {
    throw new Error("Invalid request");
  }

  sendHtml(response, 200, readFileSync(entryPath, "utf8"));
}

async function sendExtensionUiPanel(options: {
  projectId: string;
  projectDir: string;
  extensionId: string;
  extensionKind: ExtensionKind;
  panelId: string;
  sessionId: string;
}, response: ServerResponse): Promise<void> {
  const resolved = findEnabledExtensionUiPanel({ ...options, agentDir });
  if (!resolved) throw new HttpError(404, "Extension UI panel not found or disabled");

  const context = serializeInlineScriptJson({
    projectId: options.projectId,
    sessionId: options.sessionId,
    extensionId: options.extensionId,
    extensionKind: options.extensionKind,
    panelId: options.panelId,
    mediaUrl: `/api/extensions/ui-panel/media?${new URLSearchParams({ projectId: options.projectId, sessionId: options.sessionId, extensionId: options.extensionId, extensionKind: options.extensionKind, panelId: options.panelId })}`,
  });
  const html = injectPanelContext(readFileSync(resolved.entryPath, "utf8"), context);
  sendHtml(response, 200, html, {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; worker-src 'self' blob:"
  });
}

async function sendExtensionUiPanelAsset(options: {
  projectDir: string;
  extensionId: string;
  extensionKind: ExtensionKind;
  panelId: string;
  assetPath: string;
}, response: ServerResponse): Promise<void> {
  const resolved = findEnabledExtensionUiPanel({ ...options, agentDir });
  if (!resolved) throw new HttpError(404, "Extension UI panel not found or disabled");
  const asset = resolveExtensionPanelAsset(resolved.resource.path, resolved.panel.entry, options.assetPath);
  const size = statSync(asset.filePath).size;
  response.writeHead(200, {
    "Content-Type": asset.contentType,
    "Content-Length": size,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'"
  });
  createReadStream(asset.filePath).pipe(response);
}

async function sendExtensionUiPanelMedia(options: {
  projectDir: string;
  extensionId: string;
  extensionKind: ExtensionKind;
  panelId: string;
  sessionId: string;
  mediaPath?: string;
}, response: ServerResponse): Promise<void> {
  if (!findEnabledExtensionUiPanel({ ...options, agentDir })) throw new HttpError(404, "Extension UI panel not found or disabled");
  const media = resolveExtensionUiPanelMedia({ ...options, mediaPath: options.mediaPath ?? "" });
  const size = statSync(media.filePath).size;
  response.writeHead(200, {
    "Content-Type": media.contentType,
    "Content-Length": size,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline"
  });
  createReadStream(media.filePath).pipe(response);
}

function injectPanelContext(html: string, serializedContext: string): string {
  const script = `<script>window.__PINORY_PANEL_CONTEXT__ =Object.freeze(${serializedContext});</script>`;
  const headIndex = html.search(/<head(?:\s[^>]*)?>/i);
  if (headIndex < 0) return `${script}${html}`;
  const headEnd = html.indexOf(">", headIndex);
  return headEnd < 0 ? `${script}${html}` : `${html.slice(0, headEnd + 1)}${script}${html.slice(headEnd + 1)}`;
}

function serializeInlineScriptJson(value: JsonValue): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

async function assertSessionBelongsToProject(project: UiProject, sessionId: string): Promise<void> {
  const now = Date.now();
  const expectedProjectPath = pathKey(project.path);
  const cacheKey = `${project.id}\0${currentProjectAgent(project.path)?.agentId ?? "default"}\0${sessionId}`;
  const cached = uiPanelSessionOwnershipCache.get(cacheKey);
  if (cached && cached.expiresAt > now && cached.projectPath === expectedProjectPath) return;
  const sessionPath = await resolveSessionPath(sessionId, project.path);
  const sessionInfo = sessionPath ? readSessionFileInfo(sessionPath) : undefined;
  if (!sessionInfo?.cwd || pathKey(sessionInfo.cwd) !== expectedProjectPath) {
    throw new HttpError(404, "Session not found for project");
  }
  uiPanelSessionOwnershipCache.delete(cacheKey);
  uiPanelSessionOwnershipCache.set(cacheKey, {
    projectPath: expectedProjectPath,
    expiresAt: now + uiPanelSessionOwnershipCacheTtlMs
  });
  while (uiPanelSessionOwnershipCache.size > uiPanelSessionOwnershipCacheLimit) {
    const oldest = uiPanelSessionOwnershipCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    uiPanelSessionOwnershipCache.delete(oldest);
  }
}


async function runExtensionConfigPanelRpc(options: {
  projectDir: string;
  extensionPath: string;
  method: string;
  payload: Record<string, JsonValue>;
}): Promise<JsonValue> {
  const resource = findDeclaredExtension(options.projectDir, options.extensionPath);
  const rootPath = extensionRootPath(resource.path);
  const manifest = readPluginManifest(resource.path);
  const panel = manifest.configPanel;
  if (!panel?.rpcEntry) throw new Error("插件配置面板没有声明 RPC 入口");
  const entryPath = resolve(rootPath, panel.rpcEntry);
  if (!isUnderDirectory(entryPath, rootPath) || !existsSync(entryPath)) {
    throw new Error("Invalid request");
  }

  const output = await runExtensionConfigPanelProcess({ projectDir: options.projectDir, entryPath, packageDir: rootPath, panel, kind: "plugin",
    id: manifest.id, dataScopes: manifest.dataScopes, installationScope: resource.scope,
    input: {
    method: options.method,
    scope: "project",
    projectDir: options.projectDir,
    pluginDir: rootPath,
    config: readPluginConfigState(options.projectDir, manifest.id, manifest).effective,
    payload: options.payload
  } });
  return parsePluginConfigPanelOutput(output);
}

function findDeclaredExtension(projectDir: string, extensionPath: string) {
  const normalized = pathKey(extensionPath);
  const match = discoverPluginResources({ cwd: projectDir, agentDir, includeDisabled: true })
    .find((resource) => pathKey(resource.path) === normalized);
  if (!match) throw new Error("Plugin is not in a managed directory");
  return match;
}

function extensionRootPath(extensionPath: string): string {
  if (!existsSync(extensionPath)) return extensionPath;
  return statSync(extensionPath).isDirectory() ? extensionPath : dirname(extensionPath);
}

function parsePluginConfigPanelOutput(output: string): JsonValue {
  const trimmed = output.trim();
  if (!trimmed) return { status: "success" };
  const parsed = JSON.parse(trimmed) as unknown;
  const json = toJsonValue(parsed);
  if (json === undefined) throw new Error("插件配置面板 RPC 输出必须是 JSON");
  return json;
}

function readExtensionTargetScope(body: Record<string, unknown>): "global" | "project" {
  const value = readOptionalString(body, "targetScope");
  if (value === undefined || value === "global") return "global";
  if (value === "project") return "project";
  throw new Error("targetScope 必须是 global 或 project");
}

type ExtensionChange = {
  path: string;
  enabled: boolean;
  targetScope: "global" | "project";
};

type ExtensionConfigPatch = {
  path: string;
  config: Record<string, JsonValue>;
  targetScope: "global" | "project";
};

function readExtensionBackgroundChanges(body: Record<string, unknown>) {
  if (body.backgroundChanges === undefined) return [];
  if (!Array.isArray(body.backgroundChanges) || body.backgroundChanges.length > 128) throw new Error("Invalid background changes");
  return body.backgroundChanges.map(change => {
    if (!isRecord(change)) throw new Error("Invalid background change");
    return { path: readString(change, "path"), targetScope: readExtensionTargetScope(change), backgroundEnabled: readBoolean(change, "backgroundEnabled") };
  });
}

async function refreshBackgroundSetting(projectDir: string, scope: "project" | "global", id: string, kind: "app" | "plugin") {
  const projects = listProjects().filter(project => scope === "global" || pathKey(project.path) === pathKey(projectDir));
  await Promise.all(projects.map(project => stopProjectExtensionServices(project.path, id, kind, "reload")));
  await reconcileProjectPluginServices(projects, "reload");
}

function readExtensionChanges(body: Record<string, unknown>): ExtensionChange[] {
  const changes = body.changes;
  if (changes === undefined) {
    if (body.path === undefined && body.enabled === undefined) return [];
    return [{
      path: readString(body, "path"),
      enabled: readBoolean(body, "enabled"),
      targetScope: readExtensionTargetScope(body)
    }];
  }
  if (!Array.isArray(changes)) throw new Error("changes must be an array");
  return changes.map((change) => {
    if (!isRecord(change)) throw new Error("changes 每一项必须是对象");
    return {
      path: readString(change, "path"),
      enabled: readBoolean(change, "enabled"),
      targetScope: readExtensionTargetScope(change)
    };
  });
}

function readExtensionConfigPatches(body: Record<string, unknown>): ExtensionConfigPatch[] {
  const patches = body.configPatches;
  if (patches === undefined) return [];
  if (!Array.isArray(patches)) throw new Error("configPatches must be an array");
  return patches.map((patch) => {
    if (!isRecord(patch)) throw new Error("configPatches 每一项必须是对象");
    return {
      path: readString(patch, "path"),
      targetScope: readExtensionTargetScope(patch),
      config: readJsonObjectValue(patch, "config")
    };
  });
}

function readJsonObjectValue(body: Record<string, unknown>, key: string): Record<string, JsonValue> {
  const value = body[key];
  if (!isRecord(value)) throw new Error(`${key} must be an object`);
  const result: Record<string, JsonValue> = {};
  for (const [entryKey, entryValue] of Object.entries(value)) {
    const jsonValue = toJsonValue(entryValue);
    if (jsonValue !== undefined) {
      result[entryKey] = jsonValue;
    }
  }
  return result;
}

function readOptionalJsonObject(body: Record<string, unknown>, key: string): Record<string, JsonValue> | undefined {
  if (body[key] === undefined) return undefined;
  return readJsonObjectValue(body, key);
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => toJsonValue(item)).filter((item): item is JsonValue => item !== undefined);
    return items;
  }
  if (!isRecord(value)) return undefined;
  return readJsonObjectValue({ value }, "value");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type SkillSearchResult = {
  package: string;
  installs: string;
  url: string;
};

type SkillsApiResponse = {
  skills?: Array<{
    id?: string;
    name?: string;
    source?: string;
    installs?: number;
  }>;
};

async function searchSkills(query: string, limit: number): Promise<SkillSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const safeLimit = Math.min(50, Math.max(1, Math.floor(limit)));
  const url = `https://skills.sh/api/search?q=${encodeURIComponent(trimmed)}&limit=${safeLimit}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`skills.sh 搜索失败：HTTP ${response.status}`);
  }
  const data = (await response.json()) as SkillsApiResponse;
  return (data.skills ?? [])
    .map((skill) => {
      const name = skill.name?.trim();
      const source = skill.source?.trim();
      const slug = skill.id?.trim();
      if (!name || (!source && !slug)) return null;
      return {
        package: `${source || slug}@${name}`,
        installs: formatSkillInstalls(skill.installs),
        url: slug ? `https://skills.sh/${slug}` : ""
      };
    })
    .filter((skill): skill is SkillSearchResult => skill !== null)
    .sort((a, b) => parseSkillInstalls(b.installs) - parseSkillInstalls(a.installs));
}

async function installSkill(pkg: string, scope: "global" | "project", projectDir: string | undefined): Promise<void> {
  if (!projectDir) throw new Error("Project not found");
  const trimmed = pkg.trim();
  if (!trimmed) throw new Error("package 不能为空");
  assertResourceScopeAllowed(projectDir, scope, "Skill 安装");
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = ["exec", "--yes", "skills", "--", "add", trimmed, "-y", "--agent", "pi"];
  if (scope === "global") args.push("-g");
  const output = await runProcess(npmCmd, args, projectDir, projectDir);
  if (!/Installation complete|Installed \d+ skill/i.test(output)) {
    throw new Error("Invalid request");
  }
}

async function runProcess(command: string, args: string[], cwd: string, projectDir: string): Promise<string> {
  const authorization = await authorizeExecutionAsync({
    projectDir,
    capability: "command-execute",
    source: "rpc",
    operation: "server.command",
    resourceKind: "command",
    resource: [command, ...args].join(" "),
    command: [command, ...args].join(" "),
    background: false,
    constraints: {
      cwd,
      roots: [cwd],
      timeoutMs: 120_000,
      maxOutputBytes: 4 * 1024 * 1024
    }
  });
  const result = await new ExecutionRunner(getSecurityRuntime(cwd).broker).run({
    executable: command,
    arguments: args,
    cwd,
    env: createPinoryEnvironment({ FORCE_COLOR: "0" }) as Record<string, string>,
    authorization,
    constraints: {
      ...authorization.result.snapshot.effectiveConstraints,
      cwd,
      roots: [cwd],
      timeoutMs: authorization.result.snapshot.effectiveConstraints.timeoutMs ?? 120_000,
      maxOutputBytes: 4 * 1024 * 1024
    }
  });
  const output = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`;
  if (result.timedOut) throw new Error(`命令超时：${command}`);
  if (result.code !== 0) throw new Error(output.slice(-500) || `命令退出：${result.code}`);
  return output;
}

function formatSkillInstalls(count: number | undefined): string {
  if (!count || count <= 0) return "";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M installs`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/, "")}K installs`;
  return `${count} install${count === 1 ? "" : "s"}`;
}

function parseSkillInstalls(installs: string): number {
  const match = installs.match(/^([\d.]+)([KMB])?\s+installs?$/);
  if (!match) return 0;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return 0;
  const multiplier = match[2] === "B" ? 1_000_000_000 : match[2] === "M" ? 1_000_000 : match[2] === "K" ? 1_000 : 1;
  return value * multiplier;
}

type ResourceEnabled = boolean | ((path: string) => boolean);


function readResourceDir(
  dir: string,
  scope: UiResourceItem["scope"],
  type: "skill" | "prompt" | "extension",
  enabled: ResourceEnabled
): UiResourceItem[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => isResourceEntry(entry.name, entry.isDirectory(), entry.isFile(), type))
    .map((entry) => {
      const path = join(dir, entry.name);
      return {
        name: entry.isDirectory() ? entry.name : basename(entry.name, extname(entry.name)),
        scope,
        type,
        path,
        enabled: typeof enabled === "function" ? enabled(path) : enabled,
        description: readResourceDescription(path, type)
      };
    })
    .sort((a, b) => a.scope.localeCompare(b.scope) || a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

function isResourceEntry(name: string, isDirectory: boolean, isFile: boolean, type: "skill" | "prompt" | "extension"): boolean {
  if (name.startsWith(".")) return false;
  if (isDirectory) return true;
  if (!isFile) return false;
  const extension = extname(name).toLowerCase();
  if (type === "extension") return extension === ".js" || extension === ".ts";
  return extension === ".md";
}

function readResourceDescription(path: string, type: "skill" | "prompt" | "extension"): string | undefined {
  const filePath = statSync(path).isDirectory()
    ? type === "skill"
      ? join(path, "SKILL.md")
      : join(path, "README.md")
    : path;
  if (!existsSync(filePath)) return undefined;
  try {
    const firstLines = readFileSync(filePath, "utf8").split(/\r?\n/).slice(0, 12);
    const descriptionLine = firstLines.find((line) => line.toLowerCase().startsWith("description:"));
    if (descriptionLine) return descriptionLine.slice(descriptionLine.indexOf(":") + 1).replace(/^["']|["']$/g, "").trim();
    const headingLine = firstLines.find((line) => line.startsWith("#"));
    if (headingLine) return headingLine.replace(/^#+\s*/, "").trim();
  } catch {
    return undefined;
  }
  return undefined;
}

function readConfigSummary(projectDir: string): UiConfigSummary {
  const projectSettingsPath = join(projectDir, ".pi", "settings.json");
  const runtimeSettings = readProjectRuntimeSettings(projectDir);
  return {
    projectRoot,
    resourcesDir,
    userDataDir: appHomeDir,
    agentDir,
    projectDir,
    executionMode: runtimeSettings.executionMode,
    approvalMode: runtimeSettings.approvalMode,
    approvalTimeoutMs: runtimeSettings.approvalTimeoutMs,
    globalSettingsPath: globalSettingsFile,
    projectSettingsPath,
    modelsPath: globalModelsFile,
    hasGlobalSettings: existsSync(globalSettingsFile),
    hasProjectSettings: existsSync(projectSettingsPath),
    hasModels: existsSync(globalModelsFile)
  };
}

function withProjectCapabilityModelSettings(config: UiModelsConfig, projectDir: string | undefined): UiModelsConfig {
  if (!projectDir) return { ...config, projectDisabledCapabilityTools: [] };
  return {
    ...config,
    projectDisabledCapabilityTools: readProjectRuntimeSettings(projectDir).disabledCapabilityTools
  };
}

function readPromptFiles(projectDir: string): UiPromptFile[] {
  const labels = { builtin: "内置", global: "全局", project: "项目" };
  const paths = new ExecutionPathContext(projectDir);
  return readPromptSettings({ builtin: resourcePromptsDir, global: agentDir, project: join(projectDir, ".pi") })
    .map(file => ({ ...file, path: paths.settingsPath(file.path), label: `${labels[file.scope]} ${basename(file.path)}` }));
}

function displayPromptSettingPaths(projectDir: string, files: ReturnType<typeof readPromptSettings>) {
  const paths = new ExecutionPathContext(projectDir);
  return files.map(file => ({ ...file, path: paths.settingsPath(file.path) }));
}

async function refreshProjectMcpToolCaches(projectDir: string, extensionPaths?: string[], force = false) {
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

async function forceRefreshProjectMcpToolCaches(projectDir: string) {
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

function createResourceEnabledChecker(enabledPaths: string[], projectDir: string): (path: string) => boolean {
  return (path: string) => {
    const pathEnabled = enabledPaths.some((enabledPath) =>
      isSameOrInsideDirectory(enabledPath, path) || isSameOrInsideDirectory(path, enabledPath)
    );
    return pathEnabled && isExtensionAllowedByPluginSettings(projectDir, agentDir, path);
  };
}

function isUnderDirectory(filePath: string, dir: string): boolean {
  return isSameOrInsideDirectory(dir, filePath);
}

async function stopExtensionResourcesForMutation(
  projectDir: string,
  scope: ResourceImportScope,
  pluginId: string,
  pluginPath: string,
  extensionKind: "app" | "plugin" = "plugin",
  reason?: "reload"
): Promise<void> {
  if (extensionKind === "app") {
    if (reason === "reload") await reloadAppConnections(pluginPath);
    else invalidateAppConnections(pluginId, scope === "global" ? undefined : projectDir);
  }
  const stoppedWorkers = await stopMcpRuntimes({ pluginId, pluginPath, extensionKind, cwd: scope === "project" ? projectDir : undefined }, "extension-replace");
  const failedWorkers = stoppedWorkers.filter((worker) => worker.status === "crashed");
  if (failedWorkers.length > 0) {
    throw new Error(`Failed to stop MCP workers: ${failedWorkers.map((worker) => `${worker.serverName}: ${worker.lastError ?? "unknown error"}`).join("; ")}`);
  }
  const projects = scope === "global" ? listProjects() : listProjects().filter((project) => pathKey(project.path) === pathKey(projectDir));
  for (const project of projects) await revokeBrowserPlugin(project.path, pluginId, extensionKind);
  await Promise.all(projects.map((project) => stopProjectExtensionServices(project.path, pluginId, extensionKind, "reload")));
  await invalidateExtensionServerApiModules(pluginPath, scope === "project" ? projectDir : undefined);
  secretUnlocks().cancelRequester(pluginId, scope === "project" ? projectDir : undefined);
  userInputs.cancelWhere(request => request.extensionId === pluginId && request.extensionKind === extensionKind && projects.some(project => project.id === request.projectId));
  await secretProviderRegistry.invalidate(pluginId, extensionKind, scope === "project" ? projectDir : undefined);
  await Promise.all(projects.map(project => invalidateRpcSessionsForProject(project.path)));
}

async function refreshExtensionAfterMutation(
  projectDir: string,
  scope: ResourceImportScope,
  pluginId: string,
  pluginPath: string,
  requireMcpSuccess = false,
  extensionKind: ExtensionKind = "plugin"
) {
  await invalidateExtensionServerApiModules(pluginPath, scope === "project" ? projectDir : undefined);
  const projects = scope === "global" ? listProjects() : listProjects().filter((project) => pathKey(project.path) === pathKey(projectDir));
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

type RequestProjectResolution = {
  project?: UiProject;
  status: 400 | 404;
  error: string;
  projectId?: string;
  cwd?: string;
  availableProjects: Array<Pick<UiProject, "id" | "name" | "path">>;
};

function findRequestProject(body: Record<string, unknown>): RequestProjectResolution {
  const projectId = readOptionalString(body, "projectId");
  const cwd = readOptionalString(body, "cwd");
  const projects = listProjects();
  const availableProjects = projects.map((project) => ({
    id: project.id,
    name: project.name,
    path: project.path
  }));
  if (!projectId && !cwd) {
    return {
      status: 400,
      error: "Missing cwd or projectId",
      availableProjects
    };
  }
  if (projectId) {
    return {
      project: findProject(projectId),
      status: 404,
      error: "Project not found for plugin API request",
      projectId,
      cwd,
      availableProjects
    };
  }
  if (cwd) {
    const resolvedCwd = pathKey(cwd);
    return {
      project: projects.find((project) => pathKey(project.path) === resolvedCwd),
      status: 404,
      error: "Project not found for plugin API request",
      projectId,
      cwd,
      availableProjects
    };
  }
  return {
    status: 400,
    error: "Missing cwd or projectId",
    availableProjects
  };
}

function readModelConfigModels(body: Record<string, unknown>, key: string): UiModelConfigModel[] {
  const value = body[key];
  if (!Array.isArray(value)) {
    throw new Error("Invalid request");
  }
  return value.map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error("Invalid request");
    }
    const record = item as Record<string, unknown>;
    return {
      id: readString(record, "id"),
      name: readOptionalString(record, "name") ?? "",
      api: readOptionalString(record, "api") ?? "",
      baseUrl: readOptionalString(record, "baseUrl") ?? "",
      reasoning: readOptionalBoolean(record, "reasoning") ?? false,
      ...(record.reasoningMode === 'auto' || record.reasoningMode === 'supported' || record.reasoningMode === 'unsupported' ? { reasoningMode: record.reasoningMode as 'auto' | 'supported' | 'unsupported' } : {}),
      ...(record.visionMode === 'auto' || record.visionMode === 'supported' || record.visionMode === 'unsupported' ? { visionMode: record.visionMode as 'auto' | 'supported' | 'unsupported' } : {}),
      thinkingCompat: readThinkingCompatFormat(record, "thinkingCompat"),
      thinkingLevelMap: readThinkingLevelMap(record, "thinkingLevelMap"),
      developerRoleMode: readDeveloperRoleMode(record, "developerRoleMode"),
      maxTokensField: readMaxTokensField(record, "maxTokensField"),
      sessionAffinityFormat: readSessionAffinityFormat(record, "sessionAffinityFormat"),
      strictTools: readOptionalBoolean(record, "strictTools") ?? false,
      input: readStringArray(record, "input"),
      cost: readModelTokenCost(record, "cost"),
      contextWindow: readNullableNumber(record, "contextWindow"),
      inputTokenLimit: readNullableNumber(record, "inputTokenLimit"),
      maxTokens: readNullableNumber(record, "maxTokens")
    };
  });
}

function readModelTokenCost(body: Record<string, unknown>, key: string) {
  const value = body[key];
  if (value === undefined || value === null) return emptyModelTokenCost();
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid request");
  }
  const record = value as Record<string, unknown>;
  return {
    input: readNullableNonNegativeNumber(record, "input"),
    output: readNullableNonNegativeNumber(record, "output"),
    cacheRead: readNullableNonNegativeNumber(record, "cacheRead"),
    cacheWrite: readNullableNonNegativeNumber(record, "cacheWrite")
  };
}

function emptyModelTokenCost() {
  return { input: null, output: null, cacheRead: null, cacheWrite: null };
}

function readNullableNonNegativeNumber(body: Record<string, unknown>, key: string): number | null {
  const value = body[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error("Invalid request");
  }
  return value;
}

function readCapabilityModelGroups(body: Record<string, unknown>, key: string): UiModelCapabilityGroups {
  const value = body[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid request");
  }
  const record = value as Record<string, unknown>;
  return {
    embedding: readCapabilityModelGroup(record, "embedding"),
    imageGeneration: readCapabilityModelGroup(record, "imageGeneration"),
    videoGeneration: readCapabilityModelGroup(record, "videoGeneration"),
    textToSpeech: readCapabilityModelGroup(record, "textToSpeech"),
    speechToText: readCapabilityModelGroup(record, "speechToText")
  };
}

function readCapabilityModelGroup(body: Record<string, unknown>, key: UiModelCapabilityKind) {
  const value = body[key];
  if (value === undefined) return { defaultModel: "", models: [] };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid request");
  }
  const record = value as Record<string, unknown>;
  const models = readCapabilityModels(record, "models", key);
  return {
    defaultModel: readOptionalString(record, "defaultModel") ?? "",
    models
  };
}

function readCapabilityModels(body: Record<string, unknown>, key: string, kind: UiModelCapabilityKind): UiCapabilityModelConfig[] {
  const value = body[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error("Invalid request");
  }
  return value.map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error("Invalid request");
    }
    const record = item as Record<string, unknown>;
    return {
      id: readString(record, "id"),
      name: readOptionalString(record, "name") ?? "",
      provider: readOptionalString(record, "provider") ?? "",
      api: readOptionalString(record, "api") ?? "",
      baseUrl: readOptionalString(record, "baseUrl") ?? "",
      apiKey: readOptionalString(record, "apiKey") ?? "",
      authHeader: readOptionalBoolean(record, "authHeader") ?? false,
      input: readStringArray(record, "input"),
      output: readStringArray(record, "output"),
      dimensions: readNullableNumber(record, "dimensions"),
      timeoutMs: readNullableNumber(record, "timeoutMs"),
      ...readCapabilityModelDetails(record, kind)
    };
  });
}

function readDeveloperRoleMode(body: Record<string, unknown>, key: string): UiModelConfigModel["developerRoleMode"] {
  const value = readOptionalString(body, key) ?? "inherit";
  return normalizeDeveloperRoleMode(value);
}

function readMaxTokensField(body: Record<string, unknown>, key: string): UiModelConfigModel["maxTokensField"] {
  const value = readOptionalString(body, key) ?? "";
  return normalizeMaxTokensField(value);
}

function readSessionAffinityFormat(body: Record<string, unknown>, key: string): UiModelConfigModel["sessionAffinityFormat"] {
  const value = readOptionalString(body, key) ?? "";
  return normalizeSessionAffinityFormat(value);
}

function readThinkingCompatFormat(body: Record<string, unknown>, key: string): UiModelConfigModel["thinkingCompat"] {
  const value = readOptionalString(body, key) ?? "";
  return normalizeThinkingCompatFormat(value);
}

function readThinkingLevelMap(body: Record<string, unknown>, key: string): UiModelConfigModel["thinkingLevelMap"] {
  const value = body[key];
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid request");
  }
  return normalizeThinkingLevelMap(value as Record<string, unknown>);
}

function readNullableNumber(body: Record<string, unknown>, key: string): number | null {
  const value = body[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("Invalid request");
  }
  return value;
}

function readOptionalNumber(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("Invalid request");
  }
  return value;
}

function readOptionalStringArray(body: Record<string, unknown>, key: string): string[] | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("Invalid request");
  }
  return value;
}

function readResourceImportKind(body: Record<string, unknown>): ResourceImportKind {
  const value = readString(body, "kind");
  if (value === "app" || value === "plugin" || value === "skill") return value;
  throw new Error("kind 必须是 plugin 或 skill");
}

function readResourceImportScope(body: Record<string, unknown>): ResourceImportScope {
  const value = readOptionalString(body, "scope") ?? "project";
  if (value === "global" || value === "project") return value;
  throw new Error("scope 必须是 global 或 project");
}

function omitKeys(body: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const omitted = new Set(keys);
  return Object.fromEntries(Object.entries(body).filter(([key]) => !omitted.has(key)));
}

function readPiPackageVersion(): string | undefined {
  try {
    const packageJsonPath = join(piPackageDir, "package.json");
    const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as unknown;
    return isRecord(parsed) && typeof parsed.version === "string" ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

function shutdown(): Promise<void> {
  return shutdownTask ??= performShutdown();
}

async function performShutdown(): Promise<void> {
  shuttingDown = true;
  // Stop admission before releasing owners. Repeated signals share this whole
  // operation, so an old stop cannot race a second cleanup or start new work.
  const serverClosed = new Promise<void>(resolve => server.close(() => resolve()));
  server.closeAllConnections();
  let failed = false;
  const stop = async (label: string, operation: () => unknown | Promise<unknown>) => {
    try { await operation(); }
    catch (error) { failed = true; console.error(`[Pinory] Shutdown failed: ${label}`, error); }
  };
  await stop("pending user input", () => { secretUnlocks().cancelProvider(); userInputs.cancelWhere(() => true); });
  // A startup already in progress must settle before stopping its scheduler.
  await stop("background startup", () => ownerServicesStart);
  // Stop accepting directory cursors immediately. These workers only read; a
  // kernel-stalled read must not hold up the rest of host shutdown. Worker
  // retirement retains physical accounting until exit and unrefs its handle.
  await stop("directory readers", async () => {
    void (await import('../core/security/native-filesystem.ts')).nativeFilesystem.close().catch(error => console.warn('[Pinory] Directory reader shutdown failed', error));
  });
  await stop("background scheduler", async () => (await import("../core/extension-background.ts")).stopExtensionBackground());
  await stop("browser services", () => stopBrowserServices());
  await stop("project services", () => stopAllProjectPluginServices(listProjects(), "shutdown"));
  await stop("extension modules", () => disposeExtensionModules());
  await stop("secret providers", () => secretProviderRegistry.invalidate());
  await stop("Agent sessions", () => destroyAllRpcSessions());
  await stop("security audit", () => flushSecurityAuditLogs());
  await stop("managed executions", () => stopManagedExecutions());
  // Keep project containers and their volumes across a normal backend restart.
  // A later acquire() starts the stopped container in place; explicit project
  // deletion and boundary replacement still remove their old resources.
  await stop('native file services', async () => (await import('../core/system/docker-native-sources.ts')).closeNativeFileSources());
  await stop("project containers", () => projectContainers.stopAll());
  await stop("WSL prewarm", () => wslPrewarm);
  await stop("WSL engine lease", async () => (await import("../core/security/sandbox/wsl-engine.ts")).releaseWslEngine());
  await stop("authentication", () => ownerAuth.dispose());
  await serverClosed;
  await stop("control plane", () => closeControlPlane());
  process.exit(failed ? 1 : 0);
}
