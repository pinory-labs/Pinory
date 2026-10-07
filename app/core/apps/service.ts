import { randomBytes, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { watch, type FSWatcher } from "node:fs";
import { agentDir } from "../paths.ts";
import { authorizeExecutionAsync, evaluateExecutionRequest, ExecutionPolicyError, type ExecutionRequest } from "../execution-policy.ts";
import { resolveApp } from "./registry.ts";
import { appDataDirectory, appDataPath, readAppState, commitAppState, checkAppValue } from "./store.ts";
import type { AppConnection, AppDefinition, AppPatch, AppSnapshot } from "../../shared/apps.ts";

/** UI edits may be explicit, but their private storage still obeys installation and isolation limits. */
function storageDirectory(projectDir: string, definition: AppDefinition, instanceId = "default"): string {
  const owner = definition.instanceScope === "global" ? dirname(agentDir) : projectDir;
  const request: ExecutionRequest = {
    projectDir, source: "system", capability: "file-read", resourceKind: "path",
    resource: appDataPath(owner, definition.packageId, definition.id, instanceId),
    directoryAccess: "data", extensionKind: "app", extensionId: definition.key,
    extensionDataScopes: definition.dataScopes, extensionInstallationScope: definition.installationScope,
  };
  const decision = evaluateExecutionRequest(request);
  if (decision.effect === "deny") throw new ExecutionPolicyError(decision, request);
  return appDataDirectory(owner, definition.packageId, definition.id, instanceId);
}

type Connection = {
  id: string; token: string; projectDir: string; projectId: string; key: string; instanceId: string;
  packageId: string; directory: string; installedPath: string; definitionHash: string;
  listeners: Set<(event: { type: "state"; snapshot: AppSnapshot } | { type: "invalidated" }) => void>;
  watcher?: FSWatcher; controller: AbortController;
  watchTimer?: ReturnType<typeof setTimeout>; expiresAt: number;
};
const connections = new Map<string, Connection>();
let expiryTimer: ReturnType<typeof setInterval> | undefined;
export class AppUnavailable extends Error {}

function connectionDefinition(definition: AppDefinition): string {
  // Runtime APIs may update their own settings. Installation, availability and
  // capability changes still invalidate the connection; config values do not.
  const { config: _config, ...binding } = definition;
  return JSON.stringify(binding);
}

export function openAppConnection(projectDir: string, projectId: string, key: string): AppConnection {
  if (connections.size >= 256) throw new Error("打开的应用连接过多，请关闭不用的页面");
  const { definition, resource } = resolveApp(projectDir, key);
  const directory = storageDirectory(projectDir, definition);
  const token = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const connection: Connection = { id, token, projectDir, projectId, key, instanceId: "default", directory,
    packageId: definition.packageId, installedPath: resource?.path ?? `system:${definition.packageId}`, definitionHash: connectionDefinition(definition), listeners: new Set(), controller: new AbortController(), expiresAt: Date.now() + 90_000 };
  const snapshot = readAppState(directory, definition);
  connections.set(token, connection);
  if (!expiryTimer) {
    expiryTimer = setInterval(() => {
      for (const item of connections.values()) if (item.expiresAt <= Date.now()) closeAppConnection(item.token);
    }, 30_000);
    expiryTimer.unref();
  }
  return { token, instanceId: "default", definition, snapshot, sourceUrl: `/api/apps/view/${id}/?projectId=${encodeURIComponent(projectId)}` };
}

export function getAppConnection(token: string): Connection {
  const connection = connections.get(token);
  if (!connection) throw new AppUnavailable("应用连接已失效，请重新打开");
  if (connection.expiresAt <= Date.now()) { closeAppConnection(token); throw new AppUnavailable("应用连接已过期，请重新打开"); }
  let current: ReturnType<typeof resolveApp>;
  try { current = resolveApp(connection.projectDir, connection.key); }
  catch {
    closeAppConnection(token);
    throw new AppUnavailable("应用已更新或停用，请重新打开");
  }
  if ((current.resource?.path ?? `system:${current.definition.packageId}`) !== connection.installedPath || connectionDefinition(current.definition) !== connection.definitionHash) {
    closeAppConnection(token); throw new AppUnavailable("应用已更新或停用，请重新打开");
  }
  // Recheck data paths on every request, not just the initial handshake.
  const directory = storageDirectory(connection.projectDir, current.definition, connection.instanceId);
  if (directory !== connection.directory) throw new Error("App data location changed");
  connection.expiresAt = Date.now() + 90_000;
  return connection;
}

export function getAppConnectionById(id: string): Connection {
  const connection = [...connections.values()].find(item => item.id === id);
  if (!connection) throw new AppUnavailable("App connection is unavailable");
  return getAppConnection(connection.token);
}

export function appView(id: string) {
  const connection = [...connections.values()].find(item => item.id === id);
  if (!connection) throw new AppUnavailable("App view no longer exists");
  getAppConnection(connection.token);
  return resolveApp(connection.projectDir, connection.key);
}

export function closeAppConnection(token: string): void {
  const connection = connections.get(token);
  if (!connection) return;
  connections.delete(token); connection.controller.abort(); connection.watcher?.close();
  if (connection.watchTimer) clearTimeout(connection.watchTimer);
  if (!connections.size && expiryTimer) { clearInterval(expiryTimer); expiryTimer = undefined; }
  for (const listener of connection.listeners) listener({ type: "invalidated" });
  connection.listeners.clear();
}

export function invalidateAppConnections(packageId?: string, projectDir?: string, appKey?: string) {
  for (const connection of connections.values()) {
    if ((!packageId || connection.packageId === packageId) && (!projectDir || connection.projectDir === projectDir)
      && (!appKey || connection.key === appKey)) closeAppConnection(connection.token);
  }
}

export function subscribeApp(token: string, listener: Connection["listeners"] extends Set<infer T> ? T : never) {
  const connection = getAppConnection(token);
  connection.listeners.add(listener);
  if (!connection.watcher) {
    connection.watcher = watch(connection.directory, (_event, file) => {
      if (String(file) !== "state.json") return;
      if (connection.watchTimer) clearTimeout(connection.watchTimer);
      connection.watchTimer = setTimeout(() => {
        try {
          const current = getAppConnection(token);
          const { definition } = resolveApp(current.projectDir, current.key);
          const snapshot = readAppState(current.directory, definition);
          for (const notify of current.listeners) notify({ type: "state", snapshot });
        } catch { closeAppConnection(token); }
      }, 30);
      connection.watchTimer.unref();
    });
  }
  return () => {
    connection.listeners.delete(listener);
    if (!connection.listeners.size) {
      connection.watcher?.close(); connection.watcher = undefined;
      if (connection.watchTimer) clearTimeout(connection.watchTimer);
      connection.watchTimer = undefined;
    }
  };
}

export async function appOperation(token: string, method: "read" | "save" | "action", input: Record<string, unknown>, source?: { sessionId: string; requestId: string }) {
  const connection = getAppConnection(token);
  const { definition } = resolveApp(connection.projectDir, connection.key);
  if (method === "read") return readAppState(connection.directory, definition);
  let operation: "replace" | "patch" = "replace";
  if (method === "action") {
    const action = definition.actions.find(item => item.id === input.actionId);
    if (!action) throw new Error("App action was not declared");
    checkAppValue(input.input ?? null, action.inputSchema);
    if (action.operation === "read") return readAppState(connection.directory, definition);
    operation = action.operation;
  }
  // Manual UI saves are explicit edits inside this App's private data. Agent writes
  // are capability operations attributed to the actual package and original session.
  if (source) await authorizeExecutionAsync({ projectDir: connection.projectDir, source: "plugin", capability: "file-write",
    operation: `app:${definition.label}:${String(input.actionId ?? "save")}`, resource: connection.directory, resourceKind: "path",
    sessionId: source.sessionId, signal: connection.controller.signal, parentRequestId: source.requestId,
    directoryAccess: definition.directoryAccess, extensionId: definition.key, extensionKind: "app", directoryRoot: connection.directory,
    extensionDataScopes: definition.dataScopes, extensionInstallationScope: definition.installationScope,
    chain: [{ kind: "session", id: source.sessionId }, { kind: "app", id: definition.key, label: definition.label, version: definition.packageVersion }] });
  const payload = method === "action" ? input.input as Record<string, unknown> : input;
  if (method === "save" && payload?.patches !== undefined) operation = "patch";
  if (operation === "replace" && payload?.patches !== undefined) throw new Error("Replace actions require state");
  const snapshot = await commitAppState({ directory: connection.directory, declaration: definition,
    expectedRevision: input.expectedRevision as number, requestId: input.requestId as string,
    state: payload?.state, patches: operation === "patch" ? payload?.patches as AppPatch[] : undefined,
    validate: () => { getAppConnection(token); } });
  return snapshot;
}
