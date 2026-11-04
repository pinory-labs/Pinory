import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { agentDir } from "../core/paths.ts";
import { resolveExecutionContext } from "../core/execution-policy.ts";
import { readProjectRuntimeSettings } from "../core/project-settings.ts";
import { resolveExtensionRuntimeEntry } from "../core/extension-assets.ts";
import { currentSecurityContext, withSecurityContext, type SecurityExecutionContext } from "../core/security/context.ts";
import { runProjectTask } from "../core/project-execution-gate.ts";
import type { ExtensionDataScope } from "../shared/extension-scope.ts";
import { callExtensionModuleJson, forwardExtensionHttp, forwardExtensionWebSocket, disposeExtensionModules } from "../core/extension-module-host.ts";
import { extensionUnavailableError } from "../core/extension-discovery.ts";
import { findExtensionResource } from "../core/extension-index.ts";
import type { JsonValue } from "../core/types.ts";

export async function callExtensionServerApi(options: {
  projectDir: string;
  extensionId: string;
  apiId: string;
  body: Record<string, unknown>;
  extensionKind?: "app" | "plugin";
  signal?: AbortSignal;
  validate?: () => void;
  boundary?: { dataScopes?: ExtensionDataScope[] };
}): Promise<JsonValue> {
  const kind = options.extensionKind ?? "plugin";
  return await runProjectTask(options.projectDir, async () => {
    const binding = findExtensionServerApi(options.projectDir, options.extensionId, options.apiId, kind);
    if (binding.api.transport === "http") throw new Error("HTTP server API requires HTTP transport");
    const execution = serverApiExecutionContext(options, binding, kind);
    return await withSecurityContext(execution, async () => {
      execution.signal?.throwIfAborted();
      options.validate?.();
      return await callExtensionModuleJson({ projectDir: options.projectDir, extensionId: options.extensionId, extensionKind: kind,
        packagePath: binding.packagePath, apiId: options.apiId, entry: binding.entryPath, handler: binding.api.handler,
        mode: "json", context: execution,
        boundary: { dataScopes: options.boundary?.dataScopes ?? binding.dataScopes } }, options.body);
    });
  }, options.signal);
}

/** Dispatch enabled extension code; transport does not request a load capability. */
export async function callExtensionHttpApi(options: {
  appConnectionId?: string;
  projectDir: string;
  extensionId: string;
  apiId: string;
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  businessPath?: string;
  extensionKind?: "app" | "plugin";
  signal?: AbortSignal;
  onResourcesChanged?: () => Promise<void>;
  boundary?: { dataScopes?: ExtensionDataScope[] };
}): Promise<void> {
  const kind = options.extensionKind ?? "plugin";
  const binding = findExtensionServerApi(options.projectDir, options.extensionId, options.apiId, kind);
  if (binding.api.transport !== "http") throw new Error(`Extension server API is not HTTP transport: ${options.extensionId}.${options.apiId}`);
  options.response.setHeader("Access-Control-Allow-Origin", "*");
  options.response.setHeader("Access-Control-Allow-Headers", options.request.headers["access-control-request-headers"] ?? "Content-Type, Range");
  options.response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
  options.response.setHeader("Access-Control-Expose-Headers", "Content-Type, Content-Disposition, Content-Length, Content-Range");
  if (options.request.method === "OPTIONS") { options.response.writeHead(204); options.response.end(); return; }
  await runProjectTask(options.projectDir, async () => {
    const execution = serverApiExecutionContext(options, binding, kind);
    await withSecurityContext(execution, async () => {
      execution.signal?.throwIfAborted();
      await forwardExtensionHttp({ projectDir: options.projectDir, extensionId: options.extensionId, extensionKind: kind,
        packagePath: binding.packagePath, apiId: options.apiId, entry: binding.entryPath, handler: binding.api.handler,
        mode: "http", backend: Boolean(binding.api.process), context: execution, boundary: { dataScopes: options.boundary?.dataScopes ?? binding.dataScopes },
        onResourcesChanged: options.onResourcesChanged }, options.request, options.response,
        binding.api.process || options.businessPath && options.businessPath !== "/" ? new URL((options.businessPath ?? "/") + options.url.search, "http://pinory.business") : options.url);
    });
  }, options.signal);
}

