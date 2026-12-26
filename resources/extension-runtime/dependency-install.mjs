import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync, readdirSync, statfsSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { linuxPythonRequirements, registryNodeInputs, wheelForTarget } from "./linux-release.ts";
import { packagePath } from "./runtime-manager.mjs";
import { artifactSources, resetSourceRankings } from "./download-sources.mjs";
import { responseByteLength } from "./transfer-size.ts";

async function verifyLocal(file, algorithm, hashes) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (!hashes.includes(hash.digest("hex"))) throw new Error("Dependency hash mismatch: " + basename(file));
}

async function store(response, target, algorithm, hashes, transfer) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Dependency HTTP ${response.status}`);
  }
  const hash = createHash(algorithm);
  let bytes = 0;
  try {
    transfer?.start(responseByteLength(response.headers));
    await pipeline(response.body, async function* (source) {
      for await (const chunk of source) {
        if ((bytes += chunk.length) > 128 * 1024 * 1024) throw new Error("Dependency archive too large");
        hash.update(chunk);
        transfer?.add(chunk.length);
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
async function wheel(source, req, runtime, download, directory, platform, arch, transfer) {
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
  let mismatch = false;
  for (const item of index.files ?? []) {
    const name = item.filename;
    if (!/^[\w.+!-]+\.whl$/i.test(name) || !name.toLowerCase().startsWith(`${req.name}-${req.version}-`) ||
        !wheelForTarget(name, platform, arch, runtime.version)) continue;
    if (!req.hashes.includes(item.hashes?.sha256)) {
      if (item.hashes?.sha256) mismatch = true;
      continue;
    }
    const artifact = new URL(item.url, url);
    if (artifact.username || artifact.password || artifact.protocol !== "https:" ||
        (artifact.origin !== url.origin && !(url.hostname === "pypi.org" && artifact.origin === "https://files.pythonhosted.org"))) continue;
    const file = join(directory, name);
    await store(await download(artifact.href, { redirect: "error" }), file, "sha256", req.hashes, transfer);
    req.files.push(file);
    req.downloaded = file;
    return;
  }
  if (mismatch) throw Object.assign(new Error(`No locked wheel for ${req.name}==${req.version} on ${platform}-${arch}: SHA-256 differs from the lock file`),
    { code: "WHEEL_LOCK_MISMATCH" });
  throw new Error(`No locked wheel for ${req.name}==${req.version} on ${platform}-${arch}`);
}

// Only inspect the ZIP directories of verified candidates. For a bundled
// choice of wheels pip installs just one, never the entire vendor directory.
const wheelInventory = `import json, os, sys, zipfile
def size(path):
    with zipfile.ZipFile(path) as wheel:
        return sum((f.file_size + block - 1) // block * block for f in wheel.infolist())
with open(sys.argv[1], encoding="utf-8") as stream:
    block, groups = json.load(stream)
print(json.dumps([[min(map(size, files)), os.path.getsize(files[0])] for files in groups]))`;

export function wheelBatches(items, available) {
  const full = items.reduce((sum, item) => sum + item.expanded, 0);
  // Large downloads first: a completed batch releases its own inputs, while
  // bundled wheels remain read-only. Nothing becomes ready between batches.
  const ordered = [...items].sort((a, b) => b.reclaim - a.reclaim);
  let minimum = 0, net = 0;
  for (const item of ordered) {
    minimum = Math.max(minimum, net + item.expanded);
    net += item.expanded - item.reclaim;
  }
  if (minimum > available) throw Object.assign(new Error(`Insufficient disk space for Python dependencies: need ${minimum - available} more bytes`),
    { code: "ENOSPC", missingBytes: minimum - available });
  // Split the remaining headroom between larger batches and costs outside
  // the ZIP directory (pip metadata, scripts, filesystem allocations).
  let budget = minimum + (available - minimum) / 2;
  if (full <= budget) return [items];
  const batches = [];
  let batch = [], used = 0, released = 0;
  for (const item of ordered) {
    if (batch.length && used + item.expanded > budget) {
      batches.push(batch);
      budget += released - used;
      batch = []; used = released = 0;
    }
    batch.push(item);
    used += item.expanded;
    released += item.reclaim;
  }
  return [...batches, batch];
}

export async function installPythonWheels({ requirements, cacheRoot, lock, run, install }) {
  const inventory = join(cacheRoot, "wheels.json");
  const { bsize, bavail } = statfsSync(cacheRoot);
  writeFileSync(inventory, JSON.stringify([bsize, requirements.map(req => req.files)]), { flag: "wx" });
  const result = await run(["-I", "-B", "-c", wheelInventory, inventory]);
  if (result.code !== 0) throw new Error(result.stderr || "Cannot inspect Python wheels");
  const sizes = JSON.parse(result.stdout);
  if (!Array.isArray(sizes) || sizes.length !== requirements.length ||
      sizes.some(pair => !Array.isArray(pair) || pair.length !== 2 || pair.some(n => !Number.isSafeInteger(n) || n < 0)))
    throw new Error("Invalid Python wheel inventory");
  const batches = wheelBatches(requirements.map((req, i) => ({
    req, expanded: sizes[i][0], reclaim: req.downloaded ? sizes[i][1] : 0
  })), bavail * bsize);
  for (const batch of batches) {
    let input = lock;
    if (batches.length > 1) {
      input = join(cacheRoot, "batch.lock");
      writeFileSync(input, batch.map(({ req }) =>
        `${req.name}==${req.version} ${req.hashes.map(hash => `--hash=sha256:${hash}`).join(" ")}\n`).join(""));
    }
    const installed = await install(input);
    if (installed.code !== 0) throw new Error(installed.stderr || "Python dependency installation failed");
    for (const { req } of batch) if (req.downloaded) await rm(req.downloaded);
  }
}

class PackageDownloads {
  #active = new Map();
  #completed = 0;
  #verified = 0;

  constructor(total, report) { this.total = total; this.report = report; }

  publish() {
    if (!this.report) return;
    let received = this.#verified, totalBytes = this.#verified, known = this.#completed;
    for (const part of this.#active.values()) {
      received += part.received;
      if (part.total !== undefined) { known++; totalBytes += part.total; }
    }
    this.report({ stage: "packages", completed: this.#completed, total: this.total, received,
      ...(known === this.total && { totalBytes }) });
  }

  transfer(item) {
    if (!this.report) return;
    const part = { received: 0, total: undefined };
    return {
      start: total => { part.total = total; this.#active.set(item, part); this.publish(); },
      add: bytes => {
        part.received += bytes;
        if (part.total !== undefined && part.received > part.total) part.total = undefined;
        this.publish();
      },
    };
  }

  verified(item) {
    this.#completed++;
    this.#verified += this.#active.get(item)?.received ?? 0;
    this.#active.delete(item);
    this.publish();
  }

  discard(item) { if (this.#active.delete(item)) this.publish(); }
}

export async function planInstall({ packageRoot, language, lockBytes, pythonWheelhouse, runtime, offline, verify, policy,
  platform = process.platform, arch = process.arch }) {
  const missing = new Map();
  let inputs, requirements;
  if (language === "python") {
    const files = pythonWheelhouse ? readdirSync(pythonWheelhouse) : [];
    requirements = linuxPythonRequirements(lockBytes.toString("utf8"));
    for (const req of requirements) {
      req.files = [];
      const prefix = `${req.name}-${req.version}-`;
      const candidates = files.filter(name => name.toLowerCase().startsWith(prefix) && name.endsWith(".whl"));
      if (!candidates.length) missing.set(`${req.name}==${req.version}`, req);
      for (const name of candidates) {
        if (!wheelForTarget(name, platform, arch, runtime.version)) throw new Error("Incompatible wheel: " + name);
        if (verify) {
          const file = packagePath(packageRoot, `vendor/${platform}-${arch}/${name}`);
          await verifyLocal(file, "sha256", req.hashes);
          req.files.push(file);
        }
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
  return { inputs, requirements, missing: names, async download(directory, download, onProgress) {
    const queue = [...missing.values()];
    if (!queue.length) return;
    let failure;
    const progress = new PackageDownloads(queue.length, onProgress && (record => { if (!failure) onProgress(record); }));
    progress.publish();
    const group = language === "python" ? "pypi" : "npm";
    const sample = group === "npm" ? queue[0].path : queue[0].name.replaceAll("_", "-") + "/";
    const sources = await artifactSources(policy, "packages", group, sample, download);
    const first = queue[0];
    const batch = queue.length > 1 ? await artifactSources(policy, "packages", group, undefined, download) : sources;
    // A failed batch cannot be published. Stop outstanding transfers and let
    // their streams close before the installer rolls back the directory.
    const batchAbort = new AbortController();
    const request = (url, init) => download(url, { ...init,
      signal: AbortSignal.any([batchAbort.signal, AbortSignal.timeout(180000)]) });
    async function worker() {
      while (queue.length && !failure) {
        const item = queue.shift();
        let reason;
        for (const source of item === first ? sources : batch) {
          try {
            const transfer = progress.transfer(item);
            if (group === "pypi") await wheel(source, item, runtime, request, directory, platform, arch, transfer);
            else await store(await request(new URL(item.path, source.base).href, { redirect: "error" }),
              join(directory, item.digest + ".tgz"), "sha512", [item.digest], transfer);
            progress.verified(item);
            reason = undefined;
            break;
          } catch (error) {
            if (failure) return;
            progress.discard(item);
            reason = error;
            if (error.name === "AbortError" || ["EEXIST","EACCES","ENOSPC","EDQUOT","EPERM"].includes(error.code)) break;
          }
        }
        if (reason) {
          const mismatch = reason.code === "WHEEL_LOCK_MISMATCH";
          const advice = mismatch ? "Check the extension's platform lock file." : "Check download sources and retry.";
          failure = new Error(`Cannot prepare ${item.name}: ${reason.message}. ${advice}`);
          if (mismatch) onProgress?.({ stage: "lock-mismatch", name: `${item.name}==${item.version}` });
          batchAbort.abort();
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, worker));
    if (failure) { resetSourceRankings(); throw failure; }
  } };
}
