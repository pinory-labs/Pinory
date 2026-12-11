import { readdirSync, existsSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { extensionPackageLockIssues } from "./check-bundled-extension-locks.mjs";

/** Source-development setup only. Deployed packages use their existing runtime installer. */
export function installBundledExtensionDependencies(root, { development = true, cache = process.env.NPM_CONFIG_CACHE } = {}) {
  const npm = join(dirname(process.execPath), process.platform === "win32"
    ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
  if (!existsSync(npm)) throw new Error("Use the bundled Node runtime with npm to install extension dependencies");
  for (const parent of ["resources/apps", "resources/extensions"]) {
    const directory = join(root, parent);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const cwd = join(directory, entry.name), file = join(cwd, "package.json");
      if (development && parent === "resources/apps" && existsSync(join(cwd, "ui/package.json"))) {
        const result = spawnSync(process.execPath, [npm, "ci", "--include=dev", "--ignore-scripts", ...(cache ? ["--cache", cache] : [])],
          { cwd: join(cwd, "ui"), windowsHide: true, stdio: "inherit" });
        if (result.error || result.status !== 0) throw result.error ?? new Error(`UI dependency installation failed for ${entry.name}`);
      }
      if (!existsSync(file)) continue;
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      if (!Object.keys(manifest.dependencies ?? {}).length && !Object.keys(manifest.optionalDependencies ?? {}).length) continue;
      const issues = extensionPackageLockIssues(cwd, parent + "/" + entry.name);
      if (issues.length) throw new Error(issues.join("\n"));
      const args = [npm, "ci", "--ignore-scripts", development ? "--include=dev" : "--omit=dev", ...(cache ? ["--cache", cache] : [])];
      const result = spawnSync(process.execPath, args, { cwd, windowsHide: true, stdio: "inherit" });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`Dependency installation failed for ${parent}/${entry.name} (${result.status})`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  installBundledExtensionDependencies(fileURLToPath(new URL("..", import.meta.url)), { development: !process.argv.includes("--production") });
