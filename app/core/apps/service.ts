import { withLifecycleDeadline } from "../extension-lifecycle-timeout.ts";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resolveApp } from "./registry.ts";
import { resolveExtensionRuntimeEntry } from "../extension-assets.ts";
import { createMcpConnection, type HostMcpConnection } from "../mcp-client.ts";
import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { releaseExtensionViewOrigins } from "../extension-ai.ts";
import { agentDir } from "../paths.ts";
import type { AppConnection, AppDefinition, AppHostEvent } from "../../shared/apps.ts";
import { pathKey } from "../path-utils.ts";
import { beginExtensionDiagnostic, extensionDiagnostics, extensionRevision } from "../extension-diagnostics.ts";
import { APP_MODULE_IDLE_MS, extensionModuleStatus, retainExtensionModules, waitForExtensionReload } from "../extension-module-host.ts";
import { reloadManagedExtension } from "../extension-lifecycle-coordinator.ts";
import { hasActiveExtensionWork } from "../extension-ai.ts";
import { currentSecurityContext, withSecurityContext, type SecurityExecutionContext } from "../security/context.ts";
import { onExtensionDataChanged } from "../extension-data-events.ts";
import { onFileSourcesChanged } from '../file-source-events.ts';
import { AppPreparationView, watchDependencyPreparation } from "../extension-preparation-events.ts";
import { runProjectTask, waitForProjectPreparation } from "../project-execution-gate.ts";
import { platformCapabilities } from "../platform-capabilities.ts";
import { currentRequestIdentity } from "../request-identity.ts";
import { currentGrant } from "./delivery.ts";
export class AppUnavailable extends Error {}
export class AppConnectionBusy extends Error {}
type Connection = {
  view: ReturnType<typeof resolveApp>;
  id: string; token: string; instanceId: string; projectDir: string; projectId: string; key: string; packageId: string;
  installedPath: string; definitionHash: string; controller: AbortController; expiresAt: number;
  listeners: Set<(event: AppHostEvent) => void>; uiTools: Record<string, unknown>[]; context: Record<string, unknown>;
  calls: Map<string, { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>;
  activeRequests: number;
  preparation?: AppPreparationView;
  preview?: boolean;
  detachedAt?: number;
  revision: string;
  ownerSessionId?: string;
  mcpContext?: SecurityExecutionContext;
  mcpRuntimeDiagnostic?: AppMcpRuntimeDiagnostic;
  mcpOperationDiagnostic?: AppMcpOperationDiagnostic;
};
export type AppAssetCapability = {
  token: string; projectDir: string; projectId: string; key: string; packageId: string;
  installedPath: string; entry: string; definitionHash: string; revision: string; lastUsedAt: number;
};
const connections = new Map<string, Connection>();
const assetCapabilities = new Map<string, AppAssetCapability>();
const assetRevisionCache = new Map<string, { revision: string; checkedAt: number }>();
type AppMcpRuntimeDiagnostic = { stage: string; status: "starting" | "ready" | "failed"; startedAt: number; updatedAt: number; errorName?: string; errorCode?: string; exitCode?: number; signal?: string; backend?: string; workerFailure?: ReturnType<typeof extensionModuleStatus>["lastFailure"] };
type AppMcpOperationDiagnostic = { method: string; status: "pending" | "succeeded" | "failed" | "cancelled"; startedAt: number; durationMs?: number; errorName?: string };
type AppRuntime = { projectDir: string; installedPath: string; closing?: Promise<void>; owners: Set<string>; controller: AbortController; start: Promise<HostMcpConnection>; stops: (() => void)[]; listen?: () => Promise<void>; subscription?: Promise<void>; checkedAt: number; probe?: Promise<void>;
  ready: boolean; activeRequests: number; lastUsedAt: number; diagnostic: AppMcpRuntimeDiagnostic; lastTransportError?: Error; backend?: string; releaseModules?: (idleDelayMs?: number) => void };
const runtimes = new Map<string, AppRuntime>();
const closingRuntimes = new Map<string, AppRuntime>();
const maxIdleAppRuntimes = 8;
function appMcpRuntimeKey(view: Connection): string | undefined {
  if (view.preview) return;
  const { definition, resource } = view.view;
  if (definition.connection === "page") return;
  const configured = resource.manifest.mcp?.servers[definition.server];
  return configured ? JSON.stringify([view.projectDir, resource.path, definition.server, configured]) : undefined;
}
let expiryTimer: ReturnType<typeof setInterval> | undefined;
const idleGraceMs = 90_000;
const mcpIdleMs = APP_MODULE_IDLE_MS;
onFileSourcesChanged(project => {
  for(const view of connections.values())if(pathKey(view.projectDir)===project)
    notifyApp(view,{type:'notification',notification:{method:'pinory/notifications/file-sources-changed',params:{}}});
});
// Business updates reach open views even after their idle MCP runtime is closed.
onExtensionDataChanged(change => {
  if (change.extensionKind !== "app" && !change.sharedFiles) return;
  for (const view of connections.values()) if (pathKey(view.projectDir) === pathKey(change.projectDir) && (view.packageId === change.extensionId || change.sharedFiles)) {
    notifyApp(view, { type: "notification", notification: { method: "pinory/notifications/data-changed", params: {} } });
  }
});
// A signed receipt can restore the same view after idle cleanup without keeping
// its context, timers, MCP clients or a second registry alive indefinitely.
const resumeSecret = randomBytes(32);
function signResume(payload: string): Buffer { return createHmac("sha256", resumeSecret).update(payload).digest(); }
function resumeView(receipt: string, identity: string): string {
  const [payload, signature] = receipt.split(".");
  const expected = signResume(payload ?? ""), actual = Buffer.from(signature ?? "", "base64url");
  if (!payload || actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new AppUnavailable("应用服务已重启，请重载后继续");
  const [id, original] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (typeof id !== "string" || original !== identity) throw new AppUnavailable("应用已更新，请重载后继续");
  return id;
}
function rememberAssetRevision(key: string, revision: string): void {
  assetRevisionCache.delete(key);
  assetRevisionCache.set(key, { revision, checkedAt: Date.now() });
  while (assetRevisionCache.size > 512) assetRevisionCache.delete(assetRevisionCache.keys().next().value!);
}
const assetRevisionCacheMs = 250;
// An attached event stream or running request owns the view. Timer delays must
// not invalidate live views; the grace period applies only after detachment.
const expired = (view: Connection) => !view.listeners.size && ((!view.activeRequests && view.expiresAt <= Date.now())
  || view.detachedAt !== undefined && view.detachedAt + idleGraceMs <= Date.now());
const binding = (definition: AppDefinition) => {
  const { config: _, globalConfigured: _global, projectConfigured: _project,
    globalBackgroundEnabled: _gb, projectBackgroundEnabled: _pb, projectBackgroundConfigured: _pbc, ...value } = definition;
  return JSON.stringify(value);
};
function createViewLease(projectDir: string, projectId: string, key: string, resumeToken?: string, preview=false) {
  if (connections.size >= 256) throw new Error("Too many App views");
  const view = resolveApp(projectDir, key), { definition, resource } = view;
  try { currentGrant(projectId,key,resource); }
  catch { throw new AppUnavailable("此应用未获授权或已到期"); }
  const token = randomBytes(32).toString("base64url");
  const revision = extensionRevision(resource.path);
  rememberAssetRevision(pathKey(resource.path), revision);
  const definitionHash = binding(definition);
  const ownerSessionId = currentRequestIdentity()?.ownerSessionId;
  const identity = createHash("sha256").update(JSON.stringify([projectDir, projectId, key, resource.path, revision, definitionHash, ownerSessionId])).digest("hex");
  const id = resumeToken ? resumeView(resumeToken, identity) : randomUUID();
  // Recovery rotates only an idle/invalid view, never an operation in progress.
  const previous = [...connections.values()].find(view => view.id === id);
  if (previous?.activeRequests || previous?.listeners.size) throw new AppConnectionBusy("应用连接仍在使用，请稍后重试");
  if (previous) closeAppConnection(previous.token, { keepWarm: true });
  const lease:Connection={ view, id, token, instanceId: id, projectDir, projectId, key, packageId: definition.packageId,
    preparation: preview ? undefined : new AppPreparationView(projectDir, definition.packageId, id, previous?.preparation),
    installedPath: resource.path, definitionHash, controller: new AbortController(), expiresAt: Date.now() + idleGraceMs,
    listeners: new Set(), uiTools: [], context: {}, calls: new Map(), activeRequests: 0, revision, ownerSessionId, preview };
  connections.set(token,lease);
  const runtimeKey = appMcpRuntimeKey(lease);
  if (runtimeKey) retainAppRuntime(runtimeKey, runtimes.get(runtimeKey), token);
  if (!expiryTimer) { expiryTimer = setInterval(() => {
    for (const item of connections.values()) {
      if (expired(item)) closeAppConnection(item.token, { keepWarm: true });
    }
    for (const [id, runtime] of runtimes) if (runtime.ready && !runtime.activeRequests && Date.now() - runtime.lastUsedAt >= mcpIdleMs) releaseAppRuntime(id, runtime);
    const idle = [...runtimes].filter(([, runtime]) => runtime.ready && !runtime.activeRequests && !runtime.owners.size)
      .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    for (const [id, runtime] of idle.slice(0, Math.max(0, idle.length - maxIdleAppRuntimes))) releaseAppRuntime(id, runtime);
  }, 30_000); expiryTimer.unref(); }
  return {lease,identity};
}

/** Read-only previews share revocation and orphan cleanup, not MCP, main UI
 * assets, Agent UI discovery or main-view recovery credentials. */
export function openPreviewLease(projectDir:string,projectId:string,key:string) {
  return createViewLease(projectDir,projectId,key,undefined,true).lease;
}
export function openAppConnection(projectDir: string, projectId: string, key: string, resumeToken?: string, options: { includeStartup?: boolean } = {}): AppConnection {
  const {lease,identity}=createViewLease(projectDir,projectId,key,resumeToken);
  const {view,id,token,revision,definitionHash}=lease,{definition,resource}=view;
  const payload = Buffer.from(JSON.stringify([id, identity])).toString("base64url");
  const receipt = `${payload}.${signResume(payload).toString("base64url")}`;
  const asset = getOrCreateAssetCapability({ projectDir, projectId, key, packageId: definition.packageId, entry: definition.entry,
    installedPath: resource.path, definitionHash, revision });
  const result: AppConnection = { token, instanceId: id, revision, resumeToken: receipt, definition,
    sourceUrl: `/api/apps/view/${id}/?projectId=${encodeURIComponent(projectId)}`, assetUrl: `/api/apps/assets/${asset.token}/` };
  if (options.includeStartup) {
    result.startup = { capabilities: platformCapabilities(true),
      ...(definition.connection === "page" || definition.uiSource === "entry"
        ? { html: readFileSync(view.entryPath, "utf8") } : {}) };
  }
  return result;
}

function getOrCreateAssetCapability(input: Omit<AppAssetCapability, "token" | "lastUsedAt">): AppAssetCapability {
  for (const capability of assetCapabilities.values()) {
    if (capability.projectDir === input.projectDir && capability.projectId === input.projectId && capability.key === input.key
      && capability.installedPath === input.installedPath && capability.definitionHash === input.definitionHash && capability.revision === input.revision) {
      capability.lastUsedAt = Date.now();
      return capability;
    }
  }
  if (assetCapabilities.size >= 512) {
    const oldest = [...assetCapabilities.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
    if (oldest) assetCapabilities.delete(oldest.token);
  }
  const capability = { ...input, token: randomBytes(32).toString("base64url"), lastUsedAt: Date.now() };
  assetCapabilities.set(capability.token, capability);
  return capability;
}

export function getAppAssetCapability(token: string): AppAssetCapability {
  const capability = assetCapabilities.get(token);
  if (!capability) throw new AppUnavailable("App asset capability unavailable");
  capability.lastUsedAt = Date.now();
  try {
    const cacheKey = pathKey(capability.installedPath), cached = assetRevisionCache.get(cacheKey), now = Date.now();
    const revision = cached && now - cached.checkedAt < assetRevisionCacheMs ? cached.revision : extensionRevision(capability.installedPath);
    // Cache reads must not extend the validation window: a steady stream of
    // asset requests still needs to notice package changes.
    if (!cached || now - cached.checkedAt >= assetRevisionCacheMs)
      rememberAssetRevision(cacheKey, revision);
    if (revision === capability.revision) return capability;
  } catch {
    assetCapabilities.delete(token);
    throw new AppUnavailable("App assets changed or unavailable");
  }
  assetCapabilities.delete(token);
  throw new AppUnavailable("App assets changed or unavailable");
}
/** Notification, resource and lifecycle operations share this lease. Only a
 * main App connection may be used for business APIs or Agent operations. */
export function getViewLease(token: string): Connection {
  const connection = connections.get(token);
  if (!connection || expired(connection)) { closeAppConnection(token); throw new AppUnavailable("应用连接已失效，请重新打开"); }
  const caller=currentRequestIdentity();
  if(caller?.ownerSessionId && caller.ownerSessionId!==connection.ownerSessionId)
    throw new AppUnavailable("应用连接不属于当前登录");
  try {
    const current = resolveApp(connection.projectDir, connection.key);
    currentGrant(connection.projectId,connection.key,current.resource);
    if (current.resource.path !== connection.installedPath || binding(current.definition) !== connection.definitionHash) throw new Error("changed");
    connection.view = current;
  } catch { closeAppConnection(token); throw new AppUnavailable("应用已更新或停用，请重新打开"); }
  connection.expiresAt = Date.now() + idleGraceMs;
  return connection;
}
export function getAppConnection(token: string): Connection {
  const view = getViewLease(token);
  if (view.preview) throw new AppUnavailable("This preview has no main App connection");
  return view;
}
export function getAppConnectionById(id: string): Connection {
  const connection = [...connections.values()].find(item => item.id === id);
  if (!connection) throw new AppUnavailable("App view unavailable");
  return getAppConnection(connection.token);
}
export function appView(id: string) { return getAppConnectionById(id).view; }
export function notifyApp(connection: Connection, event: AppHostEvent) { for (const listener of connection.listeners) listener(event); }
export function closeAppConnection(token: string, options: { keepWarm?: boolean } = {}): void {
  const connection = connections.get(token); if (!connection) return;
  connections.delete(token); connection.controller.abort();
  connection.preparation?.close();
  releaseExtensionViewOrigins(connection.id);
  for (const call of connection.calls.values()) { clearTimeout(call.timer); call.reject(new AppUnavailable("App view closed")); }
  connection.calls.clear(); notifyApp(connection, { type: "invalidated" }); connection.listeners.clear();
  for (const [id, runtime] of runtimes) if (runtime.owners.delete(token) && !runtime.owners.size && (!options.keepWarm || !runtime.ready))
    releaseAppRuntime(id, runtime);
  stopExpiryTimerIfUnused();
}
function releaseAppRuntime(id: string, runtime: AppRuntime): Promise<void> {
  if (runtime.closing) return runtime.closing;
  if (runtimes.get(id) !== runtime) return Promise.resolve();
  runtimes.delete(id); closingRuntimes.set(id, runtime);
  runtime.closing = withLifecycleDeadline(runtime.start.then(async client => {
    try { await client.close(); } finally {
      await runtime.subscription;
      await runtime.listen?.();
    }
  }), 10_000, "App runtime close").catch(() => {}).finally(() => {
    releaseAppModuleLease(runtime);
    if (closingRuntimes.get(id) === runtime) closingRuntimes.delete(id);
    stopExpiryTimerIfUnused();
  });
  runtime.controller.abort(); for (const stop of runtime.stops) stop();
  return runtime.closing;
}

function stopExpiryTimerIfUnused(): void {
  if (connections.size || runtimes.size || !expiryTimer) return;
  clearInterval(expiryTimer); expiryTimer = undefined;
}

function retainAppRuntime(id: string, runtime: AppRuntime | undefined, token: string): void {
  if (!runtime || runtimes.get(id) !== runtime) return;
  runtime.owners.add(token);
}

function releaseAppModuleLease(runtime: AppRuntime): void {
  if (!runtime.releaseModules) return;
  const remainingIdleMs = Math.max(0, APP_MODULE_IDLE_MS - (Date.now() - runtime.lastUsedAt));
  runtime.releaseModules(remainingIdleMs);
  runtime.releaseModules = undefined;
}

/** A subscription or view heartbeat is not MCP business activity. */
function trackAppMcpActivity(runtime: AppRuntime, client: HostMcpConnection): HostMcpConnection {
  const calls = new Map<PropertyKey, (...args: any[]) => Promise<unknown>>();
  return new Proxy(client, { get(target, key, receiver) {
    const value = Reflect.get(target, key, receiver);
    if (!["callTool", "listTools", "readResource", "listResources", "ping"].includes(String(key)) || typeof value !== "function") return value;
    if (!calls.has(key)) calls.set(key, async (...args: any[]) => {
      runtime.activeRequests++; runtime.lastUsedAt = Date.now();
      try { return await value.apply(target, args); }
      finally {
        runtime.activeRequests--; runtime.lastUsedAt = Date.now();
      }
    });
    return calls.get(key);
  } });
}
export function invalidateAppConnections(packageId?: string, projectDir?: string, appKey?: string) {
  for (const connection of connections.values()) if ((!packageId || packageId === connection.packageId) && (!projectDir || projectDir === connection.projectDir) && (!appKey || appKey === connection.key)) closeAppConnection(connection.token);
  for (const [token, capability] of assetCapabilities) if ((!packageId || packageId === capability.packageId)
    && (!projectDir || projectDir === capability.projectDir) && (!appKey || appKey === capability.key)) {
    assetCapabilities.delete(token);
    assetRevisionCache.delete(pathKey(capability.installedPath));
  }
}
export function revokeSessionAppConnections(sessionId?: string, projects?: ReadonlySet<string>) {
  for (const connection of connections.values()) {
    if (connection.ownerSessionId && (!sessionId || connection.ownerSessionId === sessionId) && (!projects || projects.has(connection.projectId))) {
      closeAppConnection(connection.token);
    }
  }
}

/** Restart business transports without revoking unchanged pages on other devices. */
export async function reloadAppConnections(packagePath: string): Promise<void> {
  const path = pathKey(packagePath), revision = extensionRevision(packagePath);
  const closing: Promise<void>[] = [];
  for (const runtime of closingRuntimes.values()) if (pathKey(runtime.installedPath) === path) closing.push(runtime.closing!);
  for (const [id, runtime] of runtimes) if (pathKey(runtime.installedPath) === path) closing.push(releaseAppRuntime(id, runtime));
  for (const view of connections.values()) if (pathKey(view.installedPath) === path) {
    try {
      getViewLease(view.token);
      if (view.revision !== revision) closeAppConnection(view.token);
    } catch { closeAppConnection(view.token); }
  }
  for (const [token, asset] of assetCapabilities) if (pathKey(asset.installedPath) === path && asset.revision !== revision) assetCapabilities.delete(token);
  rememberAssetRevision(path, revision);
  await Promise.all(closing);
}
/** Container replacement closes idle transports while retaining pages and drafts.
 * Pending starts have not entered the old container and may own this transition. */
export async function suspendProjectAppRuntimes(projectDir: string): Promise<void> {
  await Promise.all([...runtimes].filter(([, runtime]) => runtime.ready && [...runtime.owners].some(token => {
    const view = connections.get(token);
    return view && pathKey(view.projectDir) === pathKey(projectDir);
  })).map(([id, runtime]) => releaseAppRuntime(id, runtime)));
}

export function assertAppPackageReloadable(packagePath: string, projectDir?: string): void {
  for (const view of connections.values()) if (pathKey(view.installedPath) === pathKey(packagePath) && (!projectDir || pathKey(view.projectDir) === pathKey(projectDir))) {
    if ((view.context.structuredContent as Record<string, unknown> | undefined)?.dirty) throw new Error("应用有未保存的修改，请先保存或放弃修改");
    if (view.activeRequests || view.calls.size) throw new Error("应用正在执行操作，请等待完成后重载");
  }
}
export function beginAppOperation(token: string, stage: "mcp" | "http" = "mcp") {
  const view = getAppConnection(token); view.activeRequests++;
  const done = beginExtensionDiagnostic(view.projectDir, view.installedPath, stage, view.revision, view.id);
  let finished = false;
  return (status: "succeeded" | "failed" | "cancelled") => { if (!finished) { finished = true; view.activeRequests--; view.expiresAt = Date.now() + idleGraceMs; done(status); } };
}

/** Retain the issuing view. Only operations executing in the project acquire
 * a project task lease; host services keep their own authorization boundary. */
export async function runAppOperation<T>(token: string, stage: "mcp" | "http", signal: AbortSignal | undefined,
  execute: (done: (status: "succeeded" | "failed" | "cancelled") => void) => Promise<T>,
  scope: "project" | "host" = "project"): Promise<T> {
  const view = getAppConnection(token);
  // The request owns its view while it waits behind a project transition too.
  // Otherwise an idle timer can close a freshly opened App before its first
  // isolated Worker has even been allowed to start.
  const done = beginAppOperation(token, stage);
  const operationSignal = signal ? AbortSignal.any([signal, view.controller.signal]) : view.controller.signal;
  try {
    operationSignal.throwIfAborted();
    return scope === "host" ? await execute(done) : await runProjectTask(view.projectDir, () =>
      withSecurityContext({ ...currentSecurityContext()!, appConnectionId: view.id }, () => execute(done)), operationSignal);
  }
  catch (error) { done(signal?.aborted || view.controller.signal.aborted ? "cancelled" : "failed"); throw error; }
}
export function appDiagnostics(projectDir: string, instanceId: string) {
  const view = getAppConnectionById(instanceId); if (pathKey(view.projectDir) !== pathKey(projectDir)) throw new AppUnavailable("App view belongs to another project");
  return { packageId: view.packageId, packageVersion: appView(instanceId).definition.packageVersion, instanceId,
    revision: extensionRevision(view.installedPath), uiRevision: view.revision,
    mcp: {
      runtime: view.mcpRuntimeDiagnostic ? { ...view.mcpRuntimeDiagnostic, elapsedMs: Math.max(0, view.mcpRuntimeDiagnostic.updatedAt - view.mcpRuntimeDiagnostic.startedAt) } : undefined,
      operation: view.mcpOperationDiagnostic ? { ...view.mcpOperationDiagnostic } : undefined
    },
    runtimes: extensionModuleStatus(view.installedPath, view.projectDir).instances,
    workerFailure: extensionModuleStatus(view.installedPath, view.projectDir).lastFailure,
    records: extensionDiagnostics(projectDir, view.installedPath) };
}

export function setAppMcpOperation(token: string, method: string, status: AppMcpOperationDiagnostic["status"], error?: unknown): void {
  const view = connections.get(token);
  if (!view) return;
  const previous = view.mcpOperationDiagnostic;
  if (status === "pending") {
    view.mcpOperationDiagnostic = { method, status, startedAt: Date.now() };
    return;
  }
  if (!previous || previous.method !== method || previous.status !== "pending") return;
  view.mcpOperationDiagnostic = { ...previous, status, durationMs: Math.max(0, Date.now() - previous.startedAt),
    ...(status === "failed" && error instanceof Error ? { errorName: error.name.slice(0, 80) } : {}) };
}

function publishAppMcpRuntimeDiagnostic(slot: AppRuntime, stage: string, status: AppMcpRuntimeDiagnostic["status"], error?: unknown,
  workerFailure?: ReturnType<typeof extensionModuleStatus>["lastFailure"]): void {
  const failure = error instanceof Error ? error as Error & { code?: unknown; exitCode?: unknown; signal?: unknown; backend?: unknown } : undefined;
  slot.diagnostic = { stage, status, startedAt: slot.diagnostic.startedAt, updatedAt: Date.now(),
    ...(slot.backend ? { backend: slot.backend } : {}),
    ...(failure ? {
      errorName: failure.name.slice(0, 80),
      ...(typeof failure.code === "string" ? { errorCode: failure.code.slice(0, 80) } : {}),
      ...(Number.isInteger(failure.exitCode) ? { exitCode: failure.exitCode as number } : {}),
      ...(typeof failure.signal === "string" ? { signal: failure.signal.slice(0, 40) } : {}),
      ...(typeof failure.backend === "string" ? { backend: failure.backend.slice(0, 40) } : {}),
      ...(workerFailure ? { workerFailure: { ...workerFailure } } : {})
    } : {}) };
  for (const owner of slot.owners) {
    const view = connections.get(owner);
    if (view) view.mcpRuntimeDiagnostic = { ...slot.diagnostic };
  }
}

export async function reloadAppInstance(projectDir: string, instanceId: string, discardDirty = false) {
  const view = getAppConnectionById(instanceId); if (pathKey(view.projectDir) !== pathKey(projectDir)) throw new AppUnavailable("App view belongs to another project");
  const current = appView(instanceId);
  const previousContext = view.context;
  if (discardDirty) view.context = { ...view.context, structuredContent: { ...(view.context.structuredContent as Record<string, unknown>), dirty: false } };
  const done = beginExtensionDiagnostic(projectDir, view.installedPath, "reload", extensionRevision(view.installedPath), view.id);
  try {
    assertAppPackageReloadable(view.installedPath);
    if (hasActiveExtensionWork(view.packageId, "app", current.resource.scope === "project" ? projectDir : undefined)) throw new Error("应用发起的 Agent 工作尚未结束");
    await reloadManagedExtension({ projectDir, scope: current.resource.scope === "project" ? "project" : "global", extensionId: view.packageId, extensionKind: "app", extensionPath: view.installedPath });
    for (const peer of connections.values()) if (pathKey(peer.installedPath) === pathKey(view.installedPath))
      notifyApp(peer, { type: "notification", notification: { method: "pinory/notifications/data-changed", params: {} } });
    done("succeeded"); return { status: "reloaded", packageId: view.packageId };
  } catch (error) { view.context = previousContext; done("failed"); throw error; }
}
export function subscribeApp(token: string, listener: (event: AppHostEvent) => void) {
  const connection = getViewLease(token); connection.listeners.add(listener); connection.detachedAt = undefined;
  let announced = false;
  const stop = connection.preview ? undefined : watchDependencyPreparation(connection.projectDir, "app", connection.packageId, preparation => {
    if (preparation || announced) listener({ type: "dependency-preparation", preparation });
    announced = Boolean(preparation);
  }, connection.preparation);
  if (stop) connection.controller.signal.addEventListener("abort", stop, { once: true });
  return () => {
    if (stop) connection.controller.signal.removeEventListener("abort", stop);
    stop?.();
    if (connection.listeners.delete(listener) && !connection.listeners.size) {
      // Unlike a main App a read-only preview has no draft or resume receipt.
      // Losing its last live owner revokes even the already-issued asset URLs.
      if (connection.preview) { closeAppConnection(token); return; }
      connection.detachedAt = Date.now(); connection.expiresAt = connection.detachedAt + idleGraceMs;
    }
  };
}
export function disconnectAppUi(token: string): void {
  const view = connections.get(token); if (!view || view.listeners.size) return;
  view.uiTools = [];
  for (const call of [...view.calls.values()]) call.reject(new AppUnavailable("App UI disconnected; operation was not replayed"));
}
export async function appMcp(token: string, signal?: AbortSignal, check = true): Promise<HostMcpConnection> {
  const initialConnection = getAppConnection(token);
  const diagnosticStartedAt = Date.now();
  initialConnection.mcpRuntimeDiagnostic = { stage: "waiting-for-extension-reload", status: "starting", startedAt: diagnosticStartedAt, updatedAt: diagnosticStartedAt };
  await waitForExtensionReload(initialConnection.installedPath, signal);
  const connection = getAppConnection(token), { definition, resource } = connection.view;
  connection.mcpContext = { ...currentSecurityContext(), projectDir: connection.projectDir, signal: connection.controller.signal };
  const configured = resource.manifest.mcp!.servers[definition.server]!;
  const config = { ...configured, ...(configured.entry ? { entry: resolveExtensionRuntimeEntry(resource.path, configured.entry).entryPath } : {}),
    ...(configured.cwd ? { cwd: resolve(resource.path, configured.cwd) } : {}) };
  const id = appMcpRuntimeKey(connection)!;
  if (closingRuntimes.has(id)) {
    await waitForAppRuntime(closingRuntimes.get(id)!.closing!, signal);
    getAppConnection(token);
  }
  let runtime = runtimes.get(id);
  if (!runtime) {
    // All matching open views own the connection once MCP is requested.
    // Closing one view cannot cancel a peer's pending handshake.
    const owners = new Set([...connections.values()].filter(view => appMcpRuntimeKey(view) === id).map(view => view.token)), stops: (() => void)[] = [];
    const slot: AppRuntime = { projectDir: connection.projectDir, installedPath: connection.installedPath, owners, stops, controller: new AbortController(), start: Promise.resolve(undefined as unknown as HostMcpConnection), checkedAt: 0,
      ready: false, activeRequests: 0, lastUsedAt: Date.now(),
      diagnostic: { stage: "creating-mcp-client", status: "starting", startedAt: diagnosticStartedAt, updatedAt: Date.now() },
      // The MCP lease owns the module Worker while the connection is warm.
      // Keep the transport and its worker graph on the same lifetime.
      releaseModules: retainExtensionModules(connection.projectDir, connection.installedPath) };
    runtimes.set(id, slot);
    slot.start = withSecurityContext({ ...connection.mcpContext, signal: slot.controller.signal }, async () => {
      let client: HostMcpConnection | undefined;
      try {
        publishAppMcpRuntimeDiagnostic(slot, "creating-mcp-client", "starting");
        client = await createMcpConnection(config, undefined, { projectDir: connection.projectDir, extensionKind: "app", extensionId: connection.packageId,
          authorize: createExtensionAuthorizer({ cwd: connection.projectDir, agentDir, extensionKind: "app", extensionId: connection.packageId }) });
        slot.backend = client.backend;
        client.onerror = error => { slot.lastTransportError = error; };
        // The package MCP prepare step starts the extension Worker. Register the
        // close listener before it so an early Worker exit cannot be lost.
        client.onclose = error => {
          if (error) slot.lastTransportError = error;
          if (runtimes.get(id) !== slot || slot.controller.signal.aborted) return;
          const workerFailure = extensionModuleStatus(connection.installedPath, connection.projectDir).lastFailure;
          const failure = workerFailure
            ? Object.assign(new Error(workerFailure.message), workerFailure)
            : error ?? slot.lastTransportError ?? Object.assign(new Error("MCP transport closed unexpectedly"), { code: "MCP_TRANSPORT_CLOSED" });
          publishAppMcpRuntimeDiagnostic(slot, "worker-disconnected", "failed", failure, workerFailure);
          void releaseAppRuntime(id, slot);
        };
        if (client.prepare) {
          publishAppMcpRuntimeDiagnostic(slot, "preparing-extension-worker", "starting");
          await client.prepare();
        }
        publishAppMcpRuntimeDiagnostic(slot, "mcp-handshake", "starting");
        const cancelStart = () => { void client!.close().catch(() => {}); };
        slot.controller.signal.addEventListener("abort", cancelStart, { once: true });
        try {
        slot.controller.signal.throwIfAborted();
        await client.connect();
        stops.push(client.onNotification!(notification => { for (const owner of owners) { const view = connections.get(owner); if (view) notifyApp(view, { type: "notification", notification }); } }));
        slot.controller.signal.throwIfAborted();
        slot.checkedAt = slot.lastUsedAt = Date.now(); slot.ready = true;
        publishAppMcpRuntimeDiagnostic(slot, "ready", "ready");
        slot.subscription = subscribeAppResources(slot, client).catch(error => {
          if (!slot.controller.signal.aborted) {
            console.warn(`[Pinory] App resource subscriptions failed: ${connection.packageId}: ${error instanceof Error ? error.message : String(error)}`);
          }
        });
        return trackAppMcpActivity(slot, client);
        } finally { slot.controller.signal.removeEventListener("abort", cancelStart); }
      } catch (error) {
        publishAppMcpRuntimeDiagnostic(slot, slot.diagnostic.stage, "failed", error);
        if (runtimes.get(id) === slot) runtimes.delete(id);
        slot.controller.abort();
        await client?.close().catch(() => {});
        for (const stop of stops.splice(0)) stop();
        slot.releaseModules?.(); slot.releaseModules = undefined;
        throw error;
      }
    });
    runtime = slot;
  }
  runtime.owners.add(token);
  connection.mcpRuntimeDiagnostic = { ...runtime.diagnostic };
  const client = await (runtime.ready ? waitForAppRuntime(runtime.start, signal)
    : waitForProjectPreparation(connection.projectDir, runtime.start, signal)); getAppConnection(token);
  if (check && Date.now() - runtime.checkedAt >= 15_000 && (runtime.probe || !hasOtherActiveAppRequests(runtime, token))) {
    try { await waitForAppRuntime(probeAppRuntime(runtime), signal); }
    catch (error) {
      signal?.throwIfAborted();
      // Only discovery is retried, before any business operation has been sent.
      return appMcp(token, signal, false);
    }
  }
  runtime.lastUsedAt = Date.now();
  return client;
}
async function subscribeAppResources(slot: AppRuntime, client: HostMcpConnection): Promise<void> {
  if (!client.listResources || !client.listen || slot.controller.signal.aborted) return;
  const resources = await client.listResources({ signal: slot.controller.signal });
  const uris = resources.resources.filter(item => !item.uri.startsWith("ui://")).map(item => item.uri);
  if (!uris.length || slot.controller.signal.aborted) return;
  const stop = await client.listen(uris);
  if (slot.controller.signal.aborted) await stop();
  else slot.listen = stop;
}
function hasOtherActiveAppRequests(runtime: AppRuntime, token: string): boolean {
  for (const owner of runtime.owners) {
    const active = connections.get(owner)?.activeRequests ?? 0;
    if (active > (owner === token ? 1 : 0)) return true;
  }
  return false;
}
async function probeAppRuntime(slot: AppRuntime): Promise<void> {
  return slot.probe ??= (async () => {
    const client = await slot.start;
    const signal = AbortSignal.any([slot.controller.signal, AbortSignal.timeout(10_000)]);
    try {
      publishAppMcpRuntimeDiagnostic(slot, "checking-mcp-connection", "starting");
      if (client.ping) await client.ping({ signal, timeout: 10_000 });
      else await client.listTools({ signal, timeout: 10_000 });
      slot.checkedAt = Date.now();
      publishAppMcpRuntimeDiagnostic(slot, "ready", "ready");
    } catch (error) {
      publishAppMcpRuntimeDiagnostic(slot, "checking-mcp-connection", "failed", error);
      for (const [id, current] of runtimes) if (current === slot) await releaseAppRuntime(id, slot);
      throw error;
    }
  })().finally(() => { slot.probe = undefined; });
}
function waitForAppRuntime<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
export function listAppViews(projectDir: string) {
  return [...connections.values()].filter(view => view.projectDir === projectDir && !view.preview).flatMap(view => {
    try { getAppConnection(view.token); return [{ instanceId: view.id, packageId: view.packageId, key: view.key, tools: view.uiTools, context: view.context }]; }
    catch { return []; }
  });
}
export function callAppUi(projectDir: string, instanceId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const view = getAppConnectionById(instanceId);
  if (view.projectDir !== projectDir || !view.uiTools.some(tool => tool.name === name)) throw new AppUnavailable("UI tool unavailable in this project or view");
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const requestId = randomUUID();
    const done = () => { clearTimeout(call.timer); view.calls.delete(requestId); signal?.removeEventListener("abort", abort); };
    const abort = () => { done(); reject(new Error("UI call cancelled")); };
    const call = { resolve: (result: unknown) => { done(); resolve(result); }, reject: (error: Error) => { done(); reject(error); }, timer: setTimeout(() => { done(); reject(new Error("UI tool response timed out")); }, 30_000) };
    view.calls.set(requestId, call); signal?.addEventListener("abort", abort, { once: true });
    notifyApp(view, { type: "ui-call", requestId, name, arguments: args });
  });
}