/** Identity/constraint propagation is separate from authorizing a host capability. */
export async function callExtensionWebSocketApi(options: {
  appConnectionId?: string;
  projectDir: string; extensionId: string; apiId: string; extensionKind: "app" | "plugin";
  request: IncomingMessage; socket: Duplex; head: Buffer; businessPath: string; url: URL; signal?: AbortSignal;
  boundary?: { dataScopes?: ExtensionDataScope[] };
}): Promise<void> {
  const binding = findExtensionServerApi(options.projectDir, options.extensionId, options.apiId, options.extensionKind);
  if (binding.api.transport !== "http" || !binding.api.process && !binding.api.websocket) throw new Error("Business API has no WebSocket entry");
  const execution = serverApiExecutionContext(options, binding, options.extensionKind);
  await withSecurityContext(execution, () => forwardExtensionWebSocket({ projectDir: options.projectDir, extensionId: options.extensionId,
    extensionKind: options.extensionKind, packagePath: binding.packagePath, entry: binding.entryPath, handler: binding.api.websocket ?? "",
    apiId: options.apiId, mode: "websocket", backend: Boolean(binding.api.process), context: execution,
    boundary: { dataScopes: options.boundary?.dataScopes ?? binding.dataScopes } }, options.request, options.socket, options.head,
    new URL(options.businessPath + options.url.search, "http://pinory.business")));
}

function serverApiExecutionContext(options: {
  appConnectionId?: string;
  projectDir: string; extensionId: string; signal?: AbortSignal;
  boundary?: { dataScopes?: ExtensionDataScope[] };
}, binding: ReturnType<typeof findExtensionServerApi>, kind: "app" | "plugin"): SecurityExecutionContext {
  const settings = readProjectRuntimeSettings(options.projectDir);
  const parent = currentSecurityContext();
  const chain = [...(parent?.chain ?? [{ kind: "project" as const, id: options.projectDir }])];
  if (chain.at(-1)?.kind !== kind || chain.at(-1)?.id !== options.extensionId) {
    chain.push({ kind, id: options.extensionId, label: binding.extensionName });
  }
  return withSecurityContext({ ...parent, projectDir: parent?.projectDir ?? options.projectDir, chain }, () => {
    const request = resolveExecutionContext({
      projectDir: options.projectDir, chain, signal: options.signal,
      extensionDataScopes: options.boundary?.dataScopes ?? binding.dataScopes,
      extensionInstallationScope: binding.installationScope, extensionId: options.extensionId, extensionKind: kind
    }, settings);
    return { ...parent, projectDir: options.projectDir, chain: request.chain, constraints: request.constraints, signal: request.signal, appConnectionId: options.appConnectionId };
  });
}

function findExtensionServerApi(projectDir: string, id: string, apiId: string, kind: "app" | "plugin") {
  const resource = findExtensionResource({ cwd: projectDir, agentDir, kind, id, includeDisabled: true });
  if (!resource || !resource.enabled || resource.error) throw extensionUnavailableError(kind, id, resource);
  const manifest = resource.manifest;
  const api = manifest.serverApis[apiId];
  if (!api) throw new Error('Extension server API not found: ' + kind + ':' + id + '.' + apiId);
  return { api, packagePath: resource.path, extensionName: manifest.name, dataScopes: manifest.dataScopes, installationScope: resource.scope, entryPath: resolveExtensionRuntimeEntry(resource.path, api.entry).entryPath };
}

export async function invalidateExtensionServerApiModules(extensionPath: string, projectDir?: string): Promise<void> {
  await disposeExtensionModules(extensionPath, projectDir);
}
