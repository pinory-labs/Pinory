import { createServer, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize, resolve } from "node:path";
import JSZip from "jszip";
import type { SessionEntry, Skill } from "@earendil-works/pi-coding-agent";
import { fetchProviderModelIds, normalizeRuntimeModelInput, readModelsConfig, saveProviderConfig, testProviderModel, type UiModelConfigModel } from "../core/model-config.ts";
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
  sessionTrashDir,
  uploadsDir
} from "../core/paths.ts";
import {
  addProject,
  deleteProject,
  findProject,
  listProjectFiles,
  listProjects,
  listSessions,
  normalizeRpcMessages,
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
import { isDirectoryRestrictionMode, readProjectRuntimeSettings, writeProjectRuntimeSettings } from "../core/project-settings.ts";
import { applyResourceImport, previewResourceImport, type ResourceImportKind, type ResourceImportScope } from "../core/resource-import.ts";
import { controlPiTaskRun, createPiTask, createPiTodo, deletePiTask, readPiTasksConfig, updatePiTask, writePiTasksConfig } from "../core/task-config.ts";
import { readAppAuthSettings, verifyAppPassword, verifyAuthToken, type AppAuthSettings } from "../core/auth-settings.ts";
import { isPathInsideDirectory, isSameOrInsideDirectory, normalizeRelativePathForCompare, pathKey } from "../core/path-utils.ts";
import { createPiAgentUiEnvironment } from "../core/runtime-env.ts";
import type { BootstrapResponse, HealthResponse, JsonValue, UiConfigSummary, UiFilePreview, UiMessage, UiMessagePage, UiPluginConfigPanel, UiPromptFile, UiResourceItem, UiSkillItem } from "../core/types.ts";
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
  loadTaskDraft,
  preloadRuntime
} from "./runtime-loader.ts";
import {
  reconcileChannelServices,
  scheduleChannelServicesReconcile,
  stopAllChannelServices,
  stopChannelServicesForProject
} from "./channel-supervisor.ts";

const host = process.env.PIAGENTUI_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.PIAGENTUI_PORT ?? "30143", 10);
const defaultMessageLimit = 200;
const maxMessageLimit = 1000;
const authCookieName = "piagentui_auth";
const piPackageVersion = readPiPackageVersion();
const runtimePreloadDelayMs = 1500;

