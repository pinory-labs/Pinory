import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { mcpPlanFileForCwd } from "./paths.ts";
export { mcpPlanFileForCwd } from "./paths.ts";
import { readCachedMcpTools } from "./mcp-cache.ts";
import { discoverExtensionResources, extensionConfigState, type ExtensionResource } from "./extension-discovery.ts";
import { resolvePluginSecrets } from "./plugin-manifest.ts";
import { pathKey } from "./path-utils.ts";
import { listProjects } from "./project-store.ts";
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

export type McpServerDiagnostic = {
  extensionKind: "app" | "plugin";
  pluginId: string;
  serverName: string;
  error: string;
};

export type McpRuntimePlan = {
  cwd: string;
  generatedAt: string;
  servers: McpServerPlan[];
  diagnostics: McpServerDiagnostic[];
};

export async function collectMcpServerPlans(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  includeCachedTools?: boolean;
  includeDisabled?: boolean;
  settingsAlreadyLoaded?: boolean;
  resources?: readonly ExtensionResource[];
}): Promise<McpServerPlan[]> {
  if (!options.settingsAlreadyLoaded) await options.settingsManager.reload();
  const plans: McpServerPlan[] = [];
  const projectId = listProjects().find((project) => pathKey(project.path) === pathKey(options.cwd))?.id;

  for (const resource of options.resources ?? discoverExtensionResources({ cwd: options.cwd, agentDir: options.agentDir,
    includeDisabled: options.includeDisabled })) {
    const manifest = resource.manifest;
    if (!manifest.mcp?.servers) continue;
    const pluginConfig = extensionConfigState(options.cwd, options.agentDir, resource).effective;
    const resolvedSecrets = resolvePluginSecrets(manifest.secrets, pluginConfig);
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
        manifestFingerprint: pluginManifestFingerprint(manifest.manifestPath),
        serverName,
        toolPrefix: `mcp__${resource.kind}__${sanitizeToolSegment(manifest.id)}__${sanitizeToolSegment(serverName)}__`,
        secrets: resolvedSecrets,
        config: resolveMcpServerConfig(config, resource.path)
      };
      plans.push({
        ...basePlan,
        config: resolveMcpServerConfigWithTools(basePlan, options.includeCachedTools !== false)
      });
    }
  }

  return plans;
}

function pluginManifestFingerprint(manifestPath: string | undefined): string {
  if (!manifestPath || !existsSync(manifestPath)) return "none";
  try {
    return createHash("sha256").update(readFileSync(manifestPath)).digest("hex").slice(0, 24);
  } catch {
    return "unreadable";
  }
}

function resolveMcpServerConfigWithTools(plan: McpServerPlan, includeCachedTools: boolean): UiMcpServerConfig {
  return {
    ...plan.config,
    tools: plan.config.tools ?? (includeCachedTools ? readCachedMcpTools(plan) : undefined)
  };
}

export function writeMcpRuntimePlan(cwd: string, servers: McpServerPlan[], diagnostics: McpServerDiagnostic[] = []): string {
  const plan: McpRuntimePlan = {
    cwd,
    generatedAt: new Date().toISOString(),
    servers,
    diagnostics
  };
  const planFile = mcpPlanFileForCwd(cwd);
  mkdirSync(dirname(planFile), { recursive: true });
  writeFileSync(planFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  return planFile;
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

function sanitizeToolSegment(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "server";
}

export function readMcpRuntimePlan(cwd: string): McpRuntimePlan | undefined {
  const planFile = mcpPlanFileForCwd(cwd);
  if (!existsSync(planFile)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(planFile, "utf8")) as McpRuntimePlan;
    return parsed && Array.isArray(parsed.servers) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function deferredMcpToolNames(cwd: string): Set<string> {
  const plan = readMcpRuntimePlan(cwd);
  return new Set((plan?.servers ?? []).flatMap((server) => server.config.toolLoading === "deferred"
    ? (server.config.tools ?? []).map((tool) => `${server.toolPrefix}${sanitizeToolSegment(tool.name)}`)
    : []));
}
