import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./paths.mjs";

// Installed metadata is distinct from the version offered for download.
export function installedFingerprintVersion(directory) {
  if (!directory) {
    for (const candidate of paths.fingerprintDirs) {
      const version = installedFingerprintVersion(candidate);
      if (version) return version;
    }
    return null;
  }
  try {
    const version = JSON.parse(readFileSync(join(directory, "pinory-build.json"), "utf8")).version;
    if (typeof version === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(version)) return version;
  } catch {}
  try { return readdirSync(directory).find(name => /^\d+\.\d+\.\d+\.\d+\.manifest$/.test(name))?.replace(/\.manifest$/, "") ?? null; }
  catch { return null; }
}
