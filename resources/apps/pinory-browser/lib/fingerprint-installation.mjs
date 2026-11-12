import { readFileSync } from "node:fs";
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
    const manifest = JSON.parse(readFileSync(join(directory, ".pinory-runtime.json"), "utf8"));
    if (manifest.language === "fingerprint-chromium" && typeof manifest.version === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(manifest.version)) return manifest.version;
  } catch {}
  return null;
}
