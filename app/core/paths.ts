import { createHash } from "node:crypto";
import { pathKey } from "./path-utils.ts";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveRuntimeInstallation, resolveRuntimeLayout, resolveVersionedRuntimeDirectory } from "../../resources/extension-runtime/runtime-environment.mjs";
import { runtimeVersions } from "../../resources/extension-runtime/runtime-manager.mjs";
import { currentProjectAgent } from "./agent-context.ts";

const currentFile = fileURLToPath(import.meta.url);

export const projectRoot = resolve(dirname(currentFile), "../..");
const layout = resolveRuntimeLayout(projectRoot);
export const appDir = join(projectRoot, "app");
export const buildDir = join(projectRoot, "build");
const runningCompiledServer = !relative(buildDir, currentFile).startsWith("..") && relative(buildDir, currentFile) !== currentFile;
export const windowsJobDir = join(runningCompiledServer ? buildDir : join(appDir, "core"), "security", "windows-job");
export const docsDir = join(projectRoot, "docs");
export const docsReadmeFile = join(docsDir, "README.md");
export const resourcesDir = join(projectRoot, "resources");
export const systemModelsFile = join(resourcesDir, "models.json");
export const resourceSettingsFile = join(resourcesDir, "settings.json");
export const resourceSkillsDir = join(resourcesDir, "skills");
export const resourcePromptsDir = join(resourcesDir, "prompts");
export const resourceExtensionsDir = join(resourcesDir, "extensions");
export const resourceAppsDir = join(resourcesDir, "apps");
export const resourceThemesDir = join(resourcesDir, "themes");
export const appHomeDir = layout.home;
export const runtimeHomeDir = layout.runtimeHome;
export const runtimeDir = layout.runtime;
export const agentDir = join(appHomeDir, ".pi");
export const hostStateDir = join(agentDir, "pinory");
export const cacheDir = layout.cache;
export const logsDir = layout.logs;
export const tempDir = join(runtimeHomeDir, "Temp");
export const defaultProjectDir = join(appHomeDir, "default");
export const projectsFile = join(appHomeDir, "projects.json");

/** Persist durable Agent history beside the project that owns it. */
export function projectAgentDir(projectDir: string, id = currentProjectAgent(projectDir)?.agentId ?? "default"): string {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Agent ID 无效");
  return join(resolve(projectDir), ".pi", "agents", id);
}
export function projectSessionDir(projectDir: string, id?: string): string { return join(projectAgentDir(projectDir, id), "sessions"); }
export function projectSessionTrashDir(projectDir: string, id?: string): string { return join(projectAgentDir(projectDir, id), "sessions-trash"); }
export function projectPiDir(projectDir: string): string { return join(resolve(projectDir), ".pi"); }
export function projectPinoryDir(projectDir: string): string { return join(projectPiDir(projectDir), "pinory"); }
export function projectSecurityDir(projectDir: string): string { return join(projectPinoryDir(projectDir), "security"); }
export function projectMcpPlanDir(projectDir: string): string { return join(projectPinoryDir(projectDir), "mcp-plans", currentProjectAgent(projectDir)?.agentId ?? "project"); }
export function mcpPlanFileForCwd(projectDir: string): string {
  const hash = createHash("sha1").update(pathKey(projectDir)).digest("hex").slice(0, 16);
  return join(projectMcpPlanDir(projectDir), `${hash}.json`);
}
export function projectMediaTaskFile(projectDir: string): string { return join(projectPinoryDir(projectDir), "media-tasks.json"); }
export function projectPlatformActivityFile(projectDir: string): string { return join(projectPinoryDir(projectDir), "platform-activity.json"); }
export function projectPlatformRemindersFile(projectDir: string): string { return join(projectPinoryDir(projectDir), "platform-reminders.json"); }
export function projectAppLaunchesFile(projectDir: string): string { return join(projectPinoryDir(projectDir), "app-launches.json"); }
export function projectWorkspaceAccessFile(projectDir: string): string { return join(projectPinoryDir(projectDir), "workspace-access.json"); }
export function projectBackgroundDb(projectDir: string): string { return join(projectPinoryDir(projectDir), "background.sqlite"); }
export function projectBackgroundRepairsDir(projectDir: string): string { return join(projectPinoryDir(projectDir), "background-repairs"); }
export const globalModelsFile = join(agentDir, "models.json");
export const globalSettingsFile = join(agentDir, "settings.json");
export const globalSystemPromptFile = join(agentDir, "SYSTEM.md");
export const globalAppendSystemPromptFile = join(agentDir, "APPEND_SYSTEM.md");
export const runtimeNodeDir = resolveVersionedRuntimeDirectory(runtimeDir, "node")
  ?? join(runtimeDir, "node", runtimeVersions.node, `${process.platform}-${process.arch}`);
export const runtimePythonDir = resolveVersionedRuntimeDirectory(runtimeDir, "python")
  ?? join(runtimeDir, "python", runtimeVersions.python, `${process.platform}-${process.arch}`);
export const runtimeBashInstallation = resolveRuntimeInstallation(runtimeDir, "bash");
export const runtimeBashDir = runtimeBashInstallation?.directory ?? join(runtimeDir, "bash");
export const runtimeBashExecutable = runtimeBashInstallation?.executable;
export const nodeExe = process.execPath;
export const piPackageDir = join(projectRoot, "node_modules", "@earendil-works", "pi-coding-agent");
export const piCli = join(piPackageDir, "dist", "cli.js");

export function internalPiExtensionPath(name: string): string {
  const compiledPath = join(buildDir, "pi-extensions", name, "index.js");
  if (runningCompiledServer) return compiledPath;
  return join(appDir, "core", "pi-extensions", name);
}
