import { existsSync, mkdirSync } from "node:fs";
import { platform } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { agentDir, cacheDir, piPackageDir, resourcesDir, runtimeDir, runtimeGitDir, runtimeHomeDir, runtimeNodeDir, sessionDir } from "./paths.ts";

function packagedToolsDir(): string {
  return join(resourcesDir, "tools", platform(), "bin");
}

function portableRuntimePathEntries(): string[] {
  // Git Bash supplies its own Unix tools inside the Bash process. Exposing
  // those tools to every Windows child shadows native System32 commands.
  const gitEntries = platform() === "win32"
    ? [join(runtimeGitDir, "cmd")]
    : [join(runtimeGitDir, "bin"), join(runtimeGitDir, "cmd"), join(runtimeGitDir, "usr", "bin")];
  return [
    ...gitEntries,
    join(runtimeDir, "python"),
    join(runtimeDir, "python", "Scripts"),
    runtimeNodeDir
  ].filter((entry) => existsSync(entry));
}

function pathEntryKey(entry: string): string {
  const unquoted = entry.trim().replace(/^"(.*)"$/, "$1");
  return process.platform === "win32" ? resolve(unquoted).toLowerCase() : unquoted;
}

function removePortableMsysPathEntries(existingPath: string): string {
  if (platform() !== "win32") return existingPath;
  const msysEntries = new Set([
    join(runtimeGitDir, "bin"),
    join(runtimeGitDir, "usr", "bin")
  ].map(pathEntryKey));
  // Also clean entries inherited from older launchers or a parent Pinory.
  return existingPath.split(delimiter).filter((entry) => !msysEntries.has(pathEntryKey(entry))).join(delimiter);
}

export function prependPathEntries(existingPath: string, entries: string[]): string {
  const seen = new Set<string>();
  return [...entries, ...existingPath.split(delimiter)]
    .map((entry) => entry.trim())
    .filter((entry) => {
      if (!entry) return false;
      const key = pathEntryKey(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(delimiter);
}

export function ensurePinoryRuntimeDirs(cwd?: string): void {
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

export function createPinoryEnvironment(extraEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const toolsDir = packagedToolsDir();
  const binDir = join(agentDir, "bin");
  const portablePython = join(runtimeDir, "python", "python.exe");
  const existingPath = removePortableMsysPathEntries(extraEnv.PATH ?? extraEnv.Path ?? process.env.PATH ?? "");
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
  return {
    ...process.env,
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PI_PACKAGE_DIR: piPackageDir,
    PINORY_RESOURCES_DIR: resourcesDir,
    PINORY_CACHE_DIR: cacheDir,
    ...extraEnv,
    ...portableHomeEnv,
    ...(offline ? { PI_OFFLINE: offline } : {}),
    ...(skipVersionCheck ? { PI_SKIP_VERSION_CHECK: skipVersionCheck } : {}),
    ...(existsSync(portablePython) ? { PYTHONNOUSERSITE: "1" } : {}),
    PATH: mergedPath
  };
}

export function applyPinoryEnvironment(cwd?: string): void {
  ensurePinoryRuntimeDirs(cwd);
  Object.assign(process.env, createPinoryEnvironment());
}
