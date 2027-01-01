import type { IncomingMessage, ServerResponse } from "node:http";
import { handlePlatformApi } from "./platform-api.ts";
import { appUiScope, acknowledgeAppUi, claimAgentAppReload } from "../core/apps/ui-navigation.ts";
import { isAppUiCloseStatus, isAppUiReloadStatus, isAppUiViewState } from "../shared/app-ui-navigation.ts";
import { inProjectAgent } from "../core/project-agents.ts";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { resolveExtensionPanelAsset } from "../core/extension-assets.ts";
import { discoverApps, resolveApp, setAppAvailable, findAppPackage, prepareAppSettings, applyAppSettings, type AppSettingsPatch } from "../core/apps/registry.ts";
import { appIconPng } from "../core/apps/launch-icon.ts";
import { resolveExtensionPanelEntry, resolveExtensionRuntimeEntry } from "../core/extension-assets.ts";
import { runExtensionConfigPanelProcess } from "../core/extension-config-panel.ts";
import { isSettingsRecord } from "../core/extension-settings.ts";
import { AppConnectionBusy, AppUnavailable, appMcp, notifyApp, notifyAppWork, appView, closeAppConnection, disconnectAppUi, getAppAssetCapability, getAppConnection, getAppConnectionById, getViewLease, invalidateAppConnections, openAppConnection, subscribeApp, runAppOperation } from "../core/apps/service.ts";
import { startExtensionWork, readExtensionWork, cancelExtensionWork, captureExtensionOrigin, releaseExtensionOrigin, ExtensionAgentRequestError } from "../core/extension-ai.ts";
import { callExtensionServerApi, callExtensionHttpApi } from "./extension-server-api.ts";
import { appVisibleMcpTool } from "../shared/mcp-policy.ts";
import { appDiagnostics, reloadAppInstance, setAppMcpOperation } from "../core/apps/service.ts";
import { consumeFileHandoff, createFileHandoff, fileHandoffTargets, openFileHandoff, releaseFileHandoff } from "../core/apps/file-handoffs.ts";
import { readAppLauncherPreferences, updateAppLauncherPreferences } from "../core/apps/launcher.ts";
import { createRequestLifetime, extensionPreparationTimeoutMs, resolveExtensionRequestTimeout } from "./request-lifecycle.ts";
import { appViewHttpRoute } from "./extension-http-routes.ts";
import { handleDocumentPreview } from "./document-preview-api.ts";
import { currentRequestIdentity } from "../core/request-identity.ts";
import { HttpError } from "./http.ts";
import { ExecutionPolicyError } from "../core/execution-policy.ts";
import { AppPreparationBlocked } from "../core/extension-preparation-events.ts";
import { appCatalogChanges } from "../core/apps/catalog-changes.ts";
import { isBundledInstallation } from "../core/builtin-trust.ts";

export type AppPackageChange = { projectDir: string; packageId: string; path: string; scope: "project" | "global"; backgroundOnly?: boolean };

