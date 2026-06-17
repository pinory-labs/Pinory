import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import mammoth from "mammoth";
import { DefaultResourceLoader, parseFrontmatter, SettingsManager, VERSION, type Skill } from "@earendil-works/pi-coding-agent";
import { fetchProviderModelIds, readModelsConfig, saveProviderConfig, testProviderModel, type UiModelConfigModel } from "./model-config.ts";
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
  runtimeNodeDir,
  sessionDir,
  uploadsDir
} from "./paths.ts";
import {
  addProject,
  archiveSession,
  findProject,
  listProjectFiles,
  listProjects,
  listSessions,
  mergeCurrentSession,
  normalizeRpcMessages,
  readSessionCompactionMarkers,
  readSessionMessages,
  renameProject,
  syncProjectAssistantIdentity,
  type SessionCompactionMarker
} from "./project-store.ts";
import { extensionPluginName, isExtensionAllowedByPluginSettings, readPluginEnableState, setPluginEnabled } from "./plugin-settings.ts";
import { createPiAgentUiResourceOptions } from "./resource-policy.ts";
import { PiRpcClient } from "./rpc-client.ts";
import { createPiTask, createPiTodo, deletePiTask, readPiTasksConfig, updatePiTask, writePiTasksConfig } from "./task-config.ts";
import { createTaskDraft } from "./task-draft.ts";
import type { BootstrapResponse, HealthResponse, JsonValue, RpcEvent, UiConfigSummary, UiFilePreview, UiImageContent, UiMessage, UiMessagePage, UiPromptFile, UiResourceItem, UiSkillItem } from "./types.ts";

const host = process.env.PIAGENTUI_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.PIAGENTUI_PORT ?? "30143", 10);
const defaultMessageLimit = 200;
const maxMessageLimit = 1000;
const client = new PiRpcClient();
const sseClients = new Set<ServerResponse>();

client.onEvent((event) => {
  broadcast("piagent", event);
});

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
});

process.on("SIGINT", () => shutdown());
process.on("SIGTERM", () => shutdown());

