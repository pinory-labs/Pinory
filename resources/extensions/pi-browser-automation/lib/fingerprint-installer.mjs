import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { paths } from "./paths.mjs";
import { discoverFingerprint } from "./browser-manager.mjs";

export const pinnedFingerprintBuild = Object.freeze({
  version: "148.0.7778.215",
  url: "https://github.com/adryfish/fingerprint-chromium/releases/download/148.0.7778.215/ungoogled-chromium_148.0.7778.215-1.1_windows_x64.zip",
  assetApiUrl: "https://api.github.com/repos/adryfish/fingerprint-chromium/releases/assets/453463736",
  sha256: "9ef3f471b7a6641b4224532522b29141ce3746e27d55788d88e2fd951f362579"
});

export async function installFingerprintChromium({ confirm = false } = {}) {
  if (!confirm) throw new Error("fingerprint-chromium download requires confirm=true");
  if (process.platform !== "win32") throw new Error("the pinned installer currently supports Windows x64 only");
  const existing = discoverFingerprint();
  if (existing) return { installed: true, path: existing, reused: true, version: pinnedFingerprintBuild.version };
  mkdirSync(paths.downloadsDir, { recursive: true });
  mkdirSync(paths.vendorDir, { recursive: true });
  const zipPath = join(paths.downloadsDir, `fingerprint-chromium-${pinnedFingerprintBuild.version}.zip`);
  const tempZip = `${zipPath}.partial`;
  let actual = existsSync(zipPath) ? await sha256File(zipPath) : "";
  if (actual && actual !== pinnedFingerprintBuild.sha256) {
    rmSync(zipPath, { force: true });
    actual = "";
  }
  if (!actual) {
    rmSync(tempZip, { force: true });
    await downloadBuild(tempZip);
    actual = await sha256File(tempZip);
    if (actual !== pinnedFingerprintBuild.sha256) {
      rmSync(tempZip, { force: true });
      throw new Error(`SHA-256 mismatch: expected ${pinnedFingerprintBuild.sha256}, received ${actual}`);
    }
    renameSync(tempZip, zipPath);
  }
  const extractDir = `${paths.fingerprintDir}.extracting`;
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  await runPowerShell([
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `Expand-Archive -LiteralPath '${escapePowerShell(zipPath)}' -DestinationPath '${escapePowerShell(extractDir)}' -Force`
  ]);
  const extractedExecutable = findExecutable(extractDir);
  if (!extractedExecutable) throw new Error("archive extracted but chrome.exe was not found");
  rmSync(paths.fingerprintDir, { recursive: true, force: true });
  cpSync(dirname(extractedExecutable), paths.fingerprintDir, { recursive: true, force: true });
  try { rmSync(extractDir, { recursive: true, force: true }); } catch { /* Antivirus may release extracted files later. */ }
  const executable = discoverFingerprint();
  if (!executable || !existsSync(executable)) throw new Error("archive extracted but chrome.exe was not found");
  return { installed: true, path: executable, reused: false, version: pinnedFingerprintBuild.version, sha256: actual };
}

async function downloadBuild(outputPath) {
  let lastError;
  for (const url of [pinnedFingerprintBuild.url, pinnedFingerprintBuild.assetApiUrl]) {
    try {
      const response = await fetch(url, {
        redirect: "follow",
        headers: {
          Accept: "application/octet-stream",
          "User-Agent": "PiAgentUI-browser-plugin"
        }
      });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      await pipeline(response.body, process.getBuiltinModule("node:fs").createWriteStream(outputPath));
      return;
    } catch (error) {
      lastError = error;
      rmSync(outputPath, { force: true });
    }
  }
  throw new Error(`download failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function findExecutable(root, depth = 0) {
  const direct = join(root, process.platform === "win32" ? "chrome.exe" : "chrome");
  if (existsSync(direct)) return direct;
  if (depth >= 3) return null;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = findExecutable(join(root, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function runPowerShell(args) {
  await new Promise((resolve, reject) => {
    const child = spawn("powershell", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(stderr.trim() || `PowerShell exited with ${code}`)));
  });
}

function escapePowerShell(value) {
  return String(value).replace(/'/g, "''");
}
