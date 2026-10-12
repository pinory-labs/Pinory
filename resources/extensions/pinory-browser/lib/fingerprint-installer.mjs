import { createHash } from "node:crypto";
import { cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { paths } from "./paths.mjs";
import { discoverFingerprint } from "./browser-manager.mjs";
import { fingerprintBuild, fingerprintVersion } from "./fingerprint-build.mjs";
import { spawnWithinRunner } from "./runner-boundary.mjs";
import { acquireDirectoryLock, isProcessAlive } from "./file-lock.mjs";
import { installedFingerprintVersion } from "./fingerprint-installation.mjs";

export const pinnedFingerprintBuild = fingerprintBuild();
export { fingerprintVersion };

export { installedFingerprintVersion };
export async function installFingerprintChromium({ confirm = false, stagingDir = process.env.PINORY_BROWSER_STAGING_DIR } = {}) {
  const lock = acquireDirectoryLock(`${paths.fingerprintDir}.install.lock`, { label: "fingerprint-chromium update", timeoutMs: 1000 });
  try { return await installVerified({ confirm, stagingDir }); } finally { lock.release(); }
}
async function installVerified({ confirm, stagingDir }) {
  if (!confirm) throw new Error("fingerprint-chromium download requires confirm=true");
  const build = fingerprintBuild();
  if (!build) throw new Error(`fingerprint-chromium is not available for ${process.platform} ${process.arch}; supported targets are Windows x64 and Linux x64`);
  const existing = discoverFingerprint();
  const previousVersion = installedFingerprintVersion();
  if (existing && previousVersion === build.version) return { installed: true, path: existing, reused: true, version: previousVersion };
  assertFingerprintIdle();
  const downloadsDir = stagingDir || paths.runtimeDownloadsDir;
  mkdirSync(downloadsDir, { recursive: true });
  const archivePath = join(downloadsDir, `fingerprint-chromium-${build.version}-${build.platform}-${build.arch}.${build.archiveExtension}`);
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
  const extractDir = join(downloadsDir, `fingerprint-${build.version}.extracting`);
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  await extractBuild(build, archivePath, extractDir);
  const extractedExecutable = findExecutable(extractDir);
  if (!extractedExecutable) throw new Error(`archive extracted but ${executableName()} was not found`);
  const readyDir = `${paths.fingerprintDir}.ready`;
  const backupDir = `${paths.fingerprintDir}.previous`;
  if (existsSync(backupDir)) throw new Error("previous fingerprint update needs recovery; preserve the .previous directory before retrying");
  // Prepare on the install volume. The active path changes only after validation and copying succeed.
  rmSync(readyDir, { recursive: true, force: true });
  cpSync(dirname(extractedExecutable), readyDir, { recursive: true, force: true });
  writeFileSync(join(readyDir, "pinory-build.json"), JSON.stringify({ version: build.version, sha256: actual, platform: build.platform, installedAt: new Date().toISOString() }));
  assertFingerprintIdle();
  let movedOld = false;
  try {
    if (existsSync(paths.fingerprintDir)) { await activateDirectory(paths.fingerprintDir, backupDir); movedOld = true; }
    await activateDirectory(readyDir, paths.fingerprintDir);
  } catch (error) {
    if (movedOld && !existsSync(paths.fingerprintDir)) await activateDirectory(backupDir, paths.fingerprintDir);
    throw new Error(`fingerprint update was not activated; finish running browser tasks and retry: ${error.message}`);
  }
  try { rmSync(extractDir, { recursive: true, force: true }); } catch { /* Antivirus may release extracted files later. */ }
  const executable = discoverFingerprint();
  if (!executable || !existsSync(executable)) throw new Error(`archive extracted but ${executableName()} was not found`);
  // The verified archive plus preserved old build provide a rollback without touching Profiles.
  return { installed: true, path: executable, reused: false, version: build.version, previousVersion, backupDir: movedOld ? backupDir : null, sha256: actual };
}

async function activateDirectory(source, target) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try { renameSync(source, target); return; }
    catch (error) {
      if (!["EPERM", "EBUSY", "EACCES"].includes(error.code)) throw error;
      if (attempt < 4) await new Promise(r => setTimeout(r, 200));
      else if (process.platform === "win32") {
        await runCommand("powershell", ["-NoProfile", "-NonInteractive", "-Command", `Move-Item -LiteralPath '${escapePowerShell(source)}' -Destination '${escapePowerShell(target)}' -ErrorAction Stop`]);
        return;
      } else throw error;
    }
  }
}

function assertFingerprintIdle() {
  const usersDir = `${paths.fingerprintDir}.users`;
  if (existsSync(usersDir)) for (const file of readdirSync(usersDir)) {
    try { const user = JSON.parse(readFileSync(join(usersDir, file), "utf8")); if (isProcessAlive(user.pid)) throw new Error(`fingerprint-chromium is in use (PID ${user.pid}); finish its browser task before updating`); }
    catch (error) { if (error.message.includes("is in use")) throw error; }
  }
  try {
    const registry = JSON.parse(readFileSync(paths.runtimesFile, "utf8"));
    for (const runtime of Object.values(registry.runtimes ?? {})) if (runtime.mode === "fingerprint" && isProcessAlive(runtime.pid)) throw new Error("fingerprint-chromium has an active browser task; update after it finishes");
  } catch (error) { if (error.message.includes("active browser task")) throw error; }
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
    const child = spawnWithinRunner(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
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
