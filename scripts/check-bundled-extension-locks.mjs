import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Validate one package's install inputs before it is run or distributed. */
export function extensionPackageLockIssues(packageRoot, label = "Extension package", { development = false } = {}) {
  const issues = [];
  const manifestPath = join(packageRoot, "package.json");
  if (!existsSync(manifestPath)) return issues;
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); }
  catch (error) {
    issues.push(`${label}/package.json is invalid: ${error.message}`);
    return issues;
  }
  const dependencies = manifest.dependencies ?? {};
  const optionalDependencies = manifest.optionalDependencies ?? {};
  const peerDependencies = manifest.peerDependencies ?? {};
  const devDependencies = development ? manifest.devDependencies ?? {} : {};
  if (![dependencies,optionalDependencies,peerDependencies,devDependencies].some(group => Object.keys(group).length)) return issues;
  const lockPath = join(packageRoot, "package-lock.json");
  if (!existsSync(lockPath)) {
    issues.push(`${label} declares ${development ? "build" : "runtime"} dependencies but has no package-lock.json`);
    return issues;
  }
  let lock;
  try { lock = JSON.parse(readFileSync(lockPath, "utf8")); }
  catch (error) {
    issues.push(`${label}/package-lock.json is invalid: ${error.message}`);
    return issues;
  }
  const lockedRoot = lock.packages?.[""];
  if (!lockedRoot || !Number.isInteger(lock.lockfileVersion) || lock.lockfileVersion < 2) {
    issues.push(`${label}/package-lock.json must be an npm lockfile version 2 or newer`);
    return issues;
  }
  if (manifest.name && lockedRoot.name !== manifest.name)
    issues.push(`${label}/package-lock.json package name does not match package.json`);
  for (const [groupName, wanted, actual] of [
    ["dependencies", dependencies, lockedRoot.dependencies ?? {}],
    ["peerDependencies", peerDependencies, lockedRoot.peerDependencies ?? {}],
    ["devDependencies", devDependencies, lockedRoot.devDependencies ?? {}],
    ["optionalDependencies", optionalDependencies, lockedRoot.optionalDependencies ?? {}]
  ]) {
    for (const [name, version] of Object.entries(wanted)) {
      if (actual[name] !== version)
        issues.push(`${label}/package-lock.json ${groupName}.${name} does not match package.json`);
    }
    if (groupName !== "devDependencies" || development) for (const name of Object.keys(actual)) {
      if (!Object.hasOwn(wanted, name)) issues.push(`${label}/package-lock.json ${groupName}.${name} is absent from package.json`);
    }
  }
  return issues;
}

/** Validate runtime dependency inputs for packages shipped with Pinory. */
export function bundledExtensionLockIssues(root) {
  const issues = [];
  for (const parent of ["resources/apps", "resources/extensions"]) {
    const directory = join(root, parent);
    if (!existsSync(directory)) continue;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const label = `${parent}/${entry.name}`;
      issues.push(...extensionPackageLockIssues(join(directory, entry.name), label));
    }
  }
  return issues;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)));
  const issues = bundledExtensionLockIssues(root);
  for (const issue of issues) console.error(issue);
  process.exitCode = issues.length ? 1 : 0;
}
