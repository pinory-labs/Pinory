import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { appHomeDir, internalPiExtensionPath } from "./paths.ts";
import { readCachedMcpTools } from "./mcp-cache.ts";
import { discoverPluginResources } from "./plugin-discovery.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { pathKey } from "./path-utils.ts";
import type { UiMcpServerConfig } from "./types.ts";

export type McpServerPlan = {
  projectPath: string;
  pluginId: string;
  pluginName: string;
  pluginPath: string;
  pluginVersion?: string;
  manifestFingerprint: string;
  serverName: string;
  toolPrefix: string;
  config: UiMcpServerConfig;
};

export type McpRuntimePlan = {
  cwd: string;
  generatedAt: string;
  servers: McpServerPlan[];
};

export const mcpPlanDir = join(appHomeDir, ".piagentui", "mcp-plans");
export const mcpBridgeExtensionDir = internalPiExtensionPath("mcp-bridge");

export async function collectMcpServerPlans(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  includeCachedTools?: boolean;
}): Promise<McpServerPlan[]> {
  await options.settingsManager.reload();
  const plans: McpServerPlan[] = [];

  for (const resource of discoverPluginResources(options)) {
    const manifest = readPluginManifest(resource.path);
    if (!manifest.mcp?.servers) continue;
    for (const [serverName, config] of Object.entries(manifest.mcp.servers)) {
      const basePlan = {
        projectPath: resolve(options.cwd),
        pluginId: manifest.id,
        pluginName: manifest.name ?? manifest.id,
        pluginPath: resource.path,
        pluginVersion: manifest.version,
        manifestFingerprint: pluginManifestFingerprint(manifest.manifestPath),
        serverName,
        toolPrefix: `mcp__${sanitizeToolSegment(manifest.id)}__${sanitizeToolSegment(serverName)}__`,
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