export async function handleAppApi(options: {
  request: IncomingMessage; response: ServerResponse; url: URL;
  findProject: (id: string) => { id: string; path: string } | undefined;
  readBody: (request: IncomingMessage) => Promise<Record<string, unknown>>;
  readAvailableModels?: (projectDir: string) => Promise<{ modelList: { id: string; name: string; provider: string }[]; defaultModel: { provider: string; modelId: string } | null }>;
  onAppStopping?: (change: AppPackageChange) => Promise<void>;
  onAppsChanged?: (change?: AppPackageChange) => Promise<void>;
  onResourcesChanged?: (project: { id: string; path: string }) => Promise<void>;
}): Promise<boolean> {
  const { request, response, url } = options;
  if (!url.pathname.startsWith("/api/apps/")) return false;
  if (await handlePlatformApi(options)) return true;
  const acceptsGzip = (() => {
    const value = request.headers["accept-encoding"];
    const header = Array.isArray(value) ? value.join(",") : value ?? "";
    const match = header.match(/(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*([0-9.]+))?/i);
    return Boolean(match && Number(match[1] ?? "1") > 0);
  })();
  const json = (status: number, value: unknown) => {
    const body = Buffer.from(JSON.stringify(value), "utf8");
    const compressed = acceptsGzip && body.length >= 1024 ? gzipSync(body, { level: 6 }) : undefined;
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Vary": "Accept-Encoding",
      ...(compressed ? { "Content-Encoding": "gzip", "Content-Length": compressed.length } : { "Content-Length": body.length }) });
    response.end(compressed ?? body);
  };
  const sendAsset = (body: Buffer, contentType: string, headers: Record<string, string>) => {
    const compressible = /^(text\/|application\/(?:javascript|json|xml))/.test(contentType);
    const compressed = compressible && acceptsGzip && body.length >= 1024 ? gzipSync(body, { level: 6 }) : undefined;
    response.writeHead(200, { ...headers, "Content-Type": contentType, "Vary": "Accept-Encoding",
      ...(compressed ? { "Content-Encoding": "gzip", "Content-Length": compressed.length } : { "Content-Length": body.length }) });
    response.end(compressed ?? body);
  };
  let admitted = false;
  // Safari does not consistently include ws/wss in connect-src 'self'. Keep
  // socket access on this exact public host, including reverse-proxy HTTPS.
  try {
    if (await handleDocumentPreview(options)) return true;
    if (url.pathname === "/api/apps/ui-navigation" && request.method === "POST") {
      const body = await options.readBody(request);
      const project = options.findProject(typeof body.projectId === "string" ? body.projectId : "");
      const status = body.status, view = body.view;
      if (!project || typeof body.agentId !== "string" || typeof body.sessionId !== "string" || typeof body.requestId !== "string"
        || body.instanceId !== undefined && typeof body.instanceId !== "string" || body.error !== undefined && typeof body.error !== "string"
        || status !== undefined && !isAppUiCloseStatus(status) && !isAppUiReloadStatus(status) || view !== undefined && !isAppUiViewState(view)) {
        json(400, { error: "App 界面回执参数不正确" }); return true;
      }
      const accepted = inProjectAgent(project.path, body.agentId, () => {
        const scope = appUiScope(body.sessionId as string, body.clientId);
        if (!scope) throw new HttpError(400, "App 界面回执缺少有效的界面来源");
        return acknowledgeAppUi(scope, { requestId: body.requestId as string, instanceId: body.instanceId as string | undefined,
          status, view, error: body.error as string | undefined });
      });
      json(accepted ? 200 : 409, { accepted }); return true;
    }
    const publicHost = new URL(`http://${request.headers.host ?? "localhost"}`).host;
    const connectSources = `'self' ws://${publicHost} wss://${publicHost}`;
    const http = url.pathname.match(appViewHttpRoute);
    if (http) {
      response.setHeader("Access-Control-Allow-Origin", "*");
      const connection = getAppConnectionById(http[1]!);
      if (connection.ownerSessionId !== currentRequestIdentity()?.ownerSessionId
        || options.findProject(connection.projectId)?.path !== connection.projectDir) {
        json(404, { error: "Project not found" }); return true;
      }
      const definition = connection.view.definition;
      const apiId = decodeURIComponent(http[2]!);
      admitted = true;
      const lifetime = createRequestLifetime(request, response);
      try {
        await runAppOperation(connection.token, "http", lifetime.signal, async done => {
          try {
            const signal = AbortSignal.any([connection.controller.signal, lifetime.signal]);
            const sharedPath = url.searchParams.get("path");
            if ((request.method === "GET" || request.method === "HEAD") && apiId === "files" && (http[3] ?? "/") === "/"
              && url.searchParams.get("operation") === "download" && sharedPath && /^pinory-share:\/\//i.test(sharedPath)
              && connection.packageId === "pinory-files"
              && isBundledInstallation("app", connection.packageId, connection.installedPath)) {
              const { sendFilesAppSharedDownload } = await import("./app-binary-file-api.ts");
              await sendFilesAppSharedDownload({ request, response, connection, path: sharedPath,
                inline: url.searchParams.get("inline") === "1", signal, lifetime });
            } else await callExtensionHttpApi({ projectDir: connection.projectDir, extensionKind: "app", extensionId: connection.packageId,
              appConnectionId: connection.id,
              apiId, request, response, url, businessPath: http[3] ?? "/", signal,
              resetTimeout: lifetime.resetTimeout,
              boundary: { dataScopes: definition.dataScopes },
              onResourcesChanged: () => options.onResourcesChanged?.({ id: connection.projectId, path: connection.projectDir }) ?? Promise.resolve() });
            done(response.statusCode >= 400 ? "failed" : "succeeded");
          } catch (error) { done(lifetime.signal.aborted || connection.controller.signal.aborted ? "cancelled" : "failed"); throw error; }
        });
      } catch (error) {
        if (!lifetime.timedOut) throw error;
        if (!response.headersSent && !response.destroyed) json(504, { error: "App request timed out" });
        else if (!response.destroyed) response.destroy();
      } finally { lifetime.dispose(); }
      return true;
    }
    const cachedAsset = url.pathname.match(/^\/api\/apps\/assets\/([A-Za-z0-9_-]{32,64})\/(.*)$/);
    if (cachedAsset && request.method === "GET") {
      const capability = getAppAssetCapability(cachedAsset[1]!);
      const asset = decodeURIComponent(cachedAsset[2]!);
      if (asset && (asset.split(/[\\/]/).includes("..") || asset.startsWith("/") || asset.includes("\\"))) throw new HttpError(400, "Invalid App asset path");
      const { body, contentType } = (() => {
        try {
          const file = asset ? resolveExtensionPanelAsset(capability.installedPath, capability.entry, asset)
            : { filePath: resolveExtensionPanelEntry(capability.installedPath, capability.entry).entryPath, contentType: "text/html; charset=utf-8" };
          return { body: capability.version.read(file.filePath), contentType: file.contentType };
        } catch { throw new AppUnavailable("App asset changed or unavailable"); }
      })();
      const cacheControl = asset && !/\.html?$/i.test(asset) ? "private, max-age=31536000, immutable" : "no-store";
      const commonHeaders = { "Cache-Control": cacheControl, "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer", "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Encoding",
        "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; font-src 'self'; connect-src ${connectSources}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-downloads` };
      sendAsset(body, contentType, commonHeaders); return true;
    }
    const view = url.pathname.match(/^\/api\/apps\/view\/([a-zA-Z0-9-]+)\/(.*)$/);
    if (view && request.method === "GET") {
      const current = appView(view[1]!);
      if (!current.resource || !("entryPath" in current)) throw new HttpError(404, "App entry is unavailable");
      const asset = decodeURIComponent(view[2]!);
      if (asset && (asset.split(/[\\/]/).includes("..") || asset.startsWith("/") || asset.includes("\\"))) throw new HttpError(400, "Invalid App asset path");
      const file = asset ? resolveExtensionPanelAsset(current.resource.path, current.definition.entry, asset)
        : { filePath: current.entryPath, contentType: "text/html; charset=utf-8" };
      const commonHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer", "Access-Control-Allow-Origin": "*",
        "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; font-src 'self'; connect-src ${connectSources}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-downloads` };
      sendAsset(readFileSync(file.filePath), file.contentType, commonHeaders); return true;
    }
    if (url.pathname === "/api/apps/icon" && request.method === "GET") {
      const project = options.findProject(url.searchParams.get("projectId") ?? "");
      if (project) {
        try {
          const { definition, resource } = resolveApp(project.path, url.searchParams.get("key") ?? "");
          if (definition.iconRevision && definition.iconRevision === url.searchParams.get("v")) {
            const png = await appIconPng(resource.path, definition, 128);
            response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=86400",
              "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" });
            response.end(png); return true;
          }
        } catch { /* The launcher uses its local fallback for unavailable artwork. */ }
      }
      json(404, { error: "App icon unavailable" }); return true;
    }
    if (url.pathname === "/api/apps/catalog" && request.method === "GET") {
      const project = options.findProject(url.searchParams.get("projectId") ?? "");
      if (!project) { json(404, { error: "Project not found" }); return true; }
      const apps = discoverApps(project.path), revision = appCatalogChanges.revision(project.path);
      try { json(200, { apps, revision, launcher: readAppLauncherPreferences(project.path) }); }
      catch (error) {
        console.error(`[Pinory] App launcher preferences failed for ${project.path}`, error);
        json(200, { apps, revision, launcherError: "常用应用设置读取失败" });
      }
      return true;
    }
    if (url.pathname === "/api/apps/config-panel" && request.method === "GET") {
      const project = options.findProject(url.searchParams.get("projectId") ?? "");
      if (!project) { json(404, { error: "Project not found" }); return true; }
      const resource = findAppPackage(project.path, url.searchParams.get("packageId") ?? "");
      const panel = resource.manifest.configPanel;
      if (resource.error) throw new HttpError(404, "应用配置面板不可用");
      if (!panel) throw new HttpError(404, "应用没有声明配置面板");
      const { entryPath } = resolveExtensionPanelEntry(resource.path, panel.entry);
      const context = JSON.stringify({ kind: "app", projectId: project.id, packageId: resource.manifest.id,
        scope: resource.scope === "project" ? "project" : url.searchParams.get("scope") === "global" ? "global" : "project",
        rpcUrl: "/api/apps/config-panel/rpc", settingsUrl: "/api/apps/settings" }).replace(/</g, "\\u003c");
      const html = readFileSync(entryPath, "utf8");
      const base = `/api/apps/config-panel/${encodeURIComponent(project.id)}/${encodeURIComponent(resource.manifest.id)}/`;
      const script = `<base href="${base}"><script>window.__PINORY_CONFIG_CONTEXT__=Object.freeze(${context});</script>`;
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      const withContext = html.replace(/(<head(?:\s[^>]*)?>)/i, `$1${script}`);
      response.end(withContext === html ? script + html : withContext);
      return true;
    }
    const configAsset = url.pathname.match(/^\/api\/apps\/config-panel\/([^/]+)\/([^/]+)\/(.+)$/);
    if (configAsset && request.method === "GET") {
      const project = options.findProject(decodeURIComponent(configAsset[1]!));
      if (!project) { json(404, { error: "Project not found" }); return true; }
      const resource = findAppPackage(project.path, decodeURIComponent(configAsset[2]!));
      if (resource.error) throw new HttpError(404, "应用配置面板不可用");
      if (!resource.manifest.configPanel) throw new HttpError(404, "应用没有声明配置面板");
      const asset = decodeURIComponent(configAsset[3]!);
      if (asset.split(/[\\/]/).includes("..")) throw new HttpError(400, "Invalid config panel asset path");
      const file = resolveExtensionPanelAsset(resource.path, resource.manifest.configPanel.entry, asset);
      response.writeHead(200, { "Content-Type": file.contentType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(readFileSync(file.filePath)); return true;
    }
    const token = typeof request.headers["x-pinory-app-connection"] === "string" ? request.headers["x-pinory-app-connection"] : "";
    if (url.pathname === "/api/apps/events" && request.method === "GET") {
      // Subscribing may immediately replay an in-progress or failed install.
      response.setHeader("Content-Type", "text/event-stream");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Connection", "keep-alive");
      response.setHeader("X-Accel-Buffering", "no");
      const stop = subscribeApp(token, event => {
        if (!response.destroyed) response.write(`data: ${JSON.stringify(event)}\n\n`);
        if (event.type === "invalidated") response.end();
      });
      response.write(": connected\n\n");
      const keepalive = setInterval(() => {
        try { getViewLease(token); if (!response.destroyed) response.write(": keepalive\n\n"); }
        catch { closeAppConnection(token); response.end(); }
      }, 25_000); keepalive.unref();
      response.on("close", () => { stop(); clearInterval(keepalive); disconnectAppUi(token); });
      return true;
    }
    if (request.method !== "POST") { json(405, { error: "Method not allowed" }); return true; }
    const body = await options.readBody(request);
    if (url.pathname === "/api/apps/launcher") {
      const project = options.findProject(String(body.projectId ?? ""));
      if (!project) { json(404, { error: "Project not found" }); return true; }
      json(200, { launcher: updateAppLauncherPreferences(project.path, body.changes) });
      return true;
    }
    if (["/api/apps/rpc", "/api/apps/diagnostics", "/api/apps/reload", "/api/apps/file-handoff", "/api/apps/mcp", "/api/apps/ui", "/api/apps/agent"].includes(url.pathname)) {
      getAppConnection(token);
      admitted = true;
    }
    if (url.pathname === "/api/apps/settings" || url.pathname === "/api/apps/config-panel/rpc") {
      const project = options.findProject(String(body.projectId ?? ""));
      if (!project) { json(404, { error: "Project not found" }); return true; }
      if (url.pathname.endsWith("/settings")) {
        if (!Array.isArray(body.patches) || body.patches.length > 128 || body.patches.some(patch => !isSettingsRecord(patch))) throw new HttpError(400, "Invalid App settings patches");
        const settings = prepareAppSettings(project.path, body.patches as AppSettingsPatch[]);
        const changes = (body.patches as AppSettingsPatch[]).map(patch => ({ projectDir: project.path, packageId: patch.packageId, path: findAppPackage(project.path, patch.packageId).path, scope: patch.scope,
          backgroundOnly: patch.enabled === undefined && patch.config === undefined && patch.backgroundEnabled !== undefined }));
        for (const change of changes) await options.onAppStopping?.(change);
        applyAppSettings(settings);
        for (const change of changes) if (!change.backgroundOnly) invalidateAppConnections(change.packageId, change.scope === "global" ? undefined : project.path);
        for (const change of changes) await options.onAppsChanged?.(change);
        json(200, { apps: discoverApps(project.path) });
      } else {
        const resource = findAppPackage(project.path, String(body.packageId ?? ""));
        const panel = resource.manifest.configPanel;
        if (resource.error) throw new HttpError(404, "应用配置面板不可用");
        if (!panel?.rpcEntry) throw new HttpError(400, "应用配置面板没有声明 RPC 入口");
        if (typeof body.method !== "string" || !isSettingsRecord(body.payload)) throw new HttpError(400, "Invalid config panel RPC");
        const scope = body.scope ?? "project";
        if (scope !== "project" && scope !== "global") throw new HttpError(400, "Invalid config panel scope");
        if (scope === "global" && resource.scope === "project") throw new HttpError(400, "项目应用只能使用项目设置");
        const { entryPath } = resolveExtensionRuntimeEntry(resource.path, panel.rpcEntry);
        const output = await runExtensionConfigPanelProcess({ projectDir: project.path, entryPath, packageDir: resource.path, panel, kind: "app", id: resource.manifest.id,
          dataScopes: resource.manifest.dataScopes, installationScope: resource.scope,
          input: { method: body.method, payload: body.payload, scope, projectDir: project.path, appDir: resource.path, extensionDir: resource.path,
            config: discoverApps(project.path).find(app => app.packageId === resource.manifest.id)?.config[scope === "global" ? "globalEffective" : "effective"] } });
        json(200, output.trim() ? JSON.parse(output) : { status: "success" });
      }
      return true;
    }
    if (url.pathname === "/api/apps/open" || url.pathname === "/api/apps/availability") {
      const project = options.findProject(String(body.projectId ?? ""));
      if (!project) { json(404, { error: "Project not found" }); return true; }
      if (url.pathname.endsWith("/open")) {
        const opened = openAppConnection(project.path, project.id, String(body.key ?? ""), typeof body.resumeToken === "string" ? body.resumeToken : undefined,
          { includeStartup: body.includeStartup === true && !body.resumeToken });
        try {
          json(200, opened);
        } catch (error) { closeAppConnection(opened.token); throw error; }
      }
      else {
        if (typeof body.enabled !== "boolean" || !["project", "global"].includes(String(body.scope))) throw new HttpError(400, "Invalid App availability settings");
        const packageId = discoverApps(project.path).find(app => app.key === body.key)?.packageId;
        if (!packageId) throw new HttpError(404, "App not found");
        const change: AppPackageChange = { projectDir: project.path, packageId, path: findAppPackage(project.path, packageId).path, scope: body.scope as "project" | "global" };
        await options.onAppStopping?.(change);
        setAppAvailable(project.path, String(body.key), body.enabled, body.scope as "project" | "global");
        const app = discoverApps(project.path).find(item => item.key === body.key)!;
        invalidateAppConnections(app.packageId, body.scope === "global" ? undefined : project.path);
        await options.onAppsChanged?.(change);
        json(200, { apps: discoverApps(project.path) });
      }
    } else if (url.pathname === "/api/apps/close") {
      if(currentRequestIdentity()?.access?.delivery)getAppConnection(token);
      // A normal UI close keeps a successfully-started MCP lease warm. The
      // server-side default remains eager cleanup for invalidation and tests.
      closeAppConnection(token, { keepWarm: body.keepWarm === true }); json(200, { ok: true });
    }
    else if (url.pathname === "/api/apps/rpc") {
      const connection = getAppConnection(token);
      if (typeof body.apiId !== "string" || !isSettingsRecord(body.body)) throw new HttpError(400, "Invalid App RPC request");
      let result;
      try {
        result = await callExtensionServerApi({ projectDir: connection.projectDir, extensionId: connection.packageId,
          extensionKind: "app", apiId: body.apiId, body: body.body, signal: connection.controller.signal,
          boundary: { dataScopes: connection.view.definition.dataScopes },
          validate: () => { getAppConnection(token); } });
      } catch (error) {
        if (connection.controller.signal.aborted) throw new HttpError(400, "操作已取消，结果尚未确认");
        throw error;
      }
      getAppConnection(token);
      json(200, { result });
    }
    else if (url.pathname === "/api/apps/diagnostics") { const connection = getAppConnection(token); json(200, appDiagnostics(connection.projectDir, connection.id)); }
    else if (url.pathname === "/api/apps/reload") {
      const connection = getAppConnection(token);
      const discardDirty = body.discardDirty === true;
      const initiatingSessionId = body.origin === undefined ? undefined : claimAgentAppReload(connection, body.origin);
      if (body.origin !== undefined && !initiatingSessionId)
        throw new HttpError(409, "App 重载请求已失效或与发起窗口不匹配");
      json(200, await reloadAppInstance(connection.projectDir, connection.id, discardDirty, initiatingSessionId));
    }
    else if (url.pathname === "/api/apps/file-handoff") {
      const connection = getAppConnection(token);
      const source = connection.view.definition;
      const origin = body.origin;
      if (body.action === "targets") {
        if (origin !== "project" && origin !== "outside") throw new HttpError(400, "Invalid file origin");
        json(200, { targets: fileHandoffTargets({ projectDir: connection.projectDir, source, origin }) });
      } else if (body.action === "open") {
        if (origin !== "project" && origin !== "outside") throw new HttpError(400, "Invalid file origin");
        if (typeof body.targetKey !== "string" || typeof body.name !== "string"
          || body.mimeType !== undefined && typeof body.mimeType !== "string"
          || body.path !== undefined && typeof body.path !== "string"
          || body.contentBase64 !== undefined && typeof body.contentBase64 !== "string") throw new HttpError(400, "Invalid file handoff request");
        const created = await createFileHandoff({ projectDir: connection.projectDir, source, sourceInstanceId: connection.instanceId,
          targetKey: body.targetKey, origin, name: body.name, mimeType: body.mimeType as string | undefined,
          path: body.path as string | undefined, contentBase64: body.contentBase64 as string | undefined,
          signal: connection.controller.signal });
        const opened = openFileHandoff(created.id, connection.instanceId, connection.projectDir);
        json(200, { targetKey: opened.targetKey, handoffId: opened.handoffId, name: created.name, mimeType: created.mimeType, size: created.size });
      } else if (body.action === "release") {
        if (typeof body.handoffId !== "string") throw new HttpError(400, "Missing file handoff");
        releaseFileHandoff(body.handoffId, connection.instanceId, connection.projectDir);
        json(200, {});
      } else if (body.action === "receive") {
        if (typeof body.handoffId !== "string") throw new HttpError(400, "Missing file handoff");
        json(200, { file: consumeFileHandoff(body.handoffId, source, connection.projectDir) });
      } else throw new HttpError(400, "Unsupported file handoff operation");
    }
    else if (url.pathname === "/api/apps/mcp") {
      const initial = getAppConnection(token);
      const serverName = initial.view.definition.server;
      const serverConfig = serverName ? initial.view.resource.manifest.mcp?.servers[serverName] : undefined;
      const params = isSettingsRecord(body.params) ? body.params : {};
      const toolTimeout = typeof params.name === "string" ? serverConfig?.toolTimeouts?.[params.name] : undefined;
      // Isolated App startup and resource reads can include project-mount I/O.
      // Share the configured request deadline instead of imposing a shorter
      // host-only timeout that cancels and may retire a slow Worker.
      const timeout = resolveExtensionRequestTimeout({ method: typeof body.method === "string" ? body.method : "",
        requestTimeoutMs: serverConfig?.requestTimeoutMs, toolTimeoutMs: toolTimeout });
      const lifetime = createRequestLifetime(request, response, extensionPreparationTimeoutMs);
      let prepared = false;
      const method = typeof body.method === "string" ? body.method : "unknown";
      setAppMcpOperation(token, method, "pending");
      try {
        await runAppOperation(token, "mcp", lifetime.signal, async done => {
          try {
            const connection = getAppConnection(token), client = await appMcp(token, lifetime.signal);
            // Installation and negotiation have their own bounded preparation
            // phase. A small business deadline must not kill a healthy startup.
            lifetime.resetTimeout(timeout); prepared = true;
            const signal = AbortSignal.any([connection.controller.signal, lifetime.signal]);
            if (!isSettingsRecord(body.params)) throw new HttpError(400, "Invalid MCP params");
            const params = body.params;
            const progressToken = (params._meta as Record<string, unknown> | undefined)?.progressToken;
            if (progressToken !== undefined && typeof progressToken !== "string" && typeof progressToken !== "number") throw new HttpError(400, "Invalid progress token");
            const onprogress = progressToken === undefined ? undefined : (progress: import("@modelcontextprotocol/sdk/types.js").Progress) => notifyApp(connection, { type: "notification", notification: { method: "notifications/progress", params: { ...progress, progressToken } } });
            const toolCallTimeout = timeout;
            if (body.method === "tools/call") { const tool = (await client.listTools({ signal, timeout: toolCallTimeout })).find(tool => tool.name === params.name); if (!tool || !appVisibleMcpTool(tool)) throw new HttpError(404, "MCP tool is unavailable to this App UI"); }
            const result = body.method === "tools/list" ? { tools: (await client.listTools({ signal, timeout })).filter(appVisibleMcpTool) }
              : body.method === "tools/call" && typeof params.name === "string" ? await client.callTool({ name: params.name, arguments: params.arguments as Record<string, unknown> | undefined }, {signal, onprogress, timeout: toolCallTimeout})
              : body.method === "ping" ? {}
              : body.method === "resources/list" ? await client.listResources!({ signal, timeout })
              : body.method === "resources/read" && typeof params.uri === "string" ? await client.readResource!({uri: params.uri}, {signal, timeout})
              : undefined;
            if (result === undefined) throw new HttpError(400, "Unsupported MCP operation"); getAppConnection(token);
            setAppMcpOperation(token, method, (result as { isError?: boolean }).isError ? "failed" : "succeeded");
            done((result as { isError?: boolean }).isError ? "failed" : "succeeded");
            json(200, result);
          } catch (error) { setAppMcpOperation(token, method, lifetime.signal.aborted ? "cancelled" : "failed", error); done(lifetime.signal.aborted ? "cancelled" : "failed"); throw error; }
        });
      } catch (error) {
        setAppMcpOperation(token, method, lifetime.signal.aborted ? "cancelled" : "failed", error);
        if (!lifetime.timedOut) throw error;
        if (!response.headersSent && !response.destroyed) json(504, { error: prepared ? "App MCP request timed out" : "App MCP preparation timed out" });
        else if (!response.destroyed) response.destroy();
      } finally { lifetime.dispose(); }
    } else if (url.pathname === "/api/apps/ui") {
      const connection = getAppConnection(token);
      if (body.tools !== undefined) {
        if (!Array.isArray(body.tools) || body.tools.length > 64 || body.tools.some(tool => !isSettingsRecord(tool) || typeof tool.name !== "string" || !isSettingsRecord(tool.inputSchema))) throw new HttpError(400, "Invalid UI tools");
        connection.uiTools = body.tools;
      }
      if (body.context !== undefined) { if (!isSettingsRecord(body.context)) throw new HttpError(400, "Invalid UI context"); connection.context = structuredClone(body.context); }
      if (typeof body.requestId === "string") { const call = connection.calls.get(body.requestId); if (!call) throw new HttpError(404, "UI request unavailable");
        if (typeof body.error === "string") call.reject(new Error(body.error)); else call.resolve(body.result); }
      json(200, {ok: true});
    } else if (url.pathname === "/api/apps/agent") {
      const connection = getAppConnection(token);
      const caller=currentRequestIdentity();
      if (body.listProjectModels === true) {
        if (caller?.access?.delivery) throw new HttpError(403, "Model selection unavailable");
        if (!options.readAvailableModels) throw new HttpError(503, "Project models unavailable");
        const { modelList, defaultModel } = await options.readAvailableModels(connection.projectDir);
        const { readModelsConfig } = await import("../core/model-config.ts");
        const images = readModelsConfig(connection.projectDir).capabilityModels.imageGeneration;
        // Only public identifiers and labels cross the app boundary.
        json(200, { models: modelList.map(({ provider, id, name }) => ({ provider, modelId: id, label: name || id })),
          defaultModel, imageModel: images.defaultModel || null,
          imageModels: images.models.map(({ provider, id, name }) => ({ provider: provider || "custom", modelId: id, label: name || id })) });
        return true;
      }
      if (caller?.access?.delivery && (body.model !== undefined || body.imageModel !== undefined)) throw new HttpError(403, "Model selection unavailable");
      if(caller?.access?.delivery && (body.capture===true ||
        (typeof body.originId!=="string" && typeof body.requestId!=="string" && body.release!==true))){
        body.session={mode:"app",key:`app:${caller.userId}:${connection.view.definition.id}`};
        delete body.agentId;delete body.sessionId;delete body.createSession;
        body.tools=false;
      }
      const owner = { projectDir: connection.projectDir, extensionKind: "app" as const, extensionId: connection.packageId, instanceId: connection.id };
      const agentOptions = { imageModel: body.imageModel as string | undefined, model: body.model as import("../../resources/extension-runtime/agent-contract.ts").AgentRequestOptions["model"], agentId: body.agentId as string | undefined, session: body.session as import("../../resources/extension-runtime/agent-contract.ts").AgentSessionTarget | undefined,
        output: body.output as "full" | "text" | "final" | undefined, tools: body.tools as false | string[] | undefined };
      if (body.capture === true) {
        json(200, captureExtensionOrigin({ ...owner, ...agentOptions, sessionId: body.sessionId as string | undefined, createSession: body.createSession as boolean | undefined, context: body.context === undefined ? connection.context : body.context }));
      } else if (body.release === true) {
        if (typeof body.originId !== "string") throw new HttpError(400, "Missing Agent origin");
        releaseExtensionOrigin(owner, body.originId); json(200, {ok: true});
      } else if (typeof body.requestId === "string") {
        const work = readExtensionWork(connection.projectDir, body.requestId);
        if (work.instanceId !== connection.id) throw new HttpError(400, "Agent request unavailable");
        json(200, body.cancel ? await cancelExtensionWork(connection.projectDir, body.requestId) : work);
      } else {
        if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 100_000 || body.sessionId !== undefined && typeof body.sessionId !== "string") throw new HttpError(400, "Invalid Agent message");
        if (body.originId !== undefined && body.context !== undefined) throw new HttpError(400, "A captured Agent origin cannot be retargeted");
        json(202, startExtensionWork({ ...owner, ...agentOptions, originId: body.originId as string | undefined, sessionId: body.sessionId as string | undefined,
          createSession: body.createSession as boolean | undefined, text: body.text, context: body.originId === undefined ? (body.context === undefined ? connection.context : body.context) : undefined }, work => notifyAppWork(connection, work)));
      }
    } else json(404, { error: "Unknown App route" });

  } catch (error) {
    if (response.destroyed) return true;
    if (response.headersSent) response.end();
    else if (error instanceof AppPreparationBlocked) json(409, { code: "APP_PREPARATION_FAILED", error: error.message });
    else if (error instanceof HttpError && error.statusCode < 500) json(error.statusCode, { error: error.message });
    else if (error instanceof ExtensionAgentRequestError) json(error.statusCode, { error: error.message });
    else if (error instanceof ExecutionPolicyError) json(400, { error: error.message });
    else if (error instanceof AppUnavailable || error instanceof AppConnectionBusy) json(error instanceof AppUnavailable ? 410 : 409, { error: error.message,
      ...(error instanceof AppUnavailable && !admitted ? { code: "APP_CONNECTION_UNAVAILABLE" } : {}) });
    else {
      console.error(`[Pinory] App API failed for ${request.method} ${url.pathname}`, error);
      json(500, { error: "服务器内部错误" });
    }
  }
  return true;
}
