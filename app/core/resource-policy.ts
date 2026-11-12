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
  projectRoot,
  resourcePromptsDir,
  resourceSettingsFile,
  resourcesDir,
  resourceSkillsDir,
  resourceThemesDir
} from "./paths.ts";
import { prepareMcpToolMetadata } from "./mcp-cache.ts";
import { enabledCapabilityKinds } from "./model-config.ts";
import { collectMcpServerPlans, writeMcpRuntimePlan } from "./mcp-plan.ts";
import { buildExecutionBoundaryPrompt, readProjectRuntimeSettings } from "./project-settings.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { governedCodemodeExtension } from "./governed-codemode.ts";
import { findProjectNameByPath } from "./project-store.ts";
import { agentToolPolicy } from "./agent-tool-policy.ts";
import { agentPromptPaths } from "./agent-prompt-paths.ts";
import { ExecutionPathContext } from "./security/execution-path-context.ts";
import { promptFileNames } from "../shared/prompt-settings.ts";
import { pathKey } from "./path-utils.ts";
import { readProjectAgent } from "./project-agents.ts";
import { pathInside } from "./security/resources.ts";
import type { PiRuntimeOwner } from './pi-runtime-owner.ts';

type ResourceLoaderOptions = NonNullable<CreateAgentSessionServicesOptions["resourceLoaderOptions"]>;
type AgentsFilesOverride = NonNullable<ResourceLoaderOptions["agentsFilesOverride"]>;

