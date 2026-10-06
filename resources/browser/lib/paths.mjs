import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const legacyPiRoot = process.env.PI_BROWSER_AUTOMATION_PI_ROOT ? resolve(process.env.PI_BROWSER_AUTOMATION_PI_ROOT) : null;
const agentRoot = process.env.PIAGENTUI_AGENT_DIR ? resolve(process.env.PIAGENTUI_AGENT_DIR) : legacyPiRoot ?? join(pluginRoot, ".dev-global-pi");
const projectRoot = process.env.PIAGENTUI_PROJECT_DIR ? resolve(process.env.PIAGENTUI_PROJECT_DIR) : legacyPiRoot ?? join(pluginRoot, ".dev-project");
const runtimeRoot = process.env.PIAGENTUI_RUNTIME_DIR ? resolve(process.env.PIAGENTUI_RUNTIME_DIR) : join(pluginRoot, ".dev-runtime");
const globalDataRoot = join(agentRoot, "data", "pi-browser-automation");
const projectDataRoot = process.env.PIAGENTUI_PROJECT_DIR
  ? join(projectRoot, ".pi", "data", "pi-browser-automation")
  : legacyPiRoot
    ? join(legacyPiRoot, "data", "pi-browser-automation")
    : join(projectRoot, ".pi", "data", "pi-browser-automation");

const defaultPaths = Object.freeze({
  pluginRoot,
  agentRoot,
  projectRoot,
  runtimeRoot,
  globalDataRoot,
  dataRoot: projectDataRoot,
  accountsFile: join(projectDataRoot, "accounts.json"),
  globalAccountsFile: join(globalDataRoot, "accounts.json"),
  runtimesFile: join(projectDataRoot, "runtimes.json"),
  workflowsDir: join(projectDataRoot, "workflows"),
  workflowRunsDir: join(projectDataRoot, "workflow-runs"),
  workflowInputsDir: join(projectRoot, ".pi", "data", "workflow-inputs"),
  jobsDir: join(projectDataRoot, "jobs"),
  locksDir: join(projectDataRoot, "locks"),
  accountsLockDir: join(projectDataRoot, "locks", "accounts.lock"),
  globalAccountsLockDir: join(globalDataRoot, "locks", "accounts.lock"),
  runtimesLockDir: join(projectDataRoot, "locks", "runtimes.lock"),
  diagnosticsLockDir: join(projectDataRoot, "locks", "diagnostics.lock"),
  controlLockDir: join(projectDataRoot, "locks", "control.lock"),
  profileLocksDir: join(projectDataRoot, "locks", "profiles"),
  globalProfileLocksDir: join(globalDataRoot, "locks", "profiles"),
  controlDir: join(projectDataRoot, "control"),
  profilesDir: join(projectDataRoot, "profiles"),
  globalProfilesDir: join(globalDataRoot, "profiles"),
  artifactsDir: join(projectDataRoot, "artifacts"),
  downloadsDir: join(projectDataRoot, "downloads"),
  runtimeDownloadsDir: join(runtimeRoot, "downloads", "pi-browser-automation"),
  fingerprintDir: join(runtimeRoot, "browsers", "fingerprint-chromium"),
  globalSkillsDir: join(agentRoot, "skills"),
  projectSkillsDir: projectRoot ? join(projectRoot, ".pi", "skills") : null
});

// Explicit per-request paths for multi-project host callers. Worker defaults retain legacy env.
const contexts = new AsyncLocalStorage();
export function browserPathsFor(projectDir, agentDir = defaultPaths.agentRoot) {
  const projectRoot = resolve(projectDir), agentRoot = resolve(agentDir);
  const dataRoot = join(projectRoot, ".pi", "data", "pi-browser-automation");
  const globalDataRoot = join(agentRoot, "data", "pi-browser-automation");
  return Object.fromEntries(Object.entries(defaultPaths).map(([key, value]) => {
    if (key === "projectRoot") return [key, projectRoot];
    if (key === "agentRoot") return [key, agentRoot];
    if (typeof value === "string" && (value === defaultPaths.dataRoot || value.startsWith(defaultPaths.dataRoot + "/") || value.startsWith(defaultPaths.dataRoot + "\\"))) return [key, dataRoot + value.slice(defaultPaths.dataRoot.length)];
    if (typeof value === "string" && value.startsWith(defaultPaths.globalDataRoot)) return [key, globalDataRoot + value.slice(defaultPaths.globalDataRoot.length)];
    if (typeof value === "string" && value.startsWith(defaultPaths.projectRoot)) return [key, projectRoot + value.slice(defaultPaths.projectRoot.length)];
    return [key, value];
  }));
}
export function withBrowserContext(context, callback) { return contexts.run(browserPathsFor(context.projectDir, context.agentDir), callback); }
export const paths = new Proxy({ ...defaultPaths }, { get(_target, key) { return (contexts.getStore() ?? defaultPaths)[key]; } });
