import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readFile, readdir, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { linuxNodeInputs } from "../resources/extension-runtime/linux-release.ts";

const repository = fileURLToPath(new URL("..", import.meta.url));
const cache = process.env.NPM_CONFIG_CACHE || (process.platform === "win32" ? join(process.env.LOCALAPPDATA, "npm-cache") : join(homedir(), ".npm"));
async function digest(path) {
  const h = createHash("sha512");
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest("hex");
}
async function acquire(asset, dest) {
  const filename = join(dest, asset.digest + ".tgz");
  try { if (await digest(filename) === asset.digest) return; } catch (e) { if (e.code !== "ENOENT") throw e; }
  const h = asset.digest, cached = join(cache, "_cacache/content-v2/sha512", h.slice(0,2), h.slice(2,4), h.slice(4));
  const tmp = filename + "." + randomUUID() + ".tmp";
  try {
    let stream;
    if (await lstat(cached).then(s => s.isFile(), () => false)) stream = createReadStream(cached);
    else {
      const url = new URL(asset.url);
      if (url.username || url.password) throw new Error("Package URLs must not contain credentials");
      const registry = process.env.PINORY_BUNDLE_NPM_REGISTRY;
      const source = registry ? new URL(url.pathname.replace(/^\/+/, ""), registry.replace(/\/?$/, "/")) : url;
      if (source.protocol !== "https:") throw new Error("Offline bundle inputs must use HTTPS");
      const response = await fetch(source, { signal: AbortSignal.timeout(90000) });
      if (!response.ok || !response.body) throw new Error(`Download ${url.pathname}: HTTP ${response.status}`);
      stream = response.body;
    }
    const hash = createHash("sha512"); let bytes = 0;
    await pipeline(stream, new Transform({ transform(chunk, _encoding, cb) {
      if ((bytes += chunk.length) > 128 * 1024 * 1024) return cb(new Error("Package exceeds archive limit"));
      hash.update(chunk); cb(null, chunk);
    } }), createWriteStream(tmp, { flags: "wx" }));
    if (hash.digest("hex") !== h) throw new Error("SHA-512 mismatch: " + asset.url);
    await rename(tmp, filename);
  } finally { await rm(tmp, { force: true }); }
}

export async function bundleLinuxDependencies(root, archs, lockName = "package-lock.json") {
  if (!archs.length || archs.some(a => !["x64", "arm64", "ia32", "arm", "riscv64"].includes(a))) throw new Error("Specify the supported Linux architectures");
  root = await realpath(root);
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(await readFile(join(root, lockName), "utf8"));
  const assets = new Map();
  for (const arch of archs) for (const item of linuxNodeInputs(manifest, lock, arch).values()) assets.set(item.digest, item);
  const dest = join(root, "vendor", "npm");
  for (const directory of [join(root, "vendor"), dest]) {
    await mkdir(directory, { recursive: true });
    if ((await lstat(directory)).isSymbolicLink()) throw new Error("Bundle output must be inside the extension");
  }
  const items = [...assets.values()]; let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, async () => {
    while (next < items.length) await acquire(items[next++], dest);
  }));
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
