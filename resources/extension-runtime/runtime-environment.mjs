import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, posix, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { platformDependencyDirectory } from "./dependency-layout.mjs";

// Shared by launchers, Core, maintenance and tests. No dependency on Core or cwd.
export function resolveRuntimeLayout(installationRoot, env = process.env) {
  const root = resolve(installationRoot);
  const home = resolve(root, env.PINORY_HOME || "userdata");
  const agent = join(home, ".pi");
  return { root, home, agent, runtime: resolve(root, env.PINORY_RUNTIME_DIR || "runtime"),
    runtimeHome: resolve(root, env.PINORY_RUNTIME_HOME || join(home, "runtime-home")),
    cache: resolve(root, env.PINORY_CACHE_DIR || join(agent, "cache")),
    state: join(agent, "pinory"), logs: join(home, "logs") };
}

const pathApi = platform => platform === "win32" ? win32 : posix;
const pathKey = (entry, platform) => platform === "win32" ? pathApi(platform).resolve(entry.replace(/^"(.*)"$/, "$1")).toLowerCase() : entry;
export function compareRuntimeVersions(left, right) {
  return left.localeCompare(right, undefined, { numeric: true });
}

export function versionMatches(actual, requirement) {
  if (!/^\d+(?:\.\d+){2,3}(?:\.[A-Za-z0-9-]+)*$/.test(actual)) return false;
  if (!requirement || requirement === "*") return true;
  if (!/^\d+(?:\.\d+){2,3}$/.test(actual)) return false;
  const match = /^(>=|\^|~|=)?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?$/.exec(requirement);
  if (!match) throw new Error("Runtime version must be a version, >=version, ^version or ~version");
  const current = actual.split(".").map(Number), expected = match.slice(2).map(value => Number(value ?? 0));
  if (current.length === 3 && match[5] !== undefined) return false;
  const compare = current.reduce((value, part, index) => value || Math.sign(part - expected[index]), 0);
  if (match[1] === ">=") return compare >= 0;
  if (match[1] === "^") return compare >= 0 && current[0] === expected[0] && (expected[0] > 0 || current[1] === expected[1] && (expected[1] > 0 || current[2] === expected[2]));
  if (match[1] === "~") return current[0] === expected[0] && (match[3] === undefined || current[1] === expected[1]) && compare >= 0;
  return current.every((part, index) => match[index + 2] === undefined || part === expected[index]);
}

export function listRuntimeInstallations(runtime, name, platform = process.platform, arch = process.arch) {
  const root = join(runtime, name);
  if (!existsSync(root)) return [];
  const versions = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^\d+(?:\.\d+){2,3}(?:\.[A-Za-z0-9-]+)*$/.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => compareRuntimeVersions(b, a));
  return versions.flatMap(version => {
    const entry = inspectRuntimeInstallation(join(root, version, `${platform}-${arch}`), name.split("/").at(-1), version, platform, arch);
    return entry ? [entry] : [];
  });
}

export function inspectRuntimeInstallation(directory, language, version, platform, arch) {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, ".pinory-runtime.json"), "utf8"));
    if (manifest.language !== language || manifest.version !== version || manifest.platform !== platform || manifest.arch !== arch
      || typeof manifest.executable !== "string" || !manifest.executable || pathApi(platform).isAbsolute(manifest.executable)) return;
    const executable = realpathSync(resolve(directory, manifest.executable));
    const escaped = relative(realpathSync(directory), executable);
    if (escaped === ".." || escaped.startsWith(`..${sep}`) || pathApi(platform).isAbsolute(escaped) || !existsSync(executable)) return;
    return { language, version, platform, arch, directory, executable, manifest };
  } catch { /* A directory without a valid Pinory manifest is not an installed runtime. */ }
}

export function managedRuntimeDirectory(layout, language, version, platform = process.platform, arch = process.arch) {
  if (!layout.extensionDependencies) return join(layout.runtime, language, version, `${platform}-${arch}`);
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(language) || !versionMatches(version)) throw new Error("Invalid private runtime identity");
  return join(platformDependencyDirectory(layout.extensionDependencies, platform, arch), `${language}@${version}`);
}