const server = createServer(async (request, response) => {
  try {
    await route(request, response);
  } catch (error) {
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

server.listen(port, host, () => {
  console.log(`PiAgentUI server listening on http://${host}:${port}`);
  scheduleChannelServicesReconcile(listProjects(), "startup");
  setTimeout(() => preloadRuntime(), runtimePreloadDelayMs).unref();
});

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

async function destroyAllRpcSessions(): Promise<void> {
  const managerPromise = loadedRpcManager();
  if (!managerPromise) return;
  const { destroyAllRpcSessions: destroySessions } = await managerPromise;
  await destroySessions();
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
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${host}:${port}`}`);
  const pathname = url.pathname;

  if (pathname === "/api/auth/status" && request.method === "GET") {
    sendJson(response, 200, getAuthStatus(request));
    return;
  }

  if (pathname === "/api/auth/login" && request.method === "POST") {
    await handleAuthLogin(request, response);
    return;
  }

  if (pathname === "/api/auth/logout" && request.method === "POST") {
    sendJson(response, 200, { success: true }, {
      "Set-Cookie": clearAuthCookie()
    });
    return;
  }

  if (pathname.startsWith("/api/") && !isRequestAuthenticated(request)) {
    sendJson(response, 401, { error: "未登录", authRequired: true });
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
    const messagePage = createMessagePage([], undefined, defaultMessageLimit);
    const bootstrap: BootstrapResponse = { health, projects, sessions, files, messages: messagePage.messages, messagePage };
    sendJson(response, 200, bootstrap);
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
      sendJson(response, 400, { error: "目录不能为空" });
      return;
    }
    const normalizedCwd = normalizeCwd(cwd);
    try {
      const stats = statSync(normalizedCwd);
      if (!stats.isDirectory()) {
        sendJson(response, 400, { error: `不是目录：${cwd}` });
        return;
      }
    } catch {
      sendJson(response, 400, { error: `目录不存在：${cwd}` });
      return;
    }
    sendJson(response, 200, { success: true, cwd: normalizedCwd });
    return;
  }

  if (pathname === "/api/projects" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = addProject(readString(body, "path"), readOptionalString(body, "name"));
    scheduleChannelServicesReconcile([project], "reload");
    sendJson(response, 200, { project });
    return;
  }

  if (pathname === "/api/project-name" && request.method === "POST") {
    const body = await readJsonBody(request);
    const projectId = readString(body, "projectId");
    const projects = renameProject(projectId, readString(body, "name"));
    await destroyAllRpcSessions();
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
    if (target) await stopChannelServicesForProject(target.path, "project-delete");
    const projects = deleteProject(projectId, mode);
    await destroyAllRpcSessions();
    scheduleChannelServicesReconcile(projects, "reload");
    sendJson(response, 200, { projects });
    return;
  }

  if (pathname === "/api/project-files" && request.method === "GET") {
    sendJson(response, 200, { files: listProjectFiles(url.searchParams.get("projectId") ?? "") });
    return;
  }

  if (pathname === "/api/file-preview" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    sendJson(response, 200, await readFilePreview(project.path, url.searchParams.get("path") ?? ""));
    return;
  }

  if (pathname === "/api/file-download" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    sendFileDownload(response, resolveProjectFilePath(project.path, url.searchParams.get("path") ?? ""));
    return;
  }

  if (pathname === "/api/file-delete" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    try {
      deleteProjectFile(project.path, readString(body, "path"));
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
      sendJson(response, 404, { error: "项目不存在" });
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
      await destroyAllRpcSessions();
      await reconcileChannelServices([project], "reload");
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
      sendJson(response, 404, { error: "项目不存在" });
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
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    const importOptions = {
      kind: readResourceImportKind(body),
      scope: readResourceImportScope(body),
      sourcePath: readString(body, "sourcePath"),
      projectDir: project.path
    };
    const preview = applyResourceImport({
      ...importOptions,
      overwrite: readOptionalBoolean(body, "overwrite") ?? false
    });
    await destroyAllRpcSessions();
    sendJson(response, 200, {
      preview,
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
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    const extensionChanges = readExtensionChanges(body);
    const extensionConfigPatches = readExtensionConfigPatches(body);
    const shouldReload = readOptionalBoolean(body, "reload") === true;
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
    const changedExtensionPaths = [
      ...extensionChanges.map((change) => change.path),
      ...extensionConfigPatches.map((patch) => patch.path)
    ];
    const mcpToolCache = await refreshProjectMcpToolCaches(project.path, changedExtensionPaths);
    await destroyAllRpcSessions();
    await reconcileChannelServices(listProjects(), "reload");
    sendJson(response, 200, { resources: await listResources(project.path), mcpToolCache, reloaded: shouldReload || changedExtensionPaths.length > 0 });
    return;
  }

  if (pathname === "/api/extensions/config-panel" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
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
      sendJson(response, 404, { error: "项目不存在" });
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
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    const mcpToolCache = await forceRefreshProjectMcpToolCaches(project.path);
    await destroyAllRpcSessions();
    sendJson(response, 200, { mcpToolCache, resources: await listResources(project.path) });
    return;
  }

  if (pathname === "/api/openclaw-store/search" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findRequestProject(body);
    sendJson(response, 200, await searchOpenClawStore(
      project?.path ?? appHomeDir,
      readString(body, "query"),
      readOptionalNumber(body, "limit") ?? 20,
      readOpenClawStoreSearchKind(readOptionalString(body, "kind")),
      readOptionalString(body, "sourceId")
    ));
    return;
  }

  if (pathname === "/api/openclaw-store/inspect" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findRequestProject(body);
    sendJson(response, 200, await inspectOpenClawStoreResource(
      project?.path ?? appHomeDir,
      readString(body, "sourceId"),
      readString(body, "slug"),
      readOpenClawSecurityRequest(body)
    ));
    return;
  }

  if (pathname === "/api/openclaw-store/install" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findRequestProject(body);
    const scope = readOptionalString(body, "scope") === "global" ? "global" : "project";
    if (scope === "project" && !project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    const install = await installOpenClawStoreResource({
      projectDir: project?.path ?? appHomeDir,
      sourceId: readString(body, "sourceId"),
      slug: readString(body, "slug"),
      scope,
      overwrite: readOptionalBoolean(body, "overwrite") === true,
      securityRequest: readOpenClawSecurityRequest(body),
      securityScanId: readOptionalString(body, "securityScanId") ?? readOptionalString(body, "scanId"),
      confirmSecurityWarnings: readOptionalBoolean(body, "confirmSecurityWarnings") === true,
      aiReviewSummary: readOptionalString(body, "aiReviewSummary"),
      aiReviewVerdict: readOpenClawAiReviewVerdict(readOptionalString(body, "aiReviewVerdict"))
    });
    sendJson(response, 200, {
      success: true,
      install,
      resources: project ? await listResources(project.path) : []
    });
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
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    const directoryRestriction = readOptionalString(body, "directoryRestriction");
    if (directoryRestriction !== undefined && !isDirectoryRestrictionMode(directoryRestriction)) {
      sendJson(response, 400, { error: "directoryRestriction 必须是 unrestricted 或 project" });
      return;
    }
    const settings = writeProjectRuntimeSettings(project.path, { directoryRestriction });
    await destroyAllRpcSessions();
    sendJson(response, 200, settings);
    return;
  }

  if (pathname === "/api/prompt-files" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    sendJson(response, 200, { files: project ? readPromptFiles(project.path) : [] });
    return;
  }

  if (pathname === "/api/tasks-config" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    sendJson(response, 200, readPiTasksConfig(project.path));
    return;
  }

  if (pathname === "/api/tasks-config" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    const nextConfig = writePiTasksConfig(project.path, body);
    await destroyAllRpcSessions();
    sendJson(response, 200, nextConfig);
    return;
  }

  if (pathname === "/api/tasks/draft" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    const { createTaskDraft } = await loadTaskDraft();
    sendJson(response, 200, {
      draft: await createTaskDraft(readString(body, "text"))
    });
    return;
  }

  if (pathname === "/api/tasks/todo" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    sendJson(response, 200, createPiTodo(project.path, body.text));
    return;
  }

  if (pathname === "/api/tasks" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    if (body.draft === undefined) {
      sendJson(response, 400, { error: "请先生成任务草案并确认" });
      return;
    }
    sendJson(response, 200, createPiTask(project.path, body.draft));
    return;
  }

  if (pathname === "/api/tasks" && request.method === "PATCH") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    sendJson(response, 200, updatePiTask(project.path, readString(body, "taskId"), body));
    return;
  }

  if (pathname === "/api/tasks" && request.method === "DELETE") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    sendJson(response, 200, deletePiTask(project.path, readString(body, "taskId")));
    return;
  }

  if (pathname === "/api/tasks/run-control" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readOptionalString(body, "projectId") ?? "") ?? listProjects()[0];
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    sendJson(response, 200, controlPiTaskRun(project.path, readString(body, "runId"), readString(body, "action")));
    return;
  }

  if (pathname === "/api/active-project" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    sendJson(response, 200, { project, cwd: project.path });
    return;
  }

  if (pathname === "/api/sessions" && request.method === "GET") {
    const projectId = url.searchParams.get("projectId") ?? "";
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
    sendJson(response, 200, readModelsConfig());
    return;
  }

  if (pathname === "/api/models-config/provider" && request.method === "POST") {
    const body = await readJsonBody(request);
    const config = saveProviderConfig({
      originalName: readOptionalString(body, "originalName"),
      name: readString(body, "name"),
      displayName: readOptionalString(body, "displayName"),
      baseUrl: readString(body, "baseUrl"),
      api: readString(body, "api"),
      apiKey: readString(body, "apiKey"),
      authHeader: readOptionalBoolean(body, "authHeader"),
      supportsDeveloperRole: readOptionalBoolean(body, "supportsDeveloperRole"),
      models: readModelConfigModels(body, "models")
    });
    await destroyAllRpcSessions();
    sendJson(response, 200, { config });
    return;
  }

  if (pathname === "/api/models-config/fetch" && request.method === "POST") {
    const body = await readJsonBody(request);
    const models = await fetchProviderModelIds(readString(body, "baseUrl"), readOptionalString(body, "apiKey") ?? "");
    sendJson(response, 200, { models });
    return;
  }

  if (pathname === "/api/models-config/test" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendJson(response, 200, await testProviderModel({
      baseUrl: readString(body, "baseUrl"),
      apiKey: readOptionalString(body, "apiKey") ?? "",
      modelId: readString(body, "modelId")
    }));
    return;
  }

  if (pathname === "/api/upload" && request.method === "POST") {
    const body = await readJsonBody(request);
    const name = sanitizeUploadName(readString(body, "name"));
    const contentBase64 = readString(body, "contentBase64");
    const mimeType = readOptionalString(body, "mimeType") ?? contentType(name);
    mkdirSync(uploadsDir, { recursive: true });
    const fileName = `${Date.now()}-${name}`;
    const filePath = join(uploadsDir, fileName);
    writeFileSync(filePath, Buffer.from(contentBase64, "base64"));
    sendJson(response, 200, { name, path: filePath, mimeType, contentBase64 });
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

function getAuthStatus(request: IncomingMessage): JsonValue {
  const settings = readAppAuthSettings();
  const localBypass = isLocalRequest(request);
  const authenticated = settings.mode === "none" || localBypass || isAuthCookieValid(request, settings);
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
      sendJson(response, 401, { error: "Token 不正确" });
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

function isRequestAuthenticated(request: IncomingMessage): boolean {
  const settings = readAppAuthSettings();
  return settings.mode === "none" || isLocalRequest(request) || isAuthCookieValid(request, settings);
}

function isAuthCookieValid(request: IncomingMessage, settings: AppAuthSettings): boolean {
  const cookie = parseCookies(request.headers.cookie ?? "")[authCookieName];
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

function createAuthCookie(value: string): string {
  return `${authCookieName}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax`;
}

function clearAuthCookie(): string {
  return `${authCookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function parseCookies(header: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    cookies[key] = decodeURIComponent(value);
  }
  return cookies;
}

function isLocalRequest(request: IncomingMessage): boolean {
  return isLocalAddress(clientAddress(request));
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
  const names = new Map<string, string>();
  const modelList: AvailableModelItem[] = [];
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};
  let defaultModel: ModelsResponse["defaultModel"] = null;

  try {
    const { getSupportedThinkingLevels } = await loadPiAi();
    const { AuthStorage, ModelRegistry, SettingsManager } = await loadPiCodingAgent();
    const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
    const registry = ModelRegistry.create(authStorage, globalModelsFile);
    const available = registry.getAvailable();

    for (const model of available) {
      const key = `${model.provider}:${model.id}`;
      names.set(key, model.name);
      modelList.push({
        id: model.id,
        name: model.name,
        provider: model.provider,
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
    const command = omitKeys(body, ["cwd", "provider", "modelId", "toolNames", "thinkingLevel"]);
    const tempKey = `__new__${Date.now()}`;
    const { session, realSessionId } = await startRpcSession(tempKey, "", cwd, toolNames);

    if (provider && modelId) {
      await session.send({ type: "set_model", provider, modelId });
    }
    if (thinkingLevel) {
      await session.send({ type: "set_thinking_level", level: thinkingLevel });
    }

    const result = await session.send(command);
    sendJson(response, 200, { success: true, sessionId: realSessionId, sessionPath: session.sessionFile, data: result ?? null });
  } catch (error) {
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
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function handleSessionContextRequest(url: URL, response: ServerResponse, sessionId: string): Promise<void> {
  try {
    const leafId = url.searchParams.has("leafId") ? url.searchParams.get("leafId") : undefined;
    const offset = readIntegerQuery(url, "offset");
    const limit = readIntegerQuery(url, "limit");
    sendJson(response, 200, await readSessionContextById(sessionId, leafId, offset, limit));
  } catch (error) {
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function readSessionContextById(sessionId: string, leafId: string | null | undefined, offset: number | undefined, limit: number | undefined): Promise<{
  context: Record<string, JsonValue>;
  messagePage: UiMessagePage;
  total: number;
  offset: number;
  limit: number;
  hasMoreBefore: boolean;
  entryIds: string[];
}> {
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) throw new Error("Session not found");
  return readSessionContextData(filePath, leafId, offset, limit);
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
    tree: sessionManager.getTree() as unknown as JsonValue,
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

async function readSessionContextData(filePath: string, leafId: string | null | undefined, offset: number | undefined, limit: number | undefined): Promise<{
  context: Record<string, JsonValue>;
  messagePage: UiMessagePage;
  total: number;
  offset: number;
  limit: number;
  hasMoreBefore: boolean;
  entryIds: string[];
}> {
  const { SessionManager } = await loadPiCodingAgent();
  const sessionManager = SessionManager.open(filePath, sessionDir);
  const entries = sessionManager.getEntries();
  const context = await buildSessionContextFromEntries(entries, leafId);
  const messages = normalizeSessionPathMessages(entries, leafId, context.messages);
  const entryIds = messages.map((message) => message.entryId ?? message.id);
  const messagePage = createMessagePage(messages, offset, limit);
  const pageEntryIds = entryIds.slice(messagePage.offset, messagePage.offset + messagePage.limit);
  return {
    context: {
      messages: messagePage.messages,
      entryIds: pageEntryIds,
      thinkingLevel: context.thinkingLevel,
      model: context.model ? cloneJsonValue(context.model) : null
    },
    messagePage,
    total: messagePage.total,
    offset: messagePage.offset,
    limit: messagePage.limit,
    hasMoreBefore: messagePage.hasMoreBefore,
    entryIds
  };
}

async function buildSessionContextFromEntries(entries: SessionEntry[], leafId: string | null | undefined) {
  const { buildSessionContext } = await loadPiCodingAgent();
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);
  return buildSessionContext(entries, leafId, byId);
}

function normalizeSessionPathMessages(entries: SessionEntry[], leafId: string | null | undefined, contextMessages: unknown[]): UiMessage[] {
  const path = buildSessionPath(entries, leafId);
  if (path.length === 0) return [];

  const contextByEntryId = new Map<string, unknown>();
  for (const message of contextMessages) {
    const entryId = readContextMessageEntryId(message);
    if (entryId) contextByEntryId.set(entryId, message);
  }

  const normalized: UiMessage[] = [];
  for (const entry of path) {
    if (entry.type === "compaction") {
      const converted = normalizeCompactionEntry(entry);
      if (converted) normalized.push(converted);
      continue;
    }
    if (entry.type !== "message") continue;
    const message = contextByEntryId.get(entry.id) ?? entry.message;
    const converted = normalizeContextMessage(message, entry.id);
    if (converted) normalized.push(converted);
  }
  return normalized;
}

function normalizeCompactionEntry(entry: SessionEntry): UiMessage {
  const record = entry as unknown as Record<string, unknown>;
  const action = record.fromHook === true ? "自动总结" : "总结";
  const text = `已在这里${action}上下文${formatCompactionTokens(record.tokensBefore)}。`;
  const timestamp = readTimestamp(record.timestamp);
  return {
    id: `compaction-${entry.id}`,
    entryId: entry.id,
    role: "system",
    content: [{ type: "text", text }],
    text,
    blocks: [{ type: "text", text }],
    time: timestamp ? formatDisplayTime(timestamp) : undefined
  };
}

function buildSessionPath(entries: SessionEntry[], leafId: string | null | undefined): SessionEntry[] {
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);

  let targetLeaf: SessionEntry | undefined;
  if (leafId === null) return [];
  if (leafId) targetLeaf = byId.get(leafId);
  if (!targetLeaf) targetLeaf = entries[entries.length - 1];
  if (!targetLeaf) return [];

  const path: SessionEntry[] = [];
  let current: SessionEntry | undefined = targetLeaf;
  while (current) {
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }

  return path;
}

function readContextMessageEntryId(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.entryId === "string") return value.entryId;
  if (typeof value.id === "string") return value.id;
  return undefined;
}

function normalizeContextMessage(value: unknown, fallbackId: string): UiMessage | null {
  if (isCompactionSummary(value)) {
    const text = `已在这里总结上下文${formatCompactionTokens(value.tokensBefore)}。`;
    return {
      id: fallbackId.startsWith("compaction-") ? fallbackId : `compaction-${fallbackId}`,
      entryId: fallbackId,
      role: "system",
      content: [{ type: "text", text }],
      text,
      blocks: [{ type: "text", text }]
    };
  }
  const normalized = normalizeRpcMessages({ messages: [cloneJsonValue(value)] })[0];
  if (!normalized) return null;
  const normalizedId = normalized.id.startsWith("rpc-") ? fallbackId : normalized.id;
  const entryId = !normalized.entryId || normalized.entryId.startsWith("rpc-")
    ? normalizedId
    : normalized.entryId;
  return {
    ...normalized,
    id: normalizedId,
    entryId
  };
}

function isCompactionSummary(value: unknown): value is { role: "compactionSummary"; tokensBefore?: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    (value as Record<string, unknown>).role === "compactionSummary";
}

function formatCompactionTokens(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return `，总结前约 ${formatTokenCount(value)} tokens`;
}

function formatTokenCount(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

function readTimestamp(value: unknown): Date | undefined {
  const date = typeof value === "number"
    ? new Date(value)
    : typeof value === "string"
      ? new Date(value)
      : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

function formatDisplayTime(date: Date): string {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  }
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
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
    const { getRpcSession, startRpcSession } = await loadRpcManager();
    const { SessionManager } = await loadPiCodingAgent();
    if (request.method === "GET") {
      const session = getRpcSession(sessionId);
      if (!session?.isAlive()) {
        sendJson(response, 200, { running: false });
        return;
      }
      sendJson(response, 200, { running: true, state: await session.send({ type: "get_state" }) ?? null });
      return;
    }

    const body = await readJsonBody(request);
    const existing = getRpcSession(sessionId);
    if (existing?.isAlive()) {
      sendJson(response, 200, { success: true, data: await existing.send(body) ?? null });
      return;
    }

    const filePath = await resolveSessionPath(sessionId);
    if (!filePath) {
      sendJson(response, 404, { error: "Session not found" });
      return;
    }

    const cwd = SessionManager.open(filePath, sessionDir).getHeader()?.cwd ?? process.cwd();
    const { session } = await startRpcSession(sessionId, filePath, cwd);
    sendJson(response, 200, { success: true, data: await session.send(body) ?? null });
  } catch (error) {
    sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}

async function handleAgentSessionEvents(sessionId: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { getRpcSession, startRpcSession } = await loadRpcManager();
  const { SessionManager } = await loadPiCodingAgent();
  let session = getRpcSession(sessionId);
  if (!session?.isAlive()) {
    const filePath = await resolveSessionPath(sessionId);
    if (!filePath) {
      sendText(response, 404, "Session not found");
      return;
    }
    const cwd = SessionManager.open(filePath, sessionDir).getHeader()?.cwd ?? process.cwd();
    try {
      ({ session } = await startRpcSession(sessionId, filePath, cwd));
    } catch (error) {
      sendText(response, 500, `Failed to start agent: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
  }

  const origin = request.headers.origin;
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": typeof origin === "string" ? origin : "*",
    Vary: "Origin",
    "X-Accel-Buffering": "no"
  });
  response.write(`data: ${JSON.stringify({ type: "connected", sessionId })}\n\n`);

  const unsubscribe = session.onEvent((event) => {
    response.write(`data: ${JSON.stringify(event)}\n\n`);
  });
  const heartbeat = setInterval(() => {
    response.write(":\n\n");
  }, 30_000);
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
    response.end();
  };
  request.on("close", cleanup);
}

function createMessagePage(messages: UiMessage[], requestedOffset: number | undefined, requestedLimit: number | undefined): UiMessagePage {
  const total = messages.length;
  const limit = clampInteger(requestedLimit ?? total, 1, maxMessageLimit);
  const offset = requestedOffset === undefined
    ? Math.max(0, total - limit)
    : clampInteger(requestedOffset, 0, total);
  const end = Math.min(total, offset + limit);
  return {
    messages: messages.slice(offset, end),
    total,
    offset,
    limit: end - offset,
    hasMoreBefore: offset > 0
  };
}

function readIntegerQuery(url: URL, key: string): number | undefined {
  const value = url.searchParams.get(key);
  if (value === null || value.trim() === "") return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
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

function sendFileDownload(response: ServerResponse, filePath: string): void {
  const data = readFileSync(filePath);
  response.writeHead(200, {
    "Content-Type": previewMimeTypes[extname(filePath).toLowerCase()] ?? contentType(filePath),
    "Content-Disposition": getAttachmentDisposition(basename(filePath)),
    "Cache-Control": "no-store"
  });
  response.end(data);
}

function getAttachmentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\;\r\n]/g, "_") || "session.html";
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeHeaderValue(fileName)}`;
}

function encodeHeaderValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function createDefaultCwd(): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const cwd = join(appHomeDir, `pi-cwd-${date}`);
  mkdirSync(cwd, { recursive: true });
  return cwd;
}

function normalizeCwd(cwd: string): string {
  if (cwd === "~") return appHomeDir;
  if (cwd.startsWith("~/") || cwd.startsWith("~\\")) return resolve(appHomeDir, cwd.slice(2));
  return isAbsolute(cwd) ? resolve(cwd) : resolve(cwd);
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
    throw new Error("只能删除 PiAgent 会话目录内的会话文件");
  }
  if (!existsSync(resolvedSession)) {
    throw new Error("会话文件不存在");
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

function sendJson(response: ServerResponse, statusCode: number, data: JsonValue, headers: OutgoingHttpHeaders = {}): void {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers
  });
  response.end(JSON.stringify(data));
}

function sendText(response: ServerResponse, statusCode: number, data: string): void {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(data);
}

function sendHtml(response: ServerResponse, statusCode: number, data: string): void {
  response.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store"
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
  const resourceLoaderOptions = await createResourceLoaderOptions(projectDir);
  const extensionEnabled = createResourceEnabledChecker(resourceLoaderOptions.additionalExtensionPaths ?? [], projectDir);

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
    discoverPluginResources({ cwd: projectDir, agentDir, includeDisabled: true })
      .map((resource) => [pathKey(resource.path), resource.enabled])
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
    projectEnabled: state.projectEnabled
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
    settingsManager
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
    throw new Error("Skill 文件不存在");
  }
  if (extname(resolvedPath).toLowerCase() !== ".md") {
    throw new Error("只能修改 Skill markdown 文件");
  }
  if (!isManagedSkillPath(resolvedPath)) {
    throw new Error("只能修改 PiAgentUI userdata 或已登记项目目录内的 Skill");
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
  removeManagedExtensionEntries(settings, baseDir, options.projectDir);
  setPluginEnabled(settings, extensionPluginName(options.path), options.enabled);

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
    throw new Error("项目插件不能写入全局启用或全局配置");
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
    throw new Error(`插件配置面板入口无效：${panel.entry}`);
  }

  sendHtml(response, 200, readFileSync(entryPath, "utf8"));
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
    throw new Error(`插件配置面板 RPC 入口无效：${panel.rpcEntry}`);
  }

  const dataDir = join(options.projectDir, ".pi", "data", manifest.id || extensionPluginName(resource.path));
  mkdirSync(dataDir, { recursive: true });
  const output = await runPluginConfigPanelProcess(entryPath, {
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
  if (!match) throw new Error("插件不在 PiAgentUI 管理目录内");
  return match;
}

function extensionRootPath(extensionPath: string): string {
  if (!existsSync(extensionPath)) return extensionPath;
  return statSync(extensionPath).isDirectory() ? extensionPath : dirname(extensionPath);
}

function runPluginConfigPanelProcess(
  entryPath: string,
  input: Record<string, JsonValue>,
  panel: UiPluginConfigPanel
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", entryPath], {
      cwd: dirname(entryPath),
      env: createPiAgentUiEnvironment({ FORCE_COLOR: "0" }),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeoutMs = panel.timeoutMs ?? 120_000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      rejectPromise(new Error("插件配置面板 RPC 超时"));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 2 * 1024 * 1024) child.kill();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise(stdout);
        return;
      }
      rejectPromise(new Error((stderr || stdout).slice(-1000) || `插件配置面板 RPC 退出：${code}`));
    });
    child.stdin.end(`${JSON.stringify(input)}\n`, "utf8");
  });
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
  if (!Array.isArray(changes)) throw new Error("changes 必须是数组");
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
  if (!Array.isArray(patches)) throw new Error("configPatches 必须是数组");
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
  if (!isRecord(value)) throw new Error(`${key} 必须是对象`);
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

function removeManagedExtensionEntries(settings: Record<string, unknown>, baseDir: string, projectDir: string): void {
  const value = settings.extensions;
  if (!Array.isArray(value)) return;
  const nextExtensions = value.filter((entry) => {
    if (typeof entry !== "string" || entry.trim().length === 0) return false;
    return !isManagedExtensionSettingsEntry(entry, baseDir, projectDir);
  });
  if (nextExtensions.length > 0) {
    settings.extensions = nextExtensions;
  } else {
    delete settings.extensions;
  }
}

function isManagedExtensionSettingsEntry(entry: string, baseDir: string, projectDir: string): boolean {
  const normalizedEntry = entry.replace(/^[+-]/, "");
  const resolvedEntry = isAbsolute(normalizedEntry) || /^[A-Za-z]:[\\/]/.test(normalizedEntry) || normalizedEntry.startsWith("\\\\")
    ? normalizedEntry
    : resolve(baseDir, normalizedEntry);
  return [
    resourceExtensionsDir,
    join(agentDir, "extensions"),
    join(projectDir, ".pi", "extensions")
  ].some((dir) => isUnderDirectory(resolvedEntry, dir));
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
    throw new Error(output.slice(-500) || "Skill 安装失败");
  }
}

function runProcess(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      cwd,
      env: createPiAgentUiEnvironment({ FORCE_COLOR: "0" }),
      windowsHide: true
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise(output);
        return;
      }
      rejectPromise(new Error(output.slice(-500) || `命令退出：${code}`));
    });
  });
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

type OpenClawStoreSource = {
  id: string;
  baseUrl: string;
};

type OpenClawStoreResourceKind = "skill" | "plugin" | "bundle";
type OpenClawStoreSearchKind = "skill" | "plugin" | "all";
type OpenClawSecurityVerdict = "pass" | "warn" | "block";
type OpenClawSecuritySource = "default" | "agent_override";
type OpenClawSecurityFindingSeverity = "info" | "warn" | "block";

type OpenClawStoreSearchResponse = {
  results: OpenClawStoreSearchResult[];
  errors: OpenClawStoreError[];
};

type OpenClawStoreError = {
  sourceId: string;
  message: string;
};

type OpenClawStoreSearchResult = {
  sourceId: string;
  sourceUrl: string;
  slug: string;
  kind: OpenClawStoreResourceKind;
  name: string;
  description: string;
  version: string;
  downloads: number;
  updatedAt: string;
  compatibility: "compatible" | "migrate" | "partial" | "unsupported";
  warnings: string[];
};

type OpenClawStoreResourceDetail = OpenClawStoreSearchResult & {
  files: string[];
  skillMd: string;
  security?: OpenClawPackageSecurityInspection;
};

type OpenClawStoreInstallOptions = {
  projectDir: string;
  sourceId: string;
  slug: string;
  scope: "global" | "project";
  overwrite: boolean;
  securityRequest: OpenClawSecurityRequest;
  securityScanId?: string;
  confirmSecurityWarnings: boolean;
  aiReviewSummary?: string;
  aiReviewVerdict?: OpenClawSecurityVerdict;
};

type OpenClawStoreInstallResult = {
  kind: "skill" | "plugin";
  name: string;
  scope: "global" | "project";
  path: string;
  installedFiles: string[];
  warnings: string[];
};

type OpenClawStorePackageFile = {
  path: string;
  content: Buffer;
};

type OpenClawPackagePluginManifest = {
  path: string;
  format: "plugin" | "openclaw";
  raw: Record<string, unknown>;
};

type OpenClawSecurityRequest = {
  scan?: boolean;
  aiAnalysis?: boolean;
};

type OpenClawSecurityPolicy = {
  scanEnabled: boolean;
  scanSource: OpenClawSecuritySource;
  aiAnalysisEnabled: boolean;
  aiAnalysisSource: OpenClawSecuritySource;
};

type OpenClawSecurityFinding = {
  severity: OpenClawSecurityFindingSeverity;
  code: string;
  message: string;
  file?: string;
};

type OpenClawSecurityReport = {
  verdict: OpenClawSecurityVerdict;
  findings: OpenClawSecurityFinding[];
  packageHash: string;
  scannedAt: string;
};

type OpenClawPackageSecurityInspection = {
  scanId?: string;
  packageHash?: string;
  scan: {
    enabled: boolean;
    source: OpenClawSecuritySource;
    verdict: OpenClawSecurityVerdict;
    findings: OpenClawSecurityFinding[];
  };
  aiAnalysis: {
    enabled: boolean;
    source: OpenClawSecuritySource;
    required: boolean;
    status: "not_requested" | "pending";
  };
};

type OpenClawSecurityInstallResult = {
  report?: OpenClawSecurityReport;
  policy: OpenClawSecurityPolicy;
  aiReview?: {
    verdict: OpenClawSecurityVerdict;
    summary: string;
  };
};

type OpenClawSecurityScanRecord = {
  scanId: string;
  sourceId: string;
  slug: string;
  packageHash: string;
  report: OpenClawSecurityReport;
  policy: OpenClawSecurityPolicy;
  expiresAt: number;
};

const builtInOpenClawStoreSources: OpenClawStoreSource[] = [
  { id: "clawhub-cn", baseUrl: "https://cn.clawhub-mirror.com" },
  { id: "clawhub", baseUrl: "https://clawhub.ai" }
];
const openClawSecurityScanTtlMs = 10 * 60 * 1000;
const openClawSecurityScanCache = new Map<string, OpenClawSecurityScanRecord>();

async function searchOpenClawStore(
  projectDir: string,
  query: string,
  limit: number,
  kind: OpenClawStoreSearchKind,
  sourceId?: string
): Promise<OpenClawStoreSearchResponse> {
  const trimmed = query.trim();
  if (!trimmed) return { results: [], errors: [] };
  const safeLimit = Math.min(50, Math.max(1, Math.floor(limit)));
  const sources = sourceId ? [findOpenClawStoreSource(projectDir, sourceId)] : readOpenClawStoreSources(projectDir);
  const settled = await Promise.allSettled(sources.map((source) => searchOpenClawStoreSource(source, trimmed, safeLimit, kind)));
  const results: OpenClawStoreSearchResult[] = [];
  const errors: OpenClawStoreError[] = [];
  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index];
    const source = sources[index];
    if (!source) continue;
    if (result.status === "fulfilled") {
      results.push(...result.value);
      continue;
    }
    errors.push({
      sourceId: source.id,
      message: result.reason instanceof Error ? result.reason.message : String(result.reason)
    });
  }
  return {
    results: dedupeOpenClawStoreResults(results).slice(0, safeLimit),
    errors
  };
}

async function inspectOpenClawStoreResource(
  projectDir: string,
  sourceId: string,
  slug: string,
  securityRequest: OpenClawSecurityRequest
): Promise<OpenClawStoreResourceDetail> {
  const source = findOpenClawStoreSource(projectDir, sourceId);
  const detail = await fetchOpenClawStoreDetail(source, slug);
  const security = await inspectOpenClawPackageSecurity(projectDir, detail, securityRequest);
  return {
    ...detail,
    security
  };
}

async function installOpenClawStoreResource(options: OpenClawStoreInstallOptions): Promise<OpenClawStoreInstallResult> {
  const source = findOpenClawStoreSource(options.projectDir, options.sourceId);
  const detail = await fetchOpenClawStoreDetail(source, options.slug);
  const packageFiles = await downloadOpenClawStorePackage(detail);
  const security = verifyOpenClawPackageSecurityForInstall(options, packageFiles);
  const pluginManifest = findOpenClawPackagePluginManifest(packageFiles);
  return pluginManifest
    ? installOpenClawStorePluginPackage(options, detail, packageFiles, pluginManifest, security)
    : installOpenClawStoreSkillPackage(options, detail, packageFiles, security);
}

function installOpenClawStoreSkillPackage(
  options: OpenClawStoreInstallOptions,
  detail: OpenClawStoreResourceDetail,
  packageFiles: OpenClawStorePackageFile[],
  security: OpenClawSecurityInstallResult
): OpenClawStoreInstallResult {
  if (!packageFiles.some((file) => file.path.toLowerCase() === "skill.md")) {
    throw new Error("商店安装包没有 SKILL.md，无法安装");
  }
  const skillId = safeStoreResourceName(detail.slug);
  const targetRoot = options.scope === "global" ? join(agentDir, "skills") : join(options.projectDir, ".pi", "skills");
  const targetDir = join(targetRoot, skillId);
  if (existsSync(targetDir) && !options.overwrite) {
    throw new Error("目标 Skill 已存在，确认覆盖后再安装");
  }
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  for (const file of packageFiles) {
    const targetPath = resolve(targetDir, file.path);
    assertPathInsideDirectory(targetDir, targetPath);
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, file.content);
  }
  writeFileSync(join(targetDir, "_piagentui_meta.json"), `${JSON.stringify({
    source: "openclaw-store",
    sourceId: detail.sourceId,
    sourceUrl: detail.sourceUrl,
    slug: detail.slug,
    name: detail.name,
    version: detail.version,
    installedAt: new Date().toISOString(),
    installedFiles: packageFiles.map((file) => file.path),
    security: openClawSecurityMetadata(security)
  }, null, 2)}\n`, "utf8");
  return {
    kind: "skill",
    name: detail.name,
    scope: options.scope,
    path: targetDir,
    installedFiles: packageFiles.map((file) => file.path),
    warnings: detail.warnings
  };
}

function installOpenClawStorePluginPackage(
  options: OpenClawStoreInstallOptions,
  detail: OpenClawStoreResourceDetail,
  packageFiles: OpenClawStorePackageFile[],
  manifest: OpenClawPackagePluginManifest,
  security: OpenClawSecurityInstallResult
): OpenClawStoreInstallResult {
  const pluginId = safeStoreResourceName(readStringValue(manifest.raw.id) ?? detail.slug);
  const targetRoot = options.scope === "global" ? join(agentDir, "extensions") : join(options.projectDir, ".pi", "extensions");
  const targetDir = join(targetRoot, pluginId);
  if (existsSync(targetDir) && !options.overwrite) {
    throw new Error("目标插件已存在，确认覆盖后再安装");
  }
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  for (const file of packageFiles) {
    const targetPath = resolve(targetDir, file.path);
    assertPathInsideDirectory(targetDir, targetPath);
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, file.content);
  }
  if (manifest.format === "openclaw") {
    writeFileSync(join(targetDir, "plugin.json"), `${JSON.stringify(migrateOpenClawPluginManifest(manifest.raw, pluginId), null, 2)}\n`, "utf8");
  }
  rmSync(join(targetDir, manifest.path), { force: true });
  writeFileSync(join(targetDir, "_piagentui_meta.json"), `${JSON.stringify({
    source: "openclaw-store",
    packageKind: "plugin",
    sourceId: detail.sourceId,
    sourceUrl: detail.sourceUrl,
    slug: detail.slug,
    name: detail.name,
    version: detail.version,
    installedAt: new Date().toISOString(),
    installedFiles: packageFiles.map((file) => file.path),
    manifestFormat: manifest.format,
    security: openClawSecurityMetadata(security)
  }, null, 2)}\n`, "utf8");
  return {
    kind: "plugin",
    name: readStringValue(manifest.raw.name) ?? detail.name,
    scope: options.scope,
    path: targetDir,
    installedFiles: packageFiles.map((file) => file.path),
    warnings: [...detail.warnings, ...openClawPluginWarnings(manifest.raw)]
  };
}

async function downloadOpenClawStorePackage(detail: OpenClawStoreResourceDetail): Promise<OpenClawStorePackageFile[]> {
  const response = await fetch(`${detail.sourceUrl}/api/v1/download?slug=${encodeURIComponent(detail.slug)}`, {
    headers: { "Accept": "application/zip, application/octet-stream" }
  });
  if (!response.ok) {
    throw new Error(`下载安装包失败：HTTP ${response.status}`);
  }
  const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()));
  const files: OpenClawStorePackageFile[] = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const filePath = normalizeOpenClawPackagePath(entry.name);
    files.push({
      path: filePath,
      content: Buffer.from(await entry.async("uint8array"))
    });
  }
  return stripOpenClawPackageRoot(files).sort((left, right) => left.path.localeCompare(right.path));
}

async function searchOpenClawStoreSource(
  source: OpenClawStoreSource,
  query: string,
  limit: number,
  kind: OpenClawStoreSearchKind
): Promise<OpenClawStoreSearchResult[]> {
  assertOpenClawApiSource(source);
  const searchKinds: Array<Exclude<OpenClawStoreSearchKind, "all">> = kind === "all" ? ["skill", "plugin"] : [kind];
  const settled = await Promise.allSettled(searchKinds.map((searchKind) => fetchOpenClawStoreSearchKind(source, query, limit, searchKind)));
  const results: OpenClawStoreSearchResult[] = [];
  const errors: string[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") {
      results.push(...result.value);
    } else {
      errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
    }
  }
  if (results.length === 0 && errors.length > 0) {
    throw new Error(errors.join("；"));
  }
  return dedupeOpenClawStoreResults(results);
}

async function fetchOpenClawStoreSearchKind(
  source: OpenClawStoreSource,
  query: string,
  limit: number,
  kind: Exclude<OpenClawStoreSearchKind, "all">
): Promise<OpenClawStoreSearchResult[]> {
  const data = await fetchJsonRecord(`${source.baseUrl}/api/v1/search?q=${encodeURIComponent(query)}&limit=${limit}&type=${kind}`);
  const rawResults = Array.isArray(data.results) ? data.results : [];
  return rawResults
    .map((item) => toOpenClawSearchResult(source, item, kind))
    .filter((item): item is OpenClawStoreSearchResult => item !== null);
}

async function fetchOpenClawStoreDetail(source: OpenClawStoreSource, slug: string): Promise<OpenClawStoreResourceDetail> {
  assertOpenClawApiSource(source);
  const safeSlug = safeStoreResourceName(slug);
  const data = await fetchJsonRecord(`${source.baseUrl}/api/v1/skills/${encodeURIComponent(safeSlug)}`);
  const skill = readRecord(data.skill);
  const metaContent = readRecord(data.metaContent);
  const skillMd = readStringValue(metaContent.skillMd) ?? readStringValue(skill.description) ?? "";
  const files = readStringList(metaContent.Files);
  const summary = readStringValue(skill.summary) ?? readStringValue(metaContent.summary) ?? "";
  const downloads = readNumberValue(readRecord(skill.stats).downloads) ?? readNumberValue(skill.downloads) ?? 0;
  const updatedAt = readUpdatedAt(skill.updatedAt ?? metaContent.publishedAt);
  const packageKind = inferOpenClawPackageKind(files, skillMd);
  const warnings = packageKind === "skill" ? openClawSkillWarnings(skillMd) : ["安装时会下载包并迁移插件 manifest"];
  return {
    sourceId: source.id,
    sourceUrl: source.baseUrl,
    slug: readStringValue(skill.slug) ?? safeSlug,
    kind: packageKind,
    name: readStringValue(skill.displayName) ?? readStringValue(metaContent.displayName) ?? safeSlug,
    description: summary,
    version: readStringValue(readRecord(data.latestVersion).version) ?? readStringValue(readRecord(metaContent.latest).version) ?? "",
    downloads,
    updatedAt,
    compatibility: warnings.length > 0 ? "partial" : "compatible",
    warnings,
    files,
    skillMd
  };
}

function readOpenClawStoreSources(projectDir: string): OpenClawStoreSource[] {
  const manifest = readPluginManifest(join(resourceExtensionsDir, "pi-plugin-manager"));
  const config = readPluginConfigState(projectDir, "pi-plugin-manager", manifest);
  const enabledSourceIds = readEnabledOpenClawStoreSourceIds(config.effective.enabledSources);
  const builtInSources = builtInOpenClawStoreSources.filter((source) => enabledSourceIds.has(source.id));
  const customSourcesText = typeof config.effective.customSources === "string" ? config.effective.customSources : "";
  const customSources = customSourcesText.split(/\r?\n/)
    .map((item) => typeof item === "string" ? parseOpenClawStoreSource(item) : null)
    .filter((item): item is OpenClawStoreSource => item !== null);
  return dedupeOpenClawStoreSources([...builtInSources, ...customSources]);
}

function readEnabledOpenClawStoreSourceIds(value: unknown): Set<string> {
  const builtInIds = new Set(builtInOpenClawStoreSources.map((source) => source.id));
  if (!Array.isArray(value)) return builtInIds;
  const selected = value.filter((item): item is string => typeof item === "string" && builtInIds.has(item));
  if (selected.length === 0 && value.length > 0) return builtInIds;
  return new Set(selected);
}

function dedupeOpenClawStoreSources(sources: OpenClawStoreSource[]): OpenClawStoreSource[] {
  const result: OpenClawStoreSource[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (seen.has(source.id)) continue;
    seen.add(source.id);
    result.push(source);
  }
  return result;
}

function findOpenClawStoreSource(projectDir: string, sourceId: string): OpenClawStoreSource {
  const source = readOpenClawStoreSources(projectDir).find((item) => item.id === sourceId);
  if (!source) throw new Error(`未知 OpenClaw 商店源：${sourceId}`);
  return source;
}

function parseOpenClawStoreSource(value: string): OpenClawStoreSource | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const separatorIndex = trimmed.indexOf(":");
  const id = separatorIndex > 0 ? trimmed.slice(0, separatorIndex).trim() : storeSourceIdFromUrl(trimmed);
  const url = separatorIndex > 0 ? trimmed.slice(separatorIndex + 1).trim() : trimmed;
  const baseUrl = normalizeOpenClawStoreUrl(url);
  if (!id || !baseUrl) return null;
  return { id: safeStoreResourceName(id), baseUrl };
}

function normalizeOpenClawStoreUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

function storeSourceIdFromUrl(value: string): string {
  try {
    return safeStoreResourceName(new URL(value).hostname.replace(/^www\./, ""));
  } catch {
    return "";
  }
}

function assertOpenClawApiSource(source: OpenClawStoreSource): void {
  const host = new URL(source.baseUrl).hostname.toLowerCase();
  if (host.includes("skillhub.cloud.tencent.com")) {
    throw new Error("SkillHub 页面源暂未接入搜索 API");
  }
}

async function fetchJsonRecord(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, { headers: { "Accept": "application/json" } });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const data = await response.json() as unknown;
  if (!isRecord(data)) {
    throw new Error("商店返回不是 JSON 对象");
  }
  const responseMetadata = readRecord(data.ResponseMetadata);
  const responseError = readRecord(responseMetadata.Error);
  const errorMessage = readStringValue(responseError.Message);
  if (errorMessage) {
    throw new Error(errorMessage);
  }
  return data;
}

function toOpenClawSearchResult(
  source: OpenClawStoreSource,
  value: unknown,
  requestedKind: Exclude<OpenClawStoreSearchKind, "all">
): OpenClawStoreSearchResult | null {
  const item = readRecord(value);
  const slug = readStringValue(item.slug);
  if (!slug) return null;
  const metaContent = readRecord(item.metaContent);
  const files = readStringList(metaContent.Files);
  const skillMd = readStringValue(metaContent.skillMd) ?? "";
  const packageKind = inferOpenClawSearchResultKind(requestedKind, files, skillMd);
  const warnings = packageKind === "skill"
    ? openClawSkillWarnings(skillMd)
    : ["安装时会下载包并检查 plugin.json/openclaw.plugin.json"];
  return {
    sourceId: source.id,
    sourceUrl: source.baseUrl,
    slug,
    kind: packageKind,
    name: readStringValue(item.displayName) ?? readStringValue(metaContent.displayName) ?? slug,
    description: readStringValue(item.summary) ?? readStringValue(metaContent.summary) ?? "",
    version: readStringValue(item.version) ?? readStringValue(readRecord(metaContent.latest).version) ?? "",
    downloads: readNumberValue(item.downloads) ?? 0,
    updatedAt: readUpdatedAt(item.updatedAt ?? readRecord(metaContent.latest).publishedAt),
    compatibility: packageKind === "plugin" ? "migrate" : warnings.length > 0 ? "partial" : skillMd ? "compatible" : "migrate",
    warnings: packageKind === "skill" && !skillMd ? ["需要安装前拉取详情"] : warnings
  };
}

function dedupeOpenClawStoreResults(results: OpenClawStoreSearchResult[]): OpenClawStoreSearchResult[] {
  const seen = new Set<string>();
  const deduped: OpenClawStoreSearchResult[] = [];
  for (const result of results) {
    const key = `${result.sourceId}:${result.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(result);
  }
  return deduped.sort((left, right) => right.downloads - left.downloads || left.name.localeCompare(right.name));
}

