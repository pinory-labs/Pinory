import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { agentDir } from "../core/paths.ts";
import { authorizeExecutionAsync } from "../core/execution-policy.ts";
import { resolveExtensionRuntimeEntry } from "../core/extension-assets.ts";
import { withSecurityContext } from "../core/security/context.ts";
import type { DirectoryAccessScope, ExtensionDataScope } from "../shared/extension-scope.ts";
import { createExtensionHostApi, type ExtensionServerApiHandler, type ExtensionServerApiRequest } from "../core/extension-host-api.ts";
import { discoverExtensionResources } from "../core/extension-discovery.ts";
import type { JsonValue } from "../core/types.ts";
import { isSameOrInsideDirectory } from "../core/path-utils.ts";

type ExtensionServerApiModule = {
  [name: string]: unknown;
};

type LoadedExtensionServerApiModule = {
  entryPath: string;
  modulePromise: Promise<ExtensionServerApiModule>;
};

const moduleCache = new Map<string, LoadedExtensionServerApiModule>();
const moduleGenerations = new Map<string, number>();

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
  const authorization = await authorizeExecutionAsync({
    projectDir: options.projectDir,
    capability: kind === "app" ? "app-run" : "plugin-run",
    source: kind,
    operation: `server-api.${options.apiId}`,
    resourceKind: kind,
    resource: `${options.extensionId}:${options.apiId}`,
    chain: [{ kind: "project", id: options.projectDir }, { kind, id: options.extensionId, label: binding.extensionName }],
    directoryAccess: options.boundary?.directoryAccess ?? binding.directoryAccess, extensionDataScopes: options.boundary?.dataScopes ?? binding.dataScopes,
    extensionInstallationScope: binding.installationScope, extensionId: options.extensionId, extensionKind: kind, signal: options.signal
  });
  assertHostExecution(authorization.result.snapshot.effectiveConstraints.runner);
  const moduleValue = await loadExtensionServerApiModule(binding.entryPath);
  options.signal?.throwIfAborted();
  options.validate?.();
  const handler = moduleValue[binding.api.handler];
  if (typeof handler !== "function") {
    throw new Error(`${options.extensionId}.${options.apiId} handler export not found: ${binding.api.handler}`);
  }
  const hostApi = createExtensionHostApi({ extensionId: options.extensionId, cwd: options.projectDir, extensionKind: kind });
  return await withSecurityContext({ projectDir: options.projectDir, chain: authorization.request.principal.chain, constraints: authorization.result.snapshot.effectiveConstraints, signal: options.signal }, () => (handler as ExtensionServerApiHandler)({
    body: options.body,
    context: {
      projectDir: options.projectDir,
      agentDir,
      extensionId: options.extensionId,
      apiId: options.apiId,
      extensionKind: kind,
      pinory: hostApi
    }
  }));
}

/** Dispatches an extension-owned HTTP API while keeping identity and policy in the host. */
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
  const authorization = await authorizeExecutionAsync({
    projectDir: options.projectDir,
    capability: kind === "app" ? "app-run" : "plugin-run",
    source: kind,
    operation: `server-api.${options.apiId}`,
    resourceKind: kind,
    resource: `${options.extensionId}:${options.apiId}`,
    chain: [{ kind: "project", id: options.projectDir }, { kind, id: options.extensionId, label: binding.extensionName }],
    directoryAccess: options.boundary?.directoryAccess ?? binding.directoryAccess,
    extensionDataScopes: options.boundary?.dataScopes ?? binding.dataScopes,
    extensionInstallationScope: binding.installationScope,
    extensionId: options.extensionId,
    extensionKind: kind,
    signal: options.signal
  });
  assertHostExecution(authorization.result.snapshot.effectiveConstraints.runner);
  const moduleValue = await loadExtensionServerApiModule(binding.entryPath);
  const handler = moduleValue[binding.api.handler];
  if (typeof handler !== "function") throw new Error(`${options.extensionId}.${options.apiId} handler export not found: ${binding.api.handler}`);
  options.signal?.throwIfAborted();
  const abort = () => options.response.destroy();
  options.signal?.addEventListener("abort", abort, { once: true });
  options.response.once("close", () => options.signal?.removeEventListener("abort", abort));
  const hostApi = createExtensionHostApi({ extensionId: options.extensionId, cwd: options.projectDir, extensionKind: kind });
  await withSecurityContext({ projectDir: options.projectDir, chain: authorization.request.principal.chain, constraints: authorization.result.snapshot.effectiveConstraints, signal: options.signal }, () => (handler as (request: ExtensionServerApiRequest) => Promise<void> | void)({
    body: {},
    context: {
      projectDir: options.projectDir,
      agentDir,
      extensionId: options.extensionId,
      apiId: options.apiId,
      extensionKind: kind,
      pinory: hostApi,
      request: options.request,
      response: options.response,
      url: options.url,
      onResourcesChanged: options.onResourcesChanged
    }
  }));
}

function findExtensionServerApi(projectDir: string, id: string, apiId: string, kind: "app" | "plugin") {
  const resource = discoverExtensionResources({ cwd: projectDir, agentDir, includeDisabled: true }).find(item => item.kind === kind && item.manifest.id === id);
  if (!resource || !resource.enabled || resource.error) throw new Error("Extension unavailable" + ': ' + kind + ':' + id);
  const manifest = resource.manifest;
  const api = manifest.serverApis[apiId];
  if (!api) throw new Error('Extension server API not found: ' + kind + ':' + id + '.' + apiId);
  return { api, extensionName: manifest.name, directoryAccess: manifest.directoryAccess, dataScopes: manifest.dataScopes, installationScope: resource.scope, entryPath: resolveExtensionRuntimeEntry(resource.path, api.entry).entryPath };
}

function loadExtensionServerApiModule(entryPath: string): Promise<ExtensionServerApiModule> {
  const cached = moduleCache.get(entryPath);
  if (cached) return cached.modulePromise;
  const moduleUrl = new URL(pathToFileURL(entryPath).href);
  moduleUrl.searchParams.set("v", `${statSync(entryPath).mtimeMs}-${moduleGenerations.get(entryPath) ?? 0}`);
  const modulePromise = import(moduleUrl.href)
    .then((moduleValue) => moduleValue as ExtensionServerApiModule)
    .catch((error: unknown) => {
      moduleCache.delete(entryPath);
      moduleGenerations.set(entryPath, (moduleGenerations.get(entryPath) ?? 0) + 1);
      throw error;
    });
  moduleCache.set(entryPath, { entryPath, modulePromise });
  return modulePromise;
}

export function invalidateExtensionServerApiModules(extensionPath: string): void {
  for (const [entryPath] of moduleCache) {
    if (!isSameOrInsideDirectory(extensionPath, entryPath)) continue;
    moduleCache.delete(entryPath);
    moduleGenerations.set(entryPath, (moduleGenerations.get(entryPath) ?? 0) + 1);
  }
}

function assertHostExecution(runner: string | undefined): void {
  if (runner === "isolated-strict" || runner === "container") throw new Error("Extension server API requires a host runtime; this project's isolation policy does not permit it");
}
