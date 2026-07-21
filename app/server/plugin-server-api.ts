import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { agentDir } from "../core/paths.ts";
import { createPluginHostApi, type PluginServerApiHandler } from "../core/plugin-host-api.ts";
import { discoverPluginResources } from "../core/plugin-discovery.ts";
import { readPluginEnableState, readPluginManifest } from "../core/plugin-manifest.ts";
import type { JsonValue, UiPluginServerApi } from "../core/types.ts";
import { isSameOrInsideDirectory } from "../core/path-utils.ts";

export type PluginServerApiContext = {
  projectDir: string;
  agentDir: string;
  pluginId: string;
  apiId: string;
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
}): Promise<JsonValue> {
  const binding = findPluginServerApi(options.projectDir, options.pluginId, options.apiId);
  const moduleValue = await loadPluginServerApiModule(binding.entryPath);
  const handler = moduleValue[binding.api.handler];
  if (typeof handler !== "function") {
    throw new Error(`${options.pluginId}.${options.apiId} handler export not found: ${binding.api.handler}`);
  }
  return await (handler as PluginServerApiHandler)({
    body: options.body,
    context: {
      projectDir: options.projectDir,
      agentDir,
      pluginId: options.pluginId,
      apiId: options.apiId,
      piagentui: createPluginHostApi({ pluginId: options.pluginId, cwd: options.projectDir })
    }
  });
}

function findPluginServerApi(
  projectDir: string,
  pluginId: string,
  apiId: string
): { api: UiPluginServerApi; entryPath: string } {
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