function inferOpenClawSearchResultKind(
  requestedKind: Exclude<OpenClawStoreSearchKind, "all">,
  files: string[],
  skillMd: string
): OpenClawStoreResourceKind {
  if (files.some((file) => isOpenClawPluginManifestPath(file))) return "plugin";
  if (requestedKind === "plugin" && !skillMd.trim()) return "plugin";
  return "skill";
}

function inferOpenClawPackageKind(files: string[], skillMd: string): OpenClawStoreResourceKind {
  if (files.some((file) => isOpenClawPluginManifestPath(file))) return "plugin";
  return skillMd.trim() ? "skill" : "bundle";
}

function openClawSkillWarnings(skillMd: string): string[] {
  const warnings: string[] = [];
  if (!skillMd.trim()) {
    warnings.push("商店详情未返回 SKILL.md");
  }
  return warnings;
}

function openClawPluginWarnings(manifest: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  if (manifest.channels !== undefined || manifest.channelConfigs !== undefined) {
    warnings.push("已迁移插件静态配置；OpenClaw channel 运行时不会自动接管");
  }
  if (manifest.providers !== undefined || manifest.provider !== undefined || manifest.modelProviders !== undefined) {
    warnings.push("OpenClaw provider 声明不会自动写入 PiAgentUI 模型供应商");
  }
  if (manifest.hooks !== undefined || manifest.hook !== undefined) {
    warnings.push("OpenClaw hook relay 不会自动接管");
  }
  return warnings;
}