interface PinoryResourceSettings {
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

const systemPromptNames = promptFileNames.system;
const appendSystemPromptNames = promptFileNames.append;
const agentsFileNames = promptFileNames.agents;
const windowsAbsolutePathPattern = /^[A-Za-z]:[\\/]/;

export async function createPinoryResourceOptions(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
  noTools?: boolean;
  catalogOnly?: boolean;
  piRuntimeOwner?: PiRuntimeOwner;
}): Promise<ResourceLoaderOptions> {
  await options.settingsManager.reload();

  if (options.noTools) return {
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPromptOverride: () => "", appendSystemPromptOverride: () => [], agentsFilesOverride: createAgentsFilesOverride(),
    extensionFactories: [agentToolPolicy, (pi) => { pi.on("before_agent_start", event => { event.systemPromptOptions.forceSystemPrompt = ""; }); }]
  };

  const resourceSettings = readResourceSettings();
  const agent = options.catalogOnly ? undefined : readProjectAgent(options.cwd);
  const selectedExtensions = agent?.extensions.mode === "select" ? new Set(agent.extensions.extensionIds) : undefined;
  const allExtensionResources = discoverExtensionResources({ cwd: options.cwd, agentDir: options.agentDir });
  const extensionResources = allExtensionResources.filter(resource => !selectedExtensions || selectedExtensions.has(`${resource.kind}:${resource.manifest.id}`));
  const additionalSkillPaths = dedupePaths([
    ...collectBuiltInResourcePaths(resourceSkillsDir, resourceSettings.skills),
    ...collectExistingPaths([
      join(options.agentDir, "skills"),
      join(options.cwd, ".pi", "skills")
    ]),
    ...extensionResources.flatMap(resource => resource.manifest.skills.map(entry => resolve(resource.path, entry)))
  ]);
  // Management queries need Skill metadata without preparing any executable resources.
  if (options.catalogOnly) return {
    noExtensions: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalSkillPaths,
    systemPromptOverride: () => "", appendSystemPromptOverride: () => [], agentsFilesOverride: createAgentsFilesOverride()
  };

  const managedExecutionRequired = requiresManagedExecution(options.cwd);
  const enabledExtensionPaths = collectEnabledExtensionPaths(extensionResources);

  const { servers: mcpServerPlans, diagnostics } = await prepareMcpToolMetadata(await collectMcpServerPlans({
    cwd: options.cwd, agentDir: options.agentDir, settingsManager: options.settingsManager,
    settingsAlreadyLoaded: true, resources: extensionResources, includeCachedTools: false
  }));
  const enabledModelCapabilityKinds = enabledCapabilityKinds(["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"], options.cwd);
  writeMcpRuntimePlan(options.cwd, mcpServerPlans, diagnostics);
  const systemPrompt = buildSystemPrompt(options.cwd, options.agentDir);
  const appendSystemPrompt = buildAppendSystemPrompt(options.cwd, options.agentDir);
  // Host-owned factories share native modules and avoid Jiti's cold loader cost.
  const extensionFactories: NonNullable<ResourceLoaderOptions["extensionFactories"]> = [
    { name: "pinory-agent-tool-policy", factory: agentToolPolicy },
    { name: "pinory-agent-prompt-paths", factory: agentPromptPaths },
    { name: "pinory-collaboration", factory: (await import("./pi-extensions/collaboration/index.ts")).default },
    { name: "pinory-app-interaction", factory: (await import("./pi-extensions/app-interaction/index.ts")).default },
    { name: "pinory-resource-management", factory: (await import("./pi-extensions/resource-management/index.ts")).default },
    { name: "pinory-process-management", factory: (await import("./pi-extensions/process-management/index.ts")).default },
    { name: "pinory-compaction", factory: (await import("./pi-extensions/compaction/index.ts")).default },
    { name: "pinory-media-references", factory: (await import("./pi-extensions/media-references/index.ts")).default },
    { name: "pinory-turn-plan", factory: (await import("./pi-extensions/turn-plan/index.ts")).default }
  ];
  if (enabledModelCapabilityKinds.length > 0) {
    const { default: modelCapabilities } = await import("./pi-extensions/model-capabilities/index.ts");
    extensionFactories.push({ name: "pinory-model-capabilities", factory: pi => modelCapabilities(pi, enabledModelCapabilityKinds) });
  }
  if (mcpServerPlans.length || diagnostics.length) extensionFactories.push({
    name: "pinory-mcp-bridge", factory: (await import("./pi-extensions/mcp-bridge/index.ts")).default
  });
  // This factory also carries the execution policy for unrestricted projects;
  // the directory-specific checks remain conditional inside the extension.
  const { default: directoryGuard } = await import("./pi-extensions/directory-guard/index.ts");
  extensionFactories.push({
    name: "pinory-directory-guard", factory: pi => directoryGuard(pi, { agentDir: options.agentDir })
  });
  if (readProjectRuntimeSettings(options.cwd).codemodeEnabled) extensionFactories.push(governedCodemodeExtension);
  const packagePiResources = extensionResources.filter(resource => resource.scope !== "system" && resource.manifest.runtimeEntries.length);
  if (packagePiResources.length) {
    const { bindPackagePiRuntime } = await import("./pi-runtime-bridge.ts");
    for (const resource of packagePiResources) {
      extensionFactories.push({ name: "pinory-package-" + resource.kind + "-" + resource.manifest.id,
        factory: pi => bindPackagePiRuntime(pi, { cwd: options.cwd, resource, localModule: !managedExecutionRequired, owner: options.piRuntimeOwner }) });
    }
  }

  const resourceOptions: ResourceLoaderOptions = {
    noExtensions: true,
    extensionFactories,
    additionalExtensionPaths: dedupePaths([
      ...enabledExtensionPaths
    ]),
    additionalSkillPaths,
    additionalPromptTemplatePaths: collectBuiltInResourcePaths(resourcePromptsDir, resourceSettings.prompts),
    additionalThemePaths: collectBuiltInResourcePaths(resourceThemesDir, resourceSettings.themes),
    agentsFilesOverride: createAgentsFilesOverride()
  };
  if (selectedExtensions) resourceOptions.skillsOverride = base => ({ ...base, skills: base.skills.filter(skill => {
    const parent = allExtensionResources.find(resource => pathInside(resource.path, skill.filePath));
    return parent ? selectedExtensions.has(`${parent.kind}:${parent.manifest.id}`) : selectedExtensions.has(`skill:${skill.name}`);
  }) });

  if (systemPrompt) {
    resourceOptions.systemPrompt = systemPrompt;
  }
  if (appendSystemPrompt.length > 0) {
    resourceOptions.appendSystemPrompt = appendSystemPrompt;
  }

  return resourceOptions;
}

