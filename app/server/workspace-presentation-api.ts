import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { WorkspaceThemeReplaceRequired, workspacePresentationFor } from "../core/control-plane/workspace-presentation.ts";
import { writeWorkspaceThemeZip } from "../core/platform/workspace-theme-zip.ts";
import { readWorkspaceThemeArchive } from "../../resources/extension-runtime/workspace-theme-archive.ts";
import { WorkspaceThemeValidationError } from "../../resources/extension-runtime/workspace-theme-validation.ts";
import { workspaceThemePreferencesSchema, workspaceThemeZipLimit } from "../../resources/extension-runtime/workspace-theme.ts";
import { currentRequestIdentity } from "../core/request-identity.ts";
import { isWorkspacePreset } from "../shared/workspace-presentation.ts";
import { HttpError, readBinaryBody, readJsonBody, readRequestMimeType, sendJson } from "./http.ts";
import { assertSameOrigin } from "./web-host-policy.ts";
import { findProject, listProjects } from "../core/project-store.ts";
import { nativeCanonicalPath } from "../core/security/resources.ts";
import { isThemeData, workspaceThemeDataApi, workspaceThemeDataBytes, type ThemeData } from "../shared/workspace-theme-data.ts";
import { WorkspaceThemeDataError } from "../core/control-plane/workspace-theme-data.ts";

const deviceIdPattern = /^[a-f0-9]{32}$/;
const revisionPattern = /^[a-f0-9-]{36}$/;
const fields = {
  boot: ["action"], reset: ["action"], finish: ["action", "revision", "token", "ready"],
  activate: ["action", "revision", "preset", "themeKey", "preferences"],
  reject: ["action", "revision"],
  list: ["action"], remove: ["action", "themeKey"],
} as const;
const isThemeKey = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
let activeUploads = 0;

