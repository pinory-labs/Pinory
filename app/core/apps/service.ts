import { randomBytes, randomUUID } from "node:crypto";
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
import { extensionModuleStatus } from "../extension-module-host.ts";
import { reloadManagedExtension } from "../extension-lifecycle-coordinator.ts";
import { hasActiveExtensionWork } from "../extension-ai.ts";
import { currentSecurityContext, withSecurityContext, type SecurityExecutionContext } from "../security/context.ts";
export class AppUnavailable extends Error {}
type Connection = {
  id: string; token: string; instanceId: string; projectDir: string; projectId: string; key: string; packageId: string;
  installedPath: string; definitionHash: string; controller: AbortController; expiresAt: number;
  listeners: Set<(event: AppHostEvent) => void>; uiTools: Record<string, unknown>[]; context: Record<string, unknown>;
  calls: Map<string, { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>;
  activeRequests: number;
  revision: string;
  mcpContext?: SecurityExecutionContext;
  maintaining?: boolean;
};
export type AppAssetCapability = {
  token: string; projectDir: string; projectId: string; key: string; packageId: string;
  installedPath: string; entry: string; definitionHash: string; revision: string; lastUsedAt: number;
};
const connections = new Map<string, Connection>();
const assetCapabilities = new Map<string, AppAssetCapability>();
const assetRevisionCache = new Map<string, { revision: string; checkedAt: number }>();
type AppRuntime = { owners: Set<string>; controller: AbortController; start: Promise<HostMcpConnection>; stops: (() => void)[]; listen?: () => Promise<void>; checkedAt: number; probe?: Promise<void> };
const runtimes = new Map<string, AppRuntime>();
let expiryTimer: ReturnType<typeof setInterval> | undefined;
const idleGraceMs = 90_000;
const assetRevisionCacheMs = 250;
// An attached event stream or running request owns the view. Timer delays must
// not invalidate live views; the grace period applies only after detachment.
const expired = (view: Connection) => !view.listeners.size && !view.activeRequests && view.expiresAt <= Date.now();
const binding = (definition: AppDefinition) => {
  const { config: _, globalConfigured: _global, projectConfigured: _project, ...value } = definition;
  return JSON.stringify(value);
};
export function openAppConnection(projectDir: string, projectId: string, key: string): AppConnection {
  if (connections.size >= 256) throw new Error("Too many App views");
  const { definition, resource } = resolveApp(projectDir, key);
  const id = randomUUID(), token = randomBytes(32).toString("base64url");
  const revision = extensionRevision(resource.path);
  assetRevisionCache.set(pathKey(resource.path), { revision, checkedAt: Date.now() });
  const definitionHash = binding(definition);
  const asset = getOrCreateAssetCapability({ projectDir, projectId, key, packageId: definition.packageId, entry: definition.entry,
    installedPath: resource.path, definitionHash, revision });
  connections.set(token, { id, token, instanceId: id, projectDir, projectId, key, packageId: definition.packageId,
    installedPath: resource.path, definitionHash, controller: new AbortController(), expiresAt: Date.now() + idleGraceMs,
    listeners: new Set(), uiTools: [], context: {}, calls: new Map(), activeRequests: 0, revision });
  if (!expiryTimer) { expiryTimer = setInterval(() => {
    for (const item of connections.values()) {
      if (expired(item)) closeAppConnection(item.token);
      else if (item.listeners.size && item.mcpContext && !item.maintaining && !item.activeRequests) void maintainAppMcp(item);
    }
  }, 30_000); expiryTimer.unref(); }
  return { token, instanceId: id, definition, sourceUrl: `/api/apps/view/${id}/?projectId=${encodeURIComponent(projectId)}`,
    assetUrl: `/api/apps/assets/${asset.token}/` };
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
      assetRevisionCache.set(cacheKey, { revision, checkedAt: now });
    if (revision === capability.revision) return capability;
  } catch {
    assetCapabilities.delete(token);
    throw new AppUnavailable("App assets changed or unavailable");
  }
  assetCapabilities.delete(token);
  throw new AppUnavailable("App assets changed or unavailable");
}
export function getAppConnection(token: string): Connection {
  const connection = connections.get(token);
  if (!connection || expired(connection)) { closeAppConnection(token); throw new AppUnavailable("应用连接已失效，请重新打开"); }
  try {
    const current = resolveApp(connection.projectDir, connection.key);
    if (current.resource.path !== connection.installedPath || binding(current.definition) !== connection.definitionHash) throw new Error("changed");
  } catch { closeAppConnection(token); throw new AppUnavailable("应用已更新或停用，请重新打开"); }
  connection.expiresAt = Date.now() + idleGraceMs;
  return connection;
}
export function getAppConnectionById(id: string): Connection {
  const connection = [...connections.values()].find(item => item.id === id);
  if (!connection) throw new AppUnavailable("App view unavailable");
  return getAppConnection(connection.token);
}
export function appView(id: string) { const connection = getAppConnectionById(id); return resolveApp(connection.projectDir, connection.key); }
export function notifyApp(connection: Connection, event: AppHostEvent) { for (const listener of connection.listeners) listener(event); }
export function closeAppConnection(token: string): void {
  const connection = connections.get(token); if (!connection) return;
  connections.delete(token); connection.controller.abort();
  releaseExtensionViewOrigins(connection.id);
  for (const call of connection.calls.values()) { clearTimeout(call.timer); call.reject(new AppUnavailable("App view closed")); }
  connection.calls.clear(); notifyApp(connection, { type: "invalidated" }); connection.listeners.clear();
  for (const [id, runtime] of runtimes) if (runtime.owners.delete(token) && !runtime.owners.size) {
    runtimes.delete(id); runtime.controller.abort(); for (const stop of runtime.stops) stop();
    void runtime.start.then(async client => { await runtime.listen?.(); await client.close(); }).catch(() => {});
  }
  if (!connections.size && expiryTimer) { clearInterval(expiryTimer); expiryTimer = undefined; }
}
export function invalidateAppConnections(packageId?: string, projectDir?: string, appKey?: string) {
  for (const connection of connections.values()) if ((!packageId || packageId === connection.packageId) && (!projectDir || projectDir === connection.projectDir) && (!appKey || appKey === connection.key)) closeAppConnection(connection.token);
  for (const [token, capability] of assetCapabilities) if ((!packageId || packageId === capability.packageId)
    && (!projectDir || projectDir === capability.projectDir) && (!appKey || appKey === capability.key)) {
    assetCapabilities.delete(token);
    assetRevisionCache.delete(pathKey(capability.installedPath));
  }
}
export function assertAppPackageReloadable(packagePath: string): void {
  for (const view of connections.values()) if (pathKey(view.installedPath) === pathKey(packagePath)) {
    if ((view.context.structuredContent as Record<string, unknown> | undefined)?.dirty) throw new Error("应用有未保存的修改，请先保存或放弃修改");
    if (view.activeRequests || view.calls.size) throw new Error("应用正在执行操作，请等待完成后重载");
  }
}
export function beginAppOperation(token: string) {
  const view = getAppConnection(token); view.activeRequests++;
  const done = beginExtensionDiagnostic(view.projectDir, view.installedPath, "mcp", view.revision, view.id);
  let finished = false;
  return (status: "succeeded" | "failed" | "cancelled") => { if (!finished) { finished = true; view.activeRequests--; view.expiresAt = Date.now() + idleGraceMs; done(status); } };
}
export function appDiagnostics(projectDir: string, instanceId: string) {
  const view = getAppConnectionById(instanceId); if (pathKey(view.projectDir) !== pathKey(projectDir)) throw new AppUnavailable("App view belongs to another project");
  return { packageId: view.packageId, packageVersion: appView(instanceId).definition.packageVersion, instanceId,
    revision: extensionRevision(view.installedPath), uiRevision: view.revision, runtimes: extensionModuleStatus(view.installedPath).instances,
    records: extensionDiagnostics(projectDir, view.installedPath) };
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
    done("succeeded"); return { status: "reloaded", packageId: view.packageId };
  } catch (error) { view.context = previousContext; done("failed"); throw error; }
}
export function subscribeApp(token: string, listener: (event: AppHostEvent) => void) {
  const connection = getAppConnection(token); connection.listeners.add(listener);
  return () => {
    if (connection.listeners.delete(listener) && !connection.listeners.size) connection.expiresAt = Date.now() + idleGraceMs;
  };
}
export function disconnectAppUi(token: string): void {
  const view = connections.get(token); if (!view || view.listeners.size) return;
  view.uiTools = [];
  for (const call of [...view.calls.values()]) call.reject(new AppUnavailable("App UI disconnected; operation was not replayed"));
}
export async function appMcp(token: string, signal?: AbortSignal, check = true): Promise<HostMcpConnection> {
  const connection = getAppConnection(token), { definition, resource } = appView(connection.id);
  connection.mcpContext = { ...currentSecurityContext(), projectDir: connection.projectDir, signal: connection.controller.signal };
  const configured = resource.manifest.mcp!.servers[definition.server]!;
  const config = { ...configured, ...(configured.entry ? { entry: resolveExtensionRuntimeEntry(resource.path, configured.entry).entryPath } : {}),
    ...(configured.cwd ? { cwd: resolve(resource.path, configured.cwd) } : {}) };
  const id = JSON.stringify([connection.projectDir, resource.path, definition.server, config]);
  let runtime = runtimes.get(id);
  if (!runtime) {
    const owners = new Set([token]), stops: (() => void)[] = [];
    const slot: AppRuntime = { owners, stops, controller: new AbortController(), start: Promise.resolve(undefined as unknown as HostMcpConnection), checkedAt: 0 };
    runtimes.set(id, slot);
    slot.start = withSecurityContext({ ...connection.mcpContext, signal: slot.controller.signal }, async () => {
      const client = await createMcpConnection(config, undefined, { projectDir: connection.projectDir, extensionKind: "app", extensionId: connection.packageId,
        authorize: createExtensionAuthorizer({ cwd: connection.projectDir, agentDir, extensionKind: "app", extensionId: connection.packageId }) });
      try {
        client.onclose = () => { if (runtimes.get(id) === slot) runtimes.delete(id); slot.controller.abort(); for (const stop of stops) stop(); void slot.listen?.().catch(() => {}); };
        await client.connect();
        stops.push(client.onNotification!(notification => { for (const owner of owners) { const view = connections.get(owner); if (view) notifyApp(view, { type: "notification", notification }); } }));
        const resources = await client.listResources!();
        const uris = resources.resources.filter(item => !item.uri.startsWith("ui://")).map(item => item.uri);
        if (uris.length) slot.listen = await client.listen!(uris);
        slot.controller.signal.throwIfAborted();
        slot.checkedAt = Date.now();
        return client;
      } catch (error) { if (runtimes.get(id) === slot) runtimes.delete(id); slot.controller.abort(); await client.close(); throw error; }
    });
    runtime = slot;
  }
  runtime.owners.add(token);
  const client = await waitForAppRuntime(runtime.start, signal); getAppConnection(token);
  if (check && Date.now() - runtime.checkedAt >= 15_000) {
    try { await waitForAppRuntime(probeAppRuntime(runtime), signal); }
    catch (error) {
      signal?.throwIfAborted();
      // Only discovery is retried, before any business operation has been sent.
      return appMcp(token, signal, false);
    }
  }
  return client;
}
async function probeAppRuntime(slot: AppRuntime): Promise<void> {
  return slot.probe ??= (async () => {
    const client = await slot.start;
    const signal = AbortSignal.any([slot.controller.signal, AbortSignal.timeout(10_000)]);
    try {
      if (client.ping) await client.ping({ signal, timeout: 10_000 });
      else await client.listTools({ signal, timeout: 10_000 });
      slot.checkedAt = Date.now();
    } catch (error) {
      for (const [id, current] of runtimes) if (current === slot) runtimes.delete(id);
      slot.controller.abort(); for (const stop of slot.stops) stop();
      await slot.listen?.().catch(() => {}); await client.close().catch(() => {});
      throw error;
    }
  })().finally(() => { slot.probe = undefined; });
}
/** Read-only liveness probe. Tool calls are never replayed after an uncertain outcome. */
async function maintainAppMcp(view: Connection): Promise<void> {
  view.maintaining = true;
  try {
    await withSecurityContext(view.mcpContext!, async () => {
      const signal = AbortSignal.any([view.controller.signal, AbortSignal.timeout(10_000)]);
      await appMcp(view.token, signal, false);
      const slot = [...runtimes.values()].find(item => item.owners.has(view.token));
      if (slot && Date.now() - slot.checkedAt >= 15_000 && ![...slot.owners].some(owner => connections.get(owner)?.activeRequests)) await probeAppRuntime(slot);
    });
  } catch { /* The next probe or user operation establishes a fresh connection. */ }
  finally { view.maintaining = false; }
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
  return [...connections.values()].filter(view => view.projectDir === projectDir).flatMap(view => {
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
