import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

const key = entry => process.platform === "win32" ? resolve(entry.replace(/^"(.*)"$/, "$1")).toLowerCase() : entry;
export function prependPathEntries(existingPath, entries) {
  const seen = new Set();
  return [...entries, ...existingPath.split(delimiter)].map(value => value.trim()).filter(value => {
    if (!value || seen.has(key(value))) return false;
    seen.add(key(value)); return true;
  }).join(delimiter);
}

export function runtimeEnvironment(layout, env = process.env) {
  const { root, home, agent, runtime, runtimeHome, cache } = layout;
  const win = process.platform === "win32";
  const git = join(runtime, "git");
  const msys = new Set([join(git, "bin"), join(git, "usr", "bin")].map(key));
  const inherited = (env.PATH ?? env.Path ?? "").split(delimiter).filter(value => value && (!win || !msys.has(key(value)))).join(delimiter);
  const managed = language => {
    const directory = join(runtime, language);
    if (!existsSync(directory)) return [];
    return readdirSync(directory).filter(name => name.endsWith(`-${process.platform}-${process.arch}`)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .flatMap(name => win ? [join(directory, name), ...(language === "python" ? [join(directory, name, "Scripts")] : [])] : [join(directory, name, "bin")]);
  };
  const entries = [join(runtime, "tools", "bin"), join(root, "resources", "tools", process.platform, "bin"),
    ...(win ? [join(git, "cmd")] : [join(git, "bin")]),
    join(runtime, "python"), join(runtime, "python", win ? "Scripts" : "bin"),
    join(runtime, "node"), ...(win ? [] : [join(runtime, "node", "bin")]), ...managed("python"), ...managed("node"),
    join(runtime, "commands"),
    // Additional manually supplied tools (for example Go) share the runtime root.
    ...(existsSync(runtime) ? readdirSync(runtime).filter(name => !["tools", "git", "node", "python", "commands"].includes(name)).map(name => join(runtime, name, "bin")) : [])].filter(entry => entry === join(runtime, "commands") || existsSync(entry));
  return { ...env, PINORY_HOME: home, PINORY_RUNTIME_DIR: runtime, PINORY_RUNTIME_HOME: runtimeHome,
    PINORY_CACHE_DIR: cache, PINORY_RESOURCES_DIR: join(root, "resources"),
    PI_CODING_AGENT_DIR: agent, PI_CODING_AGENT_SESSION_DIR: join(agent, "sessions"),
    PI_PACKAGE_DIR: join(root, "node_modules", "@earendil-works", "pi-coding-agent"),
    PI_SKIP_VERSION_CHECK: env.PI_SKIP_VERSION_CHECK ?? "1",
    // Tool preparation belongs to Pinory's installation runtime, not Pi's .pi/bin.
    PI_OFFLINE: "1",
    HOME: runtimeHome, USERPROFILE: runtimeHome,
    XDG_CONFIG_HOME: join(runtimeHome, ".config"), XDG_CACHE_HOME: join(cache, "xdg"), XDG_DATA_HOME: join(runtimeHome, ".local", "share"),
    TEMP: join(runtimeHome, "Temp"), TMP: join(runtimeHome, "Temp"), TMPDIR: join(runtimeHome, "Temp"),
    COREPACK_HOME: join(cache, "corepack"), NPM_CONFIG_CACHE: join(cache, "npm-cache"),
    NPM_CONFIG_PREFIX: join(runtimeHome, "npm-global"), NPM_CONFIG_STORE_DIR: join(cache, "pnpm-store"), PNPM_STORE_DIR: join(cache, "pnpm-store"),
    PIP_CACHE_DIR: join(cache, "pip-cache"), PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONUNBUFFERED: "1",
    ...(win ? { APPDATA: join(runtimeHome, "AppData", "Roaming"), LOCALAPPDATA: join(runtimeHome, "AppData", "Local") } : {}),
    PATH: prependPathEntries(inherited, entries) };
}

export function ensureRuntimeLayout(layout) {
  for (const directory of [layout.agent, join(layout.agent, "sessions"), layout.cache, layout.state,
    layout.logs, join(layout.runtimeHome, "Temp"),
    ...(process.platform === "win32" ? [join(layout.runtimeHome, "AppData", "Local"), join(layout.runtimeHome, "AppData", "Roaming")] : [])]) mkdirSync(directory, { recursive: true });
  ensureRuntimeCommands(layout);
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
      const stage = `${target}.${process.pid}.new`;
      writeFileSync(stage, content);
      renameSync(stage, target);
    }
    if (executable && process.platform !== "win32") chmodSync(target, 0o755);
  };
  // Bundling moves import.meta.url into build/server. Release resources keep
  // their stable installation path; an isolated SDK worker uses its own mount.
  const resources = join(layout.root, "resources", "extension-runtime");
  const source = existsSync(join(resources, "runtime-command.mjs")) ? resources : dirname(fileURLToPath(import.meta.url));
  for (const name of ["runtime-command.mjs", "runtime-manager.mjs"]) update(name, readFileSync(join(source, name), "utf8"));
  for (const name of ["python", "python3", "pip", "pip3"]) {
    update(name, `#!/bin/sh\nexec node "$(dirname "$0")/runtime-command.mjs" ${name} "$@"\n`, true);
    if (process.platform === "win32") update(`${name}.cmd`, `@echo off\r\n"${process.execPath}" "%~dp0runtime-command.mjs" ${name} %*\r\nexit /b %errorlevel%\r\n`);
  }
}
