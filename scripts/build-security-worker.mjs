import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
mkdirSync("build/server", { recursive: true });
const result = await build({
  entryPoints: { "security-worker": "app/core/security/worker-entry.ts" },
  outdir: "build/server",
  outExtension: { ".js": ".mjs" },
  chunkNames: "worker-[name]-[hash]",
  bundle: true,
  splitting: true,
  platform: "node",
  target: "node22",
  format: "esm",
  packages: "external",
  sourcemap: false,
  logLevel: "info",
  metafile: true
});
// Remove only obsolete chunks owned by this build, and only after success.
const current = new Set(Object.keys(result.metafile.outputs).map(file => resolve(root, file)));
for (const file of readdirSync("build/server")) {
  if (!/^worker-.*\.mjs(?:\.map)?$/.test(file)) continue;
  const path = resolve(root, "build/server", file);
  if (!current.has(path)) rmSync(path);
}