export async function handleWorkspacePresentation(request: IncomingMessage, response: ServerResponse, url: URL) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "POST" && request.method !== "GET") throw new HttpError(405, "不支持此操作");
  assertSameOrigin(request);
  const identity = currentRequestIdentity();
  if (!identity?.ownerSessionId) throw new HttpError(401, "请先登录");
  if (request.headers["x-pinory-session"] !== identity.ownerSessionId) throw new HttpError(409, "登录已改变，请重新打开页面");
  const deviceId = request.headers["x-pinory-workspace-device"];
  if (typeof deviceId !== "string" || !deviceIdPattern.test(deviceId)) throw new HttpError(400, "无法识别当前浏览器");
  const store = workspacePresentationFor({ userId: identity.userId, deviceId });
  if (url.pathname === workspaceThemeDataApi) {
    if (request.method !== "POST" || readRequestMimeType(request) !== "application/json") throw new HttpError(405, "不支持此操作");
    const body = await readJsonBody(request, workspaceThemeDataBytes + 2048);
    const { action, projectId, theme, revision, data } = body;
    const reading = action === "read";
    const allowed = reading ? ["action", "projectId", "theme"] : ["action", "projectId", "theme", "revision", "data"];
    if ((!reading && action !== "save") || Object.keys(body).some(key => !allowed.includes(key)) ||
      typeof projectId !== "string" || !projectId || projectId.length > 256 ||
      !isWorkspacePreset(theme) && !isThemeKey(theme) ||
      !reading && ((revision !== null && !(typeof revision === "string" && revisionPattern.test(revision))) ||
        !isThemeData(data) || Buffer.byteLength(JSON.stringify(data)) > workspaceThemeDataBytes)) {
      throw new HttpError(400, "无效的主题数据请求");
    }
    // Uses the same live project visibility and account assignment checks as the workspace.
    const project = findProject(projectId);
    if (!project) throw new HttpError(404, "项目不存在或无访问权");
    const scope = store.activeThemeData(theme);
    if (!scope) throw new HttpError(409, "当前主题已更改");
    try {
      if (reading) {
        const current = scope.store.load(project.path, scope.id);
        return sendJson(response, 200, { ...current, data: Object.fromEntries(Object.entries(current.data).filter(([key]) => scope.keys.has(key))) });
      }
      const proposed = data as ThemeData;
      if (Object.keys(proposed).some(key => !scope.keys.has(key))) throw new HttpError(400, "主题没有声明该数据键");
      return sendJson(response, 200, scope.store.save(project.path, scope.id, revision as string | null, proposed, Date.now(), scope.keys));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof WorkspaceThemeDataError) throw new HttpError(error.status, error.message);
      throw new HttpError(409, "此项目的主题数据暂不可用");
    }
  }
  if (request.method === "GET") {
    const key = url.searchParams.get("themeKey"), path = url.searchParams.get("asset");
    if (!isThemeKey(key) || path !== null && path.length > 120) throw new HttpError(400, "无效的主题资源请求");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (path !== null) {
      const bytes = store.readThemeAsset(key, path);
      if (!bytes) throw new HttpError(404, "找不到主题资源");
      response.writeHead(200, { "Content-Type": path.endsWith(".css") ? "text/plain; charset=utf-8" : "image/png", "Content-Length": bytes.byteLength });
      return void response.end(bytes);
    }
    const pkg = store.exportTheme(key);
    if (!pkg) throw new HttpError(404, "找不到主题包或主题资源");
    const { stream } = writeWorkspaceThemeZip(pkg);
    response.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${pkg.theme.id}.zip"` });
    await pipeline(stream, response);
    return;
  }
  if (readRequestMimeType(request) === "application/zip") {
    const replace = request.headers["x-pinory-theme-replace"];
    if (replace !== undefined && !isThemeKey(replace)) throw new HttpError(400, "无效的主题覆盖确认");
    if (activeUploads >= 4) throw new HttpError(429, "同时安装的主题过多，请稍后重试");
    activeUploads++;
    try {
      const signal = AbortSignal.timeout(20_000);
      const archive = await readBinaryBody(request, workspaceThemeZipLimit, signal);
      const pkg = await readWorkspaceThemeArchive(archive, undefined, signal)
        .catch(error => {
          if (error instanceof WorkspaceThemeValidationError) throw new HttpError(400, error.message);
          throw error;
        });
      try { return sendJson(response, 200, store.installTheme(pkg, undefined, undefined, replace)); }
      catch (error) {
        if (error instanceof WorkspaceThemeReplaceRequired)
          return sendJson(response, 409, { error: error.message, replaceThemeKey: error.key });
        console.error("[Pinory] Workspace theme installation failed", error);
        throw new HttpError(500, "服务器内部错误");
      }
    } finally { activeUploads--; }
  }
  const body = await readJsonBody(request, 2048);
  const action = body.action;
  if (typeof action !== "string" || !Object.hasOwn(fields, action) ||
    Object.keys(body).some(key => !(fields[action as keyof typeof fields] as readonly string[]).includes(key))) {
    throw new HttpError(400, "无效的工作区设置请求");
  }
  if (action === "boot") return sendJson(response, 200, store.boot());
  if (action === "reset") return sendJson(response, 200, { revision: store.reset() });
  if (action === "list") return sendJson(response, 200, { themes: store.listThemes() });
  if (action === "remove" && isThemeKey(body.themeKey)) {
    let removed;
    try {
      if (identity.provider !== "oidc") removed = store.removeTheme(body.themeKey);
      else {
        const projects = new Set(listProjects().map(project => nativeCanonicalPath(project.path)));
        removed = store.removeTheme(body.themeKey, path => projects.has(path));
      }
    }
    catch (error) {
      if (error instanceof WorkspaceThemeDataError) throw new HttpError(error.status, error.message);
      console.error("[Pinory] Workspace theme data removal failed", error);
      throw new HttpError(500, "服务器内部错误");
    }
    if (!removed) throw new HttpError(409, "此主题仍在你的某个浏览器中使用");
    return sendJson(response, 200, { removed: true });
  }
  if (action === "finish" && typeof body.ready === "boolean" && typeof body.revision === "string" && revisionPattern.test(body.revision) &&
    typeof body.token === "string" && revisionPattern.test(body.token)) {
    return sendJson(response, 200, { fallback: store.finish(body.revision, body.token, body.ready) });
  }
  if (action === "reject" && (body.revision === null || typeof body.revision === "string" && revisionPattern.test(body.revision))) {
    return sendJson(response, 200, { fallback: store.reject(body.revision) });
  }
  if (action === "activate" && isWorkspacePreset(body.preset) &&
    (body.themeKey === undefined || isThemeKey(body.themeKey)) &&
    (body.revision === null || (typeof body.revision === "string" && revisionPattern.test(body.revision)))) {
    const preferences = workspaceThemePreferencesSchema.optional().safeParse(body.preferences);
    if (!preferences.success) throw new HttpError(400, "主题自定义设置无效");
    const next = store.activate(body.revision, body.preset, body.themeKey, preferences.data);
    if (!next) throw new HttpError(409, "主题已更改、已移除，或不支持此自定义设置。请重试");
    return sendJson(response, 200, next);
  }
  throw new HttpError(400, "无效的工作区设置请求");
}
