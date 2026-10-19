import { discoverExtensionResources } from "./extension-discovery.ts";
import { resolveExtensionRuntimeEntry } from "./extension-assets.ts";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  type CreateAgentSessionServicesOptions,
  type SettingsManager
} from "@earendil-works/pi-coding-agent";
import {
  docsReadmeFile,
  globalAppendSystemPromptFile,
  globalSystemPromptFile,
  internalPiExtensionPath,
  projectRoot,
  resourcePromptsDir,
  resourceSettingsFile,
  resourcesDir,
  resourceSkillsDir,
  resourceThemesDir
} from "./paths.ts";
import { prepareMcpToolMetadata } from "./mcp-cache.ts";
import { enabledCapabilityKinds } from "./model-config.ts";
import { collectMcpServerPlans, defaultMcpPlanPath, writeMcpRuntimePlan } from "./mcp-plan.ts";
import { buildDirectoryRestrictionPrompt, readProjectRuntimeSettings } from "./project-settings.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { governedCodemodeExtension } from "./governed-codemode.ts";
import { findProjectNameByPath } from "./project-store.ts";
import { agentToolPolicy } from "./agent-tool-policy.ts";

type ResourceLoaderOptions = NonNullable<CreateAgentSessionServicesOptions["resourceLoaderOptions"]>;
type AgentsFilesOverride = NonNullable<ResourceLoaderOptions["agentsFilesOverride"]>;

