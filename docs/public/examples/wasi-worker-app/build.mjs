import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import wabt from "wabt";

const root = dirname(fileURLToPath(import.meta.url));

export async function buildExample(output) {
  const ui = join(output, "ui");
  await mkdir(ui, { recursive: true });
  const compiler = await wabt();
  const module = compiler.parseWat("uppercase.wat", await readFile(join(root, "src/uppercase.wat"), "utf8"));
  try {
    module.validate();
    await writeFile(join(ui, "uppercase.wasm"), module.toBinary({}).buffer);
  } finally { module.destroy(); }
  const browser = { bundle: true, platform: "browser", target: "es2022", minify: true, legalComments: "linked" };
  await Promise.all([
    build({ ...browser, entryPoints: [join(root, "src/client.mjs")], outfile: join(ui, "client.js"), format: "esm" }),
    build({ ...browser, entryPoints: [join(root, "src/worker.mjs")], outfile: join(ui, "worker.js"), format: "iife" }),
    copyFile(join(root, "app.json"), join(output, "app.json")),
    copyFile(join(root, "src/index.html"), join(ui, "index.html")),
    copyFile(join(root, "ui/icon.svg"), join(ui, "icon.svg")),
  ]);
  await writeFile(join(ui, "WASI-LICENSE.txt"), await readFile(join(root, "node_modules/@bjorn3/browser_wasi_shim/LICENSE-MIT")));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await buildExample(resolve(process.argv[2] ?? join(root, "dist")));
}