export function managedRuntimeCandidates(layout, language, platform, arch, requirement) {
  if (!layout.extensionDependencies) return resolveRuntimeCandidates(layout.runtime, language, platform, arch, requirement);
  const root = platformDependencyDirectory(layout.extensionDependencies, platform, arch);
  // Old layouts may be in use and Python paths are not safely relocatable.
  // Read existing installations in place; only new ones use the platform slot.
  const ready = new Map(resolveRuntimeCandidates(join(layout.extensionDependencies, "runtimes"), language, platform, arch, requirement)
    .map(item => [item.version, item]));
  if (existsSync(root)) for (const item of readdirSync(root, { withFileTypes: true })) {
    if (!item.isDirectory() || !item.name.startsWith(language + "@")) continue;
    const version = item.name.slice(language.length + 1);
    if (!versionMatches(version, requirement)) continue;
    const entry = inspectRuntimeInstallation(join(root, item.name), language, version, platform, arch);
    if (entry) ready.set(version, entry);
  }
  return [...ready.values()].sort((a, b) => compareRuntimeVersions(b.version, a.version));
}

export function resolveRuntimeCandidates(runtime, name, platform = process.platform, arch = process.arch, requirement) {
  return listRuntimeInstallations(runtime, name, platform, arch)
    .filter(item => versionMatches(item.version, requirement));
}

export function resolveRuntimeInstallation(runtime, name, platform = process.platform, arch = process.arch, requirement) {
  return resolveRuntimeCandidates(runtime, name, platform, arch, requirement)[0];
}

export function resolveVersionedRuntimeDirectory(runtime, name, platform = process.platform, arch = process.arch) {
  return resolveRuntimeInstallation(runtime, name, platform, arch)?.directory;
}

export function resolveSystemChromium() {
  const candidates = process.platform === "win32"
    ? [process.env.PROGRAMW6432, process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]
      .filter(Boolean).map(root => join(root, "Google", "Chrome", "Application", "chrome.exe"))
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.find(existsSync);
}

export function prependPathEntries(existingPath, entries, platform = process.platform) {
  const delimiter = platform === "win32" ? ";" : ":";
  const seen = new Set();
  return [...entries, ...existingPath.split(delimiter)].map(value => value.trim()).filter(value => {
    if (!value || seen.has(pathKey(value, platform))) return false;
    seen.add(pathKey(value, platform)); return true;
  }).join(delimiter);
}

export function runtimeEnvironment(layout, env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  const path = pathApi(platform);
  const joinPath = (...parts) => path.join(...parts);
  const { root, home, agent, runtime, runtimeHome, cache } = layout;
  const win = platform === "win32";
  const delimiter = win ? ";" : ":";
  const rg = resolveVersionedRuntimeDirectory(runtime, "tools/rg", platform, options.arch ?? process.arch);
  const fd = resolveVersionedRuntimeDirectory(runtime, "tools/fd", platform, options.arch ?? process.arch);
  const node = resolveVersionedRuntimeDirectory(runtime, "node", platform, options.arch ?? process.arch);
  const inherited = (env.PATH ?? (win ? env.Path : undefined) ?? "").split(delimiter)
    .filter(Boolean).join(delimiter);
  const managedNode = node && joinPath(node, win ? "node.exe" : "bin/node");
  const executionNode = options.executable ?? env.PINORY_NODE ?? managedNode ?? process.execPath;
  const entries = [path.dirname(executionNode),
    ...(!options.executable && !env.PINORY_NODE && managedNode && platform === process.platform ? [dirname(process.execPath)] : []),
    ...(rg ? [rg] : []), ...(fd ? [fd] : []),
    joinPath(runtime, "commands")].filter(entry => entry === joinPath(runtime, "commands") || platform !== process.platform || existsSync(entry));
  return { ...env, PINORY_HOME: home, PINORY_RUNTIME_DIR: runtime, PINORY_RUNTIME_HOME: runtimeHome,
    PINORY_CACHE_DIR: cache, PINORY_RESOURCES_DIR: joinPath(root, "resources"),
    PI_CODING_AGENT_DIR: agent,
    PI_PACKAGE_DIR: joinPath(root, "node_modules", "@earendil-works", "pi-coding-agent"),
    PI_SKIP_VERSION_CHECK: env.PI_SKIP_VERSION_CHECK ?? "1",
    // Tool preparation belongs to Pinory's installation runtime, not Pi's .pi/bin.
    PI_OFFLINE: "1",
    HOME: runtimeHome, USERPROFILE: runtimeHome,
    XDG_CONFIG_HOME: joinPath(runtimeHome, ".config"), XDG_CACHE_HOME: joinPath(cache, "xdg"), XDG_DATA_HOME: joinPath(runtimeHome, ".local", "share"),
    TEMP: joinPath(runtimeHome, "Temp"), TMP: joinPath(runtimeHome, "Temp"), TMPDIR: joinPath(runtimeHome, "Temp"),
    COREPACK_HOME: joinPath(cache, "corepack"), NPM_CONFIG_CACHE: joinPath(cache, "npm-cache"),
    NPM_CONFIG_PREFIX: joinPath(runtimeHome, "npm-global"), NPM_CONFIG_STORE_DIR: joinPath(cache, "pnpm-store"), PNPM_STORE_DIR: joinPath(cache, "pnpm-store"),
    PIP_CACHE_DIR: joinPath(cache, "pip-cache"), PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONUNBUFFERED: "1",
    ...(win ? { APPDATA: joinPath(runtimeHome, "AppData", "Roaming"), LOCALAPPDATA: joinPath(runtimeHome, "AppData", "Local") } : {}),
    PATH: prependPathEntries(inherited, entries, platform) };
}

