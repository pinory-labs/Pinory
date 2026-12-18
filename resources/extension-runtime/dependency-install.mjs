import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { linuxPythonRequirements, registryNodeInputs, wheelForTarget } from "./linux-release.ts";
import { packagePath } from "./runtime-manager.mjs";
import { artifactSources, resetSourceRankings } from "./download-sources.mjs";

async function verifyLocal(file, algorithm, hashes) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (!hashes.includes(hash.digest("hex"))) throw new Error("Dependency hash mismatch: " + basename(file));
}

async function store(response, target, algorithm, hashes) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Dependency HTTP ${response.status}`);
  }
  const hash = createHash(algorithm);
  let bytes = 0;
  try {
    await pipeline(response.body, async function* (source) {
      for await (const chunk of source) {
        if ((bytes += chunk.length) > 128 * 1024 * 1024) throw new Error("Dependency archive too large");
        hash.update(chunk);
        yield chunk;
      }
    }, createWriteStream(target, { flags: "wx" }));
    if (!hashes.includes(hash.digest("hex"))) throw new Error("Dependency hash mismatch: " + basename(target));
  } catch (error) {
    if (error.code !== "EEXIST") await rm(target, { force: true });
    throw error;
  }
}

// The lock supplies the digest. An index can locate a file but cannot change it.
async function wheel(source, req, runtime, download, directory, platform, arch) {
  const url = new URL(req.name.replaceAll("_", "-") + "/", source.base);
  const response = await download(url.href, { redirect: "error", headers: { accept: "application/vnd.pypi.simple.v1+json" } });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Package index HTTP ${response.status}`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 16 * 1024 * 1024) throw new Error("Package index too large");
    chunks.push(chunk);
  }
  const index = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  for (const item of index.files ?? []) {
    const name = item.filename;
    if (!/^[\w.+!-]+\.whl$/i.test(name) || !name.toLowerCase().startsWith(`${req.name}-${req.version}-`) ||
        !req.hashes.includes(item.hashes?.sha256) || !wheelForTarget(name, platform, arch, runtime.version)) continue;
    const artifact = new URL(item.url, url);
    if (artifact.username || artifact.password || artifact.protocol !== "https:" ||
        (artifact.origin !== url.origin && !(url.hostname === "pypi.org" && artifact.origin === "https://files.pythonhosted.org"))) continue;
    await store(await download(artifact.href, { redirect: "error" }), join(directory, name), "sha256", req.hashes);
    return;
  }
  throw new Error(`No locked wheel for ${req.name}==${req.version} on ${platform}-${arch}`);
}

export async function planInstall({ packageRoot, language, lockBytes, pythonWheelhouse, runtime, offline, verify, policy,
  platform = process.platform, arch = process.arch }) {
  const missing = new Map();
  let inputs;
  if (language === "python") {
    const files = pythonWheelhouse ? readdirSync(pythonWheelhouse) : [];
    for (const req of linuxPythonRequirements(lockBytes.toString("utf8"))) {
      const prefix = `${req.name}-${req.version}-`;
      const candidates = files.filter(name => name.toLowerCase().startsWith(prefix) && name.endsWith(".whl"));
      if (!candidates.length) missing.set(`${req.name}==${req.version}`, req);
      for (const name of candidates) {
        if (!wheelForTarget(name, platform, arch, runtime.version)) throw new Error("Incompatible wheel: " + name);
        if (verify) await verifyLocal(packagePath(packageRoot, `vendor/${platform}-${arch}/${name}`), "sha256", req.hashes);
      }
    }
  } else {
    const manifest = JSON.parse(readFileSync(packagePath(packageRoot, "package.json"), "utf8"));
    const lock = JSON.parse(lockBytes);
    const workspace = Object.values(lock.packages ?? {}).some(p => p.link || p.resolved?.startsWith("file:"));
    if (workspace && (offline || existsSync(join(packageRoot, "pinory-package.json")))) throw new Error("Bundle workspace code before distribution");
    if (!workspace) {
      inputs = registryNodeInputs(manifest, lock, arch, platform);
      const checked = new Set();
      for (const [key, asset] of inputs) {
        if (existsSync(join(packageRoot, asset.path))) {
          asset.local = packagePath(packageRoot, asset.path);
          if (verify && !checked.has(asset.path)) await verifyLocal(asset.local, "sha512", [asset.digest]);
          checked.add(asset.path);
        } else {
          const record = lock.packages[key];
          const name = record.name ?? key.split("node_modules/").at(-1);
          if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) || !/^[\w.+-]+$/.test(record.version)) throw new Error("Invalid npm identity");
          missing.set(asset.digest, { ...asset, name, path: `${name}/-/${basename(name)}-${record.version}.tgz` });
        }
      }
    }
  }
  const names = [...missing.values()].map(item => item.digest ? item.name : `${item.name}==${item.version}`);
  if (offline && names.length) throw new Error("Offline package missing dependencies: " + names.join(", ") + ". Rebuild with dependency archives.");
  return { inputs, missing: names, async download(directory, download) {
    const queue = [...missing.values()];
    if (!queue.length) return;
    const group = language === "python" ? "pypi" : "npm";
    const sample = group === "npm" ? queue[0].path : queue[0].name.replaceAll("_", "-") + "/";
    const sources = await artifactSources(policy, "packages", group, sample, download);
    const first = queue[0];
    const batch = queue.length > 1 ? await artifactSources(policy, "packages", group, undefined, download) : sources;
    let failure;
    async function worker() {
      while (queue.length && !failure) {
        const item = queue.shift();
        let reason;
        for (const source of item === first ? sources : batch) {
          try {
            if (group === "pypi") await wheel(source, item, runtime, download, directory, platform, arch);
            else await store(await download(new URL(item.path, source.base).href, { redirect: "error" }),
              join(directory, item.digest + ".tgz"), "sha512", [item.digest]);
            reason = undefined;
            break;
          } catch (error) {
            reason = error;
            if (error.name === "AbortError" || ["EEXIST","EACCES","ENOSPC","EDQUOT","EPERM"].includes(error.code)) break;
          }
        }
        if (reason) failure = new Error(`Cannot prepare ${item.name}: ${reason.message}. Check download sources and retry.`);
      }
    }
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, worker));
    if (failure) { resetSourceRankings(); throw failure; }
  } };
}
