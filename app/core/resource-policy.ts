import { agentExtensionResources } from "./agent-extension-selection.ts";
import { discoverExtensionResources } from "./extension-discovery.ts";
import { resolveExtensionRuntimeEntry } from "./extension-assets.ts";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  docsReadmeFile,
  globalAppendSystemPromptFile,
  globalSystemPromptFile,
  projectRoot,
  resourcePromptsDir,
  resourceSettingsFile,
  resourcesDir,
  resourceThemesDir
} from "./paths.ts";
import { enabledCapabilityKinds } from "./model-config.ts";
import { collectMcpServerPlans } from "./mcp-plan.ts";
import { buildExecutionBoundaryPrompt, readProjectRuntimeSettings } from "./project-settings.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { governedCodemodeExtension } from "./governed-codemode.ts";
import { findProjectNameByPath } from "./project-store.ts";
import { agentToolPolicy } from "./agent-tool-policy.ts";
import { agentPromptPaths } from "./agent-prompt-paths.ts";
import { workspaceShellPolicy } from "./workspace-policy.ts";
import { ExecutionPathContext } from "./security/execution-path-context.ts";
import { promptFileNames } from "../shared/prompt-settings.ts";
import { pathKey } from "./path-utils.ts";
import { readProjectAgent } from "./project-agents.ts";
import { agentIdentityPrompt } from "./agent-identity-prompt.ts";
import { additionalAgentSkillPaths, agentSkillSelector } from "./agent-skill-resources.ts";
import type { PiRuntimeOwner } from './pi-runtime-owner.ts';
import { agentSessionFactories, agentSessionPrompt, emptyAgentContextFiles,
  type AgentPromptLayers, type AgentResourceOptions } from "./agent-session-resources.ts";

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
}): Promise<AgentResourceOptions> {
  await options.settingsManager.reload();

  if (options.noTools) return {
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPromptOverride: () => "", appendSystemPromptOverride: () => [], agentsFilesOverride: emptyAgentContextFiles,
    extensionFactories: [agentToolPolicy, (pi) => { pi.on("before_agent_start", event => { event.systemPromptOptions.forceSystemPrompt = ""; }); }]
  };

  const resourceSettings = readResourceSettings();
  const agent = options.catalogOnly ? undefined : readProjectAgent(options.cwd);
  const { installed: allExtensionResources, selected: extensionResources, documents } = agentExtensionResources(options.cwd, options.agentDir, agent?.extensions);
  const additionalSkillPaths = additionalAgentSkillPaths(extensionResources, resourceSettings.skills);
  // Management queries need Skill metadata without preparing any executable resources.
  if (options.catalogOnly) return {
    noExtensions: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalSkillPaths,
    systemPromptOverride: () => "", appendSystemPromptOverride: () => [], agentsFilesOverride: emptyAgentContextFiles
  };

  const managedExecutionRequired = requiresManagedExecution(options.cwd);
  const enabledExtensionPaths = collectEnabledExtensionPaths(extensionResources);

  const mcpServerPlans = await collectMcpServerPlans({
    cwd: options.cwd, agentDir: options.agentDir, settingsManager: options.settingsManager,
    settingsAlreadyLoaded: true, resources: extensionResources, documents,
  });
  const enabledModelCapabilityKinds = enabledCapabilityKinds(["imageGeneration", "videoGeneration", "textToSpeech", "speechToText"], options.cwd);
  // Host-owned factories share native modules and avoid Jiti's cold loader cost.
  const extensionFactories: NonNullable<AgentResourceOptions["extensionFactories"]> = [
    ...agentSessionFactories(),
    { name: "pinory-agent-prompt-paths", factory: agentPromptPaths },
    { name: "pinory-collaboration", factory: (await import("./pi-extensions/collaboration/index.ts")).default },
    { name: "pinory-app-interaction", factory: (await import("./pi-extensions/app-interaction/index.ts")).default },
    { name: "pinory-resource-management", factory: (await import("./pi-extensions/resource-management/index.ts")).default },
    { name: "pinory-process-management", factory: (await import("./pi-extensions/process-management/index.ts")).default },
    { name: "pinory-compaction", factory: (await import("./pi-extensions/compaction/index.ts")).default },
    { name: "pinory-media-references", factory: (await import("./pi-extensions/media-references/index.ts")).default }
  ];
  const botPolicy = workspaceShellPolicy();
  if (botPolicy.privateBots || botPolicy.externalBots)
    extensionFactories.push({ name: "pinory-external-bots", factory: (await import("./pi-extensions/external-bots/index.ts")).default });
  if (extensionResources.some(resource => resource.scope === "system" && resource.enabled && !resource.error && resource.manifest.secretProvider)) {
    const { agentCredentialActionTools } = await import("./credential-actions.ts");
    extensionFactories.push({ name: "pinory-credential-actions", factory: agentCredentialActionTools(options.cwd) });
  }
  if (enabledModelCapabilityKinds.length > 0) {
    const { default: modelCapabilities } = await import("./pi-extensions/model-capabilities/index.ts");
    extensionFactories.push({ name: "pinory-model-capabilities", factory: pi => modelCapabilities(pi, enabledModelCapabilityKinds) });
  }
  if (mcpServerPlans.length) {
    const { default: bindMcpCatalog } = await import("./pi-extensions/mcp-bridge/index.ts");
    extensionFactories.push({ name: "pinory-mcp-bridge", factory: pi => bindMcpCatalog(pi, mcpServerPlans) });
  }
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

  const resourceOptions: AgentResourceOptions = {
    noExtensions: true,
    extensionFactories,
    additionalExtensionPaths: dedupePaths([
      ...enabledExtensionPaths
    ]),
    additionalSkillPaths,
    additionalPromptTemplatePaths: collectBuiltInResourcePaths(resourcePromptsDir, resourceSettings.prompts),
    additionalThemePaths: collectBuiltInResourcePaths(resourceThemesDir, resourceSettings.themes),
    ...agentSessionPrompt(resolveAgentPromptLayers(options.cwd, options.agentDir), {
      documentation: buildDocsReadmePrompt(options.cwd),
      identity: buildAssistantIdentity(options.cwd),
      boundary: buildExecutionBoundaryPrompt(options.cwd),
    })
  };
  if (agent?.extensions.mode === "select") resourceOptions.skillsOverride = base => {
    const select = agentSkillSelector(allExtensionResources, agent.extensions);
    return { ...base, skills: base.skills.filter(skill => select(skill).selected) };
  };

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

function resolveConfiguredAppendSections(cwd: string, agentDir: string): string[] {
  return readPromptSections([
    findExistingFile(resourcePromptsDir, appendSystemPromptNames),
    findExistingFile(agentDir, appendSystemPromptNames) ?? globalAppendSystemPromptFile,
    findExistingFile(join(cwd, ".pi"), appendSystemPromptNames)
  ]).filter((section) => section.trim().length > 0);
}

/**
 * Resolve only the user-configured prompt layers shared by Agent and Bot.
 * Runtime identity, project paths, and execution-boundary instructions are
 * composed by the caller so a detached Bot never inherits host-specific paths.
 */
export function resolveAgentPromptLayers(cwd: string, agentDir: string): AgentPromptLayers {
  const systemPrompt = buildSystemPrompt(cwd, agentDir);
  const appendSystemPrompt = resolveConfiguredAppendSections(cwd, agentDir);
  const agentRules = buildAgentsPromptSections(cwd, agentDir);
  return { ...(systemPrompt ? { systemPrompt } : {}), appendSystemPrompt, agentRules };
}

function buildDocsReadmePrompt(cwd: string): string | undefined {
  if (!existsSync(docsReadmeFile)) return undefined;
  const location = new ExecutionPathContext(cwd).displayPath(docsReadmeFile);
  return `For questions about how Pinory works, start with ${location} and follow its links to the relevant documentation.`;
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
  return name ? agentIdentityPrompt(name, agent?.description, agent?.instructions) : undefined;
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