interface PinoryResourceSettings {
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

const systemPromptNames = ["SYSTEM.md", "system.md"];
const appendSystemPromptNames = ["APPEND_SYSTEM.md", "append_system.md"];
const agentsFileNames = ["AGENTS.md", "agents.md"];
const modelCapabilityExtensionDir = internalPiExtensionPath("model-capabilities");
const identityStartMarker = "<!-- PINORY_ASSISTANT_IDENTITY_START -->";
const identityEndMarker = "<!-- PINORY_ASSISTANT_IDENTITY_END -->";
const windowsAbsolutePathPattern = /^[A-Za-z]:[\\/]/;

export async function createPinoryResourceOptions(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  noTools?: boolean;
  catalogOnly?: boolean;
}): Promise<ResourceLoaderOptions> {
  await options.settingsManager.reload();

  if (options.noTools) return {
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPromptOverride: () => "", appendSystemPromptOverride: () => [], agentsFilesOverride: createAgentsFilesOverride(),
    extensionFactories: [agentToolPolicy, (pi) => { pi.on("before_agent_start", event => { event.systemPromptOptions.forceSystemPrompt = ""; }); }]
  };

  const resourceSettings = readResourceSettings();
  const enabledExtensionPaths = await collectEnabledExtensionPaths(options.cwd, options.agentDir, options.settingsManager);
  const additionalSkillPaths = dedupePaths([
    ...collectBuiltInResourcePaths(resourceSkillsDir, resourceSettings.skills),
    ...collectExistingPaths([
      join(options.agentDir, "skills"),
      join(options.cwd, ".pi", "skills")
    ]),
    ...discoverExtensionResources(options).flatMap(resource => resource.manifest.skills.map(entry => resolve(resource.path, entry)))
  ]);
  // Management queries need Skill metadata without preparing any executable resources.
  if (options.catalogOnly) return {
    noExtensions: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalSkillPaths,
    systemPromptOverride: () => "", appendSystemPromptOverride: () => [], agentsFilesOverride: createAgentsFilesOverride()
  };

  const { servers: mcpServerPlans, diagnostics } = await prepareMcpToolMetadata(await collectMcpServerPlans(options));
  const enabledModelCapabilityKinds = enabledCapabilityKinds(["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"], options.cwd);
  process.env.PINORY_MCP_PLAN_DIR = defaultMcpPlanPath();
  process.env.PINORY_MODEL_CAPABILITY_KINDS = enabledModelCapabilityKinds.join(",");
  writeMcpRuntimePlan(options.cwd, mcpServerPlans, diagnostics);
  const systemPrompt = buildSystemPrompt(options.cwd, options.agentDir);
  const appendSystemPrompt = buildAppendSystemPrompt(options.cwd, options.agentDir);
  // Host-owned factories share native modules and avoid Jiti's cold loader cost.
  const extensionFactories: NonNullable<ResourceLoaderOptions["extensionFactories"]> = [
    { name: "pinory-agent-tool-policy", factory: agentToolPolicy },
    { name: "pinory-app-interaction", factory: (await import("./pi-extensions/app-interaction/index.ts")).default },
    { name: "pinory-context-errors", factory: (await import("./pi-extensions/context-errors/index.ts")).default },
    { name: "pinory-compaction", factory: (await import("./pi-extensions/compaction/index.ts")).default },
    { name: "pinory-media-references", factory: (await import("./pi-extensions/media-references/index.ts")).default },
    { name: "pinory-turn-plan", factory: (await import("./pi-extensions/turn-plan/index.ts")).default }
  ];
  if (mcpServerPlans.length || diagnostics.length) extensionFactories.push({
    name: "pinory-mcp-bridge", factory: (await import("./pi-extensions/mcp-bridge/index.ts")).default
  });
  // This factory also carries the execution policy for unrestricted projects;
  // the directory-specific checks remain conditional inside the extension.
  extensionFactories.push({
    name: "pinory-directory-guard", factory: (await import("./pi-extensions/directory-guard/index.ts")).default
  });
  if (readProjectRuntimeSettings(options.cwd).codemodeEnabled) extensionFactories.push(governedCodemodeExtension);

  const resourceOptions: ResourceLoaderOptions = {
    noExtensions: true,
    extensionFactories,
    additionalExtensionPaths: dedupePaths([
      ...enabledExtensionPaths,
      ...(enabledModelCapabilityKinds.length > 0 ? [modelCapabilityExtensionDir] : [])
    ]),
    additionalSkillPaths,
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
  _settingsManager: SettingsManager
): Promise<string[]> {
  const settings = readProjectRuntimeSettings(cwd);
  const runner = getSecurityRuntime(cwd, settings).broker.getPolicy().runner?.defaultBackend;
  const managedExecutionRequired = settings.executionProfile === "isolated-strict"
    || Boolean(runner && !["local", "restricted-local"].includes(runner));
  return dedupePaths(discoverExtensionResources({ cwd, agentDir }).flatMap(resource => {
    // Project/global Pi extension factories execute inside the Core process.
    // When an OS-managed backend is required they cannot be handed to Pi's in-process loader. System
    // packages are installation-trusted; package handlers still use Runner.
    if (managedExecutionRequired && resource.scope !== "system" && resource.manifest.runtimeEntries.length > 0) {
      console.warn(`[Pinory] Skipping ${resource.scope} extension ${resource.kind}:${resource.manifest.id} runtimeEntries because an isolated Runner is required; use a package MCP/JSON/HTTP handler or trusted-local mode.`);
      return [];
    }
    return resource.manifest.runtimeEntries.map(entry => resolveExtensionRuntimeEntry(resource.path, entry).entryPath);
  }));
}

function buildSystemPrompt(cwd: string, agentDir: string): string | undefined {
  return joinPromptSections(readPromptSections([
    findExistingFile(resourcePromptsDir, systemPromptNames),
    findExistingFile(agentDir, systemPromptNames) ?? globalSystemPromptFile,
    findExistingFile(join(cwd, ".pi"), systemPromptNames)
  ]));
}

function buildAppendSystemPrompt(cwd: string, agentDir: string): string[] {
  const appendSections = readPromptSections([
    findExistingFile(resourcePromptsDir, appendSystemPromptNames),
    findExistingFile(agentDir, appendSystemPromptNames) ?? globalAppendSystemPromptFile,
    findExistingFile(join(cwd, ".pi"), appendSystemPromptNames)
  ]).map(stripLegacyIdentityBlock).filter((section) => section.trim().length > 0);
  const docsReadmePrompt = buildDocsReadmePrompt();
  const agentSections = buildAgentsPromptSections(cwd, agentDir);
  const assistantIdentity = buildAssistantIdentity(cwd);
  const directoryRestrictionPrompt = buildDirectoryRestrictionPrompt(cwd);
  return [
    ...appendSections,
    ...(docsReadmePrompt ? [docsReadmePrompt] : []),
    ...(assistantIdentity ? [assistantIdentity] : []),
    ...agentSections,
    ...(directoryRestrictionPrompt ? [directoryRestrictionPrompt] : [])
  ];
}

function buildDocsReadmePrompt(): string | undefined {
  if (!existsSync(docsReadmeFile)) return undefined;
  return `涉及 Pinory 行为时，优先阅读这个文档入口：${docsReadmeFile}。再按其中链接继续阅读同目录相关文档。`;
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

function collectExistingPaths(paths: string[]): string[] {
  return paths.filter((path) => existsSync(path));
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

function readResourceSettings(): PinoryResourceSettings {
  const raw = readTextFile(resourceSettingsFile);
  if (!raw) return {};

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return {};
    return {
      skills: readStringArray(parsed, "skills"),
      prompts: readStringArray(parsed, "prompts"),
      themes: readStringArray(parsed, "themes")
    };
  } catch (error) {
    console.warn(`Could not read Pinory resource settings: ${formatError(error)}`);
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
