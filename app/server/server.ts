import type { Skill } from "@earendil-works/pi-coding-agent";
import { createHash,randomUUID } from "node:crypto";
import { createReadStream,existsSync,mkdirSync,readdirSync,readFileSync,statSync,writeFileSync } from "node:fs";
import { createServer,type IncomingMessage,type OutgoingHttpHeaders,type ServerResponse } from "node:http";
import { handleServiceAccountsApi } from './service-accounts-api.ts';
import { interfaceLocaleStore } from "../core/interface-locales.ts";
import { InterfacePreferenceStore, validateInterfaceLanguagePreference } from "../core/interface-preferences.ts";
import { interfaceLocaleEndpoint, interfacePreferenceEndpoint, preferredLanguage, workspaceLocaleEndpoint, type InterfacePreferenceState } from "../shared/interface-locales.ts";
import { hostConnection } from '../core/platform/hosts.ts';
import { handlePlatformLogin } from './platform-login.ts';
import { OnlineOwnerLogin } from './online-owner-login.ts';
import { assertExternalTransportAccess, modelConfigForCaller } from './external-access.ts';
import { extensionHttpRoute,extensionRouteProjectId } from './extension-http-routes.ts';
import { closeServiceAccounts, serviceAccounts } from '../core/platform/index.ts';
import { activePersonalIssuer } from '../core/platform/installation.ts';
import { tmpdir } from "node:os";
import { basename,dirname,extname,isAbsolute,join,normalize,resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { open, readFile as readStaticFile, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { activeModelScope, catalogConnectionKey, modelOwnerOptions, modelRuntimeOptions, projectModelsFile, readEffectiveModelConfiguration, resetProjectModels, selectModelScope, useProjectModelLogin } from "../core/model-config.ts";
import { modelAuthPath, modelCredentialTypes } from "../core/model-credentials.ts";
import { installBuiltinBrowserService } from "../builtin-apps/browser/host-port.ts";
import { browserProviderSettings, changeBrowserProvider, BrowserProviderConflict } from "../builtin-apps/browser/provider.ts";
import { invalidateBrowserViewers } from "../builtin-apps/browser/panel.ts";
import { revokeBrowserPlugin,stopBrowserServices } from "../builtin-apps/browser/service.ts";
import { currentProjectAgent } from "../core/agent-context.ts";
import { agentResources } from "../core/agent-resources.ts";
import { readFileAssociations,updateFileAssociations } from "../core/apps/file-associations.ts";
import { decorateAppLaunchHtml } from "../core/apps/launch.ts";
import { discoverApps } from "../core/apps/registry.ts";
import { appCatalogChanges } from "../core/apps/catalog-changes.ts";
import { getAppConnectionById,invalidateAppConnections,revokeSessionAppConnections } from "../core/apps/service.ts";
import { appUiNavigation,appUiScope,withAppUiOrigin } from "../core/apps/ui-navigation.ts";
import { collectCapabilityCatalog,publicCapability,type CapabilityCatalogEntry } from "../core/capability-catalog.ts";
import { closeControlPlane,controlPlane } from "../core/control-plane/index.ts";
import { applyProjectExecutionSettings,destroyAllRpcSessions,forceRefreshProjectMcpToolCaches,initializeExecutionLifecycle,invalidateRpcSessions,invalidateRpcSessionsForProject,ProjectExecutionModePermissionError,quiesceProjectExecutionServices,refreshExtensionAfterMutation,refreshProjectMcpToolCaches,removeProjectExecutionEnvironments,stopExtensionResourcesForMutation } from "../core/execution-lifecycle.ts";
import { RunnerUnavailableError } from "../core/security/sandbox/types.ts";
import { authorizeExecutionAsync } from "../core/execution-policy.ts";
import { resolveExtensionPanelAsset } from "../core/extension-assets.ts";
import { runExtensionConfigPanelProcess } from "../core/extension-config-panel.ts";
import { extensionPackageDisplayPath } from "../core/extension-display-path.ts";
import { importManagedResource } from "../core/extension-lifecycle-coordinator.ts";
import { disposeExtensionModules } from "../core/extension-module-host.ts";
import {
projectServiceStatus,
reconcileProjectPluginServices,
scheduleProjectEntryServices,
scheduleProjectPluginServicesReconcile,
stopAllProjectPluginServices,
stopProjectExtensionServices
} from "../core/extension-service-supervisor.ts";
import { readExtensionBackgroundState,readSettingsRecord,setExtensionEntry } from "../core/extension-settings.ts";
import { findEnabledExtensionUiPanel,resolveExtensionUiPanelMedia } from "../core/extension-ui-panels.ts";
import { invalidateFileConnectionCredentials,setFileConnectionCredentialResolver } from '../core/file-connections.ts';
import { applyGitReviewAction,gitReviewErrorMessage,readGitReviewDiff,readGitReviewSummary } from "../core/git-review.ts";
import { projectSessionTreeForTransport } from "../core/history-images.ts";
import { inputCountingStatuses } from "../core/input-counting-status.ts";
import { writeJsonAtomic } from "../core/json-file.ts";
import { cleanupOrphanedMcpWorkers,listMcpRuntimes } from "../core/mcp-runtime-registry.ts";
import { scheduleProjectResultCleanup } from "../core/project-temp-results.ts";
import { fetchProviderModelCatalog } from "../core/model-catalog.ts";
import { assertCapabilityModelProtocols,deleteProviderConfig,normalizeDeveloperRoleMode,normalizeMaxTokensField,normalizeRuntimeModelInput,normalizeSessionAffinityFormat,normalizeThinkingCompatFormat,normalizeThinkingLevelMap,readModelsConfig,saveCapabilityModelsConfig,saveDefaultChatModel,saveProviderConfig,type ModelConfigScope,type UiCapabilityModelConfig,type UiModelCapabilityGroups,type UiModelCapabilityKind,type UiModelConfigModel,type UiModelsConfig } from "../core/model-config.ts";
import { handleModelUsageApi } from "./model-usage-api.ts";
import { isSameOrInsideDirectory,normalizePathInput,pathKey } from "../core/path-utils.ts";
import {
agentDir,
appHomeDir,
globalModelsFile,
globalSettingsFile,
hostStateDir,
piPackageDir,
projectRoot,
projectSessionDir,
resourceExtensionsDir,
resourcePromptsDir,
resourcesDir,
resourceSkillsDir
} from "../core/paths.ts";
import { discoverPluginResources } from "../core/plugin-discovery.ts";
import { discoverPluginResourcesWithManifests } from "../core/plugin-discovery.ts";
import { extensionSettingsDocuments, readExtensionConfigState, type ExtensionSettingsDocuments } from "../core/extension-settings.ts";
import {
extensionPluginName,
isExtensionAllowedByPluginSettings,
normalizePluginConfigPatch,
readPluginConfigState,
readPluginEnableState,
readPluginManifest,
setPluginConfig,
setPluginEnabled
} from "../core/plugin-manifest.ts";
import { PluginTransactionError } from "../core/plugin-transaction.ts";
import { BotServiceError } from "../core/bots/failure.ts";
import { inProjectAgent,listProjectAgents,readProjectAgent,resolveProjectAgent } from "../core/project-agents.ts";
import { beginProjectTransition } from "../core/project-execution-gate.ts";
import { isApprovalMode,isApprovalTimeoutMs,readProjectRuntimeSettings,writeProjectRuntimeSettings } from "../core/project-settings.ts";
import { addProject,deleteProject,findProject,findProjectOrDefault,listProjectFiles,listProjects,renameProject } from "../core/project-store.ts";
import { PromptSettingsError,readPromptSettings,savePromptSettings } from "../core/prompt-settings.ts";
import { currentRequestIdentity, withRequestIdentity } from "../core/request-identity.ts";
import { workspacePresentationApi } from "../shared/workspace-routes.ts";
import { isRecoveryEntry, recoveryDocument } from "./workspace-recovery-navigation.ts";
import { workspaceThemeDataApi } from "../shared/workspace-theme-data.ts";
import { previewResourceImport,ResourceImportValidationError,type ResourceImportKind,type ResourceImportScope } from "../core/resource-import.ts";
import { assertResourceScopeAllowed, canManageGlobalResources, ResourceScopeError } from "../core/resource-scope.ts";
import { createPinoryEnvironment,ensurePinoryRuntimeDirs } from "../core/runtime-env.ts";
import {
loadedRpcManager,
loadPiAi,
loadPiCodingAgent,
loadPiModelRuntime,
loadResourcePolicy,
loadRpcManager,
loadSessionReader,
readyRpcManager
} from "../core/runtime-loader.ts";
import { configureSecretBroker,SecretBroker,secretBroker,SecretBrokerError } from "../core/secret-broker.ts";
import { SecretProviderRegistry } from "../core/secret-provider-registry.ts";
import { hostSecretAutomation } from "../core/secret-automation.ts";
import { configureSecretUnlocks,SecretUnlockError,SecretUnlockRequests,secretUnlocks } from "../core/secret-unlock.ts";
import { ApprovalDecisionError } from "../core/security/approval.ts";
import { flushSecurityAuditLogs } from "../core/security/audit.ts";
import { currentSecurityContext } from "../core/security/context.ts";
import { ExecutionPathContext } from "../core/security/execution-path-context.ts";
import { isolatedProjectMount } from "../shared/execution-mode.ts";
import { decideExtensionPermission } from "../core/security/permission-settings.ts";
import { runnerConfigStore,validateRunnerConfig } from "../core/security/runner-config.ts";
import { checkSandboxRunner,invalidateSandboxRunnerPreparation,isSandboxRunnerPrepared,runnerConfigurationStatus } from "../core/security/runner-probe.ts";
import { ExecutionRunner,stopManagedExecutions } from "../core/security/runner.ts";
import { configureAutomaticCredentialRevocation, getSecurityRuntime } from "../core/security/runtime.ts";
import { projectContainers } from "../core/security/sandbox/project-containers.ts";
import { projectSecretAuthorization } from "../core/security/secret-authorization.ts";
import { getSessionReplayEvents,onSequencedSessionEvent,sessionEventCursor,type SequencedSessionEvent } from "../core/session-events.ts";
import { listSessions,readSessionFileInfo } from "../core/session-store.ts";
import { emptyTurnReview,readLatestTurnReview,readLatestTurnReviewDiff,TurnReviewError,undoLatestTurnFile } from "../core/turn-review.ts";
import type { BootstrapResponse,HealthResponse,JsonValue,UiConfigSummary,UiProject,UiPromptFile,UiResourceItem,UiSkillItem } from "../core/types.ts";
import { userInputs } from "../core/user-input.ts";
import { UserWaitError } from "../core/user-wait.ts";
import { readWebAccessSettings } from "../core/web-settings.ts";
import { workspaceShellPolicy } from "../core/workspace-policy.ts";
import { agentAllowsCapability } from "../shared/agents.ts";
import { chatProtocolDefaults } from "../shared/chat-protocol-defaults.ts";
import { isExecutionMode } from "../shared/execution-mode.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { appOpensFile } from "../shared/file-associations.ts";
import { readCapabilityModelDetails } from "../shared/media-capabilities.ts";
import { dispatchAgentCommand } from "./agent-command.ts";
import { isAppSandboxPath,requiresApiAuthentication } from "./api-auth-policy.ts";
import { previewResourceRoute } from "../shared/preview-route.ts";
import { previewOwner } from "../core/apps/document-previews.ts";
import { handleAppApi } from "./app-api.ts";
import { deliveryRoute } from "./delivery-policy.ts";
import { upgradeAppEvents } from "./app-event-bridge.ts";
import { handleAttachmentApi } from "./attachment-api.ts";
import { callExtensionHttpApi,callExtensionServerApi } from "./extension-server-api.ts";
import { upgradeExtensionBusiness } from "./extension-websocket-bridge.ts";
import { contentType,HttpError,readBoolean,readIntegerQuery,readJsonBody,readOptionalBoolean,readOptionalString,readRequiredQueryString,readString,readStringArray,sendHtml,sendJson,sendText,sessionImportBodyMaxBytes } from "./http.ts";
import { OwnerAuthentication } from "./owner-auth.ts";
import { handleLaunchMetadata } from "./platform-api.ts";
import { handleProjectAgentsApi } from "./project-agents-api.ts";
import { handleBotInvocation, handleBotsApi } from "./bots-api.ts";
import { BotRepository } from "../core/bots/repository.ts";
import { localBots } from "../core/bots/service.ts";
import { createRequestLifetime } from "./request-lifecycle.ts";
import { handleResourceUninstallApi } from "./resource-uninstall-api.ts";
import { createMessagePage,prepareSessionPathMessageProjection,projectSessionPathMessagePage,type SessionPathMessageProjection } from "./session-message-projection.ts";
import { transcriptThreshold } from "../core/transcript-index.ts";
import { TranscriptReader } from "./transcript-reader.ts";
import { loadPiSessionStore } from "../core/pi-session-store.ts";
import { SessionReadCache } from "./session-read-cache.ts";
import { recordedSystemPrompt } from "../core/recorded-system-prompt.ts";
import { SseWriter } from "./sse-writer.ts";
import { publishWorkspacePolicy, subscribeWorkspacePolicy, upgradeWorkspaceUpdates, workspaceUpdatesSocketPath } from "./workspace-policy-events.ts";
import { assertSameOrigin,rejectDisallowedWebHost,rejectDisallowedWebUpgrade } from "./web-host-policy.ts";

const host = process.env.PINORY_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.PINORY_PORT ?? "30143", 10);
const interfacePreferences = new InterfacePreferenceStore(controlPlane().database);
const webAccess = readWebAccessSettings(globalSettingsFile);
const uiPanelSessionOwnershipCacheTtlMs = 30_000;
const uiPanelSessionOwnershipCacheLimit = 512;
const uiPanelSessionOwnershipCache = new Map<string, { projectPath: string; expiresAt: number }>();
const defaultMessageLimit = 200;
const maxMessageLimit = 1000;
const sessionReadCache = new SessionReadCache<SessionReadCacheValue>(8, 64 * 1024 * 1024);
const transcriptReader = new TranscriptReader();
const piPackageVersion = readPiPackageVersion();
const projectPluginStartupDelayMs = 5000;
const availableModelsRequests = new Map<string, Promise<ModelsResponse>>();
const skillCatalogRequests = new Map<string, Promise<UiSkillItem[]>>();

type SessionReadCacheValue =
  | { kind: "tree"; leafId: string | null; tree: JsonValue }
  | {
      kind: "messages";
      leafId: string | null;
      tree: JsonValue;
      header: { id: string; cwd: string; timestamp: string } | null;
      sessionName: string;
      contextSettings: { thinkingLevel: string; model: JsonValue | null; systemPrompt: string | null };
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
const secretAutomationStore = hostSecretAutomation(join(hostStateDir, "automatic-credentials"));
configureAutomaticCredentialRevocation(secretAutomationStore && (id => secretAutomationStore.remove(id)));
configureSecretUnlocks(new SecretUnlockRequests(secretProviderRegistry));
setFileConnectionCredentialResolver(async(projectDir,reference,signal)=>{
  signal?.throwIfAborted();
  const [username,password]=await Promise.all([secretProviderRegistry.resolve(projectDir,reference,{field:'username'}),secretProviderRegistry.resolve(projectDir,reference,{field:'secret'})]);
  signal?.throwIfAborted();return {username,password};
});

installBuiltinBrowserService();
function invalidateHostedBotSources(projectDir?: string) {
  void import("../core/bots/source-readiness.ts").then(({ botSourceReadiness }) =>
    botSourceReadiness.invalidate(projectDir ? controlPlane().projects.findByPath(projectDir)?.id : undefined));
}
initializeExecutionLifecycle({
  invalidateSecrets: (id, kind, projectDir) => secretProviderRegistry.invalidate(id, kind, projectDir),
  resourceChanged: invalidateHostedBotSources,
  projectExecutionModeChanged: invalidateHostedBotSources,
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
}, secretAutomationStore && {
  async save(project, id, request) {
    const slot = await secretProviderRegistry.exportForAutomation(project, request.secretRef, request.field);
    await secretAutomationStore.save(id, slot);
  },
  async load(project, id, request) {
    const slot = await secretAutomationStore.load(id);
    if (slot && await secretProviderRegistry.automationIsCurrent(project, request.secretRef, slot.revision)) return slot.value;
  },
  remove: id => secretAutomationStore.remove(id),
}));

let backgroundStarted = false;
const ownerAuth = new OwnerAuthentication(controlPlane().identity, join(hostStateDir, "owner-setup-code"), startOwnerServices, request => {
  // An opaque App frame has no owner cookie. Its live capability remains bound
  // to the owner session that opened it, including expiry and revocation.
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  const preview = previewResourceRoute.exec(path);
  if (preview) { try { return previewOwner(preview[1]!); } catch { return undefined; } }
  const view = path.match(/^\/api\/apps\/view\/([^/]+)\//);
  if (!view) return undefined;
  try { return getAppConnectionById(view[1]!).ownerSessionId; } catch { return undefined; }
});
// Refuse unconverted host metadata before accepting any request or starting jobs.
ownerAuth.externalLogin = () => hostConnection().loginInfo();
ownerAuth.onlineLogin = () => {
  const identity = controlPlane().identity;
  const issuer = !identity.managed && activePersonalIssuer(identity.binding());
  return issuer ? { name: new URL(issuer).host, url: '/api/auth/online/start' } : undefined;
};
ownerAuth.validateSession = session => hostConnection().validate(session);
ownerAuth.identity.onProjectsRemoved(revokeSessionAppConnections);
ownerAuth.identity.onRevoked(revokeSessionAppConnections);
const onlineOwnerLogin=new OnlineOwnerLogin();
listProjects();
const stopProjectResultCleanup = scheduleProjectResultCleanup(listProjects);
serviceAccounts().onChanged(() => {
  void import('../core/platform/market-delivery.ts').then(m=>m.resumeMarketSharing()).catch(()=>{});
  void import("../core/bots/source-readiness.ts").then(({ botSourceReadiness }) => botSourceReadiness.invalidate());
  const manager = loadedRpcManager();
  if (manager) void manager.then(module => module.markRpcAccountModelsChanged()).catch(error => console.warn('账号模型目录刷新失败', error));
});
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
    await route(request, response);
  } catch (error) {
    if (response.headersSent || response.writableEnded) {
      console.error("Request failed after sending headers", { method: request.method, error });
      if (!response.writableEnded) response.destroy(error instanceof Error ? error : undefined);
      return;
    }
    const headers = /^\/api\/(secrets|interactions|_secret-broker)\//.test(request.url ?? "") ? noStoreHeaders() : {};
    if (error instanceof ResourceScopeError) {
      sendJson(response, 403, { error: error.message }, headers);
      return;
    }
    if ((error instanceof SecretBrokerError || error instanceof HttpError) && error.statusCode < 500) {
      sendJson(response, error.statusCode, { error: error.message }, headers);
      return;
    }
    if (error instanceof BotServiceError && error.status < 500) {
      sendJson(response, error.status, { error: error.message }, headers);
      return;
    }
    const transaction = error instanceof PluginTransactionError ? {
      replaced: error.transaction.replaced,
      rolledBack: error.transaction.rolledBack,
      phases: error.transaction.phases.map(({ name, status }) => ({ name, status })),
    } : undefined;
    const validation = error instanceof PluginTransactionError ? error.cause : error;
    if (validation instanceof ResourceImportValidationError) {
      sendJson(response, 400, { error: `导入包校验失败：${validation.message}`, transaction }, headers);
      return;
    }
    console.error("Unhandled request error", { method: request.method, url: request.url?.split("?", 1)[0], error });
    const status = error instanceof HttpError || error instanceof SecretBrokerError ? error.statusCode
      : error instanceof BotServiceError ? error.status : 500;
    sendJson(response, status, { error: "服务器内部错误", transaction }, headers);
  }
});

