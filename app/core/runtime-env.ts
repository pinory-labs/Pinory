import { existsSync, mkdirSync } from "node:fs";
import { hostEnvironmentAliases } from "./brand-migration.ts";
import { platform } from "node:os";
import { delimiter, join } from "node:path";
import { agentDir, appHomeDir, cacheDir, hostStateDir, piPackageDir, projectRoot, resourcesDir, runtimeGitDir, runtimeHomeDir, runtimeNodeDir, sessionDir } from "./paths.ts";
import { migrateRuntimeLayout } from "./runtime-layout.ts";

let runtimeLayoutInitialized = false;

function packagedToolsDir(): string {
  return join(resourcesDir, "tools", platform(), "bin");
}

function portableRuntimePathEntries(): string[] {
  return [
    join(runtimeGitDir, "bin"),
    join(runtimeGitDir, "cmd"),
    join(runtimeGitDir, "usr", "bin"),
    join(projectRoot, "runtime", "python"),
    join(projectRoot, "runtime", "python", "Scripts"),
    runtimeNodeDir
  ].filter((entry) => existsSync(entry));
}

export function prependPathEntries(existingPath: string, entries: string[]): string {
  const seen = new Set<string>();
  return [...entries, ...existingPath.split(delimiter)]
    .map((entry) => entry.trim())
    .filter((entry) => {
      if (!entry) return false;
      const key = process.platform === "win32" ? entry.toLowerCase() : entry;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(delimiter);
}

export function ensurePiAgentUiRuntimeDirs(cwd?: string): void {
  if (!runtimeLayoutInitialized) {
    const migration = migrateRuntimeLayout({ appHomeDir, runtimeHomeDir, cacheDir, hostStateDir });
    if (migration.conflicts.length) console.warn(`[Pinory] Runtime directory conflicts retained in ${join(hostStateDir, "migration-conflicts")}`);
    runtimeLayoutInitialized = true;
  }
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(runtimeHomeDir, { recursive: true });
  if (platform() === "win32") {
    mkdirSync(join(runtimeHomeDir, "AppData", "Local"), { recursive: true });
    mkdirSync(join(runtimeHomeDir, "AppData", "Roaming"), { recursive: true });
  }
  mkdirSync(join(runtimeHomeDir, "Temp"), { recursive: true });
  if (cwd) mkdirSync(cwd, { recursive: true });
}

export function createPiAgentUiEnvironment(extraEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const toolsDir = packagedToolsDir();
  const binDir = join(agentDir, "bin");
  const portablePython = join(projectRoot, "runtime", "python", "python.exe");
  const existingPath = extraEnv.PATH ?? process.env.PATH ?? "";
  const mergedPath = prependPathEntries(existingPath, [binDir, toolsDir, ...portableRuntimePathEntries()]);
  const offline = extraEnv.PI_OFFLINE ?? process.env.PI_OFFLINE;
  const skipVersionCheck = extraEnv.PI_SKIP_VERSION_CHECK ?? process.env.PI_SKIP_VERSION_CHECK ?? "1";
  const portableHomeEnv: NodeJS.ProcessEnv = {
    HOME: runtimeHomeDir,
    USERPROFILE: runtimeHomeDir,
    XDG_CONFIG_HOME: join(runtimeHomeDir, ".config"),
    XDG_CACHE_HOME: join(cacheDir, "xdg"),
    XDG_DATA_HOME: join(runtimeHomeDir, ".local", "share"),
    TMPDIR: join(runtimeHomeDir, "Temp"),
    COREPACK_HOME: join(cacheDir, "corepack"),
    NPM_CONFIG_CACHE: join(cacheDir, "npm-cache"),
    NPM_CONFIG_PREFIX: join(runtimeHomeDir, "npm-global"),
    NPM_CONFIG_STORE_DIR: join(cacheDir, "pnpm-store"),
    PNPM_STORE_DIR: join(cacheDir, "pnpm-store"),
    PIP_CACHE_DIR: join(cacheDir, "pip-cache")
  };
  if (platform() === "win32") {
    portableHomeEnv.APPDATA = join(runtimeHomeDir, "AppData", "Roaming");
    portableHomeEnv.LOCALAPPDATA = join(runtimeHomeDir, "AppData", "Local");
    portableHomeEnv.TEMP = join(runtimeHomeDir, "Temp");
    portableHomeEnv.TMP = join(runtimeHomeDir, "Temp");
  }
  return hostEnvironmentAliases({
    ...process.env,
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PI_PACKAGE_DIR: piPackageDir,
    PIAGENTUI_RESOURCES_DIR: resourcesDir,
    PINORY_CACHE_DIR: cacheDir,
    ...extraEnv,
    ...portableHomeEnv,
    ...(offline ? { PI_OFFLINE: offline } : {}),
    ...(skipVersionCheck ? { PI_SKIP_VERSION_CHECK: skipVersionCheck } : {}),
    ...(existsSync(portablePython) ? { PYTHONNOUSERSITE: "1" } : {}),
    PATH: mergedPath
  });
}

export function applyPiAgentUiEnvironment(cwd?: string): void {
  ensurePiAgentUiRuntimeDirs(cwd);
  Object.assign(process.env, createPiAgentUiEnvironment());
}
