import { runExtensionConfigPanelProcess } from "../core/extension-config-panel.ts";
import { chatProtocolDefaults } from "../shared/chat-protocol-defaults.ts";
import { createServer, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { handleBrowserApi, invalidateBrowserViewers } from "./browser-api.ts";
import { handleAppApi } from "./app-api.ts";
import { readFileImageMetadata } from "./file-image-preview.ts";
import { invalidateAppConnections } from "../core/apps/service.ts";
import { upgradeBrowserDisplay } from "./browser-display-bridge.ts";
import { revokeBrowserPlugin, stopBrowserServices } from "../core/browser/service.ts";
import { createHmac, randomUUID } from "node:crypto";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import type { SessionEntry, Skill } from "@earendil-works/pi-coding-agent";
import { dispatchAgentCommand } from "./agent-command.ts";
import { readCapabilityModelDetails } from "../shared/media-capabilities.ts";
import { fetchProviderModelCatalog, saveDefaultChatModel } from "../core/model-config.ts";
import { registerConfiguredVirtualModels } from "../core/model-routing.ts";
import { assertCapabilityModelProtocols, deleteProviderConfig, fetchProviderModelIds, normalizeDeveloperRoleMode, normalizeMaxTokensField, normalizeRuntimeModelInput, normalizeSessionAffinityFormat, normalizeThinkingCompatFormat, normalizeThinkingLevelMap, readModelsConfig, saveCapabilityModelsConfig, saveProviderConfig, testProviderModel, type UiCapabilityModelConfig, type UiModelCapabilityGroups, type UiModelCapabilityKind, type UiModelConfigModel, type UiModelsConfig } from "../core/model-config.ts";
import {
  agentDir,
  appHomeDir,
  globalModelsFile,
  globalSettingsFile,
  projectRoot,
  resourceExtensionsDir,
  resourcePromptsDir,
  resourcesDir,
  resourceSkillsDir,
  piCli,
  piPackageDir,
  sessionDir,
  sessionTrashDir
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
import { isApprovalMode, isDirectoryRestrictionMode, isExecutionProfile, readProjectRuntimeSettings, writeProjectRuntimeSettings } from "../core/project-settings.ts";
import { applyResourceImport, previewResourceImport, type ResourceImportKind, type ResourceImportScope } from "../core/resource-import.ts";
import { PluginTransactionError, removePathTransaction } from "../core/plugin-transaction.ts";
import { setPluginLifecycleCoordinator } from "../core/plugin-lifecycle-coordinator.ts";
import { cleanupOrphanedMcpWorkers, listMcpRuntimes, stopMcpRuntimes } from "../core/mcp-runtime-registry.ts";
import { readAppAuthSettings, verifyAppPassword, verifyAuthToken, type AppAuthSettings } from "../core/auth-settings.ts";
import { isPathInsideDirectory, isSameOrInsideDirectory, normalizePathInput, normalizeRelativePathForCompare, pathKey } from "../core/path-utils.ts";
import { createPiAgentUiEnvironment, ensurePiAgentUiRuntimeDirs } from "../core/runtime-env.ts";
import { getSessionReplayEvents, onSequencedSessionEvent, type SequencedSessionEvent } from "../core/session-events.ts";
import type { BootstrapResponse, HealthResponse, JsonValue, UiConfigSummary, UiFilePreview, UiMessagePage, UiPluginConfigPanel, UiProject, UiPromptFile, UiResourceItem, UiSkillItem } from "../core/types.ts";
import { estimateBase64DecodedBytes, mediaInputDefaultMaxDecodeBytes } from "../shared/media-policy.ts";
import { projectSessionTreeForTransport } from "../core/history-images.ts";
import {
  loadedRpcManager,
  loadMammoth,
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
  scheduleProjectPluginServicesReconcile,
  stopAllProjectPluginServices,
  stopProjectPluginServicesForPlugin,
  stopProjectPluginServicesForProject
} from "./plugin-supervisor.ts";
import { callPluginServerApi, invalidatePluginServerApiModules } from "./plugin-server-api.ts";
import { createMessagePage, normalizeSessionPathMessages } from "./session-message-projection.ts";
import { findEnabledPluginUiPanel, resolvePluginUiPanelAsset, resolvePluginUiPanelHostedMedia, resolvePluginUiPanelMedia } from "../core/plugin-ui-panels.ts";
import { invalidatePluginUiRuntime, isPluginUiActionPayloadValid, loadPluginUiRuntime } from "../core/plugin-ui-runtime.ts";
import { isAppViewPath, requiresApiAuthentication } from "./api-auth-policy.ts";
import { clearAuthCookies, createAuthCookie, readAuthCookie } from "./auth-cookie.ts";
import { applyGitReviewAction, readGitReviewDiff, readGitReviewSummary, type GitReviewAction } from "../core/git-review.ts";
import { emptyTurnReview, readLatestTurnReview, readLatestTurnReviewDiff } from "../core/turn-review.ts";
import {
  assertProjectPathWritable,
  createProjectEntry,
  deleteProjectEntry,
  deleteProjectEntries,
  listProjectDirectory,
  moveProjectEntry,
  moveProjectEntries,
  resolveExistingProjectPath,
  searchProjectFiles
} from "../core/project-files.ts";
import { SecretBroker, SecretBrokerError, configureSecretBroker, secretBroker } from "../core/secret-broker.ts";
import { SecretProviderRegistry } from "../core/secret-provider-registry.ts";
import { collectCapabilityCatalog, publicCapability, type CapabilityCatalogEntry } from "../core/capability-catalog.ts";
import { readWebAccessSettings } from "../core/web-settings.ts";
import { rejectDisallowedWebHost, rejectDisallowedWebUpgrade } from "./web-host-policy.ts";
import { getSecurityRuntime } from "../core/security/runtime.ts";
import { authorizeExecutionAsync } from "../core/execution-policy.ts";
import { ExecutionRunner } from "../core/security/runner.ts";
import { runnerConfigStore } from "../core/security/runner-config.ts";
import { runnerConfigurationStatus, checkContainerRunner } from "../core/security/runner-probe.ts";

const host = process.env.PINORY_HOST ?? process.env.PIAGENTUI_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.PINORY_PORT ?? process.env.PIAGENTUI_PORT ?? "30143", 10);
const webAccess = readWebAccessSettings(globalSettingsFile);
const uiPanelSessionOwnershipCacheTtlMs = 30_000;
const uiPanelSessionOwnershipCacheLimit = 512;
const uiPanelSessionOwnershipCache = new Map<string, { projectPath: string; expiresAt: number }>();
const defaultMessageLimit = 200;
const maxMessageLimit = 1000;
const piPackageVersion = readPiPackageVersion();
const runtimePreloadDelayMs = 1200;
const projectPluginStartupDelayMs = 5000;
const requestBodyMaxBytes = mediaInputDefaultMaxDecodeBytes;
let runtimePreloadScheduled = false;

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

const secretProviderRegistry = new SecretProviderRegistry();

setPluginLifecycleCoordinator({
  stop: (options) => stopPluginResourcesForMutation(options.projectDir, options.scope, options.pluginId, options.pluginPath),
  async refresh(options) {
    await refreshPluginAfterMutation(options.projectDir, options.scope, options.pluginId, options.pluginPath, true);
  },
  async restore(options) {
    await stopPluginResourcesForMutation(options.projectDir, options.scope, options.pluginId, options.pluginPath);
    await refreshPluginAfterMutation(options.projectDir, options.scope, options.pluginId, options.pluginPath, true);
  }
});

ensurePiAgentUiRuntimeDirs();
Object.assign(process.env, createPiAgentUiEnvironment());
process.env.PINORY_SECRET_BROKER_URL ??= process.env.PIAGENTUI_SECRET_BROKER_URL ?? `http://127.0.0.1:${port}`;
process.env.PIAGENTUI_SECRET_BROKER_URL = process.env.PINORY_SECRET_BROKER_URL;
configureSecretBroker(new SecretBroker((projectPath, secretRef, options) => secretProviderRegistry.resolve(projectPath, secretRef, options)));

class HttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

const server = createServer(async (request, response) => {
  try {
    await route(request, response);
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
      sendJson(response, error.statusCode, { error: error.message }, request.url?.startsWith("/api/secrets/") ? noStoreHeaders() : {});
      return;
    }
    if (error instanceof PluginTransactionError) {
      sendJson(response, 500, { error: error.message, transaction: error.transaction });
      return;
    }
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : String(error)
    }, request.url?.startsWith("/api/secrets/") ? noStoreHeaders() : {});
  }
});

try {
  await cleanupOrphanedMcpWorkers();
} catch (error) {
  console.warn(`[Pinory] MCP orphan cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
}

server.on("upgrade", (request, socket, head) => {
  rejectDisallowedWebUpgrade(request, socket, webAccess);
  if (!socket.destroyed && !upgradeBrowserDisplay(request, socket, head)) socket.destroy();
});
server.listen(port, host, () => {
  console.log(`Pinory server listening on http://${host}:${port}`);
  scheduleStartupProjectPluginServices();
});

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

function scheduleRuntimePreload(delayMs = runtimePreloadDelayMs): void {
  if (runtimePreloadScheduled) return;
  runtimePreloadScheduled = true;
  const timer = setTimeout(() => {
    preloadRuntime();
  }, delayMs);
  timer.unref();
}