server.on("upgrade", (request, socket, head) => {
  if (shuttingDown) { socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n"); return; }
  rejectDisallowedWebUpgrade(request, socket, webAccess);
  if (socket.destroyed) return;
  const identity = ownerAuth.authenticate(request);
  if (!identity) { socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return; }
  const upgrade = () => {
    const current = ownerAuth.authenticate(request);
    if (!current || socket.destroyed) { socket.destroy(); return; }
    let route: URL;
    try {
      route = new URL(request.url ?? "/", "http://localhost");
      if(current.access?.delivery && !deliveryRoute("GET",route.pathname,true)){socket.destroy();return;}
      ownerAuth.track(current, socket, route.pathname === workspaceUpdatesSocketPath
        ? route.searchParams.get("projectId") ?? undefined : extensionRouteProjectId(route.pathname));
    } catch { socket.destroy(); return; }
    withRequestIdentity({ ...current, ownerSessionId: current.sessionId }, () => {
      if (route.pathname === workspaceUpdatesSocketPath) return upgradeWorkspaceUpdates(request, socket, head, route, findProject);
      if (!upgradeAppEvents(request, socket, head)
        && !upgradeExtensionBusiness(request, socket, head, { findProject, authenticated: request => Boolean(ownerAuth.authenticate(request)) })) socket.destroy();
    });
  };
  if (identity.provider === 'oidc') void hostConnection().validate(identity).then(upgrade).catch(() => socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"));
  else upgrade();
});
server.listen(port, host, () => {
  hostConnection().start({
    botPolicyChanged: () => {
      localBots.capacityChanged();
      void import("../core/bots/source-readiness.ts").then(({ botSourceReadiness }) => botSourceReadiness.invalidate());
      publishWorkspacePolicy();
    },
    controlUnavailable: publishWorkspacePolicy,
  });
  // Managed private Bot jobs also need the queue when this host has no local owner.
  if (ownerAuth.identity.managed) localBots.start();
  if (hostConnection().summary()) void import("../core/bots/source-readiness.ts").then(({ botSourceReadiness }) => botSourceReadiness.invalidate());
  console.log(`Pinory server listening on http://${host}:${port}`);
  // Recover workers left by a crashed Pinory process after HTTP is already
  // available. Ownership files are keyed by the parent PID and start time, so
  // cleanup cannot claim workers created by this process generation.
  void cleanupOrphanedMcpWorkers().then(({ inspected, terminated }) => {
    if (inspected || terminated) {
      console.info(`[Pinory] MCP orphan cleanup finished: inspected=${inspected}, terminated=${terminated}`);
    }
  }).catch(error => {
    console.warn(`[Pinory] MCP orphan cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!ownerAuth.identity.initialized) console.log(`[Pinory] 请设置本机所有者。远程初始化码保存在 ${join(hostStateDir, "owner-setup-code")}`);
  else startOwnerServices();
});

function startOwnerServices(): void {
  if (shuttingDown || backgroundStarted || !ownerAuth.identity.initialized) return;
  backgroundStarted = true;
  void import('../core/platform/market-delivery.ts').then(m=>m.resumeMarketSharing()).catch(e=>console.warn('Marketplace sharing unavailable',e));
  ownerServicesStart = withRequestIdentity(ownerAuth.identity.ownerIdentity(), async () => {
    localBots.start();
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

function scheduleStartupProjectPluginServices(): void {
  const timer = setTimeout(() => {
    if (shuttingDown) return;
    void import("../core/extension-dependency-lifecycle.ts").then(async ({ recoverProjectDependencyInstalls }) => {
      if (shuttingDown) return;
      const projects = listProjects();
      await recoverProjectDependencyInstalls(projects);
      if (!shuttingDown) scheduleProjectPluginServicesReconcile(projects, "startup");
    }).catch(error => console.warn("Project services recovery unavailable", error));
  }, projectPluginStartupDelayMs);
  timer.unref();
}

async function applyModelConfigChange(before: ReturnType<typeof readModelsConfig>, after: ReturnType<typeof readModelsConfig>, projectDir?: string) {
  const { classifyModelConfigChange } = await import('../core/model-config-changes.ts');
  const change = classifyModelConfigChange(before, after);
  if (change.runtimeProviders.length || change.metadataProviders.length ||
      JSON.stringify(before.defaultChatModel) !== JSON.stringify(after.defaultChatModel)) {
    invalidateHostedBotSources(projectDir);
  }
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

async function resolveReviewSession(project: UiProject, agentId: string | undefined, sessionId: string) {
  if (!sessionId) return null;
  const file = await inProjectAgent(project.path, agentId, () => resolveSessionPath(sessionId, project.path));
  if (!file) return null;
  // resolveSessionPath scopes lookup to this project's Agent. Isolated transcripts can record the guest cwd.
  const { cwd } = readSessionFileInfo(file);
  return cwd && (pathKey(cwd) === pathKey(project.path)
    || cwd === isolatedProjectMount && readProjectRuntimeSettings(project.path).executionMode === "project-isolated") ? file : null;
}

async function getLoadedRpcSession(sessionId: string) {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return undefined;
  const { getRpcSession: readRpcSession } = await managerPromise;
  return readRpcSession(sessionId);
}

function interfacePreferenceSnapshot(identity: NonNullable<ReturnType<typeof currentRequestIdentity>>, projectId?: string,
  state = interfacePreferences.read(identity.userId, projectId)): InterfacePreferenceState {
  return { ...state, projectId: projectId ?? null,
    ...(projectId && !identity.access?.delivery && { extensions: interfacePreferences.extensions(identity.userId, projectId) }),
  };
}

async function handleInterfacePreferenceRequest(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const identity = currentRequestIdentity();
  if (!identity) throw new HttpError(401, "Unauthorized");
  assertSameOrigin(request);
  const session = request.headers["x-pinory-session"];
  if (session !== undefined && session !== identity.ownerSessionId) throw new HttpError(409, "Session changed");
  const projectId = url.searchParams.get("projectId") || undefined;
  if (projectId && !findProject(projectId)) throw new HttpError(404, "项目不存在或无访问权");
  const { userId } = identity;
  const send = (state: ReturnType<InterfacePreferenceStore["read"]>) =>
    sendJson(response, 200, interfacePreferenceSnapshot(identity, projectId, state), noStoreHeaders());
  if (request.method === "GET") {
    return send(interfacePreferences.read(userId, url.searchParams.get("scope") === "global" ? undefined : projectId));
  }
  if (request.method === "DELETE") {
    if (!projectId) throw new HttpError(400, "清除项目语言设置需要有效项目");
    return send(interfacePreferences.clearProject(userId, projectId));
  }
  if (request.method === "PATCH") {
    if (!projectId) throw new HttpError(400, "扩展语言设置需要有效项目");
    const { extension, language } = await readJsonBody(request);
    if (!interfacePreferences.saveExtension(userId, projectId, extension, language))
      throw new HttpError(400, "扩展语言设置无效或已达上限");
    return sendJson(response, 200, { extension, language }, noStoreHeaders());
  }
  if (request.method !== "PUT") throw new HttpError(405, "Method not allowed");
  const body = await readJsonBody(request);
  const scope = body.scope;
  if (scope !== "global" && scope !== "project") throw new HttpError(400, "语言保存范围无效");
  if (scope === "project" && !projectId) throw new HttpError(400, "项目语言设置需要有效项目");
  let preference: ReturnType<typeof validateInterfaceLanguagePreference>;
  try { preference = validateInterfaceLanguagePreference(body.preference); }
  catch { throw new HttpError(400, "语言选择无效"); }
  return send(interfacePreferences.save(userId, scope, preference, projectId));
}

function assertProjectManagementAllowed(permissionProjectId?: string): void {
  if (workspaceShellPolicy().projectNavigation !== "local-picker") throw new HttpError(403, "项目由部署管理端分配。");
  if (currentRequestIdentity()?.provider !== "local-owner") throw new HttpError(403, "只有本机所有者可以管理本机项目。");
  const projectDir = currentSecurityContext()?.projectDir
    ?? (permissionProjectId ? findProject(permissionProjectId)?.path : undefined);
  if (!projectDir) throw new HttpError(400, "项目管理需要有效的当前权限项目。");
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
  if (request.method === "GET" && pathname === interfaceLocaleEndpoint) {
    const requested = url.searchParams.getAll("language").slice(0, 8);
    const data = await interfaceLocaleStore.read(requested);
    sendJsonNegotiated(request, response, 200, { ...data, selected: preferredLanguage(requested, data.names) },
      { "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" }, { revalidate: true });
    return;
  }
  // The public login shell must boot even when the managed session needs renewal.
  if (request.method === "GET" && (pathname === "/" || pathname === "/index.html" || isRecoveryEntry(pathname) || pathname.startsWith("/assets/"))) {
    await serveStatic(request, pathname, response);
    return;
  }
  if (await handlePlatformLogin(request, response, url)) return;
  const session = await ownerAuth.authenticateRequest(request);
  const dispatch = () => routeWithSession(request, response, url);
  if (session) await withRequestIdentity({ ...session, ownerSessionId: session.sessionId }, dispatch);
  else await dispatch();
}

async function routeWithSession(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const { pathname } = url;
  const caller=currentRequestIdentity();
  if(caller?.access?.delivery && !deliveryRoute(request.method??"",pathname)){
    if(pathname.startsWith("/launch/")){response.writeHead(302,{Location:"/","Cache-Control":"no-store"});response.end();return;}
    throw new HttpError(403,"此账号仅允许使用管理员指定的应用");
  }
  if (pathname.startsWith("/api/bot-invocation/") && await handleBotInvocation(request, response, url)) return;
  if (await onlineOwnerLogin.handle(request,response,url)) return;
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
  if (ownerSession) ownerAuth.track(ownerSession, response, extensionRouteProjectId(pathname) ?? url.searchParams.get("projectId") ?? undefined);

  const project = pathname !== "/api/sessions/import" && /^\/api\/(?:sessions(?:\/|$)|agent\/)/.test(pathname)
    && findProject(url.searchParams.get("projectId") ?? "");
  if (project) {
    await inProjectAgent(project.path, url.searchParams.get("agentId") ?? undefined, () => authenticatedRoute(request, response, url));
  } else await authenticatedRoute(request, response, url);
}

async function authenticatedRoute(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const pathname = url.pathname;
  if (pathname === interfacePreferenceEndpoint) return handleInterfacePreferenceRequest(request, response, url);
  if (pathname === workspaceLocaleEndpoint && request.method === "GET") {
    assertSameOrigin(request);
    const session = currentRequestIdentity()?.ownerSessionId;
    if (!session) throw new HttpError(401, "Unauthorized");
    if (request.headers["x-pinory-session"] !== session) throw new HttpError(409, "Session changed");
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) throw new HttpError(404, "Project not found");
    const requested = url.searchParams.getAll("language").slice(0, 8);
    const data = await interfaceLocaleStore.read(requested, { projectDir: project.path });
    sendJsonNegotiated(request, response, 200, data, {
      "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff",
      "Vary": "Accept-Encoding, Cookie, X-Pinory-Session",
    }, { revalidate: true });
    return;
  }
  if (pathname === workspacePresentationApi || pathname === workspaceThemeDataApi) {
    await (await import("./workspace-presentation-api.ts")).handleWorkspacePresentation(request, response, url);
    return;
  }
  await assertExternalTransportAccess(request, url);
  if(pathname.startsWith("/api/delivery/")){
    await (await import("./delivery-api.ts")).handleDelivery(request,response,url,findProject);
    return;
  }
  if (pathname === "/api/workspace-policy/events" && request.method === "GET") {
    subscribeWorkspacePolicy(response);
    return;
  }
  if (await handleServiceAccountsApi(request, response, url)) return;
  if (pathname.startsWith("/api/bots") && await handleBotsApi(request, response, url)) return;
  if (await handleProjectAgentsApi(request, response, url, { readBody: readJsonBody, send: sendJson })) return;

  if (pathname === "/api/health" && request.method === "GET") {
    sendJson(response, 200, await getHealth());
    return;
  }

  if (["/api/workspace", "/api/workspace/tasks", "/api/workspace/storage"].includes(pathname)) {
    await (await import("./workspace-api.ts")).handleWorkspaceApi(request, response, url);
    return;
  }

  if (pathname === "/api/bootstrap" && request.method === "GET") {
    const caller = currentRequestIdentity();
    const session = request.headers["x-pinory-session"];
    if (session !== undefined && session !== caller?.ownerSessionId) throw new HttpError(409, "Session changed");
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
    if (requestedAgentId && !agents.some(agent => agent.id === requestedAgentId) && url.searchParams.get("rememberedAgent") !== "1")
      throw new HttpError(404, "Agent 不存在或已删除");
    const activeAgentId = agents.find(agent => agent.id === requestedAgentId)?.id ?? agents.find(agent => agent.isDefault)?.id;
    const sessions = activeProject ? inProjectAgent(activeProject.path, activeAgentId, () => listSessions(activeProject.id)) : [];
    let presentation: import("../shared/workspace-presentation.ts").WorkspaceBoot | null | undefined;
    if (activeProject && request.headers["x-pinory-workspace-device"]) {
      presentation = null;
      try {
        const { bootWorkspacePresentation } = await import("./workspace-presentation-api.ts");
        presentation = bootWorkspacePresentation(request, activeProject.id);
      } catch (error) {
        if (error instanceof HttpError && [401, 403, 409].includes(error.statusCode)) throw error;
        console.error("[Pinory] Could not load project theme during startup", error);
      }
    }
    if (activeProject) {
      scheduleProjectEntryServices(activeProject, "startup");
    }
    const messagePage = createMessagePage([], undefined, defaultMessageLimit, maxMessageLimit);
    const bootstrap: BootstrapResponse = { health, projects, projectId: activeProject?.id ?? "", sessions, messages: messagePage.messages, messagePage };
    let interfacePreference: InterfacePreferenceState | undefined;
    try { if (caller) interfacePreference = interfacePreferenceSnapshot(caller, activeProject?.id); }
    catch (error) { console.error("[Pinory] Could not load interface preference during startup", error); }
    sendJson(response, 200, { ...bootstrap, agents, agentId: activeAgentId, shellPolicy: workspaceShellPolicy(), presentation, interfacePreference }, noStoreHeaders());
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
      if (body.automatic !== undefined && typeof body.automatic !== "boolean") throw new HttpError(400, "无效的自动使用设置");
      if (pending.credentialAction && body.automatic !== true) throw new HttpError(400, "请明确允许自动执行这项操作。");
      if (body.automatic === true && (scope !== "project" || body.remember === true || !pending.sourceAgentId || !pending.origin || !secretAutomationStore ||
          !await secretProviderRegistry.supportsAutomation(project.path, pending.secretRef))) {
        throw new HttpError(400, "这条审批不支持自动使用凭据。");
      }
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
      const approvedFields = fields as Array<"secret" | "username"> | undefined;
      const confirmed = body.automatic === true
        ? await secretBroker().confirmAutomatic(project.id, requestId, approvedFields).catch(error => {
          if (error instanceof SecretBrokerError) throw error;
          throw new HttpError(400, "无法安全保存自动使用授权。请检查宿主的凭据存储，或取消勾选后仅批准本次。");
        })
        : body.remember === true ? secretBroker().setPermission(project.id, requestId, true)
          : secretBroker().confirm(project.id, requestId, scope, approvedFields);
      sendJson(response, 200, { request: confirmed }, noStoreHeaders());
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
    const project = addProject(readString(body, "path"), readOptionalString(body, "name"), {
      isolationReady: isSandboxRunnerPrepared()
    });
    scheduleProjectPluginServicesReconcile([project], "reload");
    sendJson(response, 200, { project });
    return;
  }

  if (pathname === "/api/project-name" && request.method === "POST") {
    const body = await readJsonBody(request);
    assertProjectManagementAllowed(readOptionalString(body, "permissionProjectId"));
    const projectId = readString(body, "projectId");
    const { projects, changed } = renameProject(projectId, readString(body, "name"));
    if (changed) await invalidateRpcSessionsForProject(changed.path);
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
    if (target.managedStorage) throw new HttpError(409, "在账号系统开通的托管项目不能从此处删除");
    assertProjectManagementAllowed(readOptionalString(body, "permissionProjectId"));
    new BotRepository(controlPlane().database).assertSourceRemovable(projectId);
    const transition = beginProjectTransition(target.path);
    try {
      await transition.ready;
      // Keep new work queued through resource removal and registry deletion.
      // Quiescing alone is not the end of the project's teardown boundary.
      await quiesceProjectExecutionServices(target.path, { closing: true });
      await removeProjectExecutionEnvironments(target.path);
      await flushSecurityAuditLogs();
      const projects = await transcriptReader.removeProject(target.path, () => deleteProject(projectId, mode));
      localBots.onSourceProjectRemoved();
      scheduleProjectPluginServicesReconcile(projects, "reload");
      sendJson(response, 200, { projects });
    } finally { transition.release(); }
    return;
  }

  if (await handleAttachmentApi({ request, response, url, findProject })) return;
  if (pathname === "/api/browser-provider") {
    if (currentRequestIdentity()?.provider !== "local-owner") throw new HttpError(403, "仅宿主管理员可以管理浏览器 App");
    const projectId = readRequiredQueryString(url, "projectId");
    const project = findProject(projectId);
    if (!project) throw new HttpError(404, "项目不存在");
    if (request.method === "PUT") {
      const { choice } = await readJsonBody(request);
      if (choice !== null && (!choice || typeof choice !== "object" || !("id" in choice) || typeof choice.id !== "string"
        || !("binding" in choice) || typeof choice.binding !== "string")) throw new HttpError(400, "请选择有效的浏览器 App");
      try { await changeBrowserProvider(project.path, choice === null ? null : { id: choice.id as string, binding: choice.binding as string }); }
      catch (error) { if (error instanceof BrowserProviderConflict) throw new HttpError(409, error.message); throw error; }
    } else if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
    sendJson(response, 200, browserProviderSettings(project.path));
    return;
  }
  if (pathname === "/api/file-associations") {
    const requireProject = (id: unknown) => {
      if (typeof id !== "string" || !id) throw new HttpError(400, "请选择项目");
      const project = findProject(id);
      if (!project) throw new HttpError(404, "项目不存在");
      return project;
    };
    if (request.method === "GET") {
      const project = requireProject(url.searchParams.get("projectId"));
      const associations = readFileAssociations(project.path);
      const available = discoverApps(project.path).filter(app => app.enabled && app.available);
      const candidates = Object.fromEntries(Object.keys(associations).map(type => {
        const name = type.startsWith(".") ? "file" + type : type.startsWith("name:") ? type.slice(5) : "file";
        const mimeType = type.includes("/") ? type : contentType(name).split(";")[0]!;
        return [type, available.filter(app => appOpensFile(app, { name, mimeType, type: type === "inode/directory" ? "folder" : "file" })).map(app => app.key)];
      }));
      sendJson(response, 200, { associations, candidates });
    }
    else if (request.method === "PATCH") {
      const body = await readJsonBody(request);
      const project = requireProject(body.projectId);
      sendJson(response, 200, { associations: updateFileAssociations(project.path, body.patch) });
    }
    else throw new HttpError(405, "Method not allowed");
    return;
  }
  if (pathname.startsWith("/api/speech/")) {
    const { handleSpeechApi } = await import("./speech-api.ts");
    if (await handleSpeechApi({ request, response, url, findProject })) return;
  }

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
    const supportsAutomation = Boolean(secretAutomationStore && pending.sourceAgentId && pending.origin &&
      await secretProviderRegistry.supportsAutomation(project.path, pending.secretRef));
    const sourceAgentName = pending.credentialAction
      ? listProjectAgents(project.path).find(agent => agent.id === pending.sourceAgentId)?.name
      : undefined;
    sendJson(response, 200, { request: { ...pending, kind: "use" }, providerStatus: {
      ...providerStatus, ...(supportsAutomation ? { supportsAutomation } : {}), sourceAgentName
    } }, noStoreHeaders());
    return;
  }

  if (pathname === "/api/review" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    if (url.searchParams.get("source") === "git") {
      sendJson(response, 200, await readGitReviewSummary(project.path), noStoreHeaders());
      return;
    }
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    const projectSessionPath = await resolveReviewSession(project, url.searchParams.get("agentId") ?? undefined, sessionId);
    const turn = projectSessionPath ? readLatestTurnReview(project.path, sessionId, projectSessionPath) : emptyTurnReview(sessionId);
    sendJson(response, 200, turn, noStoreHeaders());
    return;
  }

  const undoTurnFile=pathname === "/api/review/turn-undo" && request.method === "POST";
  if (undoTurnFile || pathname === "/api/review/turn-diff" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    const sessionPath = await resolveReviewSession(project, url.searchParams.get("agentId") ?? undefined, sessionId);
    if (!sessionPath) {
      sendJson(response, 404, { error: "Session not found in project" });
      return;
    }
    try {
      if(undoTurnFile){
        const body=await readJsonBody(request);
        await inProjectAgent(project.path,url.searchParams.get("agentId")??undefined,()=>
          undoLatestTurnFile(project.path,sessionId,sessionPath,readString(body,"path"),readString(body,"token")));
        sendJson(response,200,{undone:true},noStoreHeaders());
        return;
      }
      sendJson(response, 200, readLatestTurnReviewDiff(
        project.path,
        sessionId,
        sessionPath,
        url.searchParams.get("path") ?? ""
      ));
    } catch (error) {
      if (error instanceof TurnReviewError) throw new HttpError(undoTurnFile ? 409 : 400, error.message);
      throw error;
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
      const message = gitReviewErrorMessage(error);
      if (message) throw new HttpError(400, message);
      throw error;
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
      sendJson(response, 200, await applyGitReviewAction(project.path, action, path));
    } catch (error) {
      const message = gitReviewErrorMessage(error);
      if (message) throw new HttpError(400, message);
      throw error;
    }
    return;
  }

  if (pathname === "/api/resources" && request.method === "GET") {
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    sendJson(response, 200, { resources: project ? await listResources(project.path) : [],
      projectServiceStatus: project ? projectServiceStatus(project.path) : undefined });
    return;
  }


  if (pathname === "/api/resources/import/preview" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProjectOrDefault(readOptionalString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const preview = previewResourceImport({
      kind: readResourceImportKind(body),
      scope: readResourceImportScope(body),
      sourcePath: readString(body, "sourcePath"),
      projectDir: project.path
    });
    const offline = readOptionalBoolean(body, "offline")
      ? await (await import("../core/offline-import.ts")).offlineImportReport(project.path, preview) : undefined;
    sendJson(response, 200, { preview, offline });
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
    const applied = await importManagedResource({
      ...importOptions,
      offline: readOptionalBoolean(body, "offline") ?? false,
      overwrite: readOptionalBoolean(body, "overwrite") ?? false
    });
    sendJson(response, 200, {
      preview: applied.preview,
      transaction: applied.transaction,
      mcpToolCache: applied.mcpToolCache,
      resources: await listResources(project.path),
      skills: await listSkills(project.path),
      appCatalogRevision: importOptions.kind === "app" ? appCatalogChanges.revision(project.path) : undefined,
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

  const extensionHttp = pathname.match(extensionHttpRoute);
  if (extensionHttp) {
    const project = findProject(decodeURIComponent(extensionHttp[2]!));
    if (!project) { sendJson(response, 404, { error: "Project not found" }); return; }
    const lifetime = createRequestLifetime(request, response);
    try {
      await callExtensionHttpApi({ projectDir: project.path, extensionKind: extensionHttp[1] as "app" | "plugin",
        extensionId: decodeURIComponent(extensionHttp[3]!), apiId: decodeURIComponent(extensionHttp[4]!),
        request, response, url, businessPath: extensionHttp[5] ?? "/", signal: lifetime.signal, resetTimeout: lifetime.resetTimeout });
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

  if (await handleResourceUninstallApi({ request, response, url, readBody: readJsonBody, findProject, listProjects })) return;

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
    try {
      const settings = await applyProjectExecutionSettings(project.id, { executionMode, approvalMode, approvalTimeoutMs });
      if (executionMode === "project-isolated") scheduleWslEnginePrewarm();
      sendJson(response, 200, settings);
    } catch (error) {
      if (error instanceof ProjectExecutionModePermissionError) {
        sendJson(response, 403, { error: error.message });
      } else if (error instanceof RunnerUnavailableError && error.backend === "container") {
        console.warn("Unable to switch project execution environment", { projectId: project.id, error });
        sendJson(response, 503, { error: "无法确认原项目的隔离环境已停止。请检查容器服务后重试。" });
      } else throw error;
    }
    return;
  }

  if (pathname === "/api/prompt-settings" && ["GET", "PATCH"].includes(request.method ?? "")) {
    const body = request.method === "PATCH" ? await readJsonBody(request) : undefined;
    const projectId = body ? readString(body, "projectId") : readRequiredQueryString(url, "projectId");
    const project = findProject(projectId);
    if (!project) throw new HttpError(404, "项目不存在。");
    const directories = { builtin: resourcePromptsDir, global: agentDir, project: join(project.path, ".pi") };
    const allowGlobal = canManageGlobalResources(project.path);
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
    const project=findProject(projectId);
    if(project)scheduleProjectEntryServices(project,"startup");
    sendJson(response, 200, { sessions: listSessions(projectId) });
    return;
  }

  if (pathname === "/api/sessions/import" && request.method === "POST") {
    const body = await readJsonBody(request, sessionImportBodyMaxBytes);
    const projectId = readString(body, "projectId");
    if (url.searchParams.has("projectId") && url.searchParams.get("projectId") !== projectId) {
      throw new HttpError(400, "会话导入的项目与请求路径不一致。");
    }
    const project = findProject(projectId);
    if (!project) throw new HttpError(404, "Project not found");
    const { importSessionJsonl, SessionImportError } = await import("../core/session-transfer.ts");
    try {
      const content = readString(body, "content");
      const result = inProjectAgent(project.path, url.searchParams.get("agentId") ?? undefined,
        () => importSessionJsonl(content, project.path, projectSessionDir(project.path)));
      const { cacheSessionPath } = await import("../core/session-reader.ts");
      cacheSessionPath(result.sessionId, result.sessionFile);
      sendJson(response, 200, { sessionId: result.sessionId });
    } catch (error) {
      if (error instanceof SessionImportError) throw new HttpError(400, error.message);
      throw error;
    }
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
    if (!project && url.searchParams.get('projectId')) throw new HttpError(404, '项目不存在或无访问权');
    const scope = readModelConfigScope(url.searchParams.get('scope'), project?.path);
    const includeAuth = url.searchParams.get("includeAuth") !== "0";
    const config = modelConfigForCaller(withProjectCapabilityModelSettings(readModelsConfig(project?.path, scope), project?.path));
    if (!includeAuth) {
      sendJson(response, 200, { ...config, inputCounting: inputCountingStatuses() });
      return;
    }
    try {
      const auth = await readModelsAuthState(project?.path, scope);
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

  if (await handleAppApi({ request, response, url, findProject, readBody: readJsonBody, readAvailableModels,
    onAppStopping: async change => {
      if (change.backgroundOnly) return;
      await stopExtensionResourcesForMutation(change.projectDir, change.scope, change.packageId, change.path, "app");
    },
    onAppsChanged: async change => {
      if (change?.backgroundOnly) { await refreshBackgroundSetting(change.projectDir, change.scope, change.packageId, "app"); return; }
      if (change) await refreshExtensionAfterMutation(change.projectDir, change.scope, change.packageId, change.path, false, "app");
    },
    onResourcesChanged: async project => {
      invalidateHostedBotSources(project.path);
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
    const body = await readJsonBody(request);
    let config: ReturnType<typeof validateRunnerConfig>;
    try {
      config = validateRunnerConfig(body);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : "运行环境配置无效。");
    }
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
        invalidateSandboxRunnerPreparation();
      } finally {
        if (workerPolicyChanged) scheduleProjectPluginServicesReconcile(projects, "reload");
        for (const item of transitions) item.transition.release();
      }
    } else {
      runnerConfigStore.save(config);
    }
    scheduleWslEnginePrewarm();
    sendJson(response, 200, runnerConfigurationStatus(), noStoreHeaders());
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
    if (action !== "approve" && action !== "deny") throw new HttpError(400, "action 必须是 approve 或 deny");
    const approvalId = decodeURIComponent(securityApprovalMatch[1]);
    try {
      if(body.remember===true){
        decideExtensionPermission(project.path,approvalId,action==='approve');
        invalidateBrowserViewers(project.path);
        if (approvalId.startsWith("deferred-") && action === "approve") await resumeApprovedProjectWork(project);
        sendJson(response,200,{success:true});return;
      }
      if (action === "approve") {
        const scope = readOptionalString(body, "scope") ?? "once";
        if (scope !== "once" && scope !== "session" && scope !== "task" && scope !== "project") {
          sendJson(response, 400, { error: "无效的授权范围" }); return;
        }
        const result = runtime.approvals.approve(approvalId, scope);
        if (approvalId.startsWith("deferred-") && result.effect === "allow") await resumeApprovedProjectWork(project);
        sendJson(response, 200, { result });
      } else {
        runtime.approvals.deny(approvalId);
        sendJson(response, 200, { success: true });
      }
    } catch (error) {
      if (error instanceof ApprovalDecisionError) throw new HttpError(409, error.message);
      throw error;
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
    const project = findProjectOrDefault(url.searchParams.get("projectId"));
    if (!project) throw new HttpError(404, "项目不存在或无访问权");
    sendJson(response, 200, await readModelsAuthState(project.path));
    return;
  }

  if (pathname === "/api/models-auth/login" && request.method === "POST") {
    const body = await readJsonBody(request);
    const target = resolveModelConfigTarget(body);
    if (target.switching) throw new HttpError(409, '请先保存模型配置范围');
    const operation = await startModelAuthLogin(readString(body, 'providerId'), target.project.path, target.scope);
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
    const target = resolveModelConfigTarget(body);
    if (target.switching) throw new HttpError(409, '请先保存模型配置范围');
    if (target.preview.providers.some(provider => provider.name === providerId && provider.credentialSource === "global")
      && !modelCredentialTypes(modelAuthPath(target.project.path)).has(providerId))
      throw new HttpError(403, "项目不能退出全局连接");
    const { ModelRuntime } = await loadPiCodingAgent();
    const runtime = await ModelRuntime.create(modelOwnerOptions(target.projectDir));
    await runtime.logout(providerId);
    await notifyModelAuthenticationChange(providerId, target.projectDir);
    sendJson(response, 200, { success: true, auth: (await readModelsAuthState(target.project.path, target.scope)).providers.find(item => item.providerId === providerId) ?? null });
    return;
  }

  if (pathname === '/api/models-config/selection' && request.method === 'POST') {
    const body = await readJsonBody(request);
    const target = resolveModelConfigTarget(body, 'selection');
    if (body.restoreDefaults === true) {
      if (target.preview.scopeMode !== "managed" || body.clearProjectModels !== true)
        throw new HttpError(400, "请确认恢复默认模型设置");
      await resetProjectModels(target.project.path);
      invalidateHostedBotSources(target.project.path);
      await invalidateRpcSessionsForProject(target.project.path);
    }
    const disabled = readOptionalStringArray(body, 'disabledCapabilityTools');
    const config = await finishModelSelection(target, disabled);
    sendJson(response, 200, { config });
    return;
  }

  if (pathname === '/api/models-config/provider' && (request.method === 'POST' || request.method === 'DELETE')) {
    const body = await readJsonBody(request);
    const target = resolveModelConfigTarget(body);
    if (request.method === 'DELETE' && target.switching) throw new HttpError(409, '请先保存模型配置范围');
    const before = target.preview;
    const saved = request.method === 'DELETE'
      ? deleteProviderConfig(readString(body, 'name'), target.path, target.projectDir)
      : saveProviderConfig(readProviderDraft(body), target.path, target.projectDir);
    const config = await finishModelSelection(target);
    const updateScope = await applyModelConfigChange(before, saved, target.projectDir);
    const auth = await readModelsAuthState(target.project.path, target.scope).catch(() => ({ providers: [] }));
    const authByProvider = new Map(auth.providers.map(item => [item.providerId, item]));
    sendJson(response, 200, { config: { ...config, providers: config.providers.map(provider => ({ ...provider, auth: authByProvider.get(provider.name) })) }, updateScope });
    return;
  }

  if ((pathname === "/api/models-config/capabilities" || pathname === "/api/models-config/typed-models") && request.method === "POST") {
    const body = await readJsonBody(request);
    const target = resolveModelConfigTarget(body);
    const before = target.preview;
    let capabilityModels: UiModelCapabilityGroups;
    try {
      capabilityModels = readCapabilityModelGroups(body, "capabilityModels");
      assertCapabilityModelProtocols(capabilityModels);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    const nextDisabled = readOptionalStringArray(body, 'disabledCapabilityTools');
    if (pathname === "/api/models-config/typed-models" && !isRecord(body.providerDraft)) throw new HttpError(400, "缺少供应商模型配置");
    const draft = isRecord(body.providerDraft) ? readProviderDraft(body.providerDraft) : undefined;
    const normalizedName = (name: string) => name.trim().replace(/\s+/g, '-');
    let nextDefault: { provider: string; modelId: string } | undefined;
    if (Object.hasOwn(body, 'defaultChatModel')) {
      const value = body.defaultChatModel;
      if (value !== null && !isRecord(value)) throw new HttpError(400, '默认聊天模型格式无效');
      const provider = value === null ? '' : readString(value, 'provider');
      const modelId = value === null ? '' : readString(value, 'modelId');
      if (provider !== (before.defaultChatModel?.provider ?? '') || modelId !== (before.defaultChatModel?.modelId ?? '')) {
        const exists = draft && normalizedName(draft.name) === provider ? draft.models.some(model => model.id.trim() === modelId)
          : before.providers.some(item => item.name === provider && item.name !== draft?.originalName && item.models.some(model => model.id === modelId));
        if ((provider || modelId) && !exists) throw new HttpError(400, '默认聊天模型必须是已保存的模型');
        nextDefault = { provider, modelId };
      }
    }
    let config = draft ? saveProviderConfig({ ...draft, capabilityModels }, target.path, target.projectDir)
      : saveCapabilityModelsConfig({ capabilityModels }, target.path, target.projectDir);
    if (nextDefault) {
      saveDefaultChatModel(nextDefault.provider, nextDefault.modelId, target.scope === "project" ? target.projectDir : undefined);
      config = readModelsConfig(target.projectDir, target.scope);
      invalidateHostedBotSources(target.projectDir);
    }
    const result = await finishModelSelection(target, nextDisabled);
    if (draft) await applyModelConfigChange(before, config, target.projectDir);
    const changedKinds = (Object.keys(capabilityModels) as UiModelCapabilityKind[]).filter(kind => Boolean(before.capabilityModels[kind].models.length) !== Boolean(config.capabilityModels[kind].models.length));
    const managerPromise = loadedRpcManager();
    if (changedKinds.length && managerPromise) {
      const { invalidateRpcSessionsForCapabilities } = await managerPromise;
      await invalidateRpcSessionsForCapabilities(changedKinds, target.projectDir);
    }
    sendJson(response, 200, { config: result });
    return;
  }

  if (pathname === "/api/models-config/fetch" && request.method === "POST") {
    const body = await readJsonBody(request);
    const baseUrl = readString(body, "baseUrl");
    const api = readOptionalString(body, "api") ?? "openai-completions";
    let key = readOptionalString(body, "apiKey") ?? "";
    if (!key && body.saved === true) {
      const project = findProjectOrDefault(readString(body, "projectId"));
      if (!project) throw new HttpError(404, "项目不存在或无访问权");
      key = catalogConnectionKey(project.path, readModelConfigScope(body.configScope, project.path),
        readOptionalString(body, "provider") ?? "", baseUrl, api, readOptionalString(body, "kind"), readOptionalString(body, "modelId"));
    }
    const catalog = await fetchProviderModelCatalog(baseUrl, key, api);
    sendJson(response, 200, catalog);
    return;
  }

  if ((pathname === "/api/models-config/test" || pathname === "/api/models-config/preferences") && await handleModelUsageApi(request, response, pathname, {
    createRuntime: createModelRuntime, resolveScope: readModelConfigScope, resolveWriteTarget: body => resolveModelConfigTarget(body, 'account'), finishSelection: finishModelSelection,
    applyChange: applyModelConfigChange,
    readDraftOverrides: body => ({ developerRoleMode: readDeveloperRoleMode(body, "developerRoleMode"),
      maxTokensField: readMaxTokensField(body, "maxTokensField"), sessionAffinityFormat: readSessionAffinityFormat(body, "sessionAffinityFormat") })
  })) return;

  if (request.method === "GET") {
    await serveStatic(request, pathname, response);
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

async function resumeApprovedProjectWork(project: UiProject): Promise<void> {
  scheduleProjectEntryServices(project, "reload");
  await (await import("../core/extension-background.ts")).resumeExtensionPermissions(project.path);
}

function resolveModelConfigTarget(body: Record<string, unknown>, intent: 'models' | 'selection' | 'account' = 'models') {
  const project = findProjectOrDefault(readOptionalString(body, 'projectId'));
  if (!project) throw new HttpError(400, '修改模型配置需要有效项目');
  const managed = controlPlane().identity.managed;
  if (managed && body.scope === "global" && intent !== "account")
    throw new HttpError(403, "账号托管模式只能修改当前项目的模型配置");
  const preview = readModelsConfig(project.path, body.scope == null ? undefined : readModelConfigScope(body.scope));
  const scope = preview.scope;
  const switching = scope !== preview.activeScope;
  if (intent === "models" && scope === 'global' &&
      (managed || readProjectRuntimeSettings(project.path).executionMode !== 'host-unrestricted')) {
    throw new HttpError(403, '当前项目只能使用全局模型配置，不能修改它');
  }
  if ((switching && body.switchScope !== true) || (body.expectedScope !== undefined && body.expectedScope !== preview.activeScope))
    throw new HttpError(409, '模型配置范围已变化，请刷新后再保存');
  if (switching && scope === 'global' && preview.hasProjectModels && body.clearProjectModels !== true)
    throw new HttpError(409, '请确认清除本项目的独立模型配置');
  const projectDir = scope === 'project' || intent === 'account' ? project.path : undefined;
  return { project, preview, scope, switching, projectDir, path: projectDir ? projectModelsFile(projectDir) : globalModelsFile };
}

async function finishModelSelection(target: ReturnType<typeof resolveModelConfigTarget>, disabled?: string[]) {
  const { project, scope, switching } = target;
  const dir = project.path;
  if (switching && (scope === 'global' || activeModelScope(dir) !== scope)) await selectModelScope(dir, scope);
  const toolsChanged = disabled && JSON.stringify([...disabled].sort()) !== JSON.stringify([...readProjectRuntimeSettings(dir).disabledCapabilityTools].sort());
  if (toolsChanged) writeProjectRuntimeSettings(dir, { disabledCapabilityTools: disabled });
  availableModelsRequests.delete(pathKey(dir));
  if (switching) invalidateHostedBotSources(dir);
  if (switching || toolsChanged) await invalidateRpcSessionsForProject(dir);
  return modelConfigForCaller(withProjectCapabilityModelSettings(readModelsConfig(dir), dir));
}

function readModelConfigScope(value: unknown, projectDir?: string): ModelConfigScope {
  if (projectDir && controlPlane().identity.managed && value === "global") return "project";
  if (value === undefined || value === null) return projectDir ? activeModelScope(projectDir) : 'global';
  if (value === 'global' || value === 'project') return value;
  if (value === 'system') throw new HttpError(400, 'System model configuration is read-only; choose global or project scope for an override');
  throw new HttpError(400, 'Model configuration scope must be global or project');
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
    if (error instanceof SecretBrokerError && error.statusCode < 500) {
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

async function createModelRuntime(projectDir?: string, scope?: ModelConfigScope) {
  const { ModelRuntime } = await loadPiModelRuntime();
  return ModelRuntime.create(modelRuntimeOptions(projectDir, scope));
}

function pruneModelAuthOperations(): void {
  const cutoff = Date.now() - modelAuthOperationTtlMs;
  for (const [id, operation] of modelAuthOperations) {
    if (operation.createdAt < cutoff && operation.status !== "running" && operation.status !== "waiting_for_prompt") {
      modelAuthOperations.delete(id);
    }
  }
}

async function readModelsAuthState(projectDir?: string, scope?: ModelConfigScope) {
  const config = readModelsConfig(projectDir, scope);
  const runtime = await createModelRuntime(projectDir, config.scope);
  const stored = new Map((await runtime.listCredentials()).map(item => [item.providerId, item.type]));
  const projectCredentials = projectDir && config.providers.some(provider => provider.credentialSource === "global")
    ? modelCredentialTypes(modelAuthPath(projectDir)) : undefined;
  return {
    providers: config.providers.map((provider) => {
      const runtimeProvider = runtime.getProvider(provider.name);
      const oauth = runtimeProvider?.auth.oauth;
      const status = runtime.getProviderAuthStatus(provider.name);
      const oauthConfigured = Boolean(oauth && !provider.connectionUnavailable && stored.get(provider.name) === "oauth");
      const configured = !provider.connectionUnavailable && (oauthConfigured || status.configured || !!stored.get(provider.name));
      return {
        providerId: provider.name,
        oauthSupported: Boolean(oauth),
        oauthConfigured,
        inherited: provider.credentialSource === "global" && !projectCredentials?.has(provider.name),
        ...(oauth?.name ? { oauthName: oauth.name } : {}),
        ...(oauth?.loginLabel ? { oauthLoginLabel: oauth.loginLabel } : {}),
        ...(oauth?.isSubscription !== undefined ? { oauthSubscription: oauth.isSubscription } : {}),
        authType: oauthConfigured ? "oauth" : configured ? "api_key" : null,
        configured,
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

async function notifyModelAuthenticationChange(providerId: string, projectDir?: string) {
  if (projectDir) availableModelsRequests.delete(pathKey(projectDir));
  else availableModelsRequests.clear();
  invalidateHostedBotSources(projectDir);
  const manager = loadedRpcManager();
  if (manager) await (await manager).applyRpcModelConfigChange({ runtimeProviders: [providerId], metadataProviders: [] }, projectDir);
}

async function startModelAuthLogin(providerId: string, projectDir: string, scope: ModelConfigScope): Promise<ModelAuthOperationState> {
  pruneModelAuthOperations();
  const { ModelRuntime, SettingsManager } = await loadPiCodingAgent();
  const runtime = await ModelRuntime.create(modelOwnerOptions(scope === "project" ? projectDir : undefined));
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
    .then(async () => {
      if (scope === "project") {
        try { useProjectModelLogin(projectDir, providerId); }
        catch (error) { await runtime.logout(providerId); throw error; }
      }
      operation.status = "succeeded";
      operation.prompt = undefined;
      operation.promptResolve = undefined;
      operation.promptReject = undefined;
      void notifyModelAuthenticationChange(providerId, scope === 'project' ? projectDir : undefined);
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

function readAvailableModels(projectDir = appHomeDir): Promise<ModelsResponse> {
  const key = pathKey(projectDir);
  const pending = availableModelsRequests.get(key);
  if (pending) return pending;
  const request = loadAvailableModels(projectDir).finally(() => {
    if (availableModelsRequests.get(key) === request) availableModelsRequests.delete(key);
  });
  availableModelsRequests.set(key, request);
  return request;
}

async function loadAvailableModels(projectDir: string): Promise<ModelsResponse> {
  // A configured catalog is already the effective project/account snapshot.
  // Do not instantiate Pi's ModelRuntime just to render the startup picker.
  // Runtime creation remains the fallback for a fresh install that only has
  // Pi-native models and no Pinory provider declaration yet.
  const configured = readConfiguredModels(projectDir);
  if (configured.modelList.length > 0 || controlPlane().identity.managed) return configured;

  const names = new Map<string, string>();
  const modelList: AvailableModelItem[] = [];
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};
  let defaultModel: ModelsResponse["defaultModel"] = null;

  try {
    const [{ getSupportedThinkingLevels }, modelRuntime, { configureProjectChatModels }] = await Promise.all([
      loadPiAi(), createModelRuntime(projectDir), import("../core/project-chat-models.ts"),
    ]);
    const { config, models, defaultModel: selected } = await configureProjectChatModels(modelRuntime, projectDir);
    defaultModel = selected ? { provider: selected.provider, modelId: selected.id } : null;
    const providerLabels = new Map(config.providers.map(provider => [provider.name, provider.displayName]));

    for (const model of models) {
      const key = `${model.provider}:${model.id}`;
      names.set(key, model.name);
      modelList.push({
        id: model.id,
        name: model.name,
        provider: model.provider,
        providerDisplayName: providerLabels.get(model.provider) || model.provider,
        input: normalizeRuntimeModelInput(model.input)
      });

      thinkingLevels[key] = getSupportedThinkingLevels(model);
      if (model.thinkingLevelMap) {
        thinkingLevelMaps[key] = model.thinkingLevelMap;
      }
    }

  } catch {
    // Keep the workspace usable while the model configuration is invalid.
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
  const { ui: config, defaultChatModelCandidates } = readEffectiveModelConfiguration(projectDir);
  const names = new Map<string, string>();
  const modelList: AvailableModelItem[] = [];
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};

  for (const provider of config.providers) {
    if (provider.connectionUnavailable) continue;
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
      thinkingLevelMaps[key] = chatProtocolDefaults({
        profile: provider.profile,
        baseUrl: model.baseUrl || provider.baseUrl,
        api
      }, model).thinkingLevelMap as Record<string, string | null>;
      thinkingLevels[key] = Object.entries(thinkingLevelMaps[key])
        .filter(([, value]) => value !== null)
        .map(([level]) => level);
    }
  }

  const available = new Set(modelList.map(m => `${m.provider}\0${m.id}`));
  const defaultModel = defaultChatModelCandidates.find(m => available.has(`${m.provider}\0${m.modelId}`)) ?? null;

  return {
    models: Object.fromEntries(names),
    modelList,
    defaultModel,
    thinkingLevels,
    thinkingLevelMaps
  };
}

async function handleNewAgentSession(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readJsonBody(request);
  const cwd = readOptionalString(body, "cwd");
  const owner = currentProjectAgent();
  if (!owner || !cwd || pathKey(cwd) !== pathKey(owner.projectDir)) throw new HttpError(400, "新会话必须属于请求绑定的项目与 Agent");
  if (!existsSync(cwd)) throw new HttpError(400, "Project directory does not exist");

  const provider = readOptionalString(body, "provider");
  const modelId = readOptionalString(body, "modelId");
  const toolNames = readOptionalStringArray(body, "toolNames");
  const thinkingLevel = readOptionalString(body, "thinkingLevel");
  const createOnly = readOptionalBoolean(body, "createOnly") === true;
  const requestedSessionId = readOptionalString(body, "sessionId");
  const { startRpcSession } = await loadRpcManager();
  const sessionKey = requestedSessionId || `__new__${randomUUID()}`;
  const { session, realSessionId } = await startRpcSession(sessionKey, "", cwd, toolNames, requestedSessionId ? { newSessionId: requestedSessionId } : {});

  if (provider && modelId) await session.send({ type: "set_model", provider, modelId });
  if (thinkingLevel) await session.send({ type: "set_thinking_level", level: thinkingLevel });

  const command = omitKeys(body, ["cwd", "provider", "modelId", "toolNames", "thinkingLevel", "createOnly", "sessionId"]);
  const result = createOnly ? null : await session.send(command);
  sendJson(response, 200, { success: true, sessionId: realSessionId, sessionPath: session.sessionFile, data: result ?? null });
}

async function handleSessionFileRequest(request: IncomingMessage, response: ServerResponse, sessionId: string, url: URL): Promise<void> {
  const project = findProject(url.searchParams.get("projectId") ?? "");
  if (!project) throw new HttpError(404, "Project not found");
  const filePath = await resolveSessionPath(sessionId, project.path);
  if (!filePath) throw new HttpError(404, "Session not found");
  if (request.method === "GET") {
    const view = url.searchParams.get("view");
    const data = await readSessionData(sessionId, filePath, url.searchParams.has("includeState"), view, readIntegerQuery(url, "limit"), url.searchParams.get("tree") !== "0");
    sendJsonNegotiated(request, response, 200, data);
    return;
  }

  if (request.method === "PATCH") {
    const name = readString(await readJsonBody(request), "name").trim();
    const { SessionManager } = await loadPiCodingAgent();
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
}

async function handleSessionContextRequest(request: IncomingMessage, url: URL, response: ServerResponse, sessionId: string): Promise<void> {
  const project = findProject(url.searchParams.get("projectId") ?? "");
  if (!project) throw new HttpError(404, "Project not found");
  const filePath = await resolveSessionPath(sessionId, project.path);
  if (!filePath) throw new HttpError(404, "Session not found");
  const leaf = url.searchParams.get("leafId");
  const leafId = leaf === null ? undefined : leaf || null;
  const cursor = url.searchParams.get("cursor") ?? undefined;
  const limit = readIntegerQuery(url, "limit");
  const chatView = url.searchParams.get("view") === "chat";
  const projection = chatView ? await readChatProjection(filePath, leafId, cursor, limit) : await readSessionProjection(filePath, leafId);
  const data = projectSessionContextData(projection, cursor, limit, !chatView);
  if (chatView) {
    const { messages: _messages, entryIds: _entryIds, ...context } = data.context;
    sendJsonNegotiated(request, response, 200, { ...data, context, entryIds: undefined });
  } else sendJsonNegotiated(request, response, 200, data);
}

async function readSessionData(sessionId: string, filePath: string, includeState: boolean, view?: string | null, limit = defaultMessageLimit, includeTree = true): Promise<Record<string, JsonValue>> {
  const runningSession = includeState ? await getLoadedRpcSession(sessionId) : readyRpcManager()?.getRpcSession(sessionId);
  const liveLeaf = runningSession?.getSelectedHistoryLeaf(filePath);
  if (view === "tree") {
    const treeSnapshot = await readSessionTreeSnapshot(filePath);
    return { sessionId, tree: treeSnapshot.tree, leafId: liveLeaf === undefined ? treeSnapshot.leafId : liveLeaf };
  }
  const chatView = view === "chat";
  const lazyTree = chatView && !includeTree;
  const projection = chatView ? await readChatProjection(filePath, liveLeaf, undefined, limit) : await readSessionProjection(filePath, liveLeaf);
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
  const agentState = includeState
    ? runningSession?.isAlive()
      ? { running: true, state: await runningSession.send({ type: "get_state" }) ?? null }
      : { running: false }
    : undefined;

  const result: Record<string, JsonValue> = {
    sessionId,
    filePath,
    info: info as JsonValue,
    ...(lazyTree ? {} : { tree: chatView && projection.tree === null ? (await readSessionTreeSnapshot(filePath)).tree : projection.tree }),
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

function projectSessionContextData(projection: Extract<SessionReadCacheValue, { kind: "messages" }>, cursor: string | undefined, limit: number | undefined, includeEntryIds = true) {
  const projected = projectSessionPathMessagePage(projection.pathProjection, cursor, limit, maxMessageLimit, includeEntryIds);
  const messagePage = projected.messagePage;
  const pageEntryIds = messagePage.messages.map((message) => message.entryId ?? message.id);
  return {
    context: {
      messages: messagePage.messages,
      entryIds: pageEntryIds,
      systemPrompt: projection.contextSettings.systemPrompt,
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

async function readChatProjection(file: string, leaf: string | null | undefined, cursor: string | undefined, limit: number | undefined) {
  if (statSync(file).size >= transcriptThreshold) {
    const indexed = await transcriptReader.read({ file, leaf, cursor, limit, max: maxMessageLimit });
    if (indexed) return indexed;
  }
  return readSessionProjection(file, leaf, false);
}

async function readSessionProjection(filePath: string, leafId?: string | null, includeTree = true): Promise<Extract<SessionReadCacheValue, { kind: "messages" }>> {
  const variant = `${includeTree ? "full" : "messages"}:${leafId === undefined ? "default" : JSON.stringify(leafId)}`;
  const value = await sessionReadCache.get(filePath, variant, () => createSessionProjection(filePath, leafId, includeTree), (fileSize) => fileSize * 2);
  if (value.kind !== "messages") throw new Error("Session message projection cache mismatch");
  return value;
}

async function readSessionTreeSnapshot(filePath: string): Promise<Extract<SessionReadCacheValue, { kind: "tree" }>> {
  const value = await sessionReadCache.get(filePath, "tree", async () => {
    const { SessionManager } = await loadPiSessionStore();
    const manager = SessionManager.open(filePath, dirname(filePath));
    const entries = manager.getEntries();
    return {
      kind: "tree" as const,
      leafId: manager.getLeafId() ?? entries[entries.length - 1]?.id ?? null,
      tree: projectSessionTreeForTransport(manager.getTree()) as JsonValue
    };
  }, (_size, snapshot) => snapshot.kind === "tree" ? retainedJsonWeight(snapshot.tree) : Infinity);
  if (value.kind !== "tree") throw new Error("Session tree cache mismatch");
  return value;
}

function retainedJsonWeight(value: JsonValue): number {
  const pending = [value];
  let bytes = 0;
  while (pending.length && bytes <= 64 * 1024 * 1024) {
    const next = pending.pop();
    if (typeof next === "string") bytes += 24 + next.length * 2;
    else if (Array.isArray(next)) {
      bytes += 32 + next.length * 8;
      for (const child of next) pending.push(child);
    } else if (next && typeof next === "object") {
      bytes += 64;
      for (const [key, child] of Object.entries(next)) { bytes += 24 + key.length * 2; pending.push(child); }
    } else bytes += 8;
  }
  return bytes;
}

async function createSessionProjection(
  filePath: string,
  requestedLeafId: string | null | undefined,
  includeTree: boolean
): Promise<Extract<SessionReadCacheValue, { kind: "messages" }>> {
  const { SessionManager, buildSessionContext } = await loadPiSessionStore();
  const activeManager = SessionManager.open(filePath, dirname(filePath));
  const entries = activeManager.getEntries();
  const leafId = requestedLeafId === undefined
    ? activeManager.getLeafId() ?? entries[entries.length - 1]?.id ?? null
    : requestedLeafId;
  const context = buildSessionContext(entries, leafId);
  const pathProjection = prepareSessionPathMessageProjection(entries, leafId, context.messages);
  const header = activeManager.getHeader();
  return {
    kind: "messages",
    leafId,
    tree: includeTree ? projectSessionTreeForTransport(activeManager.getTree()) as JsonValue : null,
    header: header ? { id: header.id, cwd: header.cwd ?? "", timestamp: header.timestamp } : null,
    sessionName: activeManager.getSessionName() ?? "",
    contextSettings: {
      systemPrompt: recordedSystemPrompt(context.messages),
      thinkingLevel: context.thinkingLevel,
      model: context.model ? cloneJsonValue(context.model) : null
    },
    pathProjection
  };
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
      await sendSessionDownload(response, outputPath, `pi-session-${sessionId}.jsonl`, "application/x-ndjson");
    } finally { await rm(outputPath, { force: true }); }
    return;
  }
  const { exportSessionHtml } = await import("../core/session-transfer.ts");
  const outputDir = join(tmpdir(), "pinory-export");
  mkdirSync(outputDir, { recursive: true });
  const outputPath = join(outputDir, `${randomUUID()}.html`);
  try {
    await exportSessionHtml(filePath, outputPath);
    await sendSessionDownload(response, outputPath, `pi-session-${basename(filePath, ".jsonl")}.html`, "text/html");
  } finally {
    await rm(outputPath, { force: true });
  }
}

async function handleAgentSessionRequest(request: IncomingMessage, response: ServerResponse, sessionId: string, url: URL): Promise<void> {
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
        sendJson(response, 200, { success: true, data: await withAppUiOrigin(appUiScope(sessionId, request.headers["x-pinory-ui-client"]), () => dispatchAgentCommand(existing, body)) ?? null });
        return;
      }
    }

    if (!filePath) {
      sendJson(response, 404, { error: "Session not found" });
      return;
    }

    const cwd = project.path;
    const { session } = await startRpcSession(sessionId, filePath, cwd);
    sendJson(response, 200, { success: true, data: await withAppUiOrigin(appUiScope(sessionId, request.headers["x-pinory-ui-client"]), () => dispatchAgentCommand(session, body)) ?? null });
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
  const uiScope = appUiScope(sessionId, url.searchParams.get("uiClientId"));
  const unsubscribeUi = uiScope ? appUiNavigation.register(uiScope, event => {
    writer.send(`data: ${JSON.stringify(event)}\n\n`);
  }) : () => {};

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
    unsubscribeUi();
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


async function sendSessionDownload(response: ServerResponse, filePath: string, fileName: string, mimeType: string): Promise<void> {
  const file = await open(filePath, "r");
  try {
    const { size } = await file.stat();
    response.writeHead(200, {
      "Content-Type": `${mimeType}; charset=utf-8`,
      "Content-Length": size,
      "Content-Disposition": `attachment; filename="${fileName.replace(/[^\x20-\x7e]|["\\;]/g, "_")}"`,
      "Cache-Control": "no-store"
    });
    await pipeline(file.createReadStream(), response);
  } finally {
    await file.close();
  }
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

function sendJsonNegotiated(request: IncomingMessage, response: ServerResponse, statusCode: number, data: unknown,
  headers: OutgoingHttpHeaders = {}, { revalidate = false } = {}): void {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  const baseHeaders: OutgoingHttpHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Accept-Encoding",
    ...headers
  };
  if (revalidate) {
    const tag = `"${createHash("sha256").update(body).digest("base64url")}"`;
    baseHeaders.ETag = `W/${tag}`;
    if (request.headers["if-none-match"]?.split(",").some(value => {
      const candidate = value.trim().replace(/^W\//, "");
      return candidate === tag || candidate === "*";
    })) {
      response.writeHead(304, baseHeaders).end();
      return;
    }
  }
  if (acceptsGzip(request) && body.length >= 1024) {
    const compressed = gzipSync(body, { level: 6 });
    response.writeHead(statusCode, { ...baseHeaders, "Content-Encoding": "gzip", "Content-Length": compressed.length });
    response.end(compressed);
    return;
  }
  response.writeHead(statusCode, { ...baseHeaders, "Content-Length": body.length });
  response.end(body);
}

async function serveStatic(request: IncomingMessage, pathname: string, response: ServerResponse): Promise<void> {
  const launchMatch = pathname.match(/^\/launch\/([a-f0-9]{32})\/$/);
  const recovery = isRecoveryEntry(pathname);
  const entry = recovery ? "/safe-mode.html"
    : pathname === "/" || launchMatch ? "/index.html" : pathname;
  const normalized = normalize(entry).replace(/^([/\\])+/, "");
  const filePath = join(projectRoot, "dist", normalized);
  if (!filePath.startsWith(join(projectRoot, "dist"))) {
    sendJson(response, 403, { error: "Forbidden" });
    return;
  }

  try {
    const isVersionedAsset = /^assets[/\\].+-[\w-]{6,}\.[^/\\]+$/.test(normalized);
    let compressed = false;
    let data: Buffer;
    if (isVersionedAsset && /\.(?:js|css)$/.test(normalized) && acceptsGzip(request)) {
      try { data = await readStaticFile(filePath + ".gz"); compressed = true; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        data = await readStaticFile(filePath);
      }
    } else data = await readStaticFile(filePath);
    if (recovery) data = Buffer.from(recoveryDocument(data.toString("utf8"), request, response, new URL(request.url ?? "/", "http://localhost")));
    if (launchMatch) {
      data = Buffer.from(decorateAppLaunchHtml(data.toString("utf8"), new URL(request.url ?? pathname, "http://localhost")));
    }
    const type = contentType(filePath);
    response.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": response.getHeader("Cache-Control") ?? (isVersionedAsset ? "public, max-age=31536000, immutable" : "no-cache"),
      "Vary": [response.getHeader("Vary"), "Accept-Encoding"].filter(Boolean).join(", "),
      ...(compressed ? { "Content-Encoding": "gzip" } : {}), "Content-Length": data.length
    });
    response.end(request.method === "HEAD" ? undefined : data);
  } catch {
    sendJson(response, 404, { error: "Not found" });
  }
}

