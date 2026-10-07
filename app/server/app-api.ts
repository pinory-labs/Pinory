import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { resolveExtensionPanelAsset } from "../core/extension-assets.ts";
import { discoverApps, setAppAvailable, findAppPackage, prepareAppSettings, applyAppSettings, type AppSettingsPatch } from "../core/apps/registry.ts";
import { resolveExtensionPanelEntry, resolveExtensionRuntimeEntry } from "../core/extension-assets.ts";
import { runExtensionConfigPanelProcess } from "../core/extension-config-panel.ts";
import { extensionDataRoot } from "../core/execution-policy.ts";
import { agentDir } from "../core/paths.ts";
import { isSettingsRecord } from "../core/extension-settings.ts";
import { removePathTransaction } from "../core/plugin-transaction.ts";
import { AppUnavailable, appOperation, appView, closeAppConnection, getAppConnection, getAppConnectionById, invalidateAppConnections, openAppConnection, subscribeApp } from "../core/apps/service.ts";
import { AppConflict } from "../core/apps/store.ts";
import { callExtensionServerApi, callExtensionHttpApi } from "./extension-server-api.ts";

export type AppPackageChange = { projectDir: string; packageId: string; path: string; scope: "project" | "global" };

export async function handleAppApi(options: {
  request: IncomingMessage; response: ServerResponse; url: URL;
  findProject: (id: string) => { id: string; path: string } | undefined;
  readBody: (request: IncomingMessage) => Promise<Record<string, unknown>>;
  onAppStopping?: (change: AppPackageChange) => Promise<void>;
  onAppsChanged?: (change?: AppPackageChange) => Promise<void>;
  onResourcesChanged?: (project: { id: string; path: string }) => Promise<void>;
}): Promise<boolean> {
  const { request, response, url } = options;
  if (!url.pathname.startsWith("/api/apps/")) return false;
  const json = (status: number, value: unknown) => { response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); response.end(JSON.stringify(value)); };
  try {
    const http = url.pathname.match(/^\/api\/apps\/view\/([^/]+)\/_api\/([^/]+)$/);
    if (http) {
      response.setHeader("Access-Control-Allow-Origin", "*");
      const connection = getAppConnectionById(http[1]!);
      const definition = appView(connection.id).definition;
      await callExtensionHttpApi({ projectDir: connection.projectDir, extensionKind: "app", extensionId: connection.packageId,
        apiId: decodeURIComponent(http[2]!), request, response, url,
        signal: connection.controller.signal,
        boundary: definition,
        onResourcesChanged: () => options.onResourcesChanged?.({ id: connection.projectId, path: connection.projectDir }) ?? Promise.resolve() });
      return true;
    }
    const view = url.pathname.match(/^\/api\/apps\/view\/([a-zA-Z0-9-]+)\/(.*)$/);
    if (view && request.method === "GET") {
      const current = appView(view[1]!);
      if (!current.resource || !("entryPath" in current)) throw new Error("App entry is unavailable");
      const asset = decodeURIComponent(view[2]!);
      if (asset && (asset.split(/[\\/]/).includes("..") || asset.startsWith("/") || asset.includes("\\"))) throw new Error("Invalid App asset path");
      const file = asset ? resolveExtensionPanelAsset(current.resource.path, current.definition.entry, asset)
        : { filePath: current.entryPath, contentType: "text/html; charset=utf-8" };
      response.writeHead(200, { "Content-Type": file.contentType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer", "Access-Control-Allow-Origin": "*",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-downloads" });
      response.end(readFileSync(file.filePath)); return true;
    }
    if (url.pathname === "/api/apps/catalog" && request.method === "GET") {
      const project = options.findProject(url.searchParams.get("projectId") ?? "");
      if (!project) { json(404, { error: "Project not found" }); return true; }
      json(200, { apps: discoverApps(project.path) }); return true;
    }
    if (url.pathname === "/api/apps/config-panel" && request.method === "GET") {
      const project = options.findProject(url.searchParams.get("projectId") ?? "");
      if (!project) { json(404, { error: "Project not found" }); return true; }
      const resource = findAppPackage(project.path, url.searchParams.get("packageId") ?? "");
      const panel = resource.manifest.configPanel;
      if (!panel || resource.error) throw new Error(resource.error ?? "应用没有声明配置面板");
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
      if (resource.error || !resource.manifest.configPanel) throw new Error(resource.error ?? "应用没有声明配置面板");
      const asset = decodeURIComponent(configAsset[3]!);
      if (asset.split(/[\\/]/).includes("..")) throw new Error("Invalid config panel asset path");
      const file = resolveExtensionPanelAsset(resource.path, resource.manifest.configPanel.entry, asset);
      response.writeHead(200, { "Content-Type": file.contentType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(readFileSync(file.filePath)); return true;
    }
    const token = typeof request.headers["x-pinory-app-connection"] === "string" ? request.headers["x-pinory-app-connection"] : "";
    if (url.pathname === "/api/apps/events" && request.method === "GET") {
      const stop = subscribeApp(token, event => {
        if (!response.destroyed) response.write(`data: ${JSON.stringify(event)}\n\n`);
        if (event.type === "invalidated") response.end();
      });
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      response.write(": connected\n\n");
      const keepalive = setInterval(() => {
        try { getAppConnection(token); if (!response.destroyed) response.write(": keepalive\n\n"); }
        catch { closeAppConnection(token); response.end(); }
      }, 25_000); keepalive.unref();
      response.on("close", () => { stop(); clearInterval(keepalive); closeAppConnection(token); });
      return true;
    }
    if (request.method !== "POST") { json(405, { error: "Method not allowed" }); return true; }
    const body = await options.readBody(request);
    if (url.pathname === "/api/apps/uninstall") {
      const project = options.findProject(String(body.projectId ?? ""));
      if (!project) { json(404, { error: "Project not found" }); return true; }
      const resource = findAppPackage(project.path, String(body.packageId ?? ""));
      if (resource.scope === "system") throw new Error("内置应用不能卸载");
      const change: AppPackageChange = { projectDir: project.path, packageId: resource.manifest.id, path: resource.path, scope: resource.scope };
      await removePathTransaction({ targetPath: resource.path,
        stopResources: async () => { invalidateAppConnections(resource.manifest.id, resource.scope === "global" ? undefined : project.path); await options.onAppStopping?.(change); },
        refresh: () => options.onAppsChanged?.(change), restoreAfterRollback: () => options.onAppsChanged?.(change) });
      json(200, { apps: discoverApps(project.path) }); return true;
    }
    if (url.pathname === "/api/apps/settings" || url.pathname === "/api/apps/config-panel/rpc") {
      const project = options.findProject(String(body.projectId ?? ""));
      if (!project) { json(404, { error: "Project not found" }); return true; }
      if (url.pathname.endsWith("/settings")) {
        if (!Array.isArray(body.patches) || body.patches.length > 128 || body.patches.some(patch => !isSettingsRecord(patch))) throw new Error("Invalid App settings patches");
        const settings = prepareAppSettings(project.path, body.patches as AppSettingsPatch[]);
        const changes = (body.patches as AppSettingsPatch[]).map(patch => ({ projectDir: project.path, packageId: patch.packageId, path: findAppPackage(project.path, patch.packageId).path, scope: patch.scope }));
        for (const change of changes) await options.onAppStopping?.(change);
        applyAppSettings(settings);
        for (const patch of body.patches as AppSettingsPatch[]) invalidateAppConnections(patch.packageId, patch.scope === "global" ? undefined : project.path);
        for (const change of changes) await options.onAppsChanged?.(change);
        json(200, { apps: discoverApps(project.path) });
      } else {
        const resource = findAppPackage(project.path, String(body.packageId ?? ""));
        const panel = resource.manifest.configPanel;
        if (resource.error || !panel?.rpcEntry) throw new Error(resource.error ?? "应用配置面板没有声明 RPC 入口");
        if (typeof body.method !== "string" || !isSettingsRecord(body.payload)) throw new Error("Invalid config panel RPC");
        const scope = body.scope ?? "project";
        if (scope !== "project" && scope !== "global") throw new Error("Invalid config panel scope");
        if (scope === "global" && resource.scope === "project") throw new Error("项目应用只能使用项目设置");
        const { entryPath } = resolveExtensionRuntimeEntry(resource.path, panel.rpcEntry);
        const dataDir = extensionDataRoot(project.path, resource.manifest.id, "app")!;
        const output = await runExtensionConfigPanelProcess({ projectDir: project.path, entryPath, panel, kind: "app", id: resource.manifest.id,
          directoryAccess: resource.manifest.directoryAccess, dataScopes: resource.manifest.dataScopes, installationScope: resource.scope,
          input: { method: body.method, payload: body.payload, scope, projectDir: project.path, appDir: resource.path, extensionDir: resource.path,
            dataDir, agentDir: resource.scope === "project" ? undefined : agentDir,
            config: discoverApps(project.path).find(app => app.packageId === resource.manifest.id)?.config[scope === "global" ? "globalEffective" : "effective"] } });
        json(200, output.trim() ? JSON.parse(output) : { status: "success" });
      }
      return true;
    }
    if (url.pathname === "/api/apps/open" || url.pathname === "/api/apps/availability") {
      const project = options.findProject(String(body.projectId ?? ""));
      if (!project) { json(404, { error: "Project not found" }); return true; }
      if (url.pathname.endsWith("/open")) json(200, openAppConnection(project.path, project.id, String(body.key ?? "")));
      else {
        if (typeof body.enabled !== "boolean" || !["project", "global"].includes(String(body.scope))) throw new Error("Invalid App availability settings");
        const packageId = discoverApps(project.path).find(app => app.key === body.key)?.packageId;
        if (!packageId) throw new Error("App not found");
        const change: AppPackageChange = { projectDir: project.path, packageId, path: findAppPackage(project.path, packageId).path, scope: body.scope as "project" | "global" };
        await options.onAppStopping?.(change);
        setAppAvailable(project.path, String(body.key), body.enabled, body.scope as "project" | "global");
        const app = discoverApps(project.path).find(item => item.key === body.key)!;
        invalidateAppConnections(app.packageId, body.scope === "global" ? undefined : project.path);
        await options.onAppsChanged?.(change);
        json(200, { apps: discoverApps(project.path) });
      }
    } else if (url.pathname === "/api/apps/close") { closeAppConnection(token); json(200, { ok: true }); }
    else if (url.pathname === "/api/apps/rpc") {
      const connection = getAppConnection(token);
      if (typeof body.apiId !== "string" || !isSettingsRecord(body.body)) throw new Error("Invalid App RPC request");
      const result = await callExtensionServerApi({ projectDir: connection.projectDir, extensionId: connection.packageId,
        extensionKind: "app", apiId: body.apiId, body: body.body, signal: connection.controller.signal,
        boundary: appView(connection.id).definition,
        validate: () => { getAppConnection(token); } });
      getAppConnection(token);
      json(200, { result });
    }
    else if (["/api/apps/read", "/api/apps/save", "/api/apps/action"].includes(url.pathname)) {
      json(200, await appOperation(token, url.pathname.split("/").at(-1) as "read" | "save" | "action", body));
    } else json(404, { error: "Unknown App route" });
  } catch (error) {
    if (response.headersSent) response.end();
    else json(error instanceof AppConflict ? 409 : error instanceof AppUnavailable ? 410 : 400, { error: error instanceof Error ? error.message : String(error),
      ...(error instanceof AppConflict ? { snapshot: error.snapshot } : {}) });
  }
  return true;
}
