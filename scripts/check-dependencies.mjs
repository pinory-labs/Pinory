import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

/** Validate the actual installation, not just a pnpm marker file. */
export function checkDependencies(root) {
  if (!existsSync(join(root, "node_modules/.modules.yaml"))) return false;
  try {
    const lock = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
    if (lock !== readFileSync(join(root, "node_modules/.pnpm/lock.yaml"), "utf8")) return false;
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const require = createRequire(join(root, "package.json"));
    const importer = lock.split("\npackages:")[0];
    for (const [name, wanted] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const installed = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8"));
      if (installed.name !== name || !installed.version) return false;
      const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!new RegExp(`      '?${escapedName}'?:\\r?\\n        specifier: ${String(wanted).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\r?\\n`).test(importer)) return false;
      if (installed.main) require.resolve(join(root, "node_modules", name, installed.main));
    }
    return true;
  } catch { return false; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = checkDependencies(resolve(process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)))) ? 0 : 1;
}
