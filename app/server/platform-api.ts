import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { AppUnavailable, getAppConnection } from "../core/apps/service.ts";
import { createAppLaunch, resolveAppLaunch, appLaunchIcon } from "../core/apps/launch.ts";
import { platformCapabilities } from "../core/platform-capabilities.ts";
import { listPlatformActivity, updatePlatformActivity, markPlatformActivityRead, cancelPlatformActivity, setPlatformReminders, platformRemindersEnabled } from "../core/platform-activity.ts";
import { appProjectFiles } from "../core/apps/platform-files.ts";
import type { ActivityInput, PlatformOwner } from "../../resources/extension-runtime/platform-contract.ts";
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
        const items = listPlatformActivity().filter(item => options.findProject(item.projectId));
        json(200, {items: items.map(item => ({...item, remindersEnabled: platformRemindersEnabled(item)}))});
      } else {
        const item = listPlatformActivity().find(row => row.key === body.key && options.findProject(row.projectId));
        if (!item) throw new Error("找不到这条提醒");
        if (body.action === "read") json(200, markPlatformActivityRead(item.key));
        else if (body.action === "cancel") { await cancelPlatformActivity(item.key); json(200, {}); }
        else if (body.action === "reminders" && typeof body.enabled === "boolean") { setPlatformReminders(item, body.enabled); json(200, {}); }
        else throw new Error("不支持的提醒操作");
      }
      return true;
    }
    const token = request.headers["x-pinory-app-connection"];
    const connection = getAppConnection(typeof token === "string" ? token : "");
    admitted = true;
    const definition = connection.view.definition;
    const owner: PlatformOwner = {projectId: connection.projectId, kind:"app", packageId: connection.packageId};
    const signal = new AbortController(); response.once("close", () => signal.abort());
    const combined = AbortSignal.any([signal.signal, connection.controller.signal]);
    if (body.action === "capabilities") {
      const value = platformCapabilities(true);
      json(200, value);
    }
    else if (body.action === "launch") json(200, createAppLaunch(connection.projectId, connection.projectDir, connection.key));
    else if (body.action === "page") { if (definition.connection !== "page" && definition.uiSource !== "entry") throw new Error("应用界面需要从 MCP 资源读取"); json(200, {html: readFileSync(connection.view.entryPath, "utf8")}); }
    else if (body.action === "files") json(200, await appProjectFiles({projectDir: connection.projectDir, definition, action: body.operation, path:body.path, contentBase64:body.contentBase64, expectedVersion:body.expectedVersion}, combined));
    else if (body.action === "activity.update") {
      if (!body.item || typeof body.item !== "object") throw new Error("工作状态不正确");
      if ((body.item as ActivityInput).agentWorkId) {
        const {readExtensionWork} = await import("../core/extension-ai.ts");
        const work = readExtensionWork(connection.projectDir, (body.item as ActivityInput).agentWorkId!);
        if (work.extensionId !== owner.packageId || work.extensionKind !== "app") throw new Error("工作不属于此应用");
      }
      json(200, updatePlatformActivity(owner, body.item as ActivityInput));
    } else if (body.action === "activity.list") json(200, {items: listPlatformActivity([owner.projectId]).filter(item => item.kind === owner.kind && item.packageId === owner.packageId)});
    else if (body.action === "activity.read") json(200, markPlatformActivityRead(String(body.key), owner));
    else if (body.action === "activity.cancel") { await cancelPlatformActivity(String(body.key),owner); json(200,{}); }
    else throw new Error("不支持的平台操作");
  } catch (error) { json(error instanceof AppUnavailable ? 410 : 400, {error: error instanceof Error ? error.message : String(error),
    ...(error instanceof AppUnavailable && !admitted ? { code: "APP_CONNECTION_UNAVAILABLE" } : {}) }); }
  return true;
}
export function handleLaunchMetadata(options: Omit<Options, "readBody">) {
  const match = options.url.pathname.match(/^\/launch\/([a-f0-9]{32})\/(manifest.webmanifest|icon)$/);
  if (!match) return false;
  const {response} = options;
  try {
    const {launch, definition} = resolveAppLaunch(match[1]!, options.findProject);
    if (match[2] === "icon") {
      const icon = appLaunchIcon(launch.id, options.findProject);
      if (icon) { response.writeHead(200, {"Content-Type":icon.contentType, "Cache-Control":"no-cache", "X-Content-Type-Options":"nosniff", "Content-Security-Policy":"default-src 'none'; sandbox"}); response.end(icon.data); }
      else { response.writeHead(302, {Location:"/icons/pinory-512.png"}); response.end(); }
    } else {
      const icons = definition.iconAsset ? [{src:`${launch.url}icon`, sizes: "any", purpose:"any"}]
        : [192,512].map(size => ({src:`/icons/pinory-${size}.png`, sizes:`${size}x${size}`, type:"image/png", purpose:"any maskable"}));
      response.writeHead(200, {"Content-Type":"application/manifest+json", "Cache-Control":"no-cache"});
      response.end(JSON.stringify({id:launch.url, start_url:launch.url, scope:launch.url, name:launch.name, short_name:launch.name, display:"standalone", background_color:"#eef2f7", theme_color:"#f7f8fa", icons}));
    }
  } catch (error) { response.writeHead(404, {"Content-Type":"text/plain; charset=utf-8"}); response.end(error instanceof Error ? error.message : String(error)); }
  return true;
}