function requiresManagedExecution(cwd: string): boolean {
  const settings = readProjectRuntimeSettings(cwd);
  const runner = getSecurityRuntime(cwd, settings).broker.getPolicy().runner?.defaultBackend;
  return settings.executionMode === "project-isolated"
    || Boolean(runner && !["local", "restricted-local"].includes(runner));
}

function collectEnabledExtensionPaths(
  resources: readonly ReturnType<typeof discoverExtensionResources>[number][]
): string[] {
  return dedupePaths(resources.flatMap(resource => {
    // System packages are installation-trusted. Project/global entries use a
    // project-owned Worker in both modes, so their cwd and API stay identical.
    if (resource.scope !== "system") return [];
    return resource.manifest.runtimeEntries.map(entry => resolveExtensionRuntimeEntry(resource.path, entry).entryPath);
  }));
}

function buildSystemPrompt(cwd: string, agentDir: string): string | undefined {
  return readPromptSections([
    findExistingFile(join(cwd, ".pi"), systemPromptNames),
    findExistingFile(agentDir, systemPromptNames) ?? globalSystemPromptFile,
    findExistingFile(resourcePromptsDir, systemPromptNames)
  ])[0];
}

function buildAppendSystemPrompt(cwd: string, agentDir: string): string[] {
  const appendSections = readPromptSections([
    findExistingFile(resourcePromptsDir, appendSystemPromptNames),
    findExistingFile(agentDir, appendSystemPromptNames) ?? globalAppendSystemPromptFile,
    findExistingFile(join(cwd, ".pi"), appendSystemPromptNames)
  ]).filter((section) => section.trim().length > 0);
  const docsReadmePrompt = buildDocsReadmePrompt(cwd);
  const agentSections = buildAgentsPromptSections(cwd, agentDir);
  const assistantIdentity = buildAssistantIdentity(cwd);
  const executionBoundaryPrompt = buildExecutionBoundaryPrompt(cwd);
  return [
    ...appendSections,
    ...(docsReadmePrompt ? [docsReadmePrompt] : []),
    ...(assistantIdentity ? [assistantIdentity] : []),
    ...agentSections,
    ...(executionBoundaryPrompt ? [executionBoundaryPrompt] : [])
  ];
}

function buildDocsReadmePrompt(cwd: string): string | undefined {
  if (!existsSync(docsReadmeFile)) return undefined;
  const location = new ExecutionPathContext(cwd).displayPath(docsReadmeFile);
  return `涉及 Pinory 行为时，优先阅读这个文档入口：${location}。再按其中链接继续阅读同目录相关文档。`;
}

function buildAgentsPromptSections(cwd: string, agentDir: string): string[] {
  const configuredSections = readPromptSections([
    findExistingFile(agentDir, agentsFileNames),
    findExistingFile(join(cwd, ".pi"), agentsFileNames)
  ]).filter((section) => section.trim().length > 0);
  if (configuredSections.length > 0) return configuredSections;
  return readPromptSections([
    findExistingFile(resourcePromptsDir, agentsFileNames)
  ]).filter((section) => section.trim().length > 0);
}

function buildAssistantIdentity(cwd: string): string | undefined {
  const agent = readProjectAgent(cwd);
  const name = agent?.name ?? findProjectNameByPath(cwd);
  return name ? [`你的名字是：${name}。`, ...(agent?.description ? [`职责：${agent.description}。`] : []), ...(agent?.instructions ? [agent.instructions] : [])].join("\n\n") : undefined;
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

function findExistingFile(dir: string, names: readonly string[]): string | undefined {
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

function readTextFile(filePath: string): string | undefined {
  try {
    if (!existsSync(filePath)) return undefined;
    return readFileSync(filePath, "utf8");
  } catch (error) {
    console.warn(`Could not read ${filePath}: ${formatError(error)}`);
    return undefined;
  }
}

function dedupePaths(paths: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const key = pathKey(resolveResourcePath(path, projectRoot));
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
