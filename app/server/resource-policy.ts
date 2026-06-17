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
  resourceExtensionsDir,
  resourcePromptsDir,
  resourceSettingsFile,
  resourcesDir,
  resourceSkillsDir,
  resourceThemesDir
} from "./paths.ts";
import { isExtensionAllowedByPluginSettings } from "./plugin-settings.ts";

type ResourceLoaderOptions = NonNullable<CreateAgentSessionServicesOptions["resourceLoaderOptions"]>;
type AgentsFilesOverride = NonNullable<ResourceLoaderOptions["agentsFilesOverride"]>;
type AgentsFilesInput = Parameters<AgentsFilesOverride>[0];

interface PiAgentUiResourceSettings {
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

const systemPromptNames = ["SYSTEM.md", "system.md"];
const appendSystemPromptNames = ["APPEND_SYSTEM.md", "append_system.md"];
const agentsFileNames = ["AGENTS.md", "agents.md"];
const windowsAbsolutePathPattern = /^[A-Za-z]:[\\/]/;

export async function createPiAgentUiResourceOptions(options: {
  cwd: string;
  agentDir: string;
  settingsManager: SettingsManager;
}): Promise<ResourceLoaderOptions> {
  await options.settingsManager.reload();

  const resourceSettings = readResourceSettings();
  const enabledExtensionPaths = await collectEnabledExtensionPaths(options.cwd, options.agentDir, options.settingsManager);
  const resourceExtensionPaths = resolveConfiguredResourcePaths(resourceSettings.extensions, resourcesDir);
  const systemPrompt = buildSystemPrompt(options.cwd, options.agentDir);
  const appendSystemPrompt = buildAppendSystemPrompt(options.cwd, options.agentDir);

  const resourceOptions: ResourceLoaderOptions = {
    noExtensions: true,
    additionalExtensionPaths: dedupePaths([...enabledExtensionPaths, ...resourceExtensionPaths]),
    additionalSkillPaths: collectBuiltInResourcePaths(resourceSkillsDir, resourceSettings.skills),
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
  return resolvedPaths.extensions
    .filter((resource) =>
      resource.enabled &&
      resource.metadata.source !== "auto" &&
      isExtensionAllowedByPluginSettings(cwd, agentDir, resource.path)
    )
    .map((resource) => resource.path);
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
  return readPromptSections([
    findExistingFile(resourcePromptsDir, appendSystemPromptNames),
    findExistingFile(agentDir, appendSystemPromptNames) ?? globalAppendSystemPromptFile,
    findExistingFile(join(cwd, ".pi"), appendSystemPromptNames)
  ]);
}

function createAgentsFilesOverride(): AgentsFilesOverride {
  return (base: AgentsFilesInput) => {
    const resourceAgentsFile = findExistingFile(resourcesDir, agentsFileNames);
    if (!resourceAgentsFile) return base;

    const content = readTextFile(resourceAgentsFile);
    if (!content) return base;

    return {
      agentsFiles: dedupeAgentFiles([{ path: resourceAgentsFile, content }, ...base.agentsFiles])
    };
  };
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

function dedupePaths(paths: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const key = resolveResourcePath(path, process.cwd()).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(path);
  }
  return result;
}

function dedupeAgentFiles(files: AgentsFilesInput["agentsFiles"]): AgentsFilesInput["agentsFiles"] {
  const result: AgentsFilesInput["agentsFiles"] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const key = resolve(file.path).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(file);
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
