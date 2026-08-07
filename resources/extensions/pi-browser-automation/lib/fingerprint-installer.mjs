import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { paths } from "./paths.mjs";
import { discoverFingerprint } from "./browser-manager.mjs";
import { fingerprintBuild, fingerprintVersion } from "./fingerprint-build.mjs";

export const pinnedFingerprintBuild = fingerprintBuild();
export { fingerprintVersion };

export async function installFingerprintChromium({ confirm = false } = {}) {
  if (!confirm) throw new Error("fingerprint-chromium download requires confirm=true");
  const build = fingerprintBuild();
  if (!build) throw new Error(`fingerprint-chromium is not available for ${process.platform} ${process.arch}; supported targets are Windows x64 and Linux x64`);
  const existing = discoverFingerprint();
  if (existing) return { installed: true, path: existing, reused: true, version: build.version };
  mkdirSync(paths.runtimeDownloadsDir, { recursive: true });
  const archivePath = join(paths.runtimeDownloadsDir, `fingerprint-chromium-${build.version}-${build.platform}-${build.arch}.${build.archiveExtension}`);
  const tempArchive = `${archivePath}.partial`;
  let actual = existsSync(archivePath) ? await sha256File(archivePath) : "";
  if (actual && actual !== build.sha256) {
    rmSync(archivePath, { force: true });
    actual = "";
  }
  if (!actual) {
    rmSync(tempArchive, { force: true });
    await downloadBuild(build, tempArchive);
    actual = await sha256File(tempArchive);
    if (actual !== build.sha256) {
      rmSync(tempArchive, { force: true });
      throw new Error(`SHA-256 mismatch: expected ${build.sha256}, received ${actual}`);
    }
    renameSync(tempArchive, archivePath);
  }
  const extractDir = `${paths.fingerprintDir}.extracting`;
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  await extractBuild(build, archivePath, extractDir);
  const extractedExecutable = findExecutable(extractDir);
  if (!extractedExecutable) throw new Error(`archive extracted but ${executableName()} was not found`);
  rmSync(paths.fingerprintDir, { recursive: true, force: true });
  cpSync(dirname(extractedExecutable), paths.fingerprintDir, { recursive: true, force: true });
  try { rmSync(extractDir, { recursive: true, force: true }); } catch { /* Antivirus may release extracted files later. */ }
  const executable = discoverFingerprint();
  if (!executable || !existsSync(executable)) throw new Error(`archive extracted but ${executableName()} was not found`);
  return { installed: true, path: executable, reused: false, version: build.version, sha256: actual };
}

async function downloadBuild(build, outputPath) {
  let lastError;
  for (const url of [build.url, build.assetApiUrl]) {
    try {
      const response = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(120000),
        headers: {
          Accept: "application/octet-stream",
          "User-Agent": "PiAgentUI-browser-plugin"
        }
      });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      await pipeline(response.body, createWriteStream(outputPath));
      return;
    } catch (error) {
      lastError = error;
      rmSync(outputPath, { force: true });
    }
  }
  throw new Error(`download failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function findExecutable(root, depth = 0) {
  const direct = join(root, executableName());
  if (existsSync(direct)) return direct;
  if (depth >= 3) return null;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = findExecutable(join(root, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

async function extractBuild(build, archivePath, outputDir) {
  if (build.archiveType === "zip") {
    await runCommand("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Expand-Archive -LiteralPath '${escapePowerShell(archivePath)}' -DestinationPath '${escapePowerShell(outputDir)}' -Force`
    ]);
    return;
  }
  if (build.archiveType === "tar.xz") {
    await runCommand("tar", ["-xJf", archivePath, "-C", outputDir]);
    return;
  }
  throw new Error(`unsupported fingerprint archive type: ${build.archiveType}`);
}

async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function runCommand(command, args) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-8192); });
    child.on("error", reject);
    child.on("exit", (code, signal) => code === 0
      ? resolve()
      : reject(new Error(stderr.trim() || `${command} exited with code ${code ?? "unknown"}${signal ? ` and signal ${signal}` : ""}`)));
  });
}

function executableName() {
  return process.platform === "win32" ? "chrome.exe" : "chrome";
}

function escapePowerShell(value) {
  return String(value).replace(/'/g, "''");
}
