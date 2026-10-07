import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { agentDir } from "../core/paths.ts";
import { enforceExecutionAsync } from "../core/execution-policy.ts";
import { createPluginHostApi, type PluginServerApiHandler } from "../core/plugin-host-api.ts";
import { discoverPluginResources } from "../core/plugin-discovery.ts";
import { discoverAppResources, discoverApps } from "../core/apps/registry.ts";
import { readPluginEnableState, readPluginManifest } from "../core/plugin-manifest.ts";
import type { JsonValue, UiPluginServerApi } from "../core/types.ts";
import { isSameOrInsideDirectory } from "../core/path-utils.ts";

export type PluginServerApiContext = {
  projectDir: string;
  agentDir: string;
  pluginId: string;
  apiId: string;
  extensionKind?: "app" | "plugin";
};

export type PluginServerApiRequest = {
  body: Record<string, unknown>;
  context: PluginServerApiContext;
};

type PluginServerApiModule = {
  [name: string]: unknown;
};

type LoadedPluginServerApiModule = {
  entryPath: string;
  modulePromise: Promise<PluginServerApiModule>;
};

const moduleCache = new Map<string, LoadedPluginServerApiModule>();
const moduleGenerations = new Map<string, number>();

export async function callPluginServerApi(options: {
  projectDir: string;
  pluginId: string;
  apiId: string;
  body: Record<string, unknown>;
  extensionKind?: "app" | "plugin";
  signal?: AbortSignal;
  validate?: () => void;
}): Promise<JsonValue> {
  const kind = options.extensionKind ?? "plugin";
  const binding = kind === "app" ? findAppServerApi(options.projectDir, options.pluginId, options.apiId) : findPluginServerApi(options.projectDir, options.pluginId, options.apiId);
  await enforceExecutionAsync({
    projectDir: options.projectDir,
    capability: kind === "app" ? "app-run" : "plugin-run",
    source: kind,
    operation: `server-api.${options.apiId}`,
    resourceKind: kind,
    resource: `${options.pluginId}:${options.apiId}`,
    chain: [{ kind: "project", id: options.projectDir }, { kind, id: options.pluginId, label: binding.pluginName }],
    directoryAccess: binding.directoryAccess, extensionDataScopes: binding.dataScopes,
    extensionInstallationScope: binding.installationScope, extensionId: options.pluginId, extensionKind: kind, signal: options.signal
  });
  const moduleValue = await loadPluginServerApiModule(binding.entryPath);
  options.signal?.throwIfAborted();
  options.validate?.();
  const handler = moduleValue[binding.api.handler];
  if (typeof handler !== "function") {
    throw new Error(`${options.pluginId}.${options.apiId} handler export not found: ${binding.api.handler}`);
  }
  const hostApi = createPluginHostApi({ pluginId: options.pluginId, cwd: options.projectDir, extensionKind: kind });
  return await (handler as PluginServerApiHandler)({
    body: options.body,
    context: {
      projectDir: options.projectDir,
      agentDir,
      pluginId: options.pluginId,
      apiId: options.apiId,
      extensionKind: kind,
      pinory: hostApi
    }
  });
}

function findAppServerApi(projectDir: string, appId: string, apiId: string): { api: UiPluginServerApi; entryPath: string; pluginName?: string; directoryAccess: import("../shared/extension-scope.ts").DirectoryAccessScope; dataScopes: import("../shared/extension-scope.ts").ExtensionDataScope[]; installationScope: import("../shared/extension-scope.ts").ExtensionInstallationScope } {
  for (const resource of discoverAppResources(projectDir, agentDir)) {
    if (resource.manifest.id !== appId) continue;
    const api = resource.manifest.runtime.serverApis[apiId];
    if (!api) throw new Error(`App server API not found: ${appId}.${apiId}`);
    if (!discoverApps(projectDir, agentDir).some((app) => app.packageId === appId && app.enabled && app.available)) throw new Error(`App is disabled: ${appId}`);
    return { api, pluginName: resource.manifest.name, directoryAccess: resource.manifest.directoryAccess, dataScopes: resource.manifest.dataScopes, installationScope: resource.scope, entryPath: resolvePluginEntry(resource.path, api.entry) };
  }
  throw new Error(`App not found: ${appId}`);
}

function findPluginServerApi(
  projectDir: string,
  pluginId: string,
  apiId: string
): { api: UiPluginServerApi; entryPath: string; pluginName?: string; directoryAccess: import("../shared/extension-scope.ts").DirectoryAccessScope;
  dataScopes: import("../shared/extension-scope.ts").ExtensionDataScope[]; installationScope: import("../shared/extension-scope.ts").ExtensionInstallationScope } {
  for (const resource of discoverPluginResources({ cwd: projectDir, agentDir, includeDisabled: true })) {
    const manifest = readPluginManifest(resource.path);
    if (manifest.id !== pluginId) continue;
    if (!readPluginEnableState(projectDir, agentDir, manifest.id).loadEnabled) {
      throw new Error(`Plugin is disabled: ${pluginId}`);
    }
    const api = manifest.serverApis[apiId];
    if (!api) throw new Error(`Plugin server API not found: ${pluginId}.${apiId}`);
    return {
      api,
      pluginName: manifest.name,
      directoryAccess: manifest.directoryAccess,
      dataScopes: manifest.dataScopes,
      installationScope: resource.scope,
      entryPath: resolvePluginEntry(resource.path, api.entry)
    };
  }
  throw new Error(`Plugin not found: ${pluginId}`);
}

function loadPluginServerApiModule(entryPath: string): Promise<PluginServerApiModule> {
  const cached = moduleCache.get(entryPath);
  if (cached) return cached.modulePromise;
  const moduleUrl = new URL(pathToFileURL(entryPath).href);
  moduleUrl.searchParams.set("v", `${statSync(entryPath).mtimeMs}-${moduleGenerations.get(entryPath) ?? 0}`);
  const modulePromise = import(moduleUrl.href)
    .then((moduleValue) => moduleValue as PluginServerApiModule)
    .catch((error: unknown) => {
      moduleCache.delete(entryPath);
      moduleGenerations.set(entryPath, (moduleGenerations.get(entryPath) ?? 0) + 1);
      throw error;
    });
  moduleCache.set(entryPath, { entryPath, modulePromise });
  return modulePromise;
}

export function invalidatePluginServerApiModules(pluginPath: string): void {
  for (const [entryPath] of moduleCache) {
    if (!isSameOrInsideDirectory(pluginPath, entryPath)) continue;
    moduleCache.delete(entryPath);
    moduleGenerations.set(entryPath, (moduleGenerations.get(entryPath) ?? 0) + 1);
  }
}

function resolvePluginEntry(pluginPath: string, entry: string): string {
  if (/^[A-Za-z]:[\\/]/.test(entry) || entry.startsWith("\\\\") || entry.startsWith("/")) return entry;
  const root = existsSync(pluginPath) && statSync(pluginPath).isDirectory() ? pluginPath : dirname(pluginPath);
  return resolve(root, entry);
}
