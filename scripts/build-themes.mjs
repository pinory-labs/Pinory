import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, normalize, sep } from "node:path";
import { reservedWorkspaceThemeIds, themeSourceText } from "../resources/extension-runtime/workspace-theme.ts";

const root = resolve(import.meta.dirname, "..");
const themes = join(root, "resources/themes");
const sdk = join(root, "sdk", "theme");
const uiPackage = join(sdk, "@pinory/theme-ui") + sep;
const installed = join(root, "node_modules") + sep;
const sourceRoots = [themes + sep, uiPackage];

// Each guest is a standalone browser module, including its own React renderer.
export async function buildThemes() {
  const packages = ["react", "react-dom", "scheduler", "lucide-react"];
  const licenses = await Promise.all(packages.map(async name =>
    `/* ${name}\n${await readFile(join(root, "node_modules", name, "LICENSE"), "utf8")}\n*/`));
  const result = await build({
    entryPoints: Object.fromEntries(reservedWorkspaceThemeIds.map(id => [`${id}/main`, join(themes, id, "src/main.jsx")])),
    outdir: themes, platform: "browser", format: "esm", nodePaths: [sdk],
    jsx: "automatic", bundle: true, splitting: false, metafile: true, minify: true, legalComments: "none", write: false,
    banner: { js: licenses.join("\n") }, define: { "process.env.NODE_ENV": '"production"' },
  });
  for (const [file, output] of Object.entries(result.metafile.outputs)) {
    if (output.imports.length) throw Error(`Theme module must be self-contained: ${file}`);
    const own = dirname(resolve(file)) + sep;
    for (const input of Object.keys(output.inputs)) {
      const path = resolve(input);
      if (!path.startsWith(own) && !path.startsWith(uiPackage) && !path.startsWith(installed))
        throw Error(`Invalid cross-package theme dependency: ${file} -> ${input}`);
    }
  }
  for (const { path, contents } of result.outputFiles) {
    themeSourceText(path, contents);
    const previous = await readFile(path).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (!previous?.equals(contents)) await writeFile(path, contents);
  }
}

export const builtinThemePlugin = {
  name: "pinory-builtin-themes",
  buildStart: buildThemes,
  async handleHotUpdate({ file, server }) {
    if (!/\.(jsx|tsx?|css)$/.test(file) || file.endsWith("main.css") || !sourceRoots.some(dir => normalize(file).startsWith(dir))) return;
    await buildThemes();
    server.ws.send({ type: "full-reload" });
    return [];
  },
};

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await buildThemes();
