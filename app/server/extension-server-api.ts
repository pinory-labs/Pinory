import type { IncomingMessage, ServerResponse } from "node:http";
import { agentDir } from "../core/paths.ts";
import { resolveExecutionContext } from "../core/execution-policy.ts";
import { readProjectRuntimeSettings } from "../core/project-settings.ts";
import { resolveExtensionRuntimeEntry } from "../core/extension-assets.ts";
import { currentSecurityContext, withSecurityContext, type SecurityExecutionContext } from "../core/security/context.ts";
import type { DirectoryAccessScope, ExtensionDataScope } from "../shared/extension-scope.ts";
import { callExtensionModuleJson, forwardExtensionHttp, disposeExtensionModules } from "../core/extension-module-host.ts";
import { discoverExtensionResources } from "../core/extension-discovery.ts";
import type { JsonValue } from "../core/types.ts";

export async function callExtensionServerApi(options: {
  projectDir: string;
  extensionId: string;
  apiId: string;
  body: Record<string, unknown>;
  extensionKind?: "app" | "plugin";
  signal?: AbortSignal;
  validate?: () => void;
  boundary?: { directoryAccess: DirectoryAccessScope; dataScopes?: ExtensionDataScope[] };
}): Promise<JsonValue> {
  const kind = options.extensionKind ?? "plugin";
  const binding = findExtensionServerApi(options.projectDir, options.extensionId, options.apiId, kind);
  if (binding.api.transport === "http") throw new Error("HTTP server API requires HTTP transport");
  const execution = serverApiExecutionContext(options, binding, kind);
  return await withSecurityContext(execution, async () => {
    execution.signal?.throwIfAborted();
    options.validate?.();
    return await callExtensionModuleJson({ projectDir: options.projectDir, extensionId: options.extensionId, extensionKind: kind,
      packagePath: binding.packagePath, apiId: options.apiId, entry: binding.entryPath, handler: binding.api.handler,
      mode: "json", context: execution }, options.body);
  });
}

/** Dispatch enabled extension code; transport does not request a load capability. */
export async function callExtensionHttpApi(options: {
  projectDir: string;
  extensionId: string;
  apiId: string;
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  extensionKind?: "app" | "plugin";
  signal?: AbortSignal;
  onResourcesChanged?: () => Promise<void>;
  boundary?: { directoryAccess: DirectoryAccessScope; dataScopes?: ExtensionDataScope[] };
}): Promise<void> {
  const kind = options.extensionKind ?? "plugin";
  const binding = findExtensionServerApi(options.projectDir, options.extensionId, options.apiId, kind);
  if (binding.api.transport !== "http") throw new Error(`Extension server API is not HTTP transport: ${options.extensionId}.${options.apiId}`);
  options.response.setHeader("Access-Control-Allow-Origin", "*");
  options.response.setHeader("Access-Control-Allow-Headers", options.request.headers["access-control-request-headers"] ?? "Content-Type, Range");
  options.response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
  options.response.setHeader("Access-Control-Expose-Headers", "Content-Type, Content-Disposition, Content-Length, Content-Range");
  if (options.request.method === "OPTIONS") { options.response.writeHead(204); options.response.end(); return; }
  const execution = serverApiExecutionContext(options, binding, kind);
  await withSecurityContext(execution, async () => {
    execution.signal?.throwIfAborted();
    await forwardExtensionHttp({ projectDir: options.projectDir, extensionId: options.extensionId, extensionKind: kind,
      packagePath: binding.packagePath, apiId: options.apiId, entry: binding.entryPath, handler: binding.api.handler,
      mode: "http", context: execution, onResourcesChanged: options.onResourcesChanged }, options.request, options.response, options.url);
  });
}

/** Identity/constraint propagation is separate from authorizing a host capability. */
function serverApiExecutionContext(options: {
  projectDir: string; extensionId: string; signal?: AbortSignal;
  boundary?: { directoryAccess: DirectoryAccessScope; dataScopes?: ExtensionDataScope[] };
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
      directoryAccess: options.boundary?.directoryAccess ?? binding.directoryAccess,
      extensionDataScopes: options.boundary?.dataScopes ?? binding.dataScopes,
      extensionInstallationScope: binding.installationScope, extensionId: options.extensionId, extensionKind: kind
    }, settings);
    assertHostExecution(settings.executionProfile === "isolated-strict" ? "isolated-strict" : request.constraints?.runner);
    return { ...parent, projectDir: options.projectDir, chain: request.chain, constraints: request.constraints, signal: request.signal };
  });
}

function findExtensionServerApi(projectDir: string, id: string, apiId: string, kind: "app" | "plugin") {
  const resource = discoverExtensionResources({ cwd: projectDir, agentDir, includeDisabled: true }).find(item => item.kind === kind && item.manifest.id === id);
  if (!resource || !resource.enabled || resource.error) throw new Error("Extension unavailable" + ': ' + kind + ':' + id);
  const manifest = resource.manifest;
  const api = manifest.serverApis[apiId];
  if (!api) throw new Error('Extension server API not found: ' + kind + ':' + id + '.' + apiId);
  return { api, packagePath: resource.path, extensionName: manifest.name, directoryAccess: manifest.directoryAccess, dataScopes: manifest.dataScopes, installationScope: resource.scope, entryPath: resolveExtensionRuntimeEntry(resource.path, api.entry).entryPath };
}

export async function invalidateExtensionServerApiModules(extensionPath: string): Promise<void> {
  await disposeExtensionModules(extensionPath);
}

function assertHostExecution(runner: string | undefined): void {
  if (runner && ["isolated-strict", "container", "linux-sandbox", "macos-sandbox", "windows-sandbox"].includes(runner)) {
    throw new Error("Extension server API requires a host runtime; this project's isolation policy does not permit it");
  }
}