export function ensureRuntimeLayout(layout, { commands = true } = {}) {
  for (const directory of [layout.agent, layout.cache, layout.state,
    layout.logs, join(layout.runtimeHome, "Temp"),
    ...(process.platform === "win32" ? [join(layout.runtimeHome, "AppData", "Local"), join(layout.runtimeHome, "AppData", "Roaming")] : [])]) mkdirSync(directory, { recursive: true });
  if (commands) ensureRuntimeCommands(layout);
}

// Shell commands and extensions use the same lazy, verified Python resolver.
// Keep the dispatcher self-contained so read-only runtime mounts also work in
// an execution sandbox. Missing runtimes there fail without escaping to host.
function ensureRuntimeCommands(layout) {
  const directory = join(layout.runtime, "commands");
  mkdirSync(directory, { recursive: true });
  const update = (name, content, executable = false) => {
    const target = join(directory, name);
    if (!existsSync(target) || readFileSync(target, "utf8") !== content) {
      const stage = `${target}.${randomUUID()}.new`;
      try {
        writeFileSync(stage, content);
        try { renameSync(stage, target); }
        catch (error) {
          // Another launcher may have installed the same dispatcher while we
          // staged it. Windows can refuse replacement of an opened file.
          if (!existsSync(target) || readFileSync(target, "utf8") !== content) throw error;
        }
      } finally { rmSync(stage, { force: true }); }
    }
    if (executable && process.platform !== "win32") chmodSync(target, 0o755);
  };
  // Bundling moves import.meta.url into build/server. Release resources keep
  // their stable installation path; an isolated SDK worker uses its own mount.
  const resources = join(layout.root, "resources", "extension-runtime");
  const source = existsSync(join(resources, "runtime-command.mjs")) ? resources : dirname(fileURLToPath(import.meta.url));
  const node = resolveRuntimeInstallation(layout.runtime, "node")?.executable ?? process.execPath;
  for (const name of ["download-sources.json", "download-sources.mjs", "runtime-archive.mjs", "transfer-size.ts", "linux-release.ts",
    "dependency-install.mjs", "runtime-lock.mjs", "package-fingerprint.mjs", "execution-paths.mjs", "dependency-layout.mjs",
    "runtime-environment.mjs", "toolchain-manager.mjs", "runtime-manager.mjs", "runtime-command.mjs"])
    update(name, readFileSync(join(source, name), "utf8"));
  // The bootstrap node must remain the real executable, never a dispatcher calling itself.
  for (const name of ["python", "python3", "pip", "pip3", "go", "cargo", "rustc", "rustdoc", "dotnet", "pinory-runtime"]) {
    update(name, `#!/bin/sh\nexec node "$(dirname "$0")/runtime-command.mjs" ${name} "$@"\n`, true);
    if (process.platform === "win32") update(`${name}.cmd`, `@echo off\r\n"${node}" "%~dp0runtime-command.mjs" ${name} %*\r\nexit /b %errorlevel%\r\n`);
  }
}
