import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  DefaultPackageManager,
  type CreateAgentSessionServicesOptions,
  type SettingsManager
} from "@earendil-works/pi-coding-agent";
import {
  globalAppendSystemPromptFile,
  globalSystemPromptFile,
  projectRoot,
  resourceExtensionsDir,
  resourcePromptsDir,
  resourceSettingsFile,
  resourcesDir,
  resourceSkillsDir,
  resourceThemesDir
} from "./paths.ts";
import { directoryGuardExtensionDir, isDirectoryRestrictionEnabled } from "./directory-guard.ts";
import { collectMcpServerPlans, defaultMcpPlanPath, hasMcpServers, mcpBridgeExtensionDir, writeMcpRuntimePlan } from "./mcp-plan.ts";
import { discoverPluginResources } from "./plugin-discovery.ts";
import { isExtensionAllowedByPluginSettings, readPluginSkillPaths } from "./plugin-manifest.ts";
import { buildDirectoryRestrictionPrompt } from "./project-settings.ts";
import { findProjectNameByPath } from "./project-store.ts";

type ResourceLoaderOptions = NonNullable<CreateAgentSessionServicesOptions["resourceLoaderOptions"]>;
type AgentsFilesOverride = NonNullable<ResourceLoaderOptions["agentsFilesOverride"]>;

interface PiAgentUiResourceSettings {
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

const systemPromptNames = ["SYSTEM.md", "system.md"];
const appendSystemPromptNames = ["APPEND_SYSTEM.md", "append_system.md"];
const agentsFileNames = ["AGENTS.md", "agents.md"];
const identityStartMarker = "<!-- PIAGENTUI_ASSISTANT_IDENTITY_START -->";
const identityEndMarker = "<!-- PIAGENTUI_ASSISTANT_IDENTITY_END -->";
const windowsAbsolutePathPattern = /^[A-Za-z]:[\\/]/;

export async function createPiAgentUiResourceOptions(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
}): Promise<ResourceLoaderOptions> {
  await options.settingsManager.reload();

  const resourceSettings = readResourceSettings();
  const enabledExtensionPaths = await collectEnabledExtensionPaths(options.cwd, options.agentDir, options.settingsManager);
  const mcpServerPlans = await collectMcpServerPlans(options);
  process.env.PIAGENTUI_MCP_PLAN_DIR = defaultMcpPlanPath();
  writeMcpRuntimePlan(options.cwd, mcpServerPlans);
  const resourceExtensionPaths = resolveConfiguredResourcePaths(resourceSettings.extensions, resourcesDir);
  const systemPrompt = buildSystemPrompt(options.cwd, options.agentDir);
  const appendSystemPrompt = buildAppendSystemPrompt(options.cwd, options.agentDir);

  const resourceOptions: ResourceLoaderOptions = {
    noExtensions: true,
    additionalExtensionPaths: dedupePaths([
      ...(isDirectoryRestrictionEnabled(options.cwd) ? [directoryGuardExtensionDir] : []),
      ...enabledExtensionPaths,
      ...(hasMcpServers(mcpServerPlans) ? [mcpBridgeExtensionDir] : []),
      ...resourceExtensionPaths
    ]),
    additionalSkillPaths: dedupePaths([
      ...collectBuiltInResourcePaths(resourceSkillsDir, resourceSettings.skills),
      ...enabledExtensionPaths.flatMap((extensionPath) => readPluginSkillPaths(extensionPath))
    ]),
    additionalPromptTemplatePaths: collectBuiltInResourcePaths(resourcePromptsDir, resourceSettings.prompts),
    additionalThemePaths: collectBuiltInResourcePaths(resourceThemesDir, resourceSettings.themes),
    agentsFilesOverride: createAgentsFilesOverride()
  };

  if (systemPrompt) {
    resourceOptions.systemPrompt = systemPrompt;
  }
  if (appendSystemPrompt.length > 0) {
    resourceOptions.appendSystemPrompt = appendSystemPrompt;
  }

  return resourceOptions;
}

async function collectEnabledExtensionPaths(
  cwd: string,
  agentDir: string,
  settingsManager: SettingsManager
): Promise<string[]> {
  const packageManager = new DefaultPackageManager({ cwd, agentDir, settingsManager });
  const resolvedPaths = await packageManager.resolve();
  return dedupePaths([
    ...resolvedPaths.extensions
      .filter((resource) =>
        resource.enabled &&
        resource.metadata.source !== "auto" &&
        isExtensionAllowedByPluginSettings(cwd, agentDir, resource.path)
      )
      .map((resource) => resource.path),
    ...discoverPluginResources({ cwd, agentDir }).map((resource) => resource.path)
  ]);
}

