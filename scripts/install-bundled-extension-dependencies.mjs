import { readdirSync, existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { extensionPackageLockIssues } from "./check-bundled-extension-locks.mjs";

function installPackage(cwd, { development, cache = process.env.NPM_CONFIG_CACHE }) {
  const npm = join(dirname(process.execPath), process.platform === "win32"
    ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
  if (!existsSync(npm)) throw new Error("Use the bundled Node runtime with npm to install extension dependencies");
  const args = [npm, "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline",
    development ? "--include=dev" : "--omit=dev", ...(cache ? ["--cache", cache] : [])];
  const result = spawnSync(process.execPath, args, { cwd, windowsHide: true, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Dependency installation failed for ${cwd} (${result.status})`);
}

function developmentInstallMatches(cwd, manifest, packages) {
  // npm records the actual tree here, including whether dev dependencies were omitted.
  try {
    const installed = JSON.parse(readFileSync(join(cwd, "node_modules/.package-lock.json"), "utf8")).packages;
    if (!installed) return false;
    for (const [path, expected] of Object.entries(packages)) {
      if (!path || (expected.optional && !installed[path])) continue;
      const actual = installed[path];
      if (!actual || actual.version !== expected.version || actual.integrity !== expected.integrity) return false;
    }
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const path = `node_modules/${name}`;
      const pkg = JSON.parse(readFileSync(join(cwd, path, "package.json"), "utf8"));
      if (pkg.version !== packages[path]?.version) return false;
    }
    return true;
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return false;
    throw error;
  }
}

/** Only called for a shipped App whose UI is about to be rebuilt from source. */
export function ensureAppUiDependencies(appRoot, install = installPackage) {
  const owner = existsSync(join(appRoot, "ui/package.json")) ? join(appRoot, "ui") : appRoot;
  const file = join(owner, "package.json");
  const manifest = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).length) {
    const issues = extensionPackageLockIssues(owner, owner, { development: true });
    if (issues.length) throw new Error(issues.join("\n"));
    const { packages } = JSON.parse(readFileSync(join(owner, "package-lock.json"), "utf8"));
    if (!developmentInstallMatches(owner, manifest, packages)) {
      console.log(`[pinory] Preparing App UI dependencies: ${owner}`);
      install(owner, { development: true });
    }
  }
  return { owner, manifest };
}

/** Source-development setup only. Deployed packages use their existing runtime installer. */
export function installBundledExtensionDependencies(root, { development = true, cache = process.env.NPM_CONFIG_CACHE } = {}) {
  for (const parent of ["resources/apps", "resources/extensions"]) {
    const directory = join(root, parent);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const cwd = join(directory, entry.name), file = join(cwd, "package.json");
      if (development && parent === "resources/apps" && existsSync(join(cwd, "ui/package.json"))) {
        installPackage(join(cwd, "ui"), { development, cache });
      }
      if (!existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      if (!Object.keys(manifest.dependencies ?? {}).length && !Object.keys(manifest.optionalDependencies ?? {}).length) continue;
      const issues = extensionPackageLockIssues(cwd, parent + "/" + entry.name);
      if (issues.length) throw new Error(issues.join("\n"));
      installPackage(cwd, { development, cache });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  installBundledExtensionDependencies(fileURLToPath(new URL("..", import.meta.url)), { development: !process.argv.includes("--production") });
