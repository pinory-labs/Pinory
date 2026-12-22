import { build } from "esbuild";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// The author kit has its own package; in a Pinory checkout use the root toolchain.
const standalone = existsSync(resolve(import.meta.dirname, "package.json"));
const root = standalone ? import.meta.dirname : resolve(import.meta.dirname, "../../..");
export async function buildStarter(outdir = "theme") {
  const notices = await Promise.all([
    "LICENSE", ...["react", "react-dom", "scheduler", "lucide-react"].map(name => `node_modules/${name}/LICENSE`),
  ].map(async path => `/* ${path}\n${await readFile(resolve(root,path), "utf8")}\n*/`));

  const result = await build({
    absWorkingDir: import.meta.dirname, nodePaths: [resolve(root,"sdk/theme")],
    entryPoints: ["src/main.jsx"], outdir, bundle: true, platform: "browser", format: "esm",
    jsx: "automatic", minify: true, legalComments: "inline", banner: { js: notices.join("\n") },
    metafile: true,
  });
  for (const [path, output] of Object.entries(result.metafile.outputs)) {
    if (output.imports.length) throw Error(`External imports in ${path}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  await buildStarter();
  const { packageTheme } = await import(standalone ? "./theme-archive.mjs" : "../../../scripts/theme-archive.mjs");
  const zip = await packageTheme(resolve(import.meta.dirname, "theme"));
  const output = resolve(import.meta.dirname, "dist");
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, "theme.zip"), zip);
  console.log("Validated: dist/theme.zip");
}