function buildSystemPrompt(cwd: string, agentDir: string): string | undefined {
  return joinPromptSections(
    readPromptSections([
      findExistingFile(resourcePromptsDir, systemPromptNames),
      findExistingFile(agentDir, systemPromptNames) ?? globalSystemPromptFile,
      findExistingFile(join(cwd, ".pi"), systemPromptNames)
    ])
  );
}

function buildAppendSystemPrompt(cwd: string, agentDir: string): string[] {
  const appendSections = readPromptSections([
    findExistingFile(resourcePromptsDir, appendSystemPromptNames),
    findExistingFile(agentDir, appendSystemPromptNames) ?? globalAppendSystemPromptFile,
    findExistingFile(join(cwd, ".pi"), appendSystemPromptNames)
  ]).map(stripLegacyIdentityBlock).filter((section) => section.trim().length > 0);
  const agentSections = buildAgentsPromptSections(cwd, agentDir);
  const assistantIdentity = buildAssistantIdentity(cwd);
  const directoryRestrictionPrompt = buildDirectoryRestrictionPrompt(cwd);
  return [
    ...appendSections,
    ...(assistantIdentity ? [assistantIdentity] : []),
    ...agentSections,
    ...(directoryRestrictionPrompt ? [directoryRestrictionPrompt] : [])
  ];
}

function buildAgentsPromptSections(cwd: string, agentDir: string): string[] {
  const configuredSections = readPromptSections([
    findExistingFile(agentDir, agentsFileNames),
    findExistingFile(join(cwd, ".pi"), agentsFileNames)
  ]).map(stripLegacyIdentityBlock).filter((section) => section.trim().length > 0);
  if (configuredSections.length > 0) return configuredSections;
  return readPromptSections([
    findExistingFile(resourcePromptsDir, agentsFileNames)
  ]).map(stripLegacyIdentityBlock).filter((section) => section.trim().length > 0);
}

function buildAssistantIdentity(cwd: string): string | undefined {
  const name = findProjectNameByPath(cwd);
  return name ? `你的名字是：${name}。` : undefined;
}

function createAgentsFilesOverride(): AgentsFilesOverride {
  return () => ({ agentsFiles: [] });
}

function collectBuiltInResourcePaths(defaultDir: string, configuredPaths: string[] | undefined): string[] {
  const paths: string[] = [];
  if (existsSync(defaultDir)) {
    paths.push(defaultDir);
  }
  paths.push(...resolveConfiguredResourcePaths(configuredPaths, resourcesDir));
  return dedupePaths(paths);
}

function resolveConfiguredResourcePaths(paths: string[] | undefined, baseDir: string): string[] {
  return (paths ?? []).map((path) => resolveResourcePath(path, baseDir));
}

function resolveResourcePath(path: string, baseDir: string): string {
  if (isAbsolute(path) || windowsAbsolutePathPattern.test(path) || path.startsWith("\\\\")) {
    return path;
  }
  return resolve(baseDir, path);
}

function readResourceSettings(): PiAgentUiResourceSettings {
  const raw = readTextFile(resourceSettingsFile);
  if (!raw) return {};

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return {};
    return {
      extensions: readStringArray(parsed, "extensions"),
      skills: readStringArray(parsed, "skills"),
      prompts: readStringArray(parsed, "prompts"),
      themes: readStringArray(parsed, "themes")
    };
  } catch (error) {
    console.warn(`Could not read PiAgentUI resource settings: ${formatError(error)}`);
    return {};
  }
}

function readStringArray(record: Record<string, unknown>, key: string): string[] | undefined {
  const value = record[key];
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function findExistingFile(dir: string, names: string[]): string | undefined {
  for (const name of names) {
    const filePath = join(dir, name);
    if (existsSync(filePath)) return filePath;
  }
  return undefined;
}

function readPromptSections(files: Array<string | undefined>): string[] {
  const sections: string[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    if (!file || !existsSync(file)) continue;
    const content = readTextFile(file)?.trim();
    if (!content || seen.has(content)) continue;
    seen.add(content);
    sections.push(content);
  }

  return sections;
}

function joinPromptSections(sections: string[]): string | undefined {
  if (sections.length === 0) return undefined;
  return sections.join("\n\n");
}

function readTextFile(filePath: string): string | undefined {
  try {
    if (!existsSync(filePath)) return undefined;
    return readFileSync(filePath, "utf8");
  } catch (error) {
    console.warn(`Could not read ${filePath}: ${formatError(error)}`);
    return undefined;
  }
}

function stripLegacyIdentityBlock(content: string): string {
  const markerPattern = new RegExp(`${escapeRegExp(identityStartMarker)}[\\s\\S]*?${escapeRegExp(identityEndMarker)}`, "g");
  return content.replace(markerPattern, "").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function dedupePaths(paths: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const key = resolveResourcePath(path, projectRoot).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(path);
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
