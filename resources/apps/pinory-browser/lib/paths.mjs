import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { getExtensionDataDirectories } from "../../../extension-runtime/extension-context.ts";
import { requireExtensionDataDirectory } from "../../../extension-runtime/extension-data.ts";
import { fingerprintVersion } from "./fingerprint-build.mjs";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nodeModulesRoot = resolve(process.env.PINORY_NODE_MODULES_DIR ?? join(pluginRoot, "../../../node_modules"));
const appId = "pinory-browser";
const agentRoot = resolve(process.env.PINORY_AGENT_DIR ?? join(process.env.PINORY_HOME ?? homedir(), ".pi"));
function configuredProjectRoot() {
  if (!process.env.PINORY_PROJECT_DIR) throw new Error("PINORY_PROJECT_DIR is required for browser data access");
  return resolve(process.env.PINORY_PROJECT_DIR);
}
const manifest = JSON.parse(readFileSync(join(pluginRoot, "app.json"), "utf8"));

function buildPaths(projectRoot, agentRoot) {
  const data = getExtensionDataDirectories(appId, projectRoot, "app", { agentDir: agentRoot, dataScopes: manifest.dataScopes, installationScope: "system" });
  const globalDataRoot = data.global;
  const projectDataRoot = requireExtensionDataDirectory(data, "project");
  if (!process.env.PINORY_RUNTIME_DIR) throw new Error("PINORY_RUNTIME_DIR is required for shared runtime lookup");
  const sharedRuntimeRoot = resolve(process.env.PINORY_RUNTIME_DIR);
  const privateRuntimeRoot = join(projectDataRoot, "dependencies", "runtimes");
  const runtimeRoot = process.env.PINORY_BROWSER_RUNTIME_STORAGE === "extension" ? privateRuntimeRoot : sharedRuntimeRoot;
  const runtimeRoots = [...new Set([runtimeRoot, sharedRuntimeRoot, privateRuntimeRoot])];
  const globalPath = (...parts) => globalDataRoot ? join(globalDataRoot, ...parts) : undefined;
  return {
    pluginRoot,
    agentRoot,
    projectRoot,
    runtimeRoot,
    runtimeRoots,
    privateRuntimeRoot,
    globalDataRoot,
    dataRoot: projectDataRoot,
    accountsFile: join(projectDataRoot, "accounts.json"),
    globalAccountsFile: globalPath("accounts.json"),
    runtimesFile: join(projectDataRoot, "runtimes.json"),
    workflowsDir: join(projectDataRoot, "workflows"),
    workflowRunsDir: join(projectDataRoot, "workflow-runs"),
    workflowInputsDir: join(projectDataRoot, "workflow-inputs"),
    panelsDir: join(projectDataRoot, "ui-panels"),
    jobsDir: join(projectDataRoot, "jobs"),
    locksDir: join(projectDataRoot, "locks"),
    accountsLockDir: join(projectDataRoot, "locks", "accounts.lock"),
    globalAccountsLockDir: globalPath("locks", "accounts.lock"),
    runtimesLockDir: join(projectDataRoot, "locks", "runtimes.lock"),
    diagnosticsLockDir: join(projectDataRoot, "locks", "diagnostics.lock"),
    controlLockDir: join(projectDataRoot, "locks", "control.lock"),
    profileLocksDir: join(projectDataRoot, "locks", "profiles"),
    globalProfileLocksDir: globalPath("locks", "profiles"),
    controlDir: join(projectDataRoot, "control"),
    profilesDir: join(projectDataRoot, "profiles"),
    globalProfilesDir: globalPath("profiles"),
    artifactsDir: join(projectDataRoot, "artifacts"),
    downloadsDir: join(projectDataRoot, "downloads"),
    runtimeDownloadsDir: join(runtimeRoot, "downloads", "pinory-browser"),
    browsersDir: join(runtimeRoot, "browsers"),
    chromiumDir: join(runtimeRoot, "browsers", "chromium", playwrightVersion(), `${process.platform}-${process.arch}`),
    fingerprintDir: join(runtimeRoot, "browsers", "fingerprint-chromium", fingerprintVersion, `${process.platform}-${process.arch}`),
    chromiumDirs: runtimeRoots.map(root => join(root, "browsers", "chromium", playwrightVersion(), `${process.platform}-${process.arch}`)),
    fingerprintDirs: runtimeRoots.map(root => join(root, "browsers", "fingerprint-chromium", fingerprintVersion, `${process.platform}-${process.arch}`)),
    fingerprintInstallLock: join(runtimeRoot === privateRuntimeRoot ? projectDataRoot : globalDataRoot ?? projectDataRoot, "locks", "fingerprint-install.lock"),
    fingerprintUsersDir: join(runtimeRoot === privateRuntimeRoot ? projectDataRoot : globalDataRoot ?? projectDataRoot, "runtime-users", "fingerprint"),
    globalSkillsDir: join(agentRoot, "skills"),
    projectSkillsDir: join(projectRoot, ".pi", "skills")
  };
}
function playwrightVersion() {
  return JSON.parse(readFileSync(join(nodeModulesRoot, "playwright-core/package.json"), "utf8")).version;
}
let defaultPaths;

// Explicit per-request paths for multi-project host callers. Worker defaults use the same explicit environment contract.
const contexts = new AsyncLocalStorage();
export function browserPathsFor(projectDir, agentDir = agentRoot) {
  return buildPaths(resolve(projectDir), resolve(agentDir));
}
export function withBrowserContext(context, callback) { return contexts.run(browserPathsFor(context.projectDir, context.agentDir), callback); }
const currentPaths = () => contexts.getStore() ?? (defaultPaths ??= Object.freeze(buildPaths(configuredProjectRoot(), agentRoot)));
export const paths = new Proxy({}, {
  get(_target, key) { return currentPaths()[key]; },
  ownKeys() { return Reflect.ownKeys(currentPaths()); },
  getOwnPropertyDescriptor(_target, key) {
    if (Object.hasOwn(currentPaths(), key)) return { configurable: true, enumerable: true, value: currentPaths()[key] };
  }
});
