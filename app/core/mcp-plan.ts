import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { readCachedMcpToolLists } from "./mcp-cache.ts";
import { discoverExtensionResources, extensionConfigState, type ExtensionResource } from "./extension-discovery.ts";
import { extensionSettingsDocuments, type ExtensionSettingsDocuments } from "./extension-settings.ts";
import { resolvePluginSecrets } from "./plugin-manifest.ts";
import { pathKey } from "./path-utils.ts";
import { listProjects } from "./project-store.ts";
import { mcpToolPrefix } from "./mcp-tool-definition.ts";
import type { UiMcpServerConfig, UiResolvedPluginSecrets } from "./types.ts";

export type McpServerPlan = {
  agentDir?: string;
  extensionKind?: "app" | "plugin";
  projectPath: string;
  projectId?: string;
  pluginId: string;
  pluginName: string;
  pluginPath: string;
  pluginVersion?: string;
  manifestFingerprint: string;
  serverName: string;
  toolPrefix: string;
  secrets?: UiResolvedPluginSecrets;
  config: UiMcpServerConfig;
};

export async function collectMcpServerPlans(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  includeCachedTools?: boolean;
  includeDisabled?: boolean;
  settingsAlreadyLoaded?: boolean;
  resources?: readonly ExtensionResource[];
  documents?: ExtensionSettingsDocuments;
}): Promise<McpServerPlan[]> {
  if (!options.settingsAlreadyLoaded) await options.settingsManager.reload();
  const plans: McpServerPlan[] = [];
  const projectId = listProjects().find((project) => pathKey(project.path) === pathKey(options.cwd))?.id;

  const documents = options.documents ?? extensionSettingsDocuments(options.cwd, options.agentDir);
  for (const resource of options.resources ?? discoverExtensionResources({ cwd: options.cwd, agentDir: options.agentDir,
    includeDisabled: options.includeDisabled, documents })) {
    const manifest = resource.manifest;
    if (!manifest.mcp?.servers) continue;
    const pluginConfig = extensionConfigState(options.cwd, options.agentDir, resource, documents).effective;
    const resolvedSecrets = resolvePluginSecrets(manifest.secrets, pluginConfig);
    const manifestFingerprint = pluginManifestFingerprint(manifest.manifestPath);
    for (const [serverName, config] of Object.entries(manifest.mcp.servers)) {
      const basePlan = {
        agentDir: options.agentDir,
        extensionKind: resource.kind,
        projectPath: resolve(options.cwd),
        projectId,
        pluginId: manifest.id,
        pluginName: manifest.name ?? manifest.id,
        pluginPath: resource.path,
        pluginVersion: manifest.version,
        manifestFingerprint,
        serverName,
        toolPrefix: mcpToolPrefix(resource.kind, manifest.id, serverName),
        secrets: resolvedSecrets,
        config: resolveMcpServerConfig(config, resource.path)
      };
      plans.push(basePlan);
    }
  }

  if (options.includeCachedTools === false) return plans;
  const cached = readCachedMcpToolLists(plans.filter(plan => plan.config.tools === undefined));
  return plans.map(plan => {
    const tools = cached.get(plan);
    return tools === undefined ? plan : { ...plan, config: { ...plan.config, tools } };
  });
}

function pluginManifestFingerprint(manifestPath: string | undefined): string {
  if (!manifestPath) return "none";
  try {
    return createHash("sha256").update(readFileSync(manifestPath)).digest("hex").slice(0, 24);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "unreadable";
  }
}

function resolveMcpServerConfig(config: UiMcpServerConfig, pluginPath: string): UiMcpServerConfig {
  if (config.entry) return { ...config, entry: resolveRelativePath(config.entry, pluginPath) };
  if (config.transport !== "stdio") return config;
  return {
    ...config,
    // Resolve package file arguments without turning the read-only package into
    // the worker's writable cwd. Data-only extensions run in their own storage.
    args: config.args?.map(argument => {
      if (argument.startsWith("-") || isAbsoluteLike(argument)) return argument;
      const path = resolveRelativePath(argument, config.cwd ? resolveRelativePath(config.cwd, pluginPath) : pluginPath);
      return existsSync(path) ? path : argument;
    }),
    cwd: config.cwd ? resolveRelativePath(config.cwd, pluginPath) : undefined
  };
}

function resolveRelativePath(pathValue: string, pluginPath: string): string {
  if (isAbsoluteLike(pathValue)) return pathValue;
  const baseDir = existsSync(pluginPath) && statSync(pluginPath).isDirectory() ? pluginPath : dirname(pluginPath);
  return resolve(baseDir, pathValue);
}

function isAbsoluteLike(pathValue: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(pathValue) || pathValue.startsWith("\\\\") || pathValue.startsWith("/");
}