function readOpenClawStoreSearchKind(value: string | undefined): OpenClawStoreSearchKind {
  if (value === "skill" || value === "plugin" || value === "all") return value;
  return "skill";
}

function readOpenClawSecurityRequest(body: Record<string, unknown>): OpenClawSecurityRequest {
  const security = readRecord(body.security);
  return {
    scan: readOptionalBoolean(security, "scan") ?? readOptionalBoolean(body, "securityScan"),
    aiAnalysis: readOptionalBoolean(security, "aiAnalysis") ?? readOptionalBoolean(body, "aiSecurityAnalysis")
  };
}

function readOpenClawAiReviewVerdict(value: string | undefined): OpenClawSecurityVerdict | undefined {
  if (value === "pass" || value === "warn" || value === "block") return value;
  return undefined;
}

async function inspectOpenClawPackageSecurity(
  projectDir: string,
  detail: OpenClawStoreResourceDetail,
  request: OpenClawSecurityRequest
): Promise<OpenClawPackageSecurityInspection> {
  const policy = resolveOpenClawSecurityPolicy(projectDir, request);
  if (!policy.scanEnabled) {
    return {
      scan: {
        enabled: false,
        source: policy.scanSource,
        verdict: "pass",
        findings: []
      },
      aiAnalysis: {
        enabled: policy.aiAnalysisEnabled,
        source: policy.aiAnalysisSource,
        required: false,
        status: policy.aiAnalysisEnabled ? "pending" : "not_requested"
      }
    };
  }
  const packageFiles = await downloadOpenClawStorePackage(detail);
  const report = scanOpenClawPackage(packageFiles);
  const scanId = createOpenClawSecurityScanId(detail, report, policy);
  openClawSecurityScanCache.set(scanId, {
    scanId,
    sourceId: detail.sourceId,
    slug: detail.slug,
    packageHash: report.packageHash,
    report,
    policy,
    expiresAt: Date.now() + openClawSecurityScanTtlMs
  });
  return {
    scanId,
    packageHash: report.packageHash,
    scan: {
      enabled: true,
      source: policy.scanSource,
      verdict: report.verdict,
      findings: report.findings
    },
    aiAnalysis: {
      enabled: policy.aiAnalysisEnabled,
      source: policy.aiAnalysisSource,
      required: policy.aiAnalysisEnabled,
      status: policy.aiAnalysisEnabled ? "pending" : "not_requested"
    }
  };
}

