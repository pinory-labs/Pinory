import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function npmArchiveCachePath(digest) {
  const cache = process.env.NPM_CONFIG_CACHE || process.env.npm_config_cache ||
    (process.platform === "win32" && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "npm-cache") : join(homedir(), ".npm"));
  return join(cache, "_cacache/content-v2/sha512", digest.slice(0, 2), digest.slice(2, 4), digest.slice(4));
}

async function digest(path) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** An author's archive must match the lock. A bad npm cache entry is just a miss. */
export async function reuseNpmArchives(assets, directory) {
  const hashes = [...new Set(Array.from(assets, asset => asset.digest))];
  let next = 0;
  async function reuse(hash) {
    const filename = join(directory, hash + ".tgz");
    try {
      if (!(await lstat(filename)).isFile()) throw new Error("Invalid archive: " + filename);
      if (await digest(filename) === hash) return;
      throw new Error("SHA-512 mismatch: " + filename);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    const cached = npmArchiveCachePath(hash);
    if (!await lstat(cached).then(s => s.isFile() && s.size <= 128 * 1024 * 1024, () => false)) return;
    const tmp = filename + "." + randomUUID() + ".tmp";
    try {
      try { await copyFile(cached, tmp); }
      catch (error) { if (["ENOENT", "EACCES", "EPERM"].includes(error.code)) return; throw error; }
      if (await digest(tmp) === hash) await rename(tmp, filename);
    } finally { await rm(tmp, { force: true }); }
  }
  // Let active copies close before the caller removes the staging directory.
  let failure;
  await Promise.all(Array.from({ length: Math.min(6, hashes.length) }, async () => {
    while (!failure && next < hashes.length) {
      try { await reuse(hashes[next++]); }
      catch (error) { failure ??= error; }
    }
  }));
  if (failure) throw failure;
}
