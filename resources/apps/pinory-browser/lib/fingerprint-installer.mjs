import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { paths } from "./paths.mjs";
import { discoverFingerprint } from "./browser-manager.mjs";
import { fingerprintBuild, fingerprintVersion } from "./fingerprint-build.mjs";
import { spawnWithinRunner } from "./runner-boundary.mjs";
import { acquireDirectoryLock } from "./file-lock.mjs";
import { installedFingerprintVersion } from "./fingerprint-installation.mjs";
import { publishBrowserDirectory } from "./install-directory.mjs";

export const pinnedFingerprintBuild = fingerprintBuild();
const fingerprintDownloadTimeoutMs = 8 * 60_000;
export { fingerprintVersion };

export { installedFingerprintVersion };
export async function installFingerprintChromium({ confirm = false, stagingDir = process.env.PINORY_BROWSER_STAGING_DIR } = {}) {
  if (process.env.PINORY_RUNTIME_INSTALL_ALLOWED !== "1") throw new Error("Runtime installation requires the host-authorized installation process");
  const lock = acquireDirectoryLock(paths.fingerprintInstallLock, { label: "fingerprint-chromium update", timeoutMs: 1000 });
  try { return await installVerified({ confirm, stagingDir }); } finally { lock.release(); }
}
async function installVerified({ confirm, stagingDir }) {
  if (!confirm) throw new Error("fingerprint-chromium download requires confirm=true");
  const build = fingerprintBuild();
  if (!build) throw new Error(`fingerprint-chromium is not available for ${process.platform} ${process.arch}; supported targets are Windows x64 and Linux x64`);
  const existing = discoverFingerprint();
  const previousVersion = installedFingerprintVersion();
  if (existing) return { installed: true, path: existing, reused: true, version: build.version };
  if (existsSync(paths.fingerprintDir)) throw new Error("当前版本目录存在但未通过安装识别；请先确认没有使用该版本的任务，再整理该目录。不会覆盖可能仍被其他项目使用的程序。");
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
  const installDir = paths.fingerprintDir;
  const stage = `${installDir}.extracting`;
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  try {
    await extractBuild(build, archivePath, stage);
    const extractedExecutable = findExecutable(stage);
    if (!extractedExecutable) throw new Error(`archive extracted but ${executableName()} was not found`);
    const executable = relative(stage, extractedExecutable).replaceAll("\\", "/");
    if (!executable || executable === ".." || executable.startsWith("../") || executable.startsWith("/")) throw new Error("browser executable escaped its runtime directory");
    writeFileSync(join(stage, "pinory-build.json"), JSON.stringify({ version: build.version, sha256: actual, platform: build.platform, installedAt: new Date().toISOString() }));
    writeFileSync(join(stage, ".pinory-runtime.json"), JSON.stringify({ language: "fingerprint-chromium", version: build.version,
      platform: build.platform, arch: build.arch, executable }) + "\n");
    // Each release has its own directory. Publishing this new version does
    // not alter executable files used by browsers running an older version.
    publishBrowserDirectory(stage, installDir);
  } finally { rmSync(stage, { recursive: true, force: true }); }
  const executable = discoverFingerprint();
  if (!executable || !existsSync(executable)) throw new Error(`archive extracted but ${executableName()} was not found`);
  return { installed: true, path: executable, reused: false, version: build.version, previousVersion, sha256: actual };
}

async function downloadBuild(build, outputPath) {
  let lastError;
  for (const url of [build.url, build.assetApiUrl]) {
    try {
      const response = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(fingerprintDownloadTimeoutMs),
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
    const script = [
      "import sys, tarfile",
      "with tarfile.open(sys.argv[1], mode='r:xz') as archive:",
      "    archive.extractall(path=sys.argv[2], filter='data')"
    ].join("\n");
    await runCommand("python3", ["-c", script, archivePath, outputDir]);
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