async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? `${host}:${port}`}`);
  const pathname = url.pathname;

  if (pathname === "/api/events" && request.method === "GET") {
    openEventStream(response);
    return;
  }

  if (pathname === "/api/health" && request.method === "GET") {
    sendJson(response, 200, await getHealth());
    return;
  }

  if (pathname === "/api/bootstrap" && request.method === "GET") {
    const projects = listProjects();
    const activeProject = projects[0];
    if (activeProject) {
      syncProjectAssistantIdentity(activeProject.path, activeProject.name);
      await client.setCwd(activeProject.path);
    }
    const health = await getHealth();
    const stateResponse = await client.request({ type: "get_state" }, 60000);
    const sessions = activeProject ? mergeCurrentSession(listSessions(activeProject.id), activeProject.id, stateResponse.data) : [];
    const files = activeProject ? listProjectFiles(activeProject.id) : [];
    const messagePage = await readMessagePage(sessions[0]?.path, undefined, defaultMessageLimit);
    const bootstrap: BootstrapResponse = { health, projects, sessions, files, messages: messagePage.messages, messagePage };
    sendJson(response, 200, bootstrap);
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
    sendJson(response, 200, { project: addProject(readString(body, "path"), readOptionalString(body, "name")) });
    return;
  }

  if (pathname === "/api/project-name" && request.method === "POST") {
    const body = await readJsonBody(request);
    const projectId = readString(body, "projectId");
    const projects = renameProject(projectId, readString(body, "name"));
    const project = projects.find((item) => item.id === projectId);
    if (project && project.path.toLowerCase() === client.getCwd().toLowerCase()) {
      await client.stop();
      await client.ensureStarted();
    }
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

  if (pathname === "/api/resources" && request.method === "GET") {
    const project = findProject(url.searchParams.get("projectId") ?? "") ?? listProjects()[0];
    sendJson(response, 200, { resources: project ? await listResources(project.path) : [] });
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
    for (const change of readExtensionChanges(body)) {
      updateExtensionEnabled({
        path: change.path,
        enabled: change.enabled,
        targetScope: change.targetScope,
        projectDir: project.path
      });
    }
    await client.stop();
    await client.ensureStarted();
    sendJson(response, 200, { resources: await listResources(project.path) });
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
    sendJson(response, 200, readConfigSummary(project?.path ?? client.getCwd()));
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
    await client.stop();
    await client.ensureStarted();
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
    const stateResponse = await client.request({ type: "get_state" }, 60000);
    sendJson(response, 200, {
      draft: await createTaskDraft(readString(body, "text"), readPreferredTaskDraftModel(stateResponse.data))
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

  if (pathname === "/api/active-project" && request.method === "POST") {
    const body = await readJsonBody(request);
    const project = findProject(readString(body, "projectId"));
    if (!project) {
      sendJson(response, 404, { error: "项目不存在" });
      return;
    }
    syncProjectAssistantIdentity(project.path, project.name);
    await client.setCwd(project.path);
    sendJson(response, 200, { project, cwd: client.getCwd() });
    return;
  }

  if (pathname === "/api/sessions" && request.method === "GET") {
    const projectId = url.searchParams.get("projectId") ?? "";
    const stateResponse = await client.request({ type: "get_state" }, 60000);
    sendJson(response, 200, { sessions: mergeCurrentSession(listSessions(projectId), projectId, stateResponse.data) });
    return;
  }

  if (pathname === "/api/state" && request.method === "GET") {
    sendRpcResponse(response, await client.request({ type: "get_state" }, 60000));
    return;
  }

  if (pathname === "/api/session-stats" && request.method === "GET") {
    sendRpcResponse(response, await client.request({ type: "get_session_stats" }, 60000));
    return;
  }

  if (pathname === "/api/models" && request.method === "GET") {
    sendRpcResponse(response, await client.request({ type: "get_available_models" }, 60000));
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
    await client.stop();
    await client.ensureStarted();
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

  if (pathname === "/api/reload-agent" && request.method === "POST") {
    await client.stop();
    await client.ensureStarted();
    sendJson(response, 200, { ok: true });
    return;
  }

  if (pathname === "/api/model" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({
      type: "set_model",
      provider: readString(body, "provider"),
      modelId: readString(body, "modelId")
    }, 60000));
    return;
  }

  if (pathname === "/api/thinking" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "set_thinking_level", level: readString(body, "level") }, 60000));
    return;
  }

  if (pathname === "/api/steering-mode" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "set_steering_mode", mode: readQueueMode(body, "mode") }, 60000));
    return;
  }

  if (pathname === "/api/follow-up-mode" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "set_follow_up_mode", mode: readQueueMode(body, "mode") }, 60000));
    return;
  }

  if (pathname === "/api/messages" && request.method === "GET") {
    const sessionPath = url.searchParams.get("sessionPath") ?? undefined;
    const offset = readIntegerQuery(url, "offset");
    const limit = readIntegerQuery(url, "limit") ?? defaultMessageLimit;
    sendJson(response, 200, await readMessagePage(sessionPath, offset, limit));
    return;
  }

  if (pathname === "/api/commands" && request.method === "GET") {
    sendRpcResponse(response, await client.request({ type: "get_commands" }, 60000));
    return;
  }

  if (pathname === "/api/tools" && request.method === "GET") {
    sendRpcResponse(response, await client.request({ type: "get_tools" }, 60000));
    return;
  }

  if (pathname === "/api/tools" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "set_tools", toolNames: readStringArray(body, "toolNames") }, 60000));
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

  if (pathname === "/api/prompt" && request.method === "POST") {
    const body = await readJsonBody(request);
    const message = readString(body, "message");
    const images = readImages(body, "images");
    const streamingBehavior = readPromptStreamingBehavior(body, "streamingBehavior");
    if (!message.trim()) {
      sendJson(response, 400, { error: "message 不能为空" });
      return;
    }
    const command =
      streamingBehavior === "steer" || streamingBehavior === "followUp"
        ? { type: "prompt" as const, message, images, streamingBehavior }
        : { type: "prompt" as const, message, images };
    sendRpcResponse(response, await client.request(command, 60000));
    return;
  }

  if (pathname === "/api/steer" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "steer", message: readString(body, "message"), images: readImages(body, "images") }, 60000));
    return;
  }

  if (pathname === "/api/follow-up" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "follow_up", message: readString(body, "message"), images: readImages(body, "images") }, 60000));
    return;
  }

  if (pathname === "/api/abort" && request.method === "POST") {
    sendRpcResponse(response, await client.request({ type: "abort" }));
    return;
  }

  if (pathname === "/api/new-session" && request.method === "POST") {
    sendRpcResponse(response, await client.request({ type: "new_session" }, 60000));
    return;
  }

  if (pathname === "/api/switch-session" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "switch_session", sessionPath: readString(body, "sessionPath") }, 60000));
    return;
  }

  if (pathname === "/api/fork-messages" && request.method === "GET") {
    sendRpcResponse(response, await client.request({ type: "get_fork_messages" }, 60000));
    return;
  }

  if (pathname === "/api/session-tree" && request.method === "GET") {
    sendRpcResponse(response, await client.request({ type: "get_session_tree" }, 60000));
    return;
  }

  if (pathname === "/api/fork" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "fork", entryId: readString(body, "entryId") }, 60000));
    return;
  }

  if (pathname === "/api/navigate-tree" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "navigate_tree", targetId: readString(body, "targetId") }, 60000));
    return;
  }

  if (pathname === "/api/clone-session" && request.method === "POST") {
    sendRpcResponse(response, await client.request({ type: "clone" }, 60000));
    return;
  }

  if (pathname === "/api/compact" && request.method === "POST") {
    const body = await readJsonBody(request);
    const customInstructions = readOptionalString(body, "customInstructions");
    sendRpcResponse(response, await client.request({ type: "compact", customInstructions }, 120000));
    return;
  }

  if (pathname === "/api/abort-compaction" && request.method === "POST") {
    sendRpcResponse(response, await client.request({ type: "abort_compaction" }, 60000));
    return;
  }

  if (pathname === "/api/auto-compaction" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "set_auto_compaction", enabled: readBoolean(body, "enabled") }, 60000));
    return;
  }

  if (pathname === "/api/auto-retry" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "set_auto_retry", enabled: readBoolean(body, "enabled") }, 60000));
    return;
  }

  if (pathname === "/api/abort-retry" && request.method === "POST") {
    sendRpcResponse(response, await client.request({ type: "abort_retry" }, 60000));
    return;
  }

  if (pathname === "/api/session-name" && request.method === "POST") {
    const body = await readJsonBody(request);
    sendRpcResponse(response, await client.request({ type: "set_session_name", name: readString(body, "name") }));
    return;
  }

  if (pathname === "/api/archive-session" && request.method === "POST") {
    const body = await readJsonBody(request);
    const archivedPath = archiveSession(readString(body, "sessionPath"));
    sendJson(response, 200, { archivedPath });
    return;
  }

  if (pathname === "/api/export-html" && request.method === "POST") {
    const body = await readJsonBody(request);
    const requestedOutputPath = readOptionalString(body, "outputPath");
    const outputPath = requestedOutputPath ?? join(tmpdir(), "piagentui-export", `${randomUUID()}.html`);
    mkdirSync(dirname(outputPath), { recursive: true });
    const rpcResponse = await client.request({ type: "export_html", outputPath }, 120000);
    if (!rpcResponse.success) {
      sendJson(response, 400, { error: rpcResponse.error ?? "PiAgent RPC 调用失败" });
      return;
    }
    const filePath = isJsonRecord(rpcResponse.data) && typeof rpcResponse.data.path === "string"
      ? rpcResponse.data.path
      : outputPath;
    if (!existsSync(filePath)) {
      sendJson(response, 500, { error: "导出文件没有生成" });
      return;
    }
    sendHtmlDownload(response, filePath, `pi-session-${Date.now()}.html`);
    if (!requestedOutputPath) {
      rmSync(filePath, { force: true });
    }
    return;
  }

  if (pathname === "/api/stop" && request.method === "POST") {
    await client.stop();
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET") {
    serveStatic(pathname, response);
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

async function getHealth(): Promise<HealthResponse> {
  if (client.getStatus() === "stopped" || client.getStatus() === "starting") {
    await client.ensureStarted();
  }
  const status = client.getStatus();

  return {
    ok: status === "ready",
    status,
    piVersion: VERSION,
    cwd: client.getCwd(),
    agentDir,
    sessionDir,
    error: client.getError()
  };
}

function openEventStream(response: ServerResponse): void {
  response.socket?.setNoDelay(true);
  response.socket?.setKeepAlive(true);
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
    "X-Accel-Buffering": "no"
  });
  response.flushHeaders();
  response.write("event: connected\n");
  response.write(`data: ${JSON.stringify({ ok: true })}\n\n`);
  const heartbeat = setInterval(() => {
    response.write(":\n\n");
  }, 30000);
  sseClients.add(response);
  response.on("close", () => {
    clearInterval(heartbeat);
    sseClients.delete(response);
  });
}

function broadcast(eventName: string, data: RpcEvent): void {
  if (sseClients.size === 0) return;
  for (const response of sseClients) {
    response.write(`event: ${eventName}\n`);
    response.write(`data: ${JSON.stringify(data)}\n\n`);
  }
}

async function readMessagesForSession(sessionPath?: string): Promise<UiMessage[]> {
  const stateResponse = await client.request({ type: "get_state" }, 60000);
  const currentSessionFile = stateResponse.success && isJsonRecord(stateResponse.data) && typeof stateResponse.data.sessionFile === "string"
    ? stateResponse.data.sessionFile
    : undefined;

  if (!sessionPath || (currentSessionFile && sessionPath.toLowerCase() === currentSessionFile.toLowerCase())) {
    const branchResponse = await client.request({ type: "get_branch_messages" }, 60000);
    if (!branchResponse.success) {
      throw new Error(branchResponse.error ?? "PiAgent RPC 调用失败");
    }
    return mergeCompactionMarkers(normalizeRpcMessages(branchResponse.data), readSessionCompactionMarkers(sessionPath));
  }

  return readSessionMessages(sessionPath);
}

function mergeCompactionMarkers(messages: UiMessage[], markers: SessionCompactionMarker[]): UiMessage[] {
  if (markers.length === 0) return messages;
  const markersByParentId = new Map<string, UiMessage[]>();
  for (const marker of markers) {
    if (!marker.parentId) continue;
    const list = markersByParentId.get(marker.parentId) ?? [];
    list.push(marker.message);
    markersByParentId.set(marker.parentId, list);
  }
  if (markersByParentId.size === 0) return messages;
  const merged: UiMessage[] = [];
  const insertedIds = new Set<string>();
  for (const message of messages) {
    merged.push(message);
    const after = markersByParentId.get(message.id);
    if (!after) continue;
    for (const marker of after) {
      if (insertedIds.has(marker.id)) continue;
      merged.push(marker);
      insertedIds.add(marker.id);
    }
  }
  return merged;
}

async function readMessagePage(sessionPath: string | undefined, offset: number | undefined, limit: number | undefined): Promise<UiMessagePage> {
  return createMessagePage(await readMessagesForSession(sessionPath), offset, limit);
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

function sendRpcResponse(response: ServerResponse, rpcResponse: { success: boolean; data?: JsonValue; error?: string }): void {
  if (!rpcResponse.success) {
    sendJson(response, 400, { error: rpcResponse.error ?? "PiAgent RPC 调用失败" });
    return;
  }
  sendJson(response, 200, rpcResponse.data ?? { ok: true });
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

function sendJson(response: ServerResponse, statusCode: number, data: JsonValue): void {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(data));
}

function isJsonRecord(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPreferredTaskDraftModel(data: JsonValue | undefined): { provider?: string; modelId?: string } | undefined {
  if (!isJsonRecord(data) || !isJsonRecord(data.model)) return undefined;
  const provider = typeof data.model.provider === "string" ? data.model.provider : undefined;
  const modelId = typeof data.model.id === "string" ? data.model.id : undefined;
  return provider && modelId ? { provider, modelId } : undefined;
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
  return resources.map((resource) => withExtensionEnableState(resource, projectDir));
}

function withExtensionEnableState(resource: UiResourceItem, projectDir: string): UiResourceItem {
  if (resource.type !== "extension") return resource;
  const state = readPluginEnableState(projectDir, agentDir, extensionPluginName(resource.path));
  return {
    ...resource,
    globalEnabled: state.globalEnabled,
    projectEnabled: state.projectEnabled
  };
}

async function listSkills(projectDir: string): Promise<UiSkillItem[]> {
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
  const { frontmatter } = parseFrontmatter<Record<string, unknown>>(content);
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
  const normalizedFile = resolve(filePath).toLowerCase();
  return roots.some((root) => {
    const normalizedRoot = root.toLowerCase();
    return normalizedFile === normalizedRoot || normalizedFile.startsWith(`${normalizedRoot}\\`);
  });
}

function updateExtensionEnabled(options: {
  path: string;
  enabled: boolean;
  targetScope: "global" | "project";
  projectDir: string;
}): void {
  const baseDir = options.targetScope === "project" ? join(options.projectDir, ".pi") : agentDir;
  const settingsPath = join(baseDir, "settings.json");
  const settings = readSettingsRecord(settingsPath);
  const currentExtensions = readSettingsStringArray(settings, "extensions");
  const targetPath = normalizePathForCompare(options.path);
  const nextExtensions = currentExtensions.filter((entry) => {
    return normalizePathForCompare(resolveSettingsPath(entry, baseDir)) !== targetPath;
  });

  if (options.enabled) {
    nextExtensions.push(toSettingsPath(options.path, baseDir));
  }

  if (nextExtensions.length > 0) {
    settings.extensions = nextExtensions;
  } else {
    delete settings.extensions;
  }

  setPluginEnabled(settings, extensionPluginName(options.path), options.enabled);

  mkdirSync(baseDir, { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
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

function readExtensionChanges(body: Record<string, unknown>): ExtensionChange[] {
  const changes = body.changes;
  if (changes === undefined) {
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

function readSettingsStringArray(settings: Record<string, unknown>, key: string): string[] {
  const value = settings[key];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}

function resolveSettingsPath(entry: string, baseDir: string): string {
  const normalizedEntry = entry.replace(/^[+-]/, "");
  if (isAbsolute(normalizedEntry) || /^[A-Za-z]:[\\/]/.test(normalizedEntry) || normalizedEntry.startsWith("\\\\")) {
    return normalizedEntry;
  }
  return resolve(baseDir, normalizedEntry);
}

function toSettingsPath(filePath: string, baseDir: string): string {
  const resolvedPath = resolve(filePath);
  const relativePath = relative(baseDir, resolvedPath);
  if (!relativePath.startsWith("..") && !isAbsolute(relativePath)) {
    return relativePath;
  }
  return resolvedPath;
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
  const npmCmd = join(runtimeNodeDir, "npm.cmd");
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
      env: {
        ...process.env,
        PATH: `${runtimeNodeDir};${process.env.PATH ?? ""}`,
        FORCE_COLOR: "0"
      },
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
  return {
    projectRoot,
    resourcesDir,
    userDataDir: appHomeDir,
    agentDir,
    projectDir,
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
    { label: "内置 AGENTS.md", path: join(resourcesDir, "AGENTS.md"), scope: "builtin" },
    { label: "内置 SYSTEM.md", path: join(resourcePromptsDir, "SYSTEM.md"), scope: "builtin" },
    { label: "内置 APPEND_SYSTEM.md", path: join(resourcePromptsDir, "APPEND_SYSTEM.md"), scope: "builtin" },
    { label: "全局 AGENTS.md", path: join(agentDir, "AGENTS.md"), scope: "global" },
    { label: "全局 SYSTEM.md", path: join(agentDir, "SYSTEM.md"), scope: "global" },
    { label: "全局 APPEND_SYSTEM.md", path: join(agentDir, "APPEND_SYSTEM.md"), scope: "global" },
    { label: "项目 AGENTS.md", path: join(projectDir, "AGENTS.md"), scope: "project" },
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
  const settingsManager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
  return createPiAgentUiResourceOptions({
    cwd: projectDir,
    agentDir,
    settingsManager
  });
}

function createResourceEnabledChecker(enabledPaths: string[], projectDir: string): (path: string) => boolean {
  const normalizedPaths = enabledPaths.map((path) => normalizePathForCompare(path));
  return (path: string) => {
    const normalizedPath = normalizePathForCompare(path);
    const pathEnabled = normalizedPaths.some((enabledPath) => {
      return normalizedPath === enabledPath ||
        normalizedPath.startsWith(`${enabledPath}\\`) ||
        enabledPath.startsWith(`${normalizedPath}\\`);
    });
    return pathEnabled && isExtensionAllowedByPluginSettings(projectDir, agentDir, path);
  };
}

function isUnderDirectory(filePath: string, dir: string): boolean {
  const normalizedFile = normalizePathForCompare(filePath);
  const normalizedDir = normalizePathForCompare(dir);
  return normalizedFile === normalizedDir || normalizedFile.startsWith(`${normalizedDir}\\`);
}

function normalizePathForCompare(path: string): string {
  return resolve(path).replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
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
  const projectRootPath = resolve(projectDir);
  const lowerFilePath = filePath.toLowerCase();
  const lowerProjectRootPath = projectRootPath.toLowerCase();
  if (lowerFilePath !== lowerProjectRootPath && !lowerFilePath.startsWith(`${lowerProjectRootPath}\\`)) {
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
      if (!body.trim()) {
        resolve({});
        return;
      }

      try {
        const parsed = JSON.parse(body) as unknown;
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

function readImages(body: Record<string, unknown>, key: string): UiImageContent[] | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`${key} 必须是数组`);
  }
  return value.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`${key}[${index}] 必须是对象`);
    }
    const record = item as Record<string, unknown>;
    return {
      type: "image",
      data: readString(record, "data"),
      mimeType: readString(record, "mimeType")
    };
  });
}

function readQueueMode(body: Record<string, unknown>, key: string): "all" | "one-at-a-time" {
  const value = readString(body, key);
  if (value === "all" || value === "one-at-a-time") return value;
  throw new Error(`${key} 必须是 all 或 one-at-a-time`);
}

function readPromptStreamingBehavior(
  body: Record<string, unknown>,
  key: string
): "steer" | "followUp" | undefined {
  const value = readOptionalString(body, key);
  if (value === undefined || value === "steer" || value === "followUp") return value;
  throw new Error(`${key} 必须是 steer 或 followUp`);
}

function sanitizeUploadName(name: string): string {
  const safeName = basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  return safeName || "attachment";
}

function shutdown(): void {
  void client.stop().finally(() => {
    server.close(() => process.exit(0));
  });
}
