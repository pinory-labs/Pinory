import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);

export const projectRoot = resolve(dirname(currentFile), "../..");
export const appDir = join(projectRoot, "app");
export const buildDir = join(projectRoot, "build");
const runningCompiledServer = !relative(buildDir, currentFile).startsWith("..") && relative(buildDir, currentFile) !== currentFile;
export const docsDir = join(projectRoot, "docs");
export const docsReadmeFile = join(docsDir, "README.md");
export const resourcesDir = join(projectRoot, "resources");
export const resourceSettingsFile = join(resourcesDir, "settings.json");
export const resourceSkillsDir = join(resourcesDir, "skills");
export const resourcePromptsDir = join(resourcesDir, "prompts");
export const resourceExtensionsDir = join(resourcesDir, "extensions");
export const resourceAppsDir = join(resourcesDir, "apps");
export const resourceThemesDir = join(resourcesDir, "themes");
export const resourcePresetsDir = join(resourcesDir, "presets");
export const userdataDir = join(projectRoot, "userdata");
export const appHomeDir = resolve(process.env.PINORY_HOME ?? process.env.PIAGENTUI_HOME ?? userdataDir);
export const runtimeHomeDir = resolve(process.env.PINORY_RUNTIME_HOME ?? process.env.PIAGENTUI_RUNTIME_HOME ?? join(appHomeDir, "runtime-home"));
export const runtimeDir = resolve(process.env.PINORY_RUNTIME_DIR ?? process.env.PIAGENTUI_RUNTIME_DIR ?? join(projectRoot, "runtime"));
export const agentDir = join(appHomeDir, ".pi");
export const hostStateDir = join(agentDir, "pinory");
export const cacheDir = resolve(process.env.PINORY_CACHE_DIR ?? process.env.PIAGENTUI_CACHE_DIR ?? join(agentDir, "cache"));
export const defaultProjectDir = join(appHomeDir, "default");
export const projectsFile = join(appHomeDir, "projects.json");
export const uploadsDir = join(appHomeDir, "uploads");
export const sessionDir = join(agentDir, "sessions");
export const sessionTrashDir = join(agentDir, "sessions-trash");
export const globalModelsFile = join(agentDir, "models.json");
export const globalSettingsFile = join(agentDir, "settings.json");
export const globalSystemPromptFile = join(agentDir, "SYSTEM.md");
export const globalAppendSystemPromptFile = join(agentDir, "APPEND_SYSTEM.md");
export const runtimeNodeDir = join(runtimeDir, "node");
export const runtimeGitDir = join(runtimeDir, "git");
export const nodeExe = join(runtimeNodeDir, "node.exe");
export const piPackageDir = join(projectRoot, "node_modules", "@earendil-works", "pi-coding-agent");
export const piCli = join(piPackageDir, "dist", "cli.js");

export function internalPiExtensionPath(name: string): string {
  const compiledPath = join(buildDir, "pi-extensions", name, "index.js");
  if (runningCompiledServer) return compiledPath;
  return join(appDir, "core", "pi-extensions", name);
}
