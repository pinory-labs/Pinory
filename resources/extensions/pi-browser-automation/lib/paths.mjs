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

export const paths = Object.freeze({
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