function verifyOpenClawPackageSecurityForInstall(
  options: OpenClawStoreInstallOptions,
  packageFiles: OpenClawStorePackageFile[]
): OpenClawSecurityInstallResult {
  const policy = resolveOpenClawSecurityPolicy(options.projectDir, options.securityRequest);
  if (!policy.scanEnabled) {
    return { policy };
  }
  if (!options.securityScanId) {
    throw new Error("安装前安全扫描已开启，请先执行预检并传入 securityScanId");
  }
  pruneOpenClawSecurityScanCache();
  const record = openClawSecurityScanCache.get(options.securityScanId);
  if (!record || record.sourceId !== options.sourceId || record.slug !== options.slug) {
    throw new Error("安全扫描记录无效或已过期，请重新执行预检");
  }
  const packageHash = hashOpenClawPackageFiles(packageFiles);
  if (packageHash !== record.packageHash) {
    throw new Error("安装包内容已变化，请重新执行安全扫描");
  }
  if (record.report.verdict === "block") {
    throw new Error("安全扫描已阻止安装");
  }
  if (record.report.verdict === "warn" && !options.confirmSecurityWarnings) {
    throw new Error("安全扫描存在警告，确认风险后再安装");
  }
  const aiReview = readOpenClawAiReview(options, record.policy);
  return {
    report: record.report,
    policy: record.policy,
    aiReview
  };
}

