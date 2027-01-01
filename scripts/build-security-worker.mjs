import { botWorkerBuild } from "./bot-worker-build.mjs";
import { buildAgentFilesystemWorker } from "./agent-filesystem-worker-build.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const outputDir = resolve(root, "build/server");
const manifestPath = resolve(outputDir, ".security-worker-build.json");
const buildVersion = 3;
const fixedInputs = ["scripts/build-security-worker.mjs", "scripts/bot-worker-build.mjs", "scripts/agent-filesystem-worker-build.mjs", "package.json", "pnpm-lock.yaml"];

const fileHash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const readManifest = () => {
  try { return JSON.parse(readFileSync(manifestPath, "utf8")); } catch { return undefined; }
};
const isUpToDate = manifest => {
  if (!manifest || manifest.version !== buildVersion || !Array.isArray(manifest.outputs) || !manifest.inputs || !manifest.outputHashes ||
      !manifest.outputs.every(file => existsSync(resolve(root, file)) && fileHash(resolve(root, file)) === manifest.outputHashes[file])) return false;
  for (const [file, expected] of Object.entries(manifest.inputs)) {
    const path = resolve(root, file);
    if (!existsSync(path) || fileHash(path) !== expected) return false;
  }
  return true;
};

mkdirSync(outputDir, { recursive: true });
if (isUpToDate(readManifest())) {
  console.log("[pinory] security worker is up to date; skipping build.");
  process.exit(0);
}

const result = await build({
  entryPoints: { "security-worker": "app/core/security/worker-entry.ts", "file-protocol-service": "app/core/system/file-protocol-service.ts" },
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
const bot = await build({
  entryPoints: { worker: "app/core/bots/workspace-worker.ts", "credential-browser": "app/builtin-apps/browser/credential-browser-worker.ts" },
  outdir: "build/bot", outExtension: { ".js": ".mjs" },
  ...botWorkerBuild,
  bundle: true, platform: "node", target: "node22", format: "esm", packages: "external", metafile: true,
});
const filesystem = await buildAgentFilesystemWorker("build");
// Remove only obsolete chunks owned by this build, and only after success.
const builds = [result, bot, filesystem];
const current = new Set(builds.flatMap(build => Object.keys(build.metafile.outputs)).map(file => resolve(root, file)));
for (const file of readdirSync("build/server")) {
  if (!/^worker-.*\.mjs(?:\.map)?$/.test(file)) continue;
  const path = resolve(root, "build/server", file);
  if (!current.has(path)) rmSync(path);
}

const inputs = {};
for (const file of fixedInputs) inputs[file] = fileHash(resolve(root, file));
for (const file of builds.flatMap(build => Object.keys(build.metafile.inputs))) {
  const relative = file.replaceAll("\\", "/");
  // The lockfile identifies bundled dependencies; do not rehash the package
  // store at development startup just because a worker ships its own tools.
  if (relative.split("/").includes("node_modules")) continue;
  const path = resolve(root, relative);
  if (existsSync(path)) inputs[relative] = fileHash(path);
}
const outputs = [...current].map(file => file.slice(root.length + 1).replaceAll("\\", "/")).sort();
const outputHashes = Object.fromEntries(outputs.map(file => [file, fileHash(resolve(root, file))]));
const manifest = JSON.stringify({ version: buildVersion, inputs, outputs, outputHashes }, null, 2) + "\n";
const temporaryManifest = `${manifestPath}.tmp-${process.pid}`;
writeFileSync(temporaryManifest, manifest, "utf8");
renameSync(temporaryManifest, manifestPath);
