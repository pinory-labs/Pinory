import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pluginParent = dirname(pluginRoot);
const piRoot = process.env.PI_BROWSER_AUTOMATION_PI_ROOT
  ? resolve(process.env.PI_BROWSER_AUTOMATION_PI_ROOT)
  : basename(pluginParent).toLowerCase() === "extensions"
    ? dirname(pluginParent)
    : join(pluginRoot, ".dev-pi");
const projectRoot = process.env.PIAGENTUI_PROJECT_DIR ? resolve(process.env.PIAGENTUI_PROJECT_DIR) : null;

export const paths = Object.freeze({
  pluginRoot,
  piRoot,
  dataRoot: join(piRoot, "data", "pi-browser-automation"),
  accountsFile: join(piRoot, "data", "pi-browser-automation", "accounts.json"),
  runtimesFile: join(piRoot, "data", "pi-browser-automation", "runtimes.json"),
  workflowsDir: join(piRoot, "data", "pi-browser-automation", "workflows"),
  workflowRunsDir: join(piRoot, "data", "pi-browser-automation", "workflow-runs"),
  workflowInputsDir: join(piRoot, "data", "workflow-inputs"),
  jobsDir: join(piRoot, "data", "pi-browser-automation", "jobs"),
  locksDir: join(piRoot, "data", "pi-browser-automation", "locks"),
  accountsLockDir: join(piRoot, "data", "pi-browser-automation", "locks", "accounts.lock"),
  runtimesLockDir: join(piRoot, "data", "pi-browser-automation", "locks", "runtimes.lock"),
  diagnosticsLockDir: join(piRoot, "data", "pi-browser-automation", "locks", "diagnostics.lock"),
  controlLockDir: join(piRoot, "data", "pi-browser-automation", "locks", "control.lock"),
  profileLocksDir: join(piRoot, "data", "pi-browser-automation", "locks", "profiles"),
  controlDir: join(piRoot, "data", "pi-browser-automation", "control"),
  profilesDir: join(piRoot, "data", "pi-browser-automation", "profiles"),
  artifactsDir: join(piRoot, "data", "pi-browser-automation", "artifacts"),
  downloadsDir: join(piRoot, "data", "pi-browser-automation", "downloads"),
  vendorDir: join(piRoot, "data", "pi-browser-automation", "vendor"),
  fingerprintDir: join(piRoot, "data", "pi-browser-automation", "vendor", "fingerprint-chromium"),
  globalSkillsDir: join(piRoot, "skills"),
  projectRoot,
  projectSkillsDir: projectRoot ? join(projectRoot, ".pi", "skills") : null
});
