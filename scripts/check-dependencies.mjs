import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const normalize = text => text.replaceAll("\r\n", "\n");
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unquote = text => text.replace(/^(['"])(.*)\1$/, "$2");

/** Check committed install inputs before replacing an existing installation. */
export function dependencyIssues(root, { installation = true } = {}) {
  const issues = [];
  try {
    const lock = normalize(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const require = createRequire(join(root, "package.json"));
    const importer = lock.split("\npackages:")[0];
    const patchSection = lock.split("\nimporters:")[0];
    for (const [name, file] of Object.entries(manifest.pnpm?.patchedDependencies ?? {})) {
      const entry = patchSection.match(new RegExp(`^  '?${escape(name)}'?:\\n    hash: (\\S+)\\n    path: (.+)$`, "m"));
      if (!entry || unquote(entry[2]) !== file) {
        issues.push(`Patch configuration differs from pnpm-lock.yaml: ${name}`);
        continue;
      }
      if (!existsSync(join(root, file))) {
        issues.push(`Required dependency patch is missing: ${file}`);
        continue;
      }
      const hash = createHash("sha256").update(normalize(readFileSync(join(root, file), "utf8"))).digest("hex");
      if (hash !== entry[1]) issues.push(`Patch changed without updating pnpm-lock.yaml: ${file}`);
    }
    if (installation) {
      if (!existsSync(join(root, "node_modules/.modules.yaml"))) issues.push("Dependencies have not been installed with pnpm");
      const installedLock = join(root, "node_modules/.pnpm/lock.yaml");
      if (!existsSync(installedLock) || lock !== normalize(readFileSync(installedLock, "utf8"))) {
        issues.push("Installed dependencies differ from pnpm-lock.yaml; run pnpm install --frozen-lockfile --ignore-scripts");
      }
    }
    for (const [name, wanted] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const entry = importer.match(new RegExp(`^      '?${escape(name)}'?:\\n        specifier: (.+)\\n        version: (.+)$`, "m"));
      if (!entry || unquote(entry[1]) !== wanted) {
        issues.push(`Dependency configuration differs from pnpm-lock.yaml: ${name}`);
        continue;
      }
      if (!installation) continue;
      try {
        const installed = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8"));
        const version = unquote(entry[2]).split("(")[0];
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