async function listResources(projectDir: string): Promise<UiResourceItem[]> {
  const documents = extensionSettingsDocuments(projectDir, agentDir);
  const plugins = discoverPluginResourcesWithManifests({ cwd: projectDir, agentDir, includeDisabled: true }, documents);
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
    plugins.map((resource) => [pathKey(resource.path), resource])
  );
  return resources.map((resource) => withExtensionEnableState(resource, projectDir, discoveredPlugins, isolated, documents));
}

function withExtensionEnableState(resource: UiResourceItem, projectDir: string, discoveredPlugins: Map<string, ReturnType<typeof discoverPluginResourcesWithManifests>[number]>, isolated: boolean, documents: ExtensionSettingsDocuments): UiResourceItem {
  if (resource.type !== "extension") return resource;
  const discovered = discoveredPlugins.get(pathKey(resource.path));
  const baseManifest = discovered?.manifest ?? readPluginManifest(resource.path);
  const display = baseManifest.format === "plugin" ? installedDisplayCatalog(extensionRootPath(resource.path)) : undefined;
  const manifest = { ...baseManifest, languages: display?.languages, displayLocales:display?.package, toolDisplayLocales:display?.tools, description: display?.package.en?.description,
    uiHints:directoryConfigHints(baseManifest.uiHints,display) };
  const pluginId = manifest.id || extensionPluginName(resource.path);
  const state = readPluginEnableState(projectDir, agentDir, pluginId, documents);
  const extensionLevel = extensionLevelForScope(resource.scope);
  const canEnableGlobally = extensionLevel !== "project";
  const pluginEnabled = discovered?.enabled ?? resource.enabled;
  return {
    ...resource,
    displayPath: extensionPackageDisplayPath(extensionRootPath(resource.path), isolated, projectDir),
    enabled: pluginEnabled,
    compatibilityError: discovered?.compatibilityError,
    name: manifest.name ?? resource.name,
    description: manifest.description ?? resource.description,
    extensionLevel,
    canEnableGlobally,
    canEnableForProject: true,
    canUninstall: extensionLevel !== "system",
    systemPlugin: extensionLevel === "system",
    pluginId,
    manifest,
    config: readExtensionConfigState(projectDir, agentDir, "plugins", pluginId, manifest.configSchema, documents),
    globalEnabled: state.globalEnabled,
    projectEnabled: state.projectEnabled,
    globalConfigured: state.globalConfigured,
    projectConfigured: state.projectConfigured,
    ...readExtensionBackgroundState(projectDir, agentDir, "plugins", pluginId, documents),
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

function listSkills(projectDir: string): Promise<UiSkillItem[]> {
  const key = pathKey(projectDir);
  const pending = skillCatalogRequests.get(key);
  if (pending) return pending;
  const request = loadSkillCatalog(projectDir).finally(() => {
    if (skillCatalogRequests.get(key) === request) skillCatalogRequests.delete(key);
  });
  skillCatalogRequests.set(key, request);
  return request;
}

async function loadSkillCatalog(projectDir: string): Promise<UiSkillItem[]> {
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
  if (match.compatibilityError) throw new Error(match.compatibilityError);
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
        description: type === "extension" ? undefined : readResourceDescription(path, type)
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
  const { modelsPath } = modelRuntimeOptions(projectDir);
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
    modelsPath,
    hasGlobalSettings: existsSync(globalSettingsFile),
    hasProjectSettings: existsSync(projectSettingsPath),
    hasModels: existsSync(modelsPath)
  };
}

function withProjectCapabilityModelSettings(config: UiModelsConfig, projectDir: string | undefined): UiModelsConfig {
  if (!projectDir) return { ...config, canEditGlobalModels: false, projectDisabledCapabilityTools: [] };
  const settings = readProjectRuntimeSettings(projectDir);
  return {
    ...config,
    canEditGlobalModels: settings.executionMode === 'host-unrestricted',
    projectDisabledCapabilityTools: settings.disabledCapabilityTools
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

function readProviderDraft(body: Record<string, unknown>) {
  return {
    originalName: readOptionalString(body, "originalName"), name: readString(body, "name"),
    displayName: readOptionalString(body, "displayName"), profile: readOptionalString(body, "profile"),
    baseUrl: readString(body, "baseUrl"), api: readString(body, "api"), apiKey: readString(body, "apiKey"),
    authHeader: readOptionalBoolean(body, "authHeader"), supportsDeveloperRole: readOptionalBoolean(body, "supportsDeveloperRole"),
    ...(typeof body.developerRoleMode === "string" ? { developerRoleMode: readDeveloperRoleMode(body, "developerRoleMode") } : {}),
    models: readModelConfigModels(body, "models")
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
    throw new HttpError(400, "Invalid request");
  }
  return value;
}

function readResourceImportKind(body: Record<string, unknown>): ResourceImportKind {
  const value = readString(body, "kind");
  if (value === "app" || value === "plugin" || value === "skill") return value;
  throw new Error("kind 必须是 app、plugin 或 skill");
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
  await stop("project temporary results", stopProjectResultCleanup);
  void transcriptReader.close().catch(error => console.warn("[Pinory] Session history reader shutdown failed", error));
  await stop("host account connection", () => hostConnection().close());
  // A startup already in progress must settle before stopping its scheduler.
  await stop("background startup", () => ownerServicesStart);
  await stop('marketplace sharing',async()=> (await import('../core/platform/market-delivery.ts')).closeMarketSharing());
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
  await stop("service accounts", () => closeServiceAccounts());
  onlineOwnerLogin.close();
  await serverClosed;
  await stop("Bot tasks", () => localBots.stop());
  await stop("control plane", () => closeControlPlane());
  process.exit(failed ? 1 : 0);
}
import { installedDisplayCatalog, directoryConfigHints } from "../core/extension-display-catalog.ts";
