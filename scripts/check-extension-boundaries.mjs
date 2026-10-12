import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

/** Check executable imports, including transitive re-exports; type-only links are erased. */
export async function checkExtensionBoundaries(projectRoot = root) {
  const resources = resolve(projectRoot, "resources");
  const entries = [];
  function collect(directory) {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || ["node_modules", "vendor", "dist", "ui"].includes(entry.name) || entry.name.startsWith(".")) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (/\.(?:ts|[cm]?js)$/.test(entry.name) && !/\.(?:test|d)\.ts$/.test(entry.name)) entries.push(path);
    }
  }
  for (const name of ["extension-runtime", "apps", "extensions"]) collect(join(resources, name));
  if (!entries.length) return;
  const result = await build({ absWorkingDir: projectRoot, entryPoints: entries, outdir: "boundary-check",
    bundle: true, write: false, metafile: true, platform: "node", format: "esm", target: "node22",
    packages: "external", logLevel: "silent" });
  const invalid = Object.keys(result.metafile.inputs).filter(input => {
    const path = relative(resources, resolve(projectRoot, input));
    return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`);
  });
  if (invalid.length) throw new Error("Extension runtime code must not load excluded host sources:\n" + invalid.join("\n"));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await checkExtensionBoundaries();
  console.log("Extension runtime dependency boundaries verified");
}