function scheduleStartupProjectPluginServices(): void {
  const timer = setTimeout(() => {
    void preloadFoundationReady()
      .catch(() => {})
      .then(() => scheduleProjectPluginServicesReconcile(listProjects(), "startup"));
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

async function invalidateRpcSessionsForProject(projectDir: string): Promise<void> {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return;
  const { invalidateRpcSessionsForCwd: invalidateSessions } = await managerPromise;
  await invalidateSessions(projectDir);
}

async function applyModelConfigChange(before: ReturnType<typeof readModelsConfig>, after: ReturnType<typeof readModelsConfig>) {
  const { classifyModelConfigChange } = await import('../core/model-config-changes.ts');
  const change = classifyModelConfigChange(before, after);
  const managerPromise = loadedRpcManager();
  if (managerPromise) {
    const { applyRpcModelConfigChange } = await managerPromise;
    await applyRpcModelConfigChange(change);
  }
  return change.runtimeProviders.length ? 'affected' : change.metadataProviders.length ? 'metadata' : 'none';
}

async function resolveSessionPath(sessionId: string): Promise<string | null> {
  const { resolveSessionPath: resolvePath } = await loadSessionReader();
  return resolvePath(sessionId);
}

async function invalidateSessionPathCache(sessionId: string): Promise<void> {
  const { invalidateSessionPathCache: invalidatePath } = await loadSessionReader();
  invalidatePath(sessionId);
}

async function getLoadedRpcSession(sessionId: string) {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return undefined;
  const { getRpcSession: readRpcSession } = await managerPromise;
  return readRpcSession(sessionId);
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

  // Opaque App frames can load their assets, but cannot call host APIs directly.
  if (request.headers.origin === "null" && pathname.startsWith("/api/") && !isAppViewPath(pathname)) {
    sendJson(response, 403, { error: "App frames must use the host adapter" }); return;
  }

  if (pathname === "/api/auth/status" && request.method === "GET") {
    sendJson(response, 200, getAuthStatus(request, response));
    return;
  }

  if (pathname === "/api/auth/login" && request.method === "POST") {
    await handleAuthLogin(request, response);
    return;
  }

  if (pathname === "/api/auth/logout" && request.method === "POST") {
    sendJson(response, 200, { success: true }, {
      "Set-Cookie": clearAuthCookies()
    });
    return;
  }

  if (requiresApiAuthentication(pathname) && !isRequestAuthenticated(request, response)) {
    sendJson(response, 401, { error: "Unauthorized", authRequired: true });
    return;
  }

  if (pathname === "/api/health" && request.method === "GET") {
    sendJson(response, 200, await getHealth());
    return;
  }

  if (pathname === "/api/bootstrap" && request.method === "GET") {
    const projects = listProjects();
    const activeProject = projects[0];
    const health = await getHealth();
    const sessions = activeProject ? listSessions(activeProject.id) : [];
    const files = activeProject ? listProjectFiles(activeProject.id) : [];
    if (activeProject) scheduleProjectEntryServices(activeProject, "startup");
    const messagePage = createMessagePage([], undefined, defaultMessageLimit, maxMessageLimit);
    const bootstrap: BootstrapResponse = { health, projects, sessions, files, messages: messagePage.messages, messagePage };
    sendJson(response, 200, bootstrap);
    scheduleRuntimePreload();
    return;
  }

  if (pathname === "/api/secrets/providers" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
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
      if (result && typeof result === "object" && !Array.isArray(result) && result.ok === true
        && ["lock", "reset", "change-password", "remove", "replace"].includes(method)) secretBroker().revokeProvider(providerName);
      sendJson(response, 200, result, noStoreHeaders());
    } catch {
      sendJson(response, 400, { error: "Secret provider request failed" }, noStoreHeaders());
    }
    return;
  }

  if (pathname === "/api/secrets/pending" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" }, noStoreHeaders());
      return;
    }
    sendJson(response, 200, { requests: secretBroker().listPending(project.id) }, noStoreHeaders());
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
    if (secretConfirmationMatch[2] === "confirm") {
      const pending = secretBroker().getPending(project.id, requestId);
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
      sendJson(response, 200, { request: secretBroker().confirm(project.id, requestId) }, noStoreHeaders());
      return;
    }
    secretBroker().deny(project.id, requestId);
    sendJson(response, 200, { success: true }, noStoreHeaders());
    return;
  }

  if (pathname === "/api/agent/new" && request.method === "POST") {
    await handleNewAgentSession(request, response);
    return;
  }

  const agentSessionEventMatch = pathname.match(/^\/api\/agent\/([^/]+)\/events$/);
  if (agentSessionEventMatch && request.method === "GET") {
    await handleAgentSessionEvents(decodeURIComponent(agentSessionEventMatch[1]), request, response);
    return;
  }

  const agentSessionMatch = pathname.match(/^\/api\/agent\/([^/]+)$/);
  if (agentSessionMatch && (request.method === "GET" || request.method === "POST")) {
    await handleAgentSessionRequest(request, response, decodeURIComponent(agentSessionMatch[1]));
    return;
  }

  if (pathname === "/api/projects" && request.method === "GET") {
    sendJson(response, 200, { projects: listProjects() });
    return;
  }

  if (pathname === "/api/default-cwd" && request.method === "POST") {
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
    const project = addProject(readString(body, "path"), readOptionalString(body, "name"));
    scheduleProjectPluginServicesReconcile([project], "reload");
    sendJson(response, 200, { project });
    return;
  }

  if (pathname === "/api/project-name" && request.method === "POST") {
    const body = await readJsonBody(request);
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
    if (target) await stopProjectPluginServicesForProject(target.path, "project-delete");
    await destroyAllRpcSessions();
    const projects = deleteProject(projectId, mode);
    scheduleProjectPluginServicesReconcile(projects, "reload");
    sendJson(response, 200, { projects });
    return;
  }

  if (pathname === "/api/project-files" && request.method === "GET") {
    sendJson(response, 200, { files: listProjectFiles(url.searchParams.get("projectId") ?? "") });
    return;
  }

  const secretPendingMatch = pathname.match(/^\/api\/secrets\/pending\/([^/]+)$/);
  if (secretPendingMatch && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) throw new HttpError(404, "Project not found");
    const pending = secretBroker().getPending(project.id, decodeURIComponent(secretPendingMatch[1]!));
    const providerStatus = await secretProviderRegistry.approvalStatus(project.path, pending.secretRef);
    sendJson(response, 200, { request: pending, providerStatus }, noStoreHeaders());
    return;
  }

  if (pathname === "/api/project-directory" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    try {
      sendJson(response, 200, listProjectDirectory(project.path, url.searchParams.get("path") ?? "", {
        cursor: readIntegerQuery(url, "cursor"),
        limit: readIntegerQuery(url, "limit"),
        showHidden: url.searchParams.get("showHidden") === "1"
      }));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (pathname === "/api/project-search" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    try {
      sendJson(response, 200, searchProjectFiles(project.path, url.searchParams.get("query") ?? "", {
        path: url.searchParams.get("path") ?? "",
        limit: readIntegerQuery(url, "limit"),
        showHidden: url.searchParams.get("showHidden") === "1"
      }));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (pathname === "/api/project-entry" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const type = readOptionalString(body, "type");
    if (type !== "file" && type !== "folder") {
      sendJson(response, 400, { error: "Invalid entry type" });
      return;
    }
    try {
      sendJson(response, 200, {
        entry: createProjectEntry(project.path, readOptionalString(body, "parentPath") ?? "", readString(body, "name"), type)
      });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (pathname === "/api/project-move" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    try {
      sendJson(response, 200, {
        entry: moveProjectEntry(
          project.path,
          readString(body, "sourcePath"),
          readOptionalString(body, "targetDirectoryPath") ?? "",
          readOptionalString(body, "name")
        )
      });
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (pathname === "/api/project-batch" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    try {
      const action = readString(body, "action");
      const paths = readStringArray(body, "paths");
      if (action === "delete") {
        sendJson(response, 200, { action, paths: deleteProjectEntries(project.path, paths) });
      } else if (action === "move") {
        sendJson(response, 200, {
          action,
          entries: moveProjectEntries(project.path, paths, readOptionalString(body, "targetDirectoryPath") ?? "")
        });
      } else {
        sendJson(response, 400, { error: "Invalid project batch action" });
      }
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (pathname === "/api/review" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "");
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    const sessionPath = sessionId ? await resolveSessionPath(sessionId) : null;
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
    const sessionPath = sessionId ? await resolveSessionPath(sessionId) : null;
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

  if (pathname === "/api/file-preview" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    sendJson(response, 200, await readFilePreview(project.path, url.searchParams.get("path") ?? ""));
    return;
  }

  if (pathname === "/api/file-download" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    sendFileDownload(
      request,
      response,
      resolveExistingProjectPath(project.path, url.searchParams.get("path") ?? ""),
      url.searchParams.get("inline") === "1" ? "inline" : "attachment"
    );
    return;
  }

  if (pathname === "/api/file-delete" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    try {
      deleteProjectEntry(project.path, readString(body, "path"));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return;
    }
    sendJson(response, 200, { success: true, files: listProjectFiles(project.id) });
    return;
  }

  if (pathname === "/api/file-text" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const relativePath = readString(body, "path");
    const shouldReload = shouldReloadAfterProjectTextFileSave(relativePath);
    try {
      saveProjectTextFile(project.path, relativePath, readString(body, "content"));
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (shouldReload) {
      await invalidateRpcSessions();
      await reconcileProjectPluginServices([project], "reload");
      scheduleProjectEntryServices(project, "reload");
    }
    sendJson(response, 200, {
      success: true,
      preview: await readFilePreview(project.path, relativePath),
      reloaded: shouldReload
    });
    return;
  }

  if (pathname === "/api/resources" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    sendJson(response, 200, { resources: project ? await listResources(project.path) : [] });
    return;
  }


  if (pathname === "/api/resources/import/preview" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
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
    sendJson(response, 200, {
      preview
    });
    return;
  }

  if (pathname === "/api/resources/import/apply" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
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
    let mcpToolCache: Awaited<ReturnType<typeof refreshProjectMcpToolCaches>> = [];
    let applied;
    try {
      applied = await applyResourceImport({
        ...importOptions,
        overwrite: readOptionalBoolean(body, "overwrite") ?? false,
        stopResources: async (preview) => {
          if (preview.kind === "app") { invalidateAppConnections(preview.id, preview.scope === "global" ? undefined : project.path); return; }
          if (preview.kind !== "plugin") return;
          await stopPluginResourcesForMutation(project.path, preview.scope, preview.id, preview.targetPath);
        },
        refresh: async (preview) => {
          if (preview.kind !== "plugin") return;
          mcpToolCache = await refreshPluginAfterMutation(project.path, preview.scope, preview.id, preview.targetPath, true);
        },
        restoreAfterRollback: async (preview) => {
          if (preview.kind !== "plugin") return;
          await stopPluginResourcesForMutation(project.path, preview.scope, preview.id, preview.targetPath);
          await refreshPluginAfterMutation(project.path, preview.scope, preview.id, preview.targetPath, true);
        }
      });
    } catch (error) {
      if (error instanceof PluginTransactionError) {
        sendJson(response, 500, { error: error.message, transaction: error.transaction });
        return;
      }
      throw error;
    }
    await invalidateRpcSessions();
    sendJson(response, 200, {
      preview: applied.preview,
      transaction: applied.transaction,
      mcpToolCache,
      resources: await listResources(project.path),
      skills: await listSkills(project.path)
    });
    return;
  }

  if (pathname === "/api/skills" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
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
    const capabilityIds = [...new Set(readStringArray(body, "capabilityIds"))];
    if (capabilityIds.length === 0 || capabilityIds.length > 8) {
      sendJson(response, 400, { error: "每次发送可选择 1 到 8 个 Skill 或能力" });
      return;
    }
    let catalog = await listCapabilities(project.path);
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
      catalog = await listCapabilities(project.path);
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
      catalog = await listCapabilities(project.path);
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
    updateSkillModelInvocation(readString(body, "filePath"), readBoolean(body, "disableModelInvocation"));
    sendJson(response, 200, { success: true });
    return;
  }

  if (pathname === "/api/extensions" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const extensionChanges = readExtensionChanges(body);
    const extensionConfigPatches = readExtensionConfigPatches(body);
    const shouldReload = readOptionalBoolean(body, "reload") === true;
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
      await stopPluginResourcesForMutation(project.path, plugin.scope, plugin.id, plugin.path);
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
    const mcpToolCache: Awaited<ReturnType<typeof refreshProjectMcpToolCaches>> = [];
    for (const plugin of changedPlugins) {
      mcpToolCache.push(...await refreshPluginAfterMutation(project.path, plugin.scope, plugin.id, plugin.path));
    }
    if (changedPlugins.length === 0 && shouldReload) {
      await invalidateRpcSessions();
      await reconcileProjectPluginServices(listProjects(), "reload");
      scheduleProjectEntryServices(project, "reload");
    }
    sendJson(response, 200, { resources: await listResources(project.path), mcpToolCache, reloaded: shouldReload || changedPlugins.length > 0 });
    return;
  }

  if (pathname === "/api/extensions/config-panel" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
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
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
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
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const mcpToolCache = await forceRefreshProjectMcpToolCaches(project.path);
    await invalidateRpcSessions();
    sendJson(response, 200, { mcpToolCache, resources: await listResources(project.path) });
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
    const result = await callPluginServerApi({
      projectDir: project.path,
      pluginId: readString(body, "pluginId"),
      apiId: readString(body, "apiId"),
      body
    });
    sendJson(response, 200, result);
    return;
  }

  const uiRuntimeRouteMatch = pathname.match(/^\/api\/extensions\/ui-runtime\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)(\/.*)?$/);
  if (uiRuntimeRouteMatch) {
    const projectId = decodeURIComponent(uiRuntimeRouteMatch[1]);
    const sessionId = decodeURIComponent(uiRuntimeRouteMatch[2]);
    const pluginId = decodeURIComponent(uiRuntimeRouteMatch[3]);
    const panelId = decodeURIComponent(uiRuntimeRouteMatch[4]);
    const project = findProject(projectId);
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    await assertSessionBelongsToProject(project, sessionId);
    assertEnabledPluginUiPanel(project.path, pluginId, panelId);
    await dispatchPluginUiRuntimeHttpRoute({
      projectDir: project.path,
      pluginId,
      panelId,
      projectId,
      sessionId,
      routePath: uiRuntimeRouteMatch[5] || "/",
      request,
      response,
      url
    });
    return;
  }

  const uiPanelPathMatch = pathname.match(/^\/api\/extensions\/ui-panel\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)(?:\/(.*))?$/);
  if (uiPanelPathMatch && request.method === "GET") {
    const projectId = decodeURIComponent(uiPanelPathMatch[1]);
    const sessionId = decodeURIComponent(uiPanelPathMatch[2]);
    const pluginId = decodeURIComponent(uiPanelPathMatch[3]);
    const panelId = decodeURIComponent(uiPanelPathMatch[4]);
    const assetPath = uiPanelPathMatch[5] ? decodeURIComponent(uiPanelPathMatch[5]) : "";
    const project = findProject(projectId);
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    await assertSessionBelongsToProject(project, sessionId);
    if (assetPath) {
      await sendPluginUiPanelAsset({ projectDir: project.path, pluginId, panelId, assetPath }, response);
    } else {
      await sendPluginUiPanel({ projectId: project.id, projectDir: project.path, pluginId, panelId, sessionId }, response);
    }
    return;
  }

  if (pathname === "/api/extensions/ui-panel" && request.method === "GET") {
    const projectId = readRequiredQueryString(url, "projectId");
    const project = findProject(projectId);
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const sessionId = readRequiredQueryString(url, "sessionId");
    await assertSessionBelongsToProject(project, sessionId);
    await sendPluginUiPanel({
      projectId: project.id,
      projectDir: project.path,
      pluginId: readRequiredQueryString(url, "pluginId"),
      panelId: readRequiredQueryString(url, "panelId"),
      sessionId
    }, response);
    return;
  }

  if (pathname === "/api/extensions/ui-panel/runtime" && request.method === "GET") {
    const projectId = readRequiredQueryString(url, "projectId");
    const project = findProject(projectId);
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const sessionId = readRequiredQueryString(url, "sessionId");
    await assertSessionBelongsToProject(project, sessionId);
    sendJson(response, 200, await readPluginUiPanelRuntimeMetadata({
      projectDir: project.path,
      pluginId: readRequiredQueryString(url, "pluginId"),
      panelId: readRequiredQueryString(url, "panelId")
    }));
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
    const mediaUrl = url.searchParams.get("url") ?? undefined;
    if ((!mediaPath && !mediaUrl) || (mediaPath && mediaUrl)) {
      throw new HttpError(400, "Exactly one plugin media path or URL is required");
    }
    await sendPluginUiPanelMedia({
      projectDir: project.path,
      pluginId: readRequiredQueryString(url, "pluginId"),
      panelId: readRequiredQueryString(url, "panelId"),
      sessionId,
      mediaPath,
      mediaUrl
    }, response);
    return;
  }

  if (pathname === "/api/extensions/ui-panel/action" && request.method === "POST") {
    const body = await readJsonBody(request);
    const projectId = readString(body, "projectId");
    const project = findProject(projectId);
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const sessionId = readString(body, "sessionId");
    await assertSessionBelongsToProject(project, sessionId);
    const result = await runPluginUiPanelAction({
      projectDir: project.path,
      pluginId: readString(body, "pluginId"),
      panelId: readString(body, "panelId"),
      actionId: readString(body, "actionId"),
      sessionId,
      payload: toJsonValue(body.payload)
    });
    sendJson(response, 200, result);
    return;
  }

  if (pathname === "/api/resources/uninstall" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const resourcePath = resolve(readString(body, "path"));
    const resource = (await listResources(project.path)).find((item) => pathKey(item.path) === pathKey(resourcePath));
    if (!resource || resource.scope === "builtin" || !["extension", "skill"].includes(resource.type)) {
      sendJson(response, 400, { error: "Resource cannot be uninstalled" });
      return;
    }
    const scope: ResourceImportScope = resource.scope === "global" ? "global" : "project";
    try {
      const transaction = resource.type === "extension"
        ? await removePathTransaction({
            targetPath: resourcePath,
            stopResources: () => {
              if (!resource.canUninstall || !resource.pluginId) throw new Error("Plugin cannot be uninstalled");
              return stopPluginResourcesForMutation(project.path, scope, resource.pluginId, resourcePath);
            },
            refresh: () => refreshPluginAfterMutation(project.path, scope, resource.pluginId!, resourcePath, true).then(() => {}),
            restoreAfterRollback: async () => {
              await stopPluginResourcesForMutation(project.path, scope, resource.pluginId!, resourcePath);
              await refreshPluginAfterMutation(project.path, scope, resource.pluginId!, resourcePath, true);
            }
          })
        : await removePathTransaction({
            targetPath: resourcePath,
            refresh: async () => {
              const stillPresent = (await listResources(project.path)).some((item) => pathKey(item.path) === pathKey(resourcePath));
              if (stillPresent) throw new Error("Skill remained visible after uninstall");
            }
          });
      await invalidateRpcSessions();
      sendJson(response, 200, { success: true, transaction, resources: await listResources(project.path), skills: await listSkills(project.path) });
    } catch (error) {
      if (error instanceof PluginTransactionError) {
        sendJson(response, 500, { error: error.message, transaction: error.transaction });
        return;
      }
      throw error;
    }
    return;
  }

  if (pathname === "/api/mcp-workers" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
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
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    await installSkill(readString(body, "package"), readOptionalString(body, "scope") === "project" ? "project" : "global", project?.path);
    sendJson(response, 200, { success: true });
    return;
  }

  if (pathname === "/api/config-summary" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    sendJson(response, 200, readConfigSummary(project?.path ?? appHomeDir));
    return;
  }

  if (pathname === "/api/project-runtime-settings" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "Project not found" });
      return;
    }
    const directoryRestriction = readOptionalString(body, "directoryRestriction");
    if (directoryRestriction !== undefined && !isDirectoryRestrictionMode(directoryRestriction)) {
      sendJson(response, 400, { error: "directoryRestriction 必须是 unrestricted 或 project" });
      return;
    }
    const executionProfile = readOptionalString(body, "executionProfile");
    if (executionProfile !== undefined && !isExecutionProfile(executionProfile)) {
      sendJson(response, 400, { error: "executionProfile 必须是 trusted-local 或 isolated-strict" });
      return;
    }
    const approvalMode = readOptionalString(body, "approvalMode");
    if (approvalMode !== undefined && !isApprovalMode(approvalMode)) {
      sendJson(response, 400, { error: "approvalMode 必须是 smart、manual 或 off" });
      return;
    }
    const settings = writeProjectRuntimeSettings(project.path, { directoryRestriction, executionProfile, approvalMode });
    await invalidateRpcSessions();
    sendJson(response, 200, settings);
    return;
  }

  if (pathname === "/api/prompt-files" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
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

  const sessionContextMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/context$/);
  if (sessionContextMatch && request.method === "GET") {
    await handleSessionContextRequest(url, response, decodeURIComponent(sessionContextMatch[1]));
    return;
  }

  const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
  if (sessionMatch && (request.method === "GET" || request.method === "PATCH" || request.method === "DELETE")) {
    await handleSessionFileRequest(request, response, decodeURIComponent(sessionMatch[1]), url);
    return;
  }

  const sessionExportMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
  if (sessionExportMatch && request.method === "GET") {
    await handleSessionExport(response, decodeURIComponent(sessionExportMatch[1]));
    return;
  }

  if (pathname === "/api/models" && request.method === "GET") {
    sendJson(response, 200, await readAvailableModels());
    return;
  }

  if (pathname === "/api/models-config" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    const config = withProjectCapabilityModelSettings(readModelsConfig(), project?.path);
    try {
      const auth = await readModelsAuthState();
      const authByProvider = new Map(auth.providers.map((item) => [item.providerId, item]));
      sendJson(response, 200, {
        ...config,
        providers: config.providers.map((provider) => ({ ...provider, auth: authByProvider.get(provider.name) }))
      });
    } catch {
      sendJson(response, 200, config);
    }
    return;
  }

  if (await handleAppApi({ request, response, url, findProject, readBody: readJsonBody, onAppsChanged: invalidateRpcSessions })) return;

  if (pathname === "/api/browser" && request.method === "POST") {
    sendJson(response, 200, await handleBrowserApi(await readJsonBody(request)), noStoreHeaders());
    return;
  }

  if (pathname === "/api/security/runner-status" && request.method === "GET") {
    sendJson(response, 200, runnerConfigurationStatus(), noStoreHeaders());
    return;
  }

  if (pathname === "/api/security/runner-config" && request.method === "POST") {
    try {
      runnerConfigStore.save(await readJsonBody(request));
      sendJson(response, 200, runnerConfigurationStatus(), noStoreHeaders());
    } catch (error) { sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) }); }
    return;
  }

  if (pathname === "/api/security/runner-check" && request.method === "POST") {
    sendJson(response, 200, await checkContainerRunner(), noStoreHeaders());
    return;
  }

  if (pathname === "/api/security/approvals" && request.method === "GET") {
    const requestedProjectId = url.searchParams.get("projectId");
    const project = requestedProjectId ? findProject(requestedProjectId) : listProjects()[0];
    if (requestedProjectId && !project) { sendJson(response, 404, { error: "Project not found" }); return; }
    sendJson(response, 200, { approvals: project ? getSecurityRuntime(project.path, readProjectRuntimeSettings(project.path)).approvals.list() : [] });
    return;
  }

  if (pathname === "/api/security/grants" && request.method === "GET") {
    const requestedProjectId = url.searchParams.get("projectId");
    const project = requestedProjectId ? findProject(requestedProjectId) : listProjects()[0];
    if (requestedProjectId && !project) { sendJson(response, 404, { error: "Project not found" }); return; }
    sendJson(response, 200, { grants: project ? getSecurityRuntime(project.path, readProjectRuntimeSettings(project.path)).broker.listGrants() : [] });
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
      if (action === "approve") {
        const scope = readOptionalString(body, "scope");
        const allowedScopes = new Set(["once", "session", "task", "project", "installation", "permanent"]);
        const result = runtime.approvals.approve(approvalId, allowedScopes.has(scope ?? "") ? scope as never : "once");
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
    const before = readModelsConfig();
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
    });
    const updateScope = await applyModelConfigChange(before, config);
    const auth = await readModelsAuthState().catch(() => ({ providers: [] }));
    const authByProvider = new Map(auth.providers.map((item) => [item.providerId, item]));
    sendJson(response, 200, { config: { ...config, providers: config.providers.map((provider) => ({ ...provider, auth: authByProvider.get(provider.name) })) }, updateScope });
    return;
  }

  if (pathname === "/api/models-config/provider" && request.method === "DELETE") {
    const body = await readJsonBody(request);
    const before = readModelsConfig();
    const config = deleteProviderConfig(readString(body, "name"));
    const updateScope = await applyModelConfigChange(before, config);
    const auth = await readModelsAuthState().catch(() => ({ providers: [] }));
    const authByProvider = new Map(auth.providers.map((item) => [item.providerId, item]));
    sendJson(response, 200, { config: { ...config, providers: config.providers.map((provider) => ({ ...provider, auth: authByProvider.get(provider.name) })) }, updateScope });
    return;
  }

  if (pathname === "/api/models-config/capabilities" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    const before = readModelsConfig();
    let capabilityModels: UiModelCapabilityGroups;
    try {
      capabilityModels = readCapabilityModelGroups(body, "capabilityModels");
      assertCapabilityModelProtocols(capabilityModels);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    const previousDisabled = project ? readProjectRuntimeSettings(project.path).disabledCapabilityTools : [];
    const nextDisabled = readOptionalStringArray(body, "disabledCapabilityTools") ?? previousDisabled;
    if (Object.hasOwn(body, 'defaultChatModel')) {
      const value = body.defaultChatModel;
      if (value !== null && !isRecord(value)) throw new HttpError(400, '默认聊天模型格式无效');
      const provider = value === null ? '' : readString(value, 'provider');
      const modelId = value === null ? '' : readString(value, 'modelId');
      if ((provider || modelId) && !before.providers.some(item => item.name === provider && item.models.some(model => model.id === modelId))) throw new HttpError(400, '默认聊天模型必须是已保存的模型');
      if (provider !== (before.defaultChatModel?.provider ?? '') || modelId !== (before.defaultChatModel?.modelId ?? '')) saveDefaultChatModel(provider, modelId);
    }
    const config = saveCapabilityModelsConfig({
      capabilityModels
    });
    const changedKinds = (Object.keys(capabilityModels) as UiModelCapabilityKind[]).filter(kind => Boolean(before.capabilityModels[kind].models.length) !== Boolean(config.capabilityModels[kind].models.length));
    const managerPromise = loadedRpcManager();
    if (changedKinds.length && managerPromise) {
      const { invalidateRpcSessionsForCapabilities } = await managerPromise;
      await invalidateRpcSessionsForCapabilities(changedKinds);
    }
    if (project) {
      if (JSON.stringify([...previousDisabled].sort()) !== JSON.stringify([...nextDisabled].sort())) {
        writeProjectRuntimeSettings(project.path, { disabledCapabilityTools: nextDisabled });
        await invalidateRpcSessionsForProject(project.path);
      }
    }
    sendJson(response, 200, { config: withProjectCapabilityModelSettings(config, project?.path) });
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
      provider: readOptionalString(body, "provider") ?? "piagentui-model-test",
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

  if (pathname === "/api/upload" && request.method === "POST") {
    await handleUploadRequest(request, response, url, false);
    return;
  }

  if (pathname === "/api/upload-temp" && request.method === "POST") {
    await handleUploadRequest(request, response, url, true);
    return;
  }

  if (request.method === "GET") {
    serveStatic(pathname, response);
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

async function getHealth(): Promise<HealthResponse> {
  const cwd = listProjects()[0]?.path ?? appHomeDir;
  return {
    ok: true,
    status: "ready",
    piVersion: piPackageVersion,
    cwd,
    agentDir,
    sessionDir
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

function getAuthStatus(request: IncomingMessage, response: ServerResponse): JsonValue {
  const settings = readAppAuthSettings();
  const localBypass = isLocalRequest(request);
  const authenticated = settings.mode === "none" || localBypass || isAuthCookieValid(request, settings);
  if (authenticated && settings.mode !== "none" && !localBypass) renewAuthCookie(request, response);
  const status: Record<string, JsonValue> = {
    required: settings.mode !== "none" && !localBypass,
    authenticated,
    mode: settings.mode,
    localBypass
  };
  return status;
}

async function handleAuthLogin(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const settings = readAppAuthSettings();
  const body = await readJsonBody(request);
  if (settings.mode === "none" || isLocalRequest(request)) {
    sendJson(response, 200, { success: true, mode: settings.mode });
    return;
  }

  if (settings.mode === "token") {
    const token = readOptionalString(body, "token") ?? "";
    if (!verifyAuthToken(settings, token)) {
      sendJson(response, 401, { error: "Invalid token" });
      return;
    }
    sendJson(response, 200, { success: true, mode: settings.mode }, {
      "Set-Cookie": createAuthCookie(createTokenCookieValue(token))
    });
    return;
  }

  const username = readOptionalString(body, "username") ?? "";
  const password = readOptionalString(body, "password") ?? "";
  if (!verifyAppPassword(settings, username, password)) {
    sendJson(response, 401, { error: "账号或密码不正确" });
    return;
  }
  sendJson(response, 200, { success: true, mode: settings.mode }, {
    "Set-Cookie": createAuthCookie(createPasswordCookieValue(settings, username))
  });
}

function isRequestAuthenticated(request: IncomingMessage, response: ServerResponse): boolean {
  const settings = readAppAuthSettings();
  if (settings.mode === "none" || isLocalRequest(request)) return true;
  if (!isAuthCookieValid(request, settings)) return false;
  renewAuthCookie(request, response);
  return true;
}

function renewAuthCookie(request: IncomingMessage, response: ServerResponse): void {
  const value = readAuthCookie(request.headers.cookie ?? "");
  if (value) response.setHeader("Set-Cookie", createAuthCookie(value));
}

function isAuthCookieValid(request: IncomingMessage, settings: AppAuthSettings): boolean {
  const cookie = readAuthCookie(request.headers.cookie ?? "");
  if (!cookie) return false;
  if (settings.mode === "token") {
    return cookie.startsWith("token:") && verifyAuthToken(settings, cookie.slice("token:".length));
  }
  if (settings.mode === "password") {
    const prefix = "password:";
    if (!cookie.startsWith(prefix)) return false;
    const [username, signature] = cookie.slice(prefix.length).split(":", 2);
    return username === settings.username && signature === signSession(settings, username);
  }
  return true;
}

function createTokenCookieValue(token: string): string {
  return `token:${token}`;
}

function createPasswordCookieValue(settings: AppAuthSettings, username: string): string {
  return `password:${username}:${signSession(settings, username)}`;
}

function signSession(settings: AppAuthSettings, username: string): string {
  return createHmac("sha256", settings.sessionSecret).update(username).digest("hex");
}

function isLocalRequest(request: IncomingMessage): boolean {
  return isLocalAddress(clientAddress(request));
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

function clientAddress(request: IncomingMessage): string {
  const forwardedFor = request.headers["x-forwarded-for"];
  if (typeof forwardedFor === "string" && forwardedFor.trim()) {
    return forwardedFor.split(",")[0]?.trim() ?? "";
  }
  if (Array.isArray(forwardedFor) && forwardedFor[0]) {
    return forwardedFor[0].split(",")[0]?.trim() ?? "";
  }
  return request.socket.remoteAddress ?? "";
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

async function readAvailableModels(): Promise<ModelsResponse> {
  const configuredModels = readConfiguredModels();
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
    registerConfiguredVirtualModels(modelRuntime, appHomeDir);
    const available = await modelRuntime.getAvailable();

    for (const model of available) {
      const key = `${model.provider}:${model.id}`;
      names.set(key, model.name);
      modelList.push({
        id: model.id,
        name: model.name,
        provider: model.provider,
        providerDisplayName: model.provider,
        input: normalizeRuntimeModelInput(model.provider, undefined, model.id, model.input)
      });

      thinkingLevels[key] = getSupportedThinkingLevels(model);
      if (model.thinkingLevelMap) {
        thinkingLevelMaps[key] = model.thinkingLevelMap;
      }
    }

    const settings = SettingsManager.create(listProjects()[0]?.path ?? appHomeDir, agentDir, { projectTrusted: true });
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

function readConfiguredModels(): ModelsResponse {
  const config = readModelsConfig();
  const names = new Map<string, string>();
  const modelList: AvailableModelItem[] = [];
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};
  let defaultModel = readConfiguredDefaultModel();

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

function readConfiguredDefaultModel(): ModelsResponse["defaultModel"] {
  const settings = readJsonFile(globalSettingsFile);
  const provider = isRecord(settings) && typeof settings.defaultProvider === "string" ? settings.defaultProvider : "";
  const modelId = isRecord(settings) && typeof settings.defaultModel === "string" ? settings.defaultModel : "";
  return provider && modelId ? { provider, modelId } : null;
}

function readJsonFile(filePath: string): unknown {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

async function handleNewAgentSession(request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const { startRpcSession } = await loadRpcManager();
    const body = await readJsonBody(request);
    const cwd = readOptionalString(body, "cwd");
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

async function handleSessionFileRequest(request: IncomingMessage, response: ServerResponse, sessionId: string, url?: URL): Promise<void> {
  try {
    const { SessionManager } = await loadPiCodingAgent();
    if (request.method === "GET") {
      const filePath = await resolveSessionPath(sessionId);
      if (!filePath) {
        sendJson(response, 404, { error: "Session not found" });
        return;
      }
      const data = await readSessionData(sessionId, filePath, url?.searchParams.has("includeState") ?? false);
      sendJson(response, 200, data);
      return;
    }

    const body = request.method === "PATCH" || request.method === "DELETE" ? await readJsonBody(request) : {};
    const filePath = await resolveSessionPath(sessionId) ?? readSafeSessionPath(body);
    if (!filePath) {
      sendJson(response, 404, { error: "Session not found" });
      return;
    }

    if (request.method === "PATCH") {
      const name = readString(body, "name").trim();
      const manager = SessionManager.open(filePath, sessionDir);
      manager.appendSessionInfo(name);
      const session = await getLoadedRpcSession(sessionId);
      session?.send({ type: "set_session_name", name }).catch(() => {});
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "DELETE") {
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

async function handleSessionContextRequest(url: URL, response: ServerResponse, sessionId: string): Promise<void> {
  try {
    const leafId = url.searchParams.has("leafId") ? url.searchParams.get("leafId") : undefined;
    const cursor = url.searchParams.get("cursor") ?? undefined;
    const limit = readIntegerQuery(url, "limit");
    sendJson(response, 200, await readSessionContextById(sessionId, leafId, cursor, limit));
  } catch (error) {
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function readSessionContextById(sessionId: string, leafId: string | null | undefined, cursor: string | undefined, limit: number | undefined): Promise<{
  context: Record<string, JsonValue>;
  messagePage: UiMessagePage;
  total: number;
  limit: number;
  hasMoreBefore: boolean;
  nextCursor?: string;
  entryIds: string[];
}> {
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) throw new Error("Session not found");
  return readSessionContextData(filePath, leafId, cursor, limit);
}

async function readSessionData(sessionId: string, filePath: string, includeState: boolean): Promise<Record<string, JsonValue>> {
  const { SessionManager } = await loadPiCodingAgent();
  const sessionManager = SessionManager.open(filePath, sessionDir);
  const entries = sessionManager.getEntries();
  const leafId = sessionManager.getLeafId() ?? entries[entries.length - 1]?.id ?? null;
  const contextData = await readSessionContextData(filePath, leafId, undefined, defaultMessageLimit);
  const context = isRecord(contextData.context) ? contextData.context : {};
  const header = sessionManager.getHeader();
  const stats = statSync(filePath);
  const firstMessage = Array.isArray(context.messages)
    ? context.messages.find((message) => isRecord(message) && message.role === "user")
    : undefined;
  const info = header
    ? {
        path: filePath,
        id: header.id,
        cwd: header.cwd ?? "",
        name: sessionManager.getSessionName() ?? "",
        created: header.timestamp,
        modified: stats.mtime.toISOString(),
        messageCount: Array.isArray(context.messages) ? context.messages.length : 0,
        firstMessage: firstMessage ? messageContentText((firstMessage as { content?: unknown }).content) || "(no messages)" : "(no messages)"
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
    tree: projectSessionTreeForTransport(sessionManager.getTree()) as JsonValue,
    leafId,
    context,
    messagePage: contextData.messagePage,
    entryIds: contextData.entryIds
  };
  if (agentState !== undefined) {
    result.agentState = agentState as JsonValue;
  }
  return result;
}

async function readSessionContextData(filePath: string, leafId: string | null | undefined, cursor: string | undefined, limit: number | undefined): Promise<{
  context: Record<string, JsonValue>;
  messagePage: UiMessagePage;
  total: number;
  limit: number;
  hasMoreBefore: boolean;
  nextCursor?: string;
  entryIds: string[];
}> {
  const { SessionManager } = await loadPiCodingAgent();
  const sessionManager = SessionManager.open(filePath, sessionDir);
  const entries = sessionManager.getEntries();
  const context = await buildSessionContextFromEntries(entries, leafId);
  const messages = normalizeSessionPathMessages(entries, leafId, context.messages);
  const entryIds = messages.map((message) => message.entryId ?? message.id);
  const messagePage = createMessagePage(messages, cursor, limit, maxMessageLimit);
  const pageEntryIds = messagePage.messages.map((message) => message.entryId ?? message.id);
  return {
    context: {
      messages: messagePage.messages,
      entryIds: pageEntryIds,
      thinkingLevel: context.thinkingLevel,
      model: context.model ? cloneJsonValue(context.model) : null
    },
    messagePage,
    total: messagePage.total,
    limit: messagePage.limit,
    hasMoreBefore: messagePage.hasMoreBefore,
    ...(messagePage.nextCursor ? { nextCursor: messagePage.nextCursor } : {}),
    entryIds
  };
}

async function buildSessionContextFromEntries(entries: SessionEntry[], leafId: string | null | undefined) {
  const { buildSessionContext } = await loadPiCodingAgent();
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);
  return buildSessionContext(entries, leafId, byId);
}

function messageContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      if (typeof item === "string") return item;
      if (isRecord(item) && typeof item.text === "string") return item.text;
      return "";
    })
    .filter(Boolean)
    .join(" ");
}

function cloneJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

async function handleSessionExport(response: ServerResponse, sessionId: string): Promise<void> {
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) {
    sendJson(response, 404, { error: "Session not found" });
    return;
  }
  if (!existsSync(piCli)) {
    sendJson(response, 500, { error: "PiAgent CLI not found" });
    return;
  }

  const outputDir = join(tmpdir(), "piagentui-export");
  mkdirSync(outputDir, { recursive: true });
  const outputPath = join(outputDir, `${randomUUID()}.html`);
  try {
    await runProcess(process.execPath, [piCli, "--export", filePath, outputPath], projectRoot);
    sendHtmlDownload(response, outputPath, `pi-session-${basename(filePath, ".jsonl")}.html`);
  } finally {
    rmSync(outputPath, { force: true });
  }
}

async function handleAgentSessionRequest(request: IncomingMessage, response: ServerResponse, sessionId: string): Promise<void> {
  try {
    if (request.method === "GET") {
      const managerPromise = loadedRpcManager();
      if (!managerPromise) {
        sendJson(response, 200, { running: false });
        return;
      }
      const { getRpcSession } = await managerPromise;
      const session = getRpcSession(sessionId);
      if (!session?.isAlive()) {
        sendJson(response, 200, { running: false });
        return;
      }
      sendJson(response, 200, { running: true, state: await session.send({ type: "get_state" }) ?? null });
      return;
    }

    const { getRpcSession, startRpcSession } = await loadRpcManager();
    const body = await readJsonBody(request);
    const existing = getRpcSession(sessionId);
    const filePath = await resolveSessionPath(sessionId);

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

    const { SessionManager } = await loadPiCodingAgent();
    const cwd = SessionManager.open(filePath, sessionDir).getHeader()?.cwd ?? process.cwd();
    const { session } = await startRpcSession(sessionId, filePath, cwd);
    sendJson(response, 200, { success: true, data: await dispatchAgentCommand(session, body) ?? null });
  } catch (error) {
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function handleAgentSessionEvents(sessionId: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) {
    const managerPromise = loadedRpcManager();
    if (!managerPromise) {
      sendText(response, 404, "Session not found");
      return;
    }
    const { getRpcSession } = await managerPromise;
    const session = getRpcSession(sessionId);
    if (!session?.isAlive()) {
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
  response.write("retry: 1000\n\n");
  response.write(`data: ${JSON.stringify({ type: "connected", sessionId, agentLifecycleVersion: 2 })}\n\n`);

  const unsubscribeEvents = onSequencedSessionEvent((event) => {
    if (event.sessionId !== sessionId) return;
    writeSequencedSessionEvent(response, event);
  });
  const eventUrl = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const afterSeq = readLastSessionEventSeq(request, eventUrl);
  for (const event of getSessionReplayEvents(sessionId, afterSeq, eventUrl.searchParams.get("replay") === "active")) {
    writeSequencedSessionEvent(response, event);
  }
  const heartbeat = setInterval(() => {
    response.write(":\n\n");
  }, 30_000);
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribeEvents();
    response.end();
  };
  request.on("close", cleanup);
}

function writeSequencedSessionEvent(response: ServerResponse, event: SequencedSessionEvent): void {
  response.write(`id: ${event.seq}\n`);
  response.write(`data: ${JSON.stringify({ ...event.event, sessionId: event.sessionId, eventSeq: event.seq })}\n\n`);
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

function readIntegerQuery(url: URL, key: string): number | undefined {
  const value = url.searchParams.get(key);
  if (value === null || value.trim() === "") return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

type UploadRequestPayload = {
  projectId: string;
  name: string;
  mimeType?: string;
  directory?: string;
  data: Buffer;
};

async function handleUploadRequest(request: IncomingMessage, response: ServerResponse, url: URL, temporary: boolean): Promise<void> {
  const payload = await readUploadRequestPayload(request, url);
  const project = findProject(payload.projectId);
  if (!project) {
    sendJson(response, 404, { error: "Project not found" });
    return;
  }

  const name = sanitizeUploadName(payload.name);
  const mimeType = payload.mimeType ?? contentType(name);
  const uploadDir = temporary
    ? join(project.path, ".pi", "tmp")
    : payload.directory !== undefined
      ? resolveExistingProjectPath(project.path, payload.directory)
      : join(project.path, "Attachments");
  if (!temporary && payload.directory === undefined) mkdirSync(uploadDir, { recursive: true });
  if (!temporary) {
    if (!statSync(uploadDir).isDirectory()) throw new Error("Upload target is not a directory");
    assertProjectPathWritable(project.path, uploadDir);
  }
  mkdirSync(uploadDir, { recursive: true });
  if (temporary) cleanupTempUploadDir(uploadDir);
  const fileName = getAvailableUploadName(uploadDir, name);
  const filePath = join(uploadDir, fileName);
  writeFileSync(filePath, payload.data);

  sendJson(response, 200, {
    name: fileName,
    path: filePath,
    relativePath: relative(project.path, filePath).replace(/\\/g, "/"),
    mimeType
  });
}

async function readUploadRequestPayload(request: IncomingMessage, url: URL): Promise<UploadRequestPayload> {
  if (isJsonRequest(request)) {
    const body = await readJsonBody(request);
    const contentBase64 = readString(body, "contentBase64");
    const decodedBytes = estimateBase64DecodedBytes(contentBase64);
    if (decodedBytes > requestBodyMaxBytes) {
      throw new HttpError(413, "Upload too large");
    }
    const data = Buffer.from(contentBase64, "base64");
    if (data.length > requestBodyMaxBytes) {
      throw new HttpError(413, "Upload too large");
    }
    return {
      projectId: readOptionalString(body, "projectId") ?? "",
      name: readString(body, "name"),
      mimeType: readOptionalString(body, "mimeType"),
      directory: readOptionalString(body, "directory"),
      data
    };
  }

  return {
    projectId: url.searchParams.get("projectId") ?? "",
    name: readRequiredQueryString(url, "name"),
    mimeType: url.searchParams.get("mimeType") ?? readRequestMimeType(request),
    directory: url.searchParams.has("directory") ? url.searchParams.get("directory") ?? "" : undefined,
    data: await readBinaryBody(request, requestBodyMaxBytes)
  };
}

function isJsonRequest(request: IncomingMessage): boolean {
  return readRequestMimeType(request) === "application/json";
}

function readRequestMimeType(request: IncomingMessage): string | undefined {
  const value = readHeaderValue(request, "content-type");
  return value?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

function readHeaderValue(request: IncomingMessage, key: string): string | undefined {
  const value = request.headers[key];
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

function readRequiredQueryString(url: URL, key: string): string {
  const value = url.searchParams.get(key);
  if (value === null) {
    throw new HttpError(400, "Invalid request");
  }
  return value;
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.trunc(value), min), max);
}

function sendHtmlDownload(response: ServerResponse, filePath: string, fileName: string): void {
  const data = readFileSync(filePath);
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Disposition": getAttachmentDisposition(fileName),
    "Cache-Control": "no-store"
  });
  response.end(data);
}

function sendFileDownload(
  request: IncomingMessage,
  response: ServerResponse,
  filePath: string,
  disposition: "attachment" | "inline" = "attachment"
): void {
  const stats = statSync(filePath);
  const inline = disposition === "inline";
  const etag = `"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}"`;
  const headers: OutgoingHttpHeaders = {
    "Content-Type": downloadMimeType(filePath, readFileHeader(filePath)),
    "Content-Disposition": getContentDisposition(disposition, basename(filePath)),
    "Content-Length": stats.size,
    "Cache-Control": inline ? "private, no-cache" : "no-store",
    ...(inline ? { ETag: etag, "Last-Modified": stats.mtime.toUTCString() } : {})
  };

  if (inline && request.headers["if-none-match"] === etag) {
    delete headers["Content-Length"];
    response.writeHead(304, headers);
    response.end();
    return;
  }

  response.writeHead(200, headers);
  const stream = createReadStream(filePath);
  stream.on("error", (error) => response.destroy(error));
  stream.pipe(response);
}

function getContentDisposition(disposition: "attachment" | "inline", fileName: string): string {
  return `${disposition}; ${getDispositionFileName(fileName)}`;
}

function getAttachmentDisposition(fileName: string): string {
  return `attachment; ${getDispositionFileName(fileName)}`;
}

function getDispositionFileName(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\;\r\n]/g, "_") || "session.html";
  return `filename="${fallback}"; filename*=UTF-8''${encodeHeaderValue(fileName)}`;
}

function encodeHeaderValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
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

function readSafeSessionPath(body: Record<string, unknown>): string | null {
  const value = readOptionalString(body, "sessionPath");
  if (!value) return null;
  const resolvedSession = resolve(value);
  const resolvedSessionDir = resolve(sessionDir);
  if (!isSameOrInsideDirectory(resolvedSessionDir, resolvedSession)) return null;
  return existsSync(resolvedSession) ? resolvedSession : null;
}

async function deleteSessionFile(sessionId: string, filePath: string): Promise<string> {
  const resolvedSession = resolve(filePath);
  const resolvedSessionDir = resolve(sessionDir);
  if (!isSameOrInsideDirectory(resolvedSessionDir, resolvedSession)) {
    throw new Error("Invalid request");
  }
  if (!existsSync(resolvedSession)) {
    throw new Error("Invalid request");
  }

  const parentSessionPath = readParentSessionPath(resolvedSession);
  reparentDirectChildSessions(resolvedSession, parentSessionPath);
  await (await getLoadedRpcSession(sessionId))?.destroy();

  mkdirSync(sessionTrashDir, { recursive: true });
  const targetPath = join(sessionTrashDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${basename(resolvedSession)}`);
  renameSync(resolvedSession, targetPath);
  await invalidateSessionPathCache(sessionId);
  await invalidateSessionPathCache(basename(resolvedSession, ".jsonl"));
  return targetPath;
}

function readParentSessionPath(filePath: string): string | undefined {
  try {
    const firstLine = readFileSync(filePath, "utf8").split(/\r?\n/, 1)[0];
    const header = JSON.parse(firstLine) as { type?: string; parentSession?: string };
    return header.type === "session" && typeof header.parentSession === "string" ? header.parentSession : undefined;
  } catch {
    return undefined;
  }
}

function reparentDirectChildSessions(deletedSessionPath: string, nextParentSessionPath: string | undefined): void {
  const normalizedDeletedPath = pathKey(deletedSessionPath);
  for (const entry of readdirSync(sessionDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const childPath = join(sessionDir, entry.name);
    if (pathKey(childPath) === normalizedDeletedPath) continue;
    try {
      const lines = readFileSync(childPath, "utf8").split(/\r?\n/);
      if (!lines[0]) continue;
      const header = JSON.parse(lines[0]) as { type?: string; parentSession?: string };
      if (header.type !== "session" || !header.parentSession) continue;
      if (pathKey(header.parentSession) !== normalizedDeletedPath) continue;
      if (nextParentSessionPath) {
        header.parentSession = nextParentSessionPath;
      } else {
        delete header.parentSession;
      }
      lines[0] = JSON.stringify(header);
      writeFileSync(childPath, lines.join("\n"), "utf8");
    } catch {
      continue;
    }
  }
}

function sendJson(response: ServerResponse, statusCode: number, data: unknown, headers: OutgoingHttpHeaders = {}): void {
  const body = JSON.stringify(data);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers
  });
  response.end(body);
}

function sendText(response: ServerResponse, statusCode: number, data: string): void {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(data);
}

function sendHtml(response: ServerResponse, statusCode: number, data: string, extraHeaders: OutgoingHttpHeaders = {}): void {
  response.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  response.end(data);
}

function serveStatic(pathname: string, response: ServerResponse): void {
  const normalized = normalize(pathname === "/" ? "/index.html" : pathname).replace(/^([/\\])+/, "");
  const filePath = join(projectRoot, "dist", normalized);
  if (!filePath.startsWith(join(projectRoot, "dist"))) {
    sendJson(response, 403, { error: "Forbidden" });
    return;
  }

  try {
    const data = readFileSync(filePath);
    response.writeHead(200, {
      "Content-Type": contentType(filePath),
      "Cache-Control": "no-cache"
    });
    response.end(data);
  } catch {
    sendJson(response, 404, { error: "Not found" });
  }
}

function contentType(filePath: string): string {
  switch (extname(filePath)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".png":
      return "image/png";
    case ".svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

async function listResources(projectDir: string): Promise<UiResourceItem[]> {
  const plugins = discoverPluginResources({ cwd: projectDir, agentDir, includeDisabled: true });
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
  return resources.map((resource) => withExtensionEnableState(resource, projectDir, discoveredPlugins));
}

function withExtensionEnableState(resource: UiResourceItem, projectDir: string, discoveredPlugins: Map<string, boolean>): UiResourceItem {
  if (resource.type !== "extension") return resource;
  const manifest = readPluginManifest(resource.path);
  const pluginId = manifest.id || extensionPluginName(resource.path);
  const state = readPluginEnableState(projectDir, agentDir, pluginId);
  const extensionLevel = extensionLevelForScope(resource.scope);
  const canEnableGlobally = extensionLevel !== "project";
  const pluginEnabled = discoveredPlugins.get(pathKey(resource.path)) ?? resource.enabled;
  return {
    ...resource,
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
  const { DefaultResourceLoader, SettingsManager } = await loadPiCodingAgent();
  const { createPiAgentUiResourceOptions } = await loadResourcePolicy();
  const settingsManager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
  const resourceLoaderOptions = await createPiAgentUiResourceOptions({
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
  const { skills } = loader.getSkills();
  return skills
    .map((skill) => toUiSkill(skill))
    .sort((a, b) => skillScopeOrder(a) - skillScopeOrder(b) || a.name.localeCompare(b.name));
}

async function listCapabilities(projectDir: string): Promise<CapabilityCatalogEntry[]> {
  const { SettingsManager } = await loadPiCodingAgent();
  const settingsManager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
  return collectCapabilityCatalog({
    cwd: projectDir,
    agentDir,
    settingsManager,
    skillRoots: [
      resourceSkillsDir,
      join(agentDir, "skills"),
      join(projectDir, ".pi", "skills")
    ]
  });
}

function selectCapabilities(catalog: CapabilityCatalogEntry[], ids: string[]): CapabilityCatalogEntry[] | undefined {
  const byId = new Map(catalog.map((item) => [item.id, item]));
  const selected = ids.map((id) => byId.get(id));
  return selected.every((item): item is CapabilityCatalogEntry => item !== undefined) ? selected : undefined;
}

function toUiSkill(skill: Skill): UiSkillItem {
  const isBuiltIn = isUnderDirectory(skill.filePath, resourcesDir);
  return {
    name: skill.name,
    description: skill.description,
    filePath: skill.filePath,
    baseDir: skill.baseDir,
    disableModelInvocation: skill.disableModelInvocation,
    sourceInfo: {
      source: isBuiltIn ? "builtin" : skill.sourceInfo.source,
      scope: isBuiltIn ? "builtin" : skill.sourceInfo.scope
    }
  };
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
    for (const project of projects) revokeBrowserPlugin(project.path, extensionPluginName(options.path));
  }

  mkdirSync(baseDir, { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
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
  setPluginConfig(settings, extensionPluginName(options.path), normalizePluginConfigPatch(options.projectDir, {
    path: options.path,
    targetScope: options.targetScope,
    config: options.config
  }));
  mkdirSync(baseDir, { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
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

async function sendPluginUiPanel(options: {
  projectId: string;
  projectDir: string;
  pluginId: string;
  panelId: string;
  sessionId: string;
}, response: ServerResponse): Promise<void> {
  const resolved = resolvePluginUiPanelEntry({
    projectDir: options.projectDir,
    agentDir,
    pluginId: options.pluginId,
    panelId: options.panelId
  });
  if (!resolved) throw new HttpError(404, "Plugin UI panel not found or disabled");

  const context = serializeInlineScriptJson({
    projectId: options.projectId,
    sessionId: options.sessionId,
    pluginId: options.pluginId,
    panelId: options.panelId,
    actionUrl: "/api/extensions/ui-panel/action",
    mediaUrl: `/api/extensions/ui-panel/media?projectId=${encodeURIComponent(options.projectId)}&sessionId=${encodeURIComponent(options.sessionId)}&pluginId=${encodeURIComponent(options.pluginId)}&panelId=${encodeURIComponent(options.panelId)}`,
    runtimeMetadataUrl: `/api/extensions/ui-panel/runtime?projectId=${encodeURIComponent(options.projectId)}&sessionId=${encodeURIComponent(options.sessionId)}&pluginId=${encodeURIComponent(options.pluginId)}&panelId=${encodeURIComponent(options.panelId)}`,
    runtimeBaseUrl: `/api/extensions/ui-runtime/${encodeURIComponent(options.projectId)}/${encodeURIComponent(options.sessionId)}/${encodeURIComponent(options.pluginId)}/${encodeURIComponent(options.panelId)}`
  });
  const html = injectPanelContext(readFileSync(resolved.entryPath, "utf8"), context);
  sendHtml(response, 200, html, {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; worker-src 'self' blob:"
  });
}

async function sendPluginUiPanelAsset(options: {
  projectDir: string;
  pluginId: string;
  panelId: string;
  assetPath: string;
}, response: ServerResponse): Promise<void> {
  const resolved = resolvePluginUiPanelEntry({
    projectDir: options.projectDir,
    agentDir,
    pluginId: options.pluginId,
    panelId: options.panelId
  });
  if (!resolved) throw new HttpError(404, "Plugin UI panel not found or disabled");
  const asset = resolvePluginUiPanelAsset(resolved.pluginPath, resolved.panelEntry, options.assetPath);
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

async function sendPluginUiPanelMedia(options: {
  projectDir: string;
  pluginId: string;
  panelId: string;
  sessionId: string;
  mediaPath?: string;
  mediaUrl?: string;
}, response: ServerResponse): Promise<void> {
  assertEnabledPluginUiPanel(options.projectDir, options.pluginId, options.panelId);
  let media: { filePath: string; contentType: string };
  if (options.mediaUrl) {
    const runtime = await loadPluginUiRuntime({ projectDir: options.projectDir, agentDir, pluginId: options.pluginId });
    let hostedPath: string | undefined;
    for (const resolver of runtime?.hostedMediaResolvers ?? []) {
      try {
        const result = await resolver(options.mediaUrl);
        if (typeof result === "string" && result.trim()) {
          hostedPath = result;
          break;
        }
      } catch {
        continue;
      }
    }
    if (!hostedPath) throw new HttpError(404, "Plugin UI panel media URL was not resolved");
    media = resolvePluginUiPanelHostedMedia({
      projectDir: options.projectDir,
      pluginId: options.pluginId,
      panelId: options.panelId,
      sessionId: options.sessionId,
      filePath: hostedPath
    });
  } else {
    media = resolvePluginUiPanelMedia({
      projectDir: options.projectDir,
      pluginId: options.pluginId,
      panelId: options.panelId,
      sessionId: options.sessionId,
      mediaPath: options.mediaPath ?? ""
    });
  }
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

function resolvePluginUiPanelEntry(options: {
  projectDir: string;
  agentDir: string;
  pluginId: string;
  panelId: string;
}): { pluginPath: string; panelEntry: string; entryPath: string } | undefined {
  const staticPanel = findEnabledPluginUiPanel(options);
  return staticPanel
    ? { pluginPath: staticPanel.resource.path, panelEntry: staticPanel.panel.entry, entryPath: staticPanel.entryPath }
    : undefined;
}

async function readPluginUiPanelRuntimeMetadata(options: {
  projectDir: string;
  pluginId: string;
  panelId: string;
}): Promise<JsonValue> {
  assertEnabledPluginUiPanel(options.projectDir, options.pluginId, options.panelId);
  const runtime = await loadPluginUiRuntime({ projectDir: options.projectDir, agentDir, pluginId: options.pluginId });
  if (!runtime) return { descriptors: [], actions: [], diagnostics: [] };
  return {
    descriptors: runtime.descriptors,
    actions: runtime.sessionActions.map((action) => ({
      id: action.id,
      ...(action.description ? { description: action.description } : {}),
      ...(action.schema !== undefined ? { schema: action.schema } : {}),
      ...(action.requiredScopes ? { requiredScopes: action.requiredScopes } : {})
    })),
    diagnostics: runtime.diagnostics.map((diagnostic) => ({ level: diagnostic.level, message: diagnostic.message }))
  };
}

async function runPluginUiPanelAction(options: {
  projectDir: string;
  pluginId: string;
  panelId: string;
  actionId: string;
  sessionId: string;
  payload?: JsonValue;
}): Promise<JsonValue> {
  assertEnabledPluginUiPanel(options.projectDir, options.pluginId, options.panelId);
  const runtime = await loadPluginUiRuntime({ projectDir: options.projectDir, agentDir, pluginId: options.pluginId });
  const action = runtime?.sessionActions.find((item) => item.id === options.actionId);
  if (!action) throw new HttpError(404, "Plugin UI action not found or disabled");
  if (!isPluginUiActionPayloadValid(action.schema, options.payload)) {
    throw new HttpError(400, "Plugin UI action payload does not match its schema");
  }
  const result = await action.handler({
    pluginId: options.pluginId,
    actionId: options.actionId,
    sessionKey: options.sessionId,
    payload: options.payload,
    client: { scopes: ["operator.admin"] }
  });
  if (result === undefined) return { ok: true };
  const jsonResult = toJsonValue(result);
  if (jsonResult === undefined) throw new HttpError(500, "Plugin UI action returned a non-JSON result");
  if (typeof jsonResult === "object" && jsonResult !== null && !Array.isArray(jsonResult)) {
    return typeof jsonResult.ok === "boolean" ? jsonResult : { ok: true, ...jsonResult };
  }
  return { ok: true, result: jsonResult };
}

async function dispatchPluginUiRuntimeHttpRoute(options: {
  projectDir: string;
  pluginId: string;
  panelId: string;
  projectId: string;
  sessionId: string;
  routePath: string;
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
}): Promise<void> {
  const runtime = await loadPluginUiRuntime({ projectDir: options.projectDir, agentDir, pluginId: options.pluginId });
  const registration = runtime?.httpRoutes.find((route) => route.match === "prefix"
    ? options.routePath === route.path || options.routePath.startsWith(`${route.path.replace(/\/$/, "")}/`)
    : options.routePath === route.path);
  if (!registration) throw new HttpError(404, "Plugin UI runtime route not found or disabled");

  const previousUrl = options.request.url;
  const previousProjectId = options.request.headers["x-piagentui-project-id"];
  const previousSessionId = options.request.headers["x-piagentui-session-id"];
  const previousPluginId = options.request.headers["x-piagentui-plugin-id"];
  const previousPanelId = options.request.headers["x-piagentui-panel-id"];
  const forwardedUrl = new URL(options.url.toString());
  forwardedUrl.pathname = options.routePath;
  options.request.url = `${forwardedUrl.pathname}${forwardedUrl.search}`;
  options.request.headers["x-piagentui-project-id"] = options.projectId;
  options.request.headers["x-piagentui-session-id"] = options.sessionId;
  options.request.headers["x-piagentui-plugin-id"] = options.pluginId;
  options.request.headers["x-piagentui-panel-id"] = options.panelId;
  try {
    await registration.handler(options.request, options.response);
  } finally {
    options.request.url = previousUrl;
    restoreRequestHeader(options.request, "x-piagentui-project-id", previousProjectId);
    restoreRequestHeader(options.request, "x-piagentui-session-id", previousSessionId);
    restoreRequestHeader(options.request, "x-piagentui-plugin-id", previousPluginId);
    restoreRequestHeader(options.request, "x-piagentui-panel-id", previousPanelId);
  }
  if (!options.response.headersSent && !options.response.writableEnded) {
    throw new HttpError(404, "Plugin UI runtime route did not handle the request");
  }
}

function injectPanelContext(html: string, serializedContext: string): string {
  const script = `<script>window.__PINORY_PANEL_CONTEXT__=window.__PIAGENTUI_PANEL_CONTEXT__=Object.freeze(${serializedContext});</script>`;
  const headIndex = html.search(/<head(?:\s[^>]*)?>/i);
  if (headIndex < 0) return `${script}${html}`;
  const headEnd = html.indexOf(">", headIndex);
  return headEnd < 0 ? `${script}${html}` : `${html.slice(0, headEnd + 1)}${script}${html.slice(headEnd + 1)}`;
}

function serializeInlineScriptJson(value: JsonValue): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

function assertEnabledPluginUiPanel(projectDir: string, pluginId: string, panelId: string): void {
  if (!findEnabledPluginUiPanel({ projectDir, agentDir, pluginId, panelId })) {
    throw new HttpError(404, "Plugin UI panel not found or disabled");
  }
}

async function assertSessionBelongsToProject(project: UiProject, sessionId: string): Promise<void> {
  const now = Date.now();
  const expectedProjectPath = pathKey(project.path);
  const cached = uiPanelSessionOwnershipCache.get(sessionId);
  if (cached && cached.expiresAt > now && cached.projectPath === expectedProjectPath) return;
  const sessionPath = await resolveSessionPath(sessionId);
  const sessionInfo = sessionPath ? readSessionFileInfo(sessionPath) : undefined;
  if (!sessionInfo?.cwd || pathKey(sessionInfo.cwd) !== expectedProjectPath) {
    throw new HttpError(404, "Session not found for project");
  }
  uiPanelSessionOwnershipCache.delete(sessionId);
  uiPanelSessionOwnershipCache.set(sessionId, {
    projectPath: expectedProjectPath,
    expiresAt: now + uiPanelSessionOwnershipCacheTtlMs
  });
  while (uiPanelSessionOwnershipCache.size > uiPanelSessionOwnershipCacheLimit) {
    const oldest = uiPanelSessionOwnershipCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    uiPanelSessionOwnershipCache.delete(oldest);
  }
}

function restoreRequestHeader(request: IncomingMessage, name: string, value: string | string[] | undefined): void {
  if (value === undefined) {
    delete request.headers[name];
    return;
  }
  request.headers[name] = value;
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

  const dataDir = join(options.projectDir, ".pi", "data", manifest.id || extensionPluginName(resource.path));
  mkdirSync(dataDir, { recursive: true });
  const output = await runPluginConfigPanelProcess(options.projectDir, entryPath, {
    method: options.method,
    projectDir: options.projectDir,
    pluginDir: rootPath,
    dataDir,
    agentDir,
    payload: options.payload
  }, panel);
  return parsePluginConfigPanelOutput(output);
}

function findDeclaredExtension(projectDir: string, extensionPath: string): { path: string } {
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

function runPluginConfigPanelProcess(projectDir: string, entryPath: string, input: Record<string, JsonValue>, panel: UiPluginConfigPanel): Promise<string> {
  return runExtensionConfigPanelProcess({ projectDir, entryPath, input, panel, kind: "plugin" });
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

function readSettingsRecord(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return {};
  }
  return {};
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
  const trimmed = pkg.trim();
  if (!trimmed) throw new Error("package 不能为空");
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const args = ["exec", "--yes", "skills", "--", "add", trimmed, "-y", "--agent", "pi"];
  if (scope === "global") args.push("-g");
  const output = await runProcess(npmCmd, args, scope === "project" && projectDir ? projectDir : projectRoot);
  if (!/Installation complete|Installed \d+ skill/i.test(output)) {
    throw new Error("Invalid request");
  }
}

async function runProcess(command: string, args: string[], cwd: string): Promise<string> {
  const authorization = await authorizeExecutionAsync({
    projectDir: cwd,
    capability: "command-execute",
    source: "rpc",
    operation: "server.command",
    resourceKind: "command",
    resource: command,
    command,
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
    env: createPiAgentUiEnvironment({ FORCE_COLOR: "0" }) as Record<string, string>,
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
    directoryRestriction: runtimeSettings.directoryRestriction,
    executionProfile: runtimeSettings.executionProfile,
    approvalMode: runtimeSettings.approvalMode,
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
  const candidates: Array<{ label: string; path: string; scope: UiPromptFile["scope"] }> = [
    { label: "内置 AGENTS.md", path: join(resourcePromptsDir, "AGENTS.md"), scope: "builtin" },
    { label: "内置 SYSTEM.md", path: join(resourcePromptsDir, "SYSTEM.md"), scope: "builtin" },
    { label: "内置 APPEND_SYSTEM.md", path: join(resourcePromptsDir, "APPEND_SYSTEM.md"), scope: "builtin" },
    { label: "全局 AGENTS.md", path: join(agentDir, "AGENTS.md"), scope: "global" },
    { label: "全局 SYSTEM.md", path: join(agentDir, "SYSTEM.md"), scope: "global" },
    { label: "全局 APPEND_SYSTEM.md", path: join(agentDir, "APPEND_SYSTEM.md"), scope: "global" },
    { label: "项目 .pi/AGENTS.md", path: join(projectDir, ".pi", "AGENTS.md"), scope: "project" },
    { label: "项目 .pi/SYSTEM.md", path: join(projectDir, ".pi", "SYSTEM.md"), scope: "project" },
    { label: "项目 .pi/APPEND_SYSTEM.md", path: join(projectDir, ".pi", "APPEND_SYSTEM.md"), scope: "project" }
  ];

  return candidates.map((candidate) => {
    const exists = existsSync(candidate.path);
    return {
      ...candidate,
      exists,
      content: exists ? readLimitedText(candidate.path, 256 * 1024) : ""
    };
  });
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

const textPreviewMaxBytes = 256 * 1024;
const binaryPreviewMaxBytes = 10 * 1024 * 1024;
const tempUploadMaxAgeMs = 7 * 24 * 60 * 60 * 1000;

const previewMimeTypes: Record<string, string> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".oga": "audio/ogg",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".weba": "audio/webm",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".ogv": "video/ogg",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
};

function downloadMimeType(filePath: string, data: Buffer): string {
  return mediaMimeTypeFromBytes(data) ?? previewMimeTypes[extname(filePath).toLowerCase()] ?? contentType(filePath);
}

async function stopPluginResourcesForMutation(
  projectDir: string,
  scope: ResourceImportScope,
  pluginId: string,
  pluginPath: string
): Promise<void> {
  invalidateAppConnections(pluginId, scope === "global" ? undefined : projectDir);
  const stoppedWorkers = await stopMcpRuntimes({ pluginId, pluginPath }, "plugin-replace");
  const failedWorkers = stoppedWorkers.filter((worker) => worker.status === "crashed");
  if (failedWorkers.length > 0) {
    throw new Error(`Failed to stop MCP workers: ${failedWorkers.map((worker) => `${worker.serverName}: ${worker.lastError ?? "unknown error"}`).join("; ")}`);
  }
  const projects = scope === "global" ? listProjects() : listProjects().filter((project) => pathKey(project.path) === pathKey(projectDir));
  for (const project of projects) revokeBrowserPlugin(project.path, pluginId);
  await Promise.all(projects.map((project) => stopProjectPluginServicesForPlugin(project.path, pluginId, "reload")));
  invalidatePluginServerApiModules(pluginPath);
  invalidatePluginUiRuntime(pluginPath);
  await secretProviderRegistry.invalidate(pluginId);
  await invalidateRpcSessions();
}

async function refreshPluginAfterMutation(
  projectDir: string,
  scope: ResourceImportScope,
  pluginId: string,
  pluginPath: string,
  requireMcpSuccess = false
) {
  invalidatePluginServerApiModules(pluginPath);
  invalidatePluginUiRuntime(pluginPath);
  const projects = scope === "global" ? listProjects() : listProjects().filter((project) => pathKey(project.path) === pathKey(projectDir));
  const cacheResults = (await Promise.all(projects.map((project) => refreshProjectMcpToolCaches(project.path, [pluginPath], true)))).flat();
  if (cacheResults.length === 0) {
    const { invalidateMcpToolCaches } = await loadMcpCache();
    invalidateMcpToolCaches({
      projectPath: scope === "project" ? projectDir : undefined,
      pluginId,
      pluginPath
    });
  }
  if (requireMcpSuccess) assertMcpRefreshSucceeded(cacheResults);
  await invalidateRpcSessions();
  await reconcileProjectPluginServices(projects, "reload");
  for (const project of projects) scheduleProjectEntryServices(project, "reload");
  return cacheResults;
}

function assertMcpRefreshSucceeded(results: Awaited<ReturnType<typeof refreshProjectMcpToolCaches>>): void {
  const failed = results.filter((result) => !result.success);
  if (failed.length === 0) return;
  throw new Error(failed.map((result) => `${result.pluginId}/${result.serverName}: ${result.error ?? "MCP tools/list failed"}`).join("; "));
}

function filePreviewMimeType(filePath: string): string {
  return mediaMimeTypeFromBytes(readFileHeader(filePath)) ?? previewMimeTypes[extname(filePath).toLowerCase()] ?? textMimeType(filePath);
}

function readFileHeader(filePath: string, length = 64): Buffer {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function mediaMimeTypeFromBytes(data: Buffer): string | undefined {
  if (startsWithBytes(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (startsWithAscii(data, "GIF87a") || startsWithAscii(data, "GIF89a")) return "image/gif";
  if (data.length >= 12 && startsWithAscii(data, "RIFF") && data.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (startsWithAscii(data, "BM")) return "image/bmp";
  if (startsWithBytes(data, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
  if (data.length >= 12 && data.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = data.subarray(8, Math.min(data.length, 32)).toString("ascii");
    if (brand.includes("avif") || brand.includes("avis")) return "image/avif";
  }
  return undefined;
}

function startsWithBytes(data: Buffer, prefix: number[]): boolean {
  return data.length >= prefix.length && prefix.every((byte, index) => data[index] === byte);
}

function startsWithAscii(data: Buffer, prefix: string): boolean {
  return data.length >= prefix.length && data.subarray(0, prefix.length).toString("ascii") === prefix;
}

const previewLanguages: Record<string, string> = {
  ".bash": "bash",
  ".c": "c",
  ".cmd": "batch",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".css": "css",
  ".env": "bash",
  ".go": "go",
  ".h": "c",
  ".hpp": "cpp",
  ".htm": "html",
  ".html": "html",
  ".java": "java",
  ".js": "javascript",
  ".json": "json",
  ".jsonl": "json",
  ".jsx": "javascript",
  ".kt": "kotlin",
  ".less": "css",
  ".md": "markdown",
  ".mdx": "markdown",
  ".mjs": "javascript",
  ".ps1": "powershell",
  ".py": "python",
  ".pyi": "python",
  ".rb": "ruby",
  ".rs": "rust",
  ".scss": "css",
  ".sh": "bash",
  ".sql": "sql",
  ".swift": "swift",
  ".toml": "toml",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".txt": "text",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml"
};

function resolveProjectFilePath(projectDir: string, relativePath: string): string {
  return resolveExistingProjectPath(projectDir, relativePath);
}

async function readFilePreview(projectDir: string, relativePath: string): Promise<JsonValue> {
  const filePath = resolveProjectFilePath(projectDir, relativePath);
  const stats = statSync(filePath);
  const ext = extname(filePath).toLowerCase();
  const language = previewLanguage(filePath);
  if (stats.isDirectory()) {
    return {
      kind: "binary",
      path: filePath,
      name: basename(filePath),
      size: 0,
      mime: "inode/directory",
      language: "folder",
      message: "Preview unavailable"
    };
  }
  const mime = filePreviewMimeType(filePath);
  const base: Pick<UiFilePreview, "path" | "name" | "size" | "mime" | "language"> = {
    path: filePath,
    name: basename(filePath),
    size: stats.size,
    mime,
    language
  };
  if (mime.startsWith("image/")) {
    return { ...base, kind: "image", ...await readFileImageMetadata(filePath, stats.size) };
  }
  if (mime.startsWith("video/")) {
    return { ...base, kind: "video" };
  }
  if (mime.startsWith("audio/")) {
    return { ...base, kind: "audio" };
  }
  if (mime === "application/pdf") {
    return { ...base, kind: "pdf" };
  }
  if (ext === ".docx") {
    if (stats.size > binaryPreviewMaxBytes) {
      return { ...base, kind: "binary", message: "Preview unavailable" };
    }
    try {
      const mammoth = await loadMammoth();
      const result = await mammoth.convertToHtml(
        { path: filePath },
        { convertImage: mammoth.images.dataUri }
      );
      const message = result.messages.map((item) => item.message).filter(Boolean).join("\n");
      return message
        ? { ...base, kind: "docx", content: result.value, message }
        : { ...base, kind: "docx", content: result.value };
    } catch (error) {
      return {
        ...base,
        kind: "binary",
        message: "Preview unavailable"
      };
    }
  }
  if (!isTextPreviewPath(filePath)) {
    return { ...base, kind: "binary", message: "Preview unavailable" };
  }
  if (stats.size > textPreviewMaxBytes) {
    return {
      ...base,
      kind: "text",
      content: readFileSync(filePath, "utf8").slice(0, textPreviewMaxBytes),
      truncated: true
    };
  }
  return { ...base, kind: "text", content: readFileSync(filePath, "utf8") };
}

function textMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (previewLanguages[ext]) return "text/plain";
  return "application/octet-stream";
}

function previewLanguage(filePath: string): string {
  const base = basename(filePath).toLowerCase();
  if (base.endsWith(".docx")) return "docx";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  if (base === ".env" || base.startsWith(".env.")) return "bash";
  return previewLanguages[extname(filePath).toLowerCase()] ?? "text";
}

function isTextPreviewPath(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  const base = basename(filePath).toLowerCase();
  return Boolean(previewLanguages[ext]) || base === "dockerfile" || base.startsWith("dockerfile.") || base === "makefile";
}

function saveProjectTextFile(projectDir: string, relativePath: string, content: string): void {
  const filePath = resolveProjectFilePath(projectDir, relativePath);
  assertProjectPathWritable(projectDir, filePath);
  if (!existsSync(filePath)) {
    throw new Error("Invalid request");
  }
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new Error("Invalid request");
  }
  if (!isTextPreviewPath(filePath)) {
    throw new Error("Invalid request");
  }
  writeFileSync(filePath, content, "utf8");
}

function shouldReloadAfterProjectTextFileSave(relativePath: string): boolean {
  const normalizedPath = normalizeRelativePathForCompare(relativePath);
  if ([
    ".pi/settings.json",
    ".pi/agents.md",
    ".pi/append_system.md",
    ".pi/system.md"
  ].includes(normalizedPath)) {
    return true;
  }
  return [
    ".pi/prompts/",
    ".pi/skills/",
    ".pi/extensions/"
  ].some((prefix) => normalizedPath.startsWith(prefix));
}

function readLimitedText(filePath: string, maxBytes: number): string {
  const stats = statSync(filePath);
  if (stats.size > maxBytes) {
    return `${readFileSync(filePath, "utf8").slice(0, maxBytes)}\n\n[File truncated]`;
  }
  return readFileSync(filePath, "utf8");
}

function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = "";
    let bytes = 0;
    let rejected = false;
    request.on("data", (chunk: Buffer) => {
      if (rejected) return;
      bytes += chunk.length;
      if (bytes > requestBodyMaxBytes) {
        rejected = true;
        reject(new HttpError(413, "Request body too large"));
        return;
      }
      body += chunk.toString("utf8");
    });
    request.on("end", () => {
      if (rejected) return;
      const jsonBody = body.replace(/^\uFEFF/, "");
      if (!jsonBody.trim()) {
        resolve({});
        return;
      }

      try {
        const parsed = JSON.parse(jsonBody) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
          return;
        }
        reject(new Error("Invalid request"));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    request.on("error", reject);
  });
}

function readBinaryBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const contentLength = readRequestContentLength(request);
  if (contentLength !== undefined && contentLength > maxBytes) {
    throw new HttpError(413, "Upload too large");
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let rejected = false;
    request.on("data", (chunk: Buffer) => {
      if (rejected) return;
      total += chunk.length;
      if (total > maxBytes) {
        rejected = true;
        reject(new HttpError(413, "Upload too large"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (rejected) return;
      resolve(Buffer.concat(chunks, total));
    });
    request.on("error", reject);
  });
}

function readRequestContentLength(request: IncomingMessage): number | undefined {
  const value = readHeaderValue(request, "content-length");
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function readString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") {
    throw new Error("Invalid request");
  }
  return value;
}

function readOptionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error("Invalid request");
  }
  return value;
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

function readBoolean(body: Record<string, unknown>, key: string): boolean {
  const value = body[key];
  if (typeof value !== "boolean") {
    throw new Error("Invalid request");
  }
  return value;
}

function readOptionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new Error("Invalid request");
  }
  return value;
}

function readModelConfigModels(body: Record<string, unknown>, key: string): UiModelConfigModel[] {
  const value = body[key];
  if (!Array.isArray(value)) {
    throw new Error("Invalid request");
  }
  return value.map((item, index) => {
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

function readStringArray(body: Record<string, unknown>, key: string): string[] {
  const value = body[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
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

function sanitizeUploadName(name: string): string {
  const safeName = basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  return safeName || "attachment";
}

function getAvailableUploadName(uploadDir: string, name: string): string {
  if (!existsSync(join(uploadDir, name))) return name;

  const extension = extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = `${stem}-${index}${extension}`;
    if (!existsSync(join(uploadDir, candidate))) return candidate;
  }
  return `${stem}-${randomUUID().slice(0, 8)}${extension}`;
}

function cleanupTempUploadDir(uploadDir: string): void {
  const cutoff = Date.now() - tempUploadMaxAgeMs;
  try {
    for (const entry of readdirSync(uploadDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const filePath = join(uploadDir, entry.name);
      try {
        if (statSync(filePath).mtimeMs < cutoff) {
          rmSync(filePath, { force: true });
        }
      } catch {
        // Best-effort temp cleanup must not block upload.
      }
    }
  } catch {
    // The temp directory may not exist yet or may be transiently unavailable.
  }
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

async function shutdown(): Promise<void> {
  await stopBrowserServices();
  await stopAllProjectPluginServices(listProjects(), "shutdown");
  await secretProviderRegistry.invalidate();
  await destroyAllRpcSessions();
  server.close(() => process.exit(0));
}
