import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { AppUnavailable, getAppConnection } from "../core/apps/service.ts";
import { createAppLaunch, resolveAppLaunch } from "../core/apps/launch.ts";
import { platformCapabilities } from "../core/platform-capabilities.ts";
import { listPlatformActivity, updatePlatformActivity, markPlatformActivityRead, cancelPlatformActivity, setPlatformReminders, platformRemindersEnabled } from "../core/platform-activity.ts";
import { appProjectFiles } from "../core/apps/platform-files.ts";
import type { ActivityInput, PlatformOwner } from "../../resources/extension-runtime/platform-contract.ts";
import { withSecurityContext } from "../core/security/context.ts";
import { appLaunchUrl, readAppLaunchOptions } from "../shared/app-launch.ts";
import { appIconPng } from "../core/apps/launch-icon.ts";
import { listProjects } from "../core/project-store.ts";
import { currentRequestIdentity } from "../core/request-identity.ts";
import { agentDir } from "../core/paths.ts";
import { ExecutionPolicyError } from "../core/execution-policy.ts";
import { markScopedServiceRead } from "../core/security/scoped-service-read.ts";
import { PlatformActivityError } from "../core/platform-activity.ts";
import { BotServiceError } from "../core/bots/failure.ts";
import { HttpError } from "./http.ts";
import { FileWriteConflict, ServerFilePathError } from "../../resources/extension-runtime/server-files.ts";
type Options = { request: IncomingMessage; response: ServerResponse; url: URL; findProject: (id: string) => {id: string; path: string} | undefined; readBody: (req: IncomingMessage) => Promise<Record<string, unknown>> };
export async function handlePlatformApi(options: Options) {
  const {request, response, url} = options;
  if (!["/api/apps/platform", "/api/apps/activity", "/api/apps/launch-resolve"].includes(url.pathname)) return false;
  const json = (code: number, value: unknown) => { response.writeHead(code, {"Content-Type": "application/json; charset=utf-8", "Cache-Control":"no-store"}); response.end(JSON.stringify(value)); };
  let admitted = false;
  try {
    if (request.method === "GET" && url.pathname === "/api/apps/launch-resolve") {
      const {launch} = resolveAppLaunch(url.searchParams.get("id") ?? "", options.findProject); json(200, launch); return true;
    }
    if (request.method !== "POST") { json(405, {error:"Method not allowed"}); return true; }
    const body = await options.readBody(request);
    if (url.pathname === "/api/apps/activity") {
      if (body.action === "list") {
        const projects = listProjects();
        const items = listPlatformActivity(projects);
        json(200, {items: items.map(item => ({...item, remindersEnabled: platformRemindersEnabled(options.findProject(item.projectId)!.path, item)}))});
      } else {
        const projects = listProjects();
        const item = listPlatformActivity(projects).find(row => row.key === body.key);
        if (!item) throw new HttpError(404, "找不到这条提醒");
        const project = options.findProject(item.projectId)!;
        if (body.action === "read") json(200, markPlatformActivityRead(project.path, item.key));
        else if (body.action === "cancel") { await cancelPlatformActivity(project.path, item.key); json(200, {}); }
        else if (body.action === "reminders" && typeof body.enabled === "boolean") { setPlatformReminders(project.path, item, body.enabled); json(200, {}); }
        else throw new HttpError(400, "不支持的提醒操作");
      }
      return true;
    }
    const token = request.headers["x-pinory-app-connection"];
    const connection = getAppConnection(typeof token === "string" ? token : "");
    if(currentRequestIdentity()?.access?.delivery && !["page","files","capabilities"].includes(String(body.action)))
      throw new HttpError(403,"此操作不在指定应用的授权范围内");
    admitted = true;
    const definition = connection.view.definition;
    const owner: PlatformOwner = {projectId: connection.projectId, kind:"app", packageId: connection.packageId};
    const signal = new AbortController(); response.once("close", () => signal.abort());
    const combined = AbortSignal.any([signal.signal, connection.controller.signal]);
    if (body.action === "capabilities") {
      const value = platformCapabilities(true);
      json(200, value);
    }
    else if (body.action === "launch") {
      let target: {agentId: string; sessionId: string; sessionPending: boolean} | undefined;
      if (body.sessionId !== undefined) {
        if (typeof body.sessionId !== "string" || !/^[\w-]{1,128}$/.test(body.sessionId)) throw new HttpError(400, "应用会话无效");
        const { resolveSessionIdentity } = await import("../core/session-reader.ts");
        const { pathKey } = await import("../core/path-utils.ts");
        const { inProjectAgent, resolveProjectAgent } = await import("../core/project-agents.ts");
        const agent = resolveProjectAgent(connection.projectDir, typeof body.agentId === "string" ? body.agentId : undefined);
        const sessionId = body.sessionId;
        const session = await inProjectAgent(connection.projectDir, agent.agentId, () => resolveSessionIdentity(sessionId, connection.projectDir));
        if (session ? !session.cwd || pathKey(session.cwd) !== pathKey(connection.projectDir) : body.sessionPending !== true) throw new HttpError(404, "目标会话不存在或不属于此项目");
        target = { agentId: agent.agentId, sessionId: body.sessionId, sessionPending: !session };
      }
      json(200, createAppLaunch(connection.projectId, connection.projectDir, connection.key, target));
    }
    else if (body.action === "page") { if (definition.connection !== "page" && definition.uiSource !== "entry") throw new HttpError(400, "应用界面需要从 MCP 资源读取"); json(200, {html: readFileSync(connection.view.entryPath, "utf8")}); }
    else if (body.action === "files") {
      if (body.operation !== "locations" && body.operation !== "list" && body.operation !== "inspect") throw new HttpError(400, "不支持的文件操作");
      json(200, await appProjectFiles({ projectDir: connection.projectDir, definition, action: body.operation, path: body.path }, combined));
    }
    else if (body.action === "files.binary") {
      const { appFileAccess, BinaryFileError } = await import("../core/apps/binary-file-access.ts");
      try { json(200, appFileAccess.issue(connection, { mode: body.operation, path: body.path, version: body.version })); }
      catch (error) {
        if (!(error instanceof BinaryFileError)) throw error;
        json(error.status, { code: error.code, error: error.message });
      }
    }
    else if (body.action === "files.destination") {
      const { inspectAppFileDestination } = await import("./app-binary-file-api.ts");
      const result = await inspectAppFileDestination(connection, body.path, combined);
      json(result.status, result.value);
    }
    else if (body.action === "files.stat") {
      const { inspectAppFileStat } = await import("./app-binary-file-api.ts");
      const result = await inspectAppFileStat(connection, body.path, combined);
      json(result.status, result.value);
    }
    else if (body.action === "delivery.schedule") {
      if (connection.ownerSessionId !== currentRequestIdentity()?.ownerSessionId
        || options.findProject(connection.projectId)?.path !== connection.projectDir)
        throw new HttpError(403, "应用连接不属于当前登录或项目");
      if (!body.input || typeof body.input !== "object" || Array.isArray(body.input)) throw new HttpError(400, "定时交付请求无效");
      const [{ createExtensionAuthorizer }, { taskCatalog, deliveryScheduleCommand }] = await Promise.all([
        import("../core/extension-authorization.ts"), import("../core/bots/task-catalog.ts"),
      ]);
      const input = deliveryScheduleCommand.parse(body.input);
      const authorize = createExtensionAuthorizer({ cwd: connection.projectDir, agentDir, extensionId: connection.packageId,
        extensionKind: "app", expectedPath: connection.installedPath });
      const read = input.action === "list" || input.action === "conversations";
      const request = { projectDir: connection.projectDir, source: "app" as const,
        capability: read ? "network-access" as const : "agent-invoke" as const,
        operation: `delivery.schedule.${input.action}`, resourceKind: "generic" as const, resource: "bot-delivery", signal: combined };
      await authorize(read ? markScopedServiceRead(request) : request);
      combined.throwIfAborted();
      const catalog = await taskCatalog(connection.projectId, input, combined);
      if (!combined.aborted) json(200, catalog);
    }
    else if (typeof body.action==="string" && body.action.startsWith("collaboration.")) {
      const host=(await import("../core/extension-host-api.ts")).createExtensionHostApi({extensionId:connection.packageId,extensionKind:"app",cwd:connection.projectDir});
      const value=body as any;
      if(body.action==="collaboration.start")json(200,await withSecurityContext({projectDir:connection.projectDir,signal:combined},()=>host.collaboration.start(value)));
      else if(body.action==="collaboration.read")json(200,await host.collaboration.read(String(value.taskId)));
      else if(body.action==="collaboration.dispatch")json(200,await withSecurityContext({projectDir:connection.projectDir,signal:combined},()=>host.collaboration.dispatch(String(value.taskId),value.assignments)));
      else if(body.action==="collaboration.wait")json(200,await withSecurityContext({projectDir:connection.projectDir,signal:combined},()=>host.collaboration.wait(String(value.taskId),value.branchIds)));
      else if(body.action==="collaboration.cancel")json(200,await host.collaboration.cancel(String(value.taskId),value.branchId));
      else throw new HttpError(400, "不支持的协作操作");
    }
    else if (body.action === "activity.update") {
      if (!body.item || typeof body.item !== "object") throw new HttpError(400, "工作状态不正确");
      if ((body.item as ActivityInput).agentWorkId) {
        const {readExtensionWork} = await import("../core/extension-ai.ts");
        const work = readExtensionWork(connection.projectDir, (body.item as ActivityInput).agentWorkId!);
        if (work.extensionId !== owner.packageId || work.extensionKind !== "app") throw new HttpError(404, "工作不属于此应用");
      }
      json(200, updatePlatformActivity(connection.projectDir, owner, body.item as ActivityInput));
    } else if (body.action === "activity.list") json(200, {items: listPlatformActivity([{ id: owner.projectId, path: connection.projectDir }]).filter(item => item.kind === owner.kind && item.packageId === owner.packageId)});
    else if (body.action === "activity.read") json(200, markPlatformActivityRead(connection.projectDir, String(body.key), owner));
    else if (body.action === "activity.cancel") { await cancelPlatformActivity(connection.projectDir, String(body.key), owner); json(200,{}); }
    else throw new HttpError(400, "不支持的平台操作");
  } catch (error) {
    if (response.destroyed) return true;
    if (error instanceof HttpError && error.statusCode < 500) json(error.statusCode, { error: error.message });
    else if (error instanceof FileWriteConflict) json(409, { error: error.message });
    else if (error instanceof ServerFilePathError) json(400, { error: error.message });
    else if (error instanceof PlatformActivityError) json(error.statusCode, { error: error.message });
    else if (error instanceof BotServiceError && error.status < 500) json(error.status, { error: error.message });
    else if (error instanceof ExecutionPolicyError) json(400, { error: error.message });
    else if (error instanceof AppUnavailable) json(410, { error: error.message,
      ...(!admitted ? { code: "APP_CONNECTION_UNAVAILABLE" } : {}) });
    else {
      console.error(`[Pinory] Platform API failed for ${request.method} ${url.pathname}`, error);
      json(500, { error: "服务器内部错误" });
    }
  }
  return true;
}
export async function handleLaunchMetadata(options: Omit<Options, "readBody">) {
  const match = options.url.pathname.match(/^\/launch\/([a-f0-9]{32})\/(manifest.webmanifest|icon(?:\.png)?)$/);
  if (!match) return false;
  const {response} = options;
  try {
    const {launch, definition, resource} = resolveAppLaunch(match[1]!, options.findProject);
    if (match[2] !== "manifest.webmanifest") {
      const icon = await appIconPng(resource.path, definition, 512);
      response.writeHead(200, {"Content-Type":"image/png", "Cache-Control":"no-cache", "X-Content-Type-Options":"nosniff"}); response.end(icon);
    } else {
      const start = appLaunchUrl(launch.url, readAppLaunchOptions(new URL(launch.url + options.url.search, options.url.origin)));
      const icons = [{src:`${launch.url}icon.png`, sizes: "512x512", type: "image/png", purpose:"any"}];
      response.writeHead(200, {"Content-Type":"application/manifest+json", "Cache-Control":"no-cache"});
      response.end(JSON.stringify({id:start, start_url:start, scope:launch.url, name:launch.name, short_name:launch.name, display:"standalone", background_color:"#eef2f7", theme_color:"#f7f8fa", icons}));
    }
  } catch (error) {
    console.error(`[Pinory] App launch metadata failed for ${options.url.pathname}`, error);
    response.writeHead(404, {"Content-Type":"text/plain; charset=utf-8"}); response.end("Launch unavailable");
  }
  return true;
}