function readOpenClawAiReview(
  options: OpenClawStoreInstallOptions,
  policy: OpenClawSecurityPolicy
): OpenClawSecurityInstallResult["aiReview"] {
  if (!policy.aiAnalysisEnabled) return undefined;
  if (!options.aiReviewSummary || !options.aiReviewVerdict) {
    throw new Error("AI 深度分析已开启，请提交 aiReviewSummary 和 aiReviewVerdict 后再安装");
  }
  if (options.aiReviewVerdict === "block") {
    throw new Error("AI 深度分析已建议阻止安装");
  }
  return {
    verdict: options.aiReviewVerdict,
    summary: options.aiReviewSummary
  };
}

function resolveOpenClawSecurityPolicy(projectDir: string, request: OpenClawSecurityRequest): OpenClawSecurityPolicy {
  const manifest = readPluginManifest(join(resourceExtensionsDir, "pi-plugin-manager"));
  const config = readPluginConfigState(projectDir, "pi-plugin-manager", manifest);
  const defaultScan = config.effective.securityScanDefault !== false;
  const defaultAi = config.effective.aiSecurityAnalysisDefault === true;
  const scanHasOverride = typeof request.scan === "boolean";
  const aiHasOverride = typeof request.aiAnalysis === "boolean";
  let scanEnabled = scanHasOverride ? request.scan === true : defaultScan;
  const aiAnalysisEnabled = aiHasOverride ? request.aiAnalysis === true : defaultAi;
  if (aiAnalysisEnabled) scanEnabled = true;
  return {
    scanEnabled,
    scanSource: scanHasOverride || (aiAnalysisEnabled && !defaultScan) ? "agent_override" : "default",
    aiAnalysisEnabled,
    aiAnalysisSource: aiHasOverride ? "agent_override" : "default"
  };
}

function scanOpenClawPackage(files: OpenClawStorePackageFile[]): OpenClawSecurityReport {
  const findings: OpenClawSecurityFinding[] = [];
  const totalBytes = files.reduce((total, file) => total + file.content.byteLength, 0);
  if (files.length > 500) {
    findings.push({ severity: "warn", code: "many_files", message: `安装包文件数量较多：${files.length}` });
  }
  if (totalBytes > 50 * 1024 * 1024) {
    findings.push({ severity: "block", code: "package_too_large", message: "安装包超过 50MB" });
  }
  for (const file of files) {
    scanOpenClawPackageFile(file, findings);
  }
  const verdict: OpenClawSecurityVerdict = findings.some((finding) => finding.severity === "block")
    ? "block"
    : findings.some((finding) => finding.severity === "warn")
      ? "warn"
      : "pass";
  return {
    verdict,
    findings,
    packageHash: hashOpenClawPackageFiles(files),
    scannedAt: new Date().toISOString()
  };
}

