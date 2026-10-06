import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { hostStateDir, internalPiExtensionPath } from "./paths.ts";
import { readCachedMcpTools } from "./mcp-cache.ts";
import { discoverPluginResources } from "./plugin-discovery.ts";
import { readPluginConfigState, readPluginManifest, resolvePluginSecrets } from "./plugin-manifest.ts";
import { pathKey } from "./path-utils.ts";
import { listProjects } from "./project-store.ts";
import type { UiMcpServerConfig, UiResolvedPluginSecrets } from "./types.ts";

export type McpServerPlan = {
  coreService?: "browser";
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

export type McpRuntimePlan = {
  cwd: string;
  generatedAt: string;
  servers: McpServerPlan[];
};

export const mcpPlanDir = join(hostStateDir, "mcp-plans");
export const mcpBridgeExtensionDir = internalPiExtensionPath("mcp-bridge");

export async function collectMcpServerPlans(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  includeCachedTools?: boolean;
  includeDisabled?: boolean;
}): Promise<McpServerPlan[]> {
  await options.settingsManager.reload();
  const plans: McpServerPlan[] = [];
  const projectId = listProjects().find((project) => pathKey(project.path) === pathKey(options.cwd))?.id;

  for (const resource of discoverPluginResources(options)) {
    const manifest = readPluginManifest(resource.path);
    if (manifest.id === "pi-browser-automation") continue;
    if (!manifest.mcp?.servers) continue;
    const pluginConfig = readPluginConfigState(options.cwd, manifest.id, manifest, options.agentDir).effective;
    const resolvedSecrets = resolvePluginSecrets(manifest.secrets, pluginConfig);
    for (const [serverName, config] of Object.entries(manifest.mcp.servers)) {
      const basePlan = {
        projectPath: resolve(options.cwd),
        projectId,
        pluginId: manifest.id,
        pluginName: manifest.name ?? manifest.id,
        pluginPath: resource.path,
        pluginVersion: manifest.version,
        manifestFingerprint: pluginManifestFingerprint(manifest.manifestPath),
        serverName,
        toolPrefix: `mcp__${sanitizeToolSegment(manifest.id)}__${sanitizeToolSegment(serverName)}__`,
        secrets: resolvedSecrets,
        config: resolveMcpServerConfig(config, resource.path)
      };
      plans.push({
        ...basePlan,
        config: resolveMcpServerConfigWithTools(basePlan, options.includeCachedTools !== false)
      });
    }
  }

  const { coreBrowserPlan } = await import("./browser/plan.ts");
  plans.push(coreBrowserPlan(options.cwd, projectId));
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

export function writeMcpRuntimePlan(cwd: string, servers: McpServerPlan[]): string {
  const plan: McpRuntimePlan = {
    cwd,
    generatedAt: new Date().toISOString(),
    servers
  };
  const planFile = mcpPlanFileForCwd(cwd);
  mkdirSync(dirname(planFile), { recursive: true });
  writeFileSync(planFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  return planFile;
}

function resolveMcpServerConfig(config: UiMcpServerConfig, pluginPath: string): UiMcpServerConfig {
  if (config.transport !== "stdio") return config;
  return {
    ...config,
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

export function hasMcpServers(servers: McpServerPlan[]): boolean {
  return servers.length > 0;
}

export function defaultMcpPlanPath(): string {
  return mcpPlanDir;
}

export function mcpPlanFileForCwd(cwd: string): string {
  const hash = createHash("sha1").update(pathKey(cwd)).digest("hex").slice(0, 16);
  return join(mcpPlanDir, `${hash}.json`);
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
