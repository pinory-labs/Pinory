import { lstat, mkdir, readFile, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { linuxNodeInputs } from "../resources/extension-runtime/linux-release.ts";
import { planInstall } from "../resources/extension-runtime/dependency-install.mjs";
import { fetchRuntimeDistribution } from "../resources/extension-runtime/runtime-manager.mjs";
import { reuseNpmArchives } from "./npm-archive-cache.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));

export async function bundleLinuxDependencies(root, archs, lockName = "package-lock.json") {
  if (!archs.length || archs.some(a => !["x64", "arm64", "ia32", "arm", "riscv64"].includes(a))) throw new Error("Specify the supported Linux architectures");
  root = await realpath(root);
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const lockBytes = await readFile(join(root, lockName));
  const lock = JSON.parse(lockBytes);
  const assets = new Map();
  for (const arch of archs) for (const item of linuxNodeInputs(manifest, lock, arch).values()) assets.set(item.digest, item);
  const dest = join(root, "vendor", "npm");
  for (const directory of [join(root, "vendor"), dest]) {
    await mkdir(directory, { recursive: true });
    if ((await lstat(directory)).isSymbolicLink()) throw new Error("Bundle output must be inside the extension");
  }
  await reuseNpmArchives(assets.values(), dest);
  for (const arch of new Set(archs)) {
    const plan = await planInstall({ packageRoot: root, language: "node", lockBytes, platform: "linux", arch });
    if (!plan.inputs) throw new Error("Bundle workspace code before distribution");
    await plan.download(dest, fetchRuntimeDistribution);
  }
  console.log(`${root}: ${assets.size} verified Linux npm archives (${archs.join(", ")})`);
}

if (resolve(process.argv[1] ?? ".") === fileURLToPath(import.meta.url)) {
  const [path, ...architectures] = process.argv.slice(2);
  if (!path || !architectures.length) throw new Error("Usage: node scripts/bundle-linux-dependencies.mjs <extension-dir|--builtins> x64 [arm64]");
  if (path === "--builtins") {
    for (const parent of ["resources/apps", "resources/extensions"]) {
      for (const dir of await readdir(join(repository, parent), { withFileTypes: true })) {
        const root = join(repository, parent, dir.name);
        if (dir.isDirectory() && await lstat(join(root, "package-lock.json")).then(s => s.isFile(), () => false))
          await bundleLinuxDependencies(root, architectures);
      }
    }
  } else await bundleLinuxDependencies(path, architectures);
}