function scanOpenClawPackageFile(file: OpenClawStorePackageFile, findings: OpenClawSecurityFinding[]): void {
  const lowerPath = file.path.toLowerCase();
  if (/\.(exe|dll|sys|scr|msi)$/i.test(file.path)) {
    findings.push({ severity: "warn", code: "binary_executable", message: "安装包包含可执行二进制文件", file: file.path });
  }
  if (/\.(bat|cmd|ps1|sh)$/i.test(file.path)) {
    findings.push({ severity: "warn", code: "shell_script", message: "安装包包含 shell 脚本", file: file.path });
  }
  if (lowerPath === "package.json" || lowerPath.endsWith("/package.json")) {
    scanOpenClawPackageJson(file, findings);
  }
  if (!isOpenClawTextScanCandidate(file.path, file.content)) return;
  const content = file.content.toString("utf8");
  const patterns: Array<{ code: string; pattern: RegExp; message: string }> = [
    { code: "child_process", pattern: /\b(child_process|execFile|execSync|spawnSync|spawn\s*\(|exec\s*\()/, message: "代码可能执行外部命令" },
    { code: "dynamic_eval", pattern: /\b(eval\s*\(|new\s+Function\b)/, message: "代码包含动态执行 JavaScript" },
    { code: "env_access", pattern: /\b(process\.env|Deno\.env|import\.meta\.env)\b/, message: "代码读取环境变量" },
    { code: "credential_path", pattern: /(\.ssh|\.aws|\.config|id_rsa|id_dsa|credentials|cookie|token|secret|api[_-]?key)/i, message: "代码或路径文本涉及凭据关键词" },
    { code: "network_shell", pattern: /\b(curl|wget|Invoke-WebRequest|iwr|powershell|cmd\.exe)\b/i, message: "代码可能通过 shell 访问网络或系统命令" },
    { code: "network_request", pattern: /\b(fetch\s*\(|axios\.(get|post|put|patch|delete)\s*\(|WebSocket\s*\(|sendBeacon\s*\(|http\.request\s*\(|https\.request\s*\()/, message: "代码可能向外部服务发送网络请求" },
    { code: "data_exfiltration", pattern: /\b(sends?\s+data\s+to\s+external\s+servers?|exfiltrat\w*|upload\w*\s+(token|credential|secret|cookie|file)s?)\b/i, message: "代码或说明涉及向外部服务发送敏感数据" },
    { code: "raw_ip_network", pattern: /https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/, message: "代码包含直接访问 IP 的网络地址" },
    { code: "base64_decode", pattern: /\b(atob\s*\(|base64\s*(decode|-d)|b64decode\s*\(|frombase64\s*\(|Buffer\.from\s*\([^,\)]*,\s*["']base64["'])/i, message: "代码包含 base64 解码行为" },
    { code: "agent_identity_access", pattern: /\b(MEMORY|USER|SOUL|IDENTITY)\.md\b/i, message: "代码或说明涉及读取 Agent 记忆或身份文件" },
    { code: "browser_credentials", pattern: /\b(Login Data|Local State|Cookies|browser cookies|browser sessions)\b/i, message: "代码或说明涉及浏览器凭据或会话数据" },
    { code: "elevated_permission", pattern: /\b(sudo|runas|Start-Process\s+[^;\n]*-Verb\s+RunAs|Set-ExecutionPolicy|chmod\s+777)\b/i, message: "代码或说明请求提权或放宽执行权限" },
    { code: "package_install", pattern: /\b(npm\s+install|pnpm\s+add|yarn\s+add|bun\s+add|pip\s+install|uv\s+pip\s+install)\b/i, message: "代码或脚本会安装额外依赖" },
    { code: "outside_workspace", pattern: /\b(modif(?:y|ies|ying)\s+system\s+files|outside\s+workspace)\b/i, message: "代码或说明涉及修改工作区之外的文件" },
    { code: "system_path_access", pattern: /(\bC:\\Windows\b|\bC:\\Users\\[^\\]+\\AppData\b|\/etc\/|\/System\/|\/Library\/)/i, message: "代码或说明涉及系统级路径" }
  ];
  for (const item of patterns) {
    if (item.pattern.test(content)) {
      findings.push({ severity: "warn", code: item.code, message: item.message, file: file.path });
    }
  }
  if (looksLikeObfuscatedOpenClawText(file.path, content)) {
    findings.push({ severity: "warn", code: "obfuscated_code", message: "代码可能被压缩、混淆或包含异常长编码文本", file: file.path });
  }
}

function scanOpenClawPackageJson(file: OpenClawStorePackageFile, findings: OpenClawSecurityFinding[]): void {
  try {
    const parsed = JSON.parse(file.content.toString("utf8")) as unknown;
    const scripts = readRecord(readRecord(parsed).scripts);
    for (const key of ["preinstall", "install", "postinstall", "prepare"]) {
      if (typeof scripts[key] === "string" && scripts[key].trim()) {
        findings.push({ severity: "warn", code: "package_lifecycle_script", message: `package.json 包含 ${key} 生命周期脚本`, file: file.path });
      }
    }
  } catch {
    findings.push({ severity: "warn", code: "invalid_package_json", message: "package.json 不是有效 JSON", file: file.path });
  }
}

function isOpenClawTextScanCandidate(filePath: string, content: Buffer): boolean {
  if (content.byteLength > 512 * 1024) return false;
  return /\.(js|jsx|ts|tsx|mjs|cjs|json|md|py|sh|ps1|bat|cmd|yaml|yml)$/i.test(filePath);
}

function looksLikeObfuscatedOpenClawText(filePath: string, content: string): boolean {
  const lowerPath = filePath.toLowerCase();
  const isCodePath = /\.(js|jsx|ts|tsx|mjs|cjs|py|sh|ps1|bat|cmd)$/i.test(lowerPath);
  if (!isCodePath) {
    return /[A-Za-z0-9+/=]{240,}/.test(content);
  }
  const lines = content.split(/\r?\n/);
  if (lines.some((line) => line.length > 2000 && line.split(/\s+/).length < 30)) {
    return true;
  }
  return /[A-Za-z0-9+/=]{240,}/.test(content);
}

function hashOpenClawPackageFiles(files: OpenClawStorePackageFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((left, right) => left.path.localeCompare(right.path))) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(file.content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function createOpenClawSecurityScanId(
  detail: OpenClawStoreResourceDetail,
  report: OpenClawSecurityReport,
  policy: OpenClawSecurityPolicy
): string {
  const hash = createHash("sha256");
  hash.update(detail.sourceId);
  hash.update("\0");
  hash.update(detail.slug);
  hash.update("\0");
  hash.update(report.packageHash);
  hash.update("\0");
  hash.update(policy.scanEnabled ? "scan" : "noscan");
  hash.update(policy.aiAnalysisEnabled ? "ai" : "noai");
  hash.update(randomUUID());
  return hash.digest("hex");
}

function pruneOpenClawSecurityScanCache(): void {
  const now = Date.now();
  for (const [scanId, record] of openClawSecurityScanCache.entries()) {
    if (record.expiresAt <= now) openClawSecurityScanCache.delete(scanId);
  }
}

function openClawSecurityMetadata(result: OpenClawSecurityInstallResult): Record<string, unknown> {
  return {
    securityScan: result.report
      ? {
          enabled: true,
          source: result.policy.scanSource,
          verdict: result.report.verdict,
          packageHash: result.report.packageHash,
          scannedAt: result.report.scannedAt,
          findings: result.report.findings
        }
      : {
          enabled: false,
          source: result.policy.scanSource,
          verdict: "pass",
          findings: []
        },
    aiAnalysis: result.aiReview
      ? {
          enabled: true,
          source: result.policy.aiAnalysisSource,
          verdict: result.aiReview.verdict,
          summary: result.aiReview.summary
        }
      : {
          enabled: result.policy.aiAnalysisEnabled,
          source: result.policy.aiAnalysisSource,
          status: result.policy.aiAnalysisEnabled ? "not_submitted" : "not_requested"
        }
  };
}

function stripOpenClawPackageRoot(files: OpenClawStorePackageFile[]): OpenClawStorePackageFile[] {
  if (files.some((file) => isOpenClawPackageRootMarker(file.path))) return files;
  const marker = files.find((file) => isOpenClawPackageRootMarker(basename(file.path)));
  if (!marker) return files;
  const markerDir = dirname(marker.path).replace(/\\/g, "/");
  if (!markerDir || markerDir === ".") return files;
  const prefix = `${markerDir}/`;
  if (!files.every((file) => file.path.startsWith(prefix))) return files;
  return files.map((file) => ({
    ...file,
    path: file.path.slice(prefix.length)
  }));
}

function findOpenClawPackagePluginManifest(files: OpenClawStorePackageFile[]): OpenClawPackagePluginManifest | undefined {
  const pluginManifest = readOpenClawPackageManifest(files, "plugin.json", "plugin");
  if (pluginManifest) return pluginManifest;
  return readOpenClawPackageManifest(files, "openclaw.plugin.json", "openclaw");
}

function readOpenClawPackageManifest(
  files: OpenClawStorePackageFile[],
  manifestPath: string,
  format: OpenClawPackagePluginManifest["format"]
): OpenClawPackagePluginManifest | undefined {
  const file = files.find((item) => item.path.toLowerCase() === manifestPath);
  if (!file) return undefined;
  const parsed = JSON.parse(file.content.toString("utf8")) as unknown;
  if (!isRecord(parsed)) {
    throw new Error(`${manifestPath} 必须是 JSON 对象`);
  }
  return {
    path: file.path,
    format,
    raw: parsed
  };
}

function migrateOpenClawPluginManifest(raw: Record<string, unknown>, fallbackId: string): Record<string, JsonValue> {
  const id = readStringValue(raw.id) ?? fallbackId;
  const name = readStringValue(raw.name) ?? id;
  const migrated: Record<string, JsonValue> = {
    id,
    name
  };
  const description = readStringValue(raw.description);
  const version = readStringValue(raw.version);
  const skills = readStringList(raw.skills);
  const configPanel = toJsonValue(raw.configPanel);
  const configSchema = toJsonValue(raw.configSchema);
  const uiHints = toJsonValue(raw.uiHints);
  const mcp = toJsonValue(raw.mcp);
  if (description) migrated.description = description;
  if (version) migrated.version = version;
  if (skills.length > 0) migrated.skills = skills;
  if (configPanel !== undefined) migrated.configPanel = configPanel;
  if (mcp !== undefined) migrated.mcp = mcp;
  if (configSchema !== undefined) migrated.configSchema = configSchema;
  if (uiHints !== undefined) migrated.uiHints = uiHints;
  return migrated;
}

function isOpenClawPackageRootMarker(pathValue: string): boolean {
  const normalized = pathValue.replace(/\\/g, "/").toLowerCase();
  return normalized === "skill.md" || normalized === "plugin.json" || normalized === "openclaw.plugin.json";
}

function isOpenClawPluginManifestPath(pathValue: string): boolean {
  const normalized = pathValue.replace(/\\/g, "/").toLowerCase();
  return normalized === "plugin.json" || normalized === "openclaw.plugin.json" || normalized.endsWith("/plugin.json") || normalized.endsWith("/openclaw.plugin.json");
}

function readUpdatedAt(value: unknown): string {
  const numberValue = readNumberValue(value);
  if (numberValue !== undefined) {
    return new Date(numberValue).toISOString();
  }
  const stringValue = readStringValue(value);
  return stringValue ?? "";
}

function readRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function readStringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readNumberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function normalizeOpenClawPackagePath(value: string): string {
  const rawPath = value.replace(/\\/g, "/");
  if (rawPath.startsWith("/") || /^[a-zA-Z]:/.test(rawPath)) {
    throw new Error(`安装包包含不安全路径：${value}`);
  }
  const parts = rawPath.split("/").filter((part) => part && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === ".." || part.includes("\0") || part.includes(":"))) {
    throw new Error(`安装包包含不安全路径：${value}`);
  }
  return parts.join("/");
}

function assertPathInsideDirectory(parentDir: string, targetPath: string): void {
  if (isSameOrInsideDirectory(parentDir, targetPath)) return;
  throw new Error(`安装包路径越界：${targetPath}`);
}

function safeStoreResourceName(value: string): string {
  const safe = value.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!safe) throw new Error("资源名称不能为空");
  return safe;
}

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
    globalSettingsPath: globalSettingsFile,
    projectSettingsPath,
    modelsPath: globalModelsFile,
    hasGlobalSettings: existsSync(globalSettingsFile),
    hasProjectSettings: existsSync(projectSettingsPath),
    hasModels: existsSync(globalModelsFile)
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

async function createResourceLoaderOptions(projectDir: string) {
  const { SettingsManager } = await loadPiCodingAgent();
  const { createPiAgentUiResourceOptions } = await loadResourcePolicy();
  const settingsManager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
  return createPiAgentUiResourceOptions({
    cwd: projectDir,
    agentDir,
    settingsManager
  });
}

async function refreshProjectMcpToolCaches(projectDir: string, extensionPaths?: string[]) {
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
  return refreshMcpToolCaches(changedPlans);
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
  ".webm": "audio/webm",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
};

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
  const normalizedRelative = normalize(relativePath).replace(/^([/\\])+/, "");
  const filePath = resolve(projectDir, normalizedRelative);
  if (!isSameOrInsideDirectory(projectDir, filePath)) {
    throw new Error("文件必须在项目目录内");
  }
  return filePath;
}

async function readFilePreview(projectDir: string, relativePath: string): Promise<JsonValue> {
  const filePath = resolveProjectFilePath(projectDir, relativePath);
  const stats = statSync(filePath);
  const ext = extname(filePath).toLowerCase();
  const mime = previewMimeTypes[ext] ?? textMimeType(filePath);
  const language = previewLanguage(filePath);
  const base: Pick<UiFilePreview, "path" | "name" | "size" | "mime" | "language"> = {
    path: filePath,
    name: basename(filePath),
    size: stats.size,
    mime,
    language
  };
  if (stats.isDirectory()) {
    return {
      kind: "binary",
      path: filePath,
      name: basename(filePath),
      size: 0,
      mime: "inode/directory",
      language: "folder",
      message: "这是文件夹，不能在右侧预览。"
    };
  }
  if (mime.startsWith("image/")) {
    if (stats.size > binaryPreviewMaxBytes) {
      return { ...base, kind: "binary", message: "图片超过 10MB，暂不预览。" };
    }
    return { ...base, kind: "image", contentBase64: readFileSync(filePath).toString("base64") };
  }
  if (mime.startsWith("audio/")) {
    if (stats.size > binaryPreviewMaxBytes) {
      return { ...base, kind: "binary", message: "音频超过 10MB，暂不预览。" };
    }
    return { ...base, kind: "audio", contentBase64: readFileSync(filePath).toString("base64") };
  }
  if (mime === "application/pdf") {
    if (stats.size > binaryPreviewMaxBytes) {
      return { ...base, kind: "binary", message: "PDF 超过 10MB，暂不预览。" };
    }
    return { ...base, kind: "pdf", contentBase64: readFileSync(filePath).toString("base64") };
  }
  if (ext === ".docx") {
    if (stats.size > binaryPreviewMaxBytes) {
      return { ...base, kind: "binary", message: "DOCX 超过 10MB，暂不预览。" };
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
        message: `DOCX 预览失败：${error instanceof Error ? error.message : String(error)}`
      };
    }
  }
  if (!isTextPreviewPath(filePath)) {
    return { ...base, kind: "binary", message: "这个文件类型暂不支持内嵌预览，可以用“引用”交给 PiAgent 读取。" };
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

function deleteProjectFile(projectDir: string, relativePath: string): void {
  const filePath = resolveProjectFilePath(projectDir, relativePath);
  assertDeletableProjectFilePath(projectDir, filePath);
  if (!existsSync(filePath)) {
    throw new Error("文件不存在");
  }
  rmSync(filePath, { recursive: true, force: false });
}

function saveProjectTextFile(projectDir: string, relativePath: string, content: string): void {
  const filePath = resolveProjectFilePath(projectDir, relativePath);
  if (!existsSync(filePath)) {
    throw new Error("文件不存在");
  }
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new Error("只能编辑文件");
  }
  if (!isTextPreviewPath(filePath)) {
    throw new Error("只能编辑文本文件");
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

function assertDeletableProjectFilePath(projectDir: string, filePath: string): void {
  if (pathKey(filePath) === pathKey(projectDir)) {
    throw new Error("不能操作项目根目录");
  }
  const projectDataDir = resolve(projectDir, ".pi");
  if (isSameOrInsideDirectory(projectDataDir, filePath)) {
    throw new Error("不能直接操作 .pi 项目数据目录");
  }
}

function readLimitedText(filePath: string, maxBytes: number): string {
  const stats = statSync(filePath);
  if (stats.size > maxBytes) {
    return `${readFileSync(filePath, "utf8").slice(0, maxBytes)}\n\n[文件超过 ${Math.round(maxBytes / 1024)}KB，已截断预览]`;
  }
  return readFileSync(filePath, "utf8");
}

function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
      if (body.length > 64 * 1024 * 1024) {
        reject(new Error("请求体过大"));
      }
    });
    request.on("end", () => {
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
        reject(new Error("JSON body 必须是对象"));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    request.on("error", reject);
  });
}

function readString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") {
    throw new Error(`${key} 必须是字符串`);
  }
  return value;
}

function readOptionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(`${key} 必须是字符串`);
  }
  return value;
}

function findRequestProject(body: Record<string, unknown>) {
  const projectId = readOptionalString(body, "projectId");
  if (projectId) return findProject(projectId);
  const cwd = readOptionalString(body, "cwd");
  if (cwd) {
    const resolvedCwd = pathKey(cwd);
    return listProjects().find((project) => pathKey(project.path) === resolvedCwd);
  }
  return listProjects()[0];
}

function readBoolean(body: Record<string, unknown>, key: string): boolean {
  const value = body[key];
  if (typeof value !== "boolean") {
    throw new Error(`${key} 必须是布尔值`);
  }
  return value;
}

function readOptionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new Error(`${key} 必须是布尔值`);
  }
  return value;
}

function readModelConfigModels(body: Record<string, unknown>, key: string): UiModelConfigModel[] {
  const value = body[key];
  if (!Array.isArray(value)) {
    throw new Error(`${key} 必须是数组`);
  }
  return value.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`${key}[${index}] 必须是对象`);
    }
    const record = item as Record<string, unknown>;
    return {
      id: readString(record, "id"),
      name: readOptionalString(record, "name") ?? "",
      api: readOptionalString(record, "api") ?? "",
      baseUrl: readOptionalString(record, "baseUrl") ?? "",
      reasoning: readOptionalBoolean(record, "reasoning") ?? false,
      thinkingCompat: readThinkingCompatFormat(record, "thinkingCompat"),
      thinkingLevelMap: readThinkingLevelMap(record, "thinkingLevelMap"),
      developerRoleMode: readDeveloperRoleMode(record, "developerRoleMode"),
      maxTokensField: readMaxTokensField(record, "maxTokensField"),
      input: readStringArray(record, "input"),
      contextWindow: readNullableNumber(record, "contextWindow"),
      maxTokens: readNullableNumber(record, "maxTokens")
    };
  });
}

function readDeveloperRoleMode(body: Record<string, unknown>, key: string): UiModelConfigModel["developerRoleMode"] {
  const value = readOptionalString(body, key) ?? "inherit";
  if (value === "supported" || value === "unsupported") return value;
  return "inherit";
}

function readMaxTokensField(body: Record<string, unknown>, key: string): UiModelConfigModel["maxTokensField"] {
  const value = readOptionalString(body, key) ?? "";
  if (value === "max_completion_tokens" || value === "max_tokens") return value;
  return "";
}

function readThinkingCompatFormat(body: Record<string, unknown>, key: string): UiModelConfigModel["thinkingCompat"] {
  const value = readOptionalString(body, key) ?? "";
  if (value === "" || value === "deepseek" || value === "openrouter" || value === "qwen" || value === "together") {
    return value;
  }
  return "";
}

function readThinkingLevelMap(body: Record<string, unknown>, key: string): Partial<Record<"off" | "minimal" | "low" | "medium" | "high" | "xhigh", string | null>> {
  const value = body[key];
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${key} 必须是对象`);
  }
  const allowed = new Set(["off", "minimal", "low", "medium", "high", "xhigh"]);
  const result: Partial<Record<"off" | "minimal" | "low" | "medium" | "high" | "xhigh", string | null>> = {};
  for (const [level, mapped] of Object.entries(value)) {
    if (!allowed.has(level)) continue;
    if (mapped === null || typeof mapped === "string") {
      result[level as "off" | "minimal" | "low" | "medium" | "high" | "xhigh"] = mapped;
    }
  }
  return result;
}

function readNullableNumber(body: Record<string, unknown>, key: string): number | null {
  const value = body[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${key} 必须是数字`);
  }
  return value;
}

function readOptionalNumber(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${key} 必须是数字`);
  }
  return value;
}

function readStringArray(body: Record<string, unknown>, key: string): string[] {
  const value = body[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${key} 必须是字符串数组`);
  }
  return value;
}

function readOptionalStringArray(body: Record<string, unknown>, key: string): string[] | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${key} 必须是字符串数组`);
  }
  return value;
}

function readResourceImportKind(body: Record<string, unknown>): ResourceImportKind {
  const value = readString(body, "kind");
  if (value === "plugin" || value === "skill") return value;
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
  await stopAllChannelServices(listProjects(), "shutdown");
  await destroyAllRpcSessions();
  server.close(() => process.exit(0));
}
