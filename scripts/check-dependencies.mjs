import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parse, parseAllDocuments } from "yaml";
import { bundledExtensionLockIssues } from "./check-bundled-extension-locks.mjs";

const normalize = text => text.replaceAll("\r\n", "\n");

/** Check committed install inputs before replacing an existing installation. */
export function dependencyIssues(root, { installation = true } = {}) {
  const issues = bundledExtensionLockIssues(root);
  try {
    const lock = normalize(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
    const lockDocuments = parseAllDocuments(lock).map(document => document.toJS()).filter(Boolean);
    const lockData = lockDocuments.find(document => {
      const importer = document.importers?.["."];
      return Object.keys(importer?.dependencies ?? {}).length > 0
        || Object.keys(importer?.devDependencies ?? {}).length > 0
        || Object.keys(document.patchedDependencies ?? {}).length > 0;
    });
    if (!lockData) throw new Error("pnpm-lock.yaml has no root dependency document");
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const workspace = parse(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"));
    const require = createRequire(join(root, "package.json"));
    const importer = lockData.importers?.["."];
    const lockPatches = lockData.patchedDependencies ?? {};
    const configuredPatches = workspace.patchedDependencies ?? {};
    for (const [name, configured] of Object.entries(configuredPatches)) {
      const file = configured;
      const entry = lockPatches[name];
      if (typeof file !== "string" || typeof entry !== "string") {
        issues.push(`Patch configuration differs from pnpm-lock.yaml: ${name}`);
        continue;
      }
      if (!existsSync(join(root, file))) {
        issues.push(`Required dependency patch is missing: ${file}`);
        continue;
      }
      const hash = createHash("sha256").update(normalize(readFileSync(join(root, file), "utf8"))).digest("hex");
      if (hash !== entry) issues.push(`Patch changed without updating pnpm-lock.yaml: ${file}`);
    }
    for (const name of Object.keys(lockPatches)) {
      if (!Object.hasOwn(configuredPatches, name)) issues.push(`Lockfile patch has no workspace configuration: ${name}`);
    }
    if (installation) {
      const modulesFile = join(root, "node_modules/.modules.yaml");
      if (!existsSync(modulesFile)) {
        issues.push("Dependencies have not been installed with pnpm");
      } else {
        const modules = parse(normalize(readFileSync(modulesFile, "utf8")));
        if (modules.packageManager !== manifest.packageManager) {
          issues.push(`Dependencies were installed with ${modules.packageManager ?? "an unknown package manager"}; expected ${manifest.packageManager}`);
        }
      }
      const installedLock = join(root, "node_modules/.pnpm/lock.yaml");
      if (!existsSync(installedLock) || !isDeepStrictEqual(lockData, parse(normalize(readFileSync(installedLock, "utf8"))))) {
        issues.push("Installed dependencies differ from pnpm-lock.yaml; run node scripts/pnpm.mjs install --frozen-lockfile --ignore-scripts");
      }
    }
    for (const [name, wanted] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const entry = importer?.dependencies?.[name] ?? importer?.devDependencies?.[name];
      if (!entry || entry.specifier !== wanted) {
        issues.push(`Dependency configuration differs from pnpm-lock.yaml: ${name}`);
        continue;
      }
      if (!installation) continue;
      try {
        const installed = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8"));
        const version = entry.version.split("(")[0];
        if (installed.name !== name || installed.version !== version) issues.push(`Installed version differs from pnpm-lock.yaml: ${name}`);
        if (installed.main && !existsSync(require.resolve(join(root, "node_modules", name, installed.main)))) {
          throw new Error("Missing dependency entry");
        }
      } catch { issues.push(`Dependency is missing or incomplete: ${name}`); }
    }
  } catch (error) { issues.push(`Cannot check dependencies: ${error.message}`); }
  return issues;
}

/** Validate the actual installation, not just a pnpm marker file. */
export function checkDependencies(root) {
  return dependencyIssues(root).length === 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = resolve(args.find(value => !value.startsWith("--")) ?? fileURLToPath(new URL("..", import.meta.url)));
  const issues = dependencyIssues(root, { installation: !args.includes("--inputs-only") });
  for (const issue of issues) console.error(issue);
  process.exitCode = issues.length ? 1 : 0;
}
