import { chmodSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectRuntimeInstallation } from "../resources/extension-runtime/runtime-environment.mjs";

// Materialize the image's own Node distribution in the mounted runtime directory.
// Isolated workers may see the mount without access to the image's /usr/local.
export function seedNodeRuntime(runtimeDirectory) {
  const { platform, arch, versions: { node: version } } = process;
  const parent = join(runtimeDirectory, "node", version);
  const destination = join(parent, `${platform}-${arch}`);
  const installed = () => inspectRuntimeInstallation(destination, "node", version, platform, arch);
  if (installed()) return;
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, ".seed-"));
  try {
    const windows = platform === "win32";
    const executable = windows ? "node.exe" : "bin/node";
    const npmPath = windows ? "node_modules/npm" : "lib/node_modules/npm";
    const prefix = windows ? dirname(process.execPath) : dirname(dirname(process.execPath));
    mkdirSync(dirname(join(stage, executable)), { recursive: true });
    copyFileSync(process.execPath, join(stage, executable), constants.COPYFILE_FICLONE);
    if (!existsSync(join(prefix, npmPath, "bin/npm-cli.js"))) throw new Error(`Missing npm in the Node distribution at ${prefix}`);
    cpSync(join(prefix, npmPath), join(stage, npmPath), { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(stage, ".pinory-runtime.json"), JSON.stringify({ language: "node", version, platform, arch, executable }));
    if (!windows) chmodSync(stage, 0o755);
    try { renameSync(stage, destination); }
    catch (error) { if (!installed()) throw error; }
  } finally { rmSync(stage, { force: true, recursive: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) seedNodeRuntime(resolve(process.argv[2]));
