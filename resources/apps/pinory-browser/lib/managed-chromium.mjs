import { createHash } from "node:crypto";
import { accessSync, chmodSync, constants, createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { acquireDirectoryLock } from "./file-lock.mjs";
import { paths } from "./paths.mjs";
import { spawnWithinRunner, terminateWithinRunner } from "./runner-boundary.mjs";
import { listRuntimeInstallations } from "../../../extension-runtime/runtime-environment.mjs";
import { publishBrowserDirectory } from "./install-directory.mjs";
import { chromiumTarget, chromiumStableMetadataUrl, stableChromiumBuild } from "./chromium-build.mjs";

/** Offline lookup of registered programs, never an update check or a disk scan. */
export function discoverManagedChromium() { return inspectManagedChromium().path ?? null; }

export function inspectManagedChromium() {
  const target = { channel: "Stable", provider: "chrome-for-testing", supported: Boolean(chromiumTarget()) };
  for (const runtime of paths.runtimeRoots) {
    const installations = listRuntimeInstallations(runtime, "browsers/chromium").filter(item => /^\d+\.\d+\.\d+\.\d+$/.test(item.version));
    if (installations.length) {
      const installed = installations[0];
      return { ...target, available: true, path: installed.executable, version: installed.version,
        browserVersion: installed.version, installedVersions: installations.slice(0, 5).map(item => item.version) };
    }
  }
  return { ...target, available: false, installedVersions: [] };
}

/** Only an explicit authorized install/update contacts the official stable channel. */
export async function installManagedChromium({ confirm = false, stagingDir = process.env.PINORY_BROWSER_STAGING_DIR,
  fetchImpl = globalThis.fetch, extract = extractChromiumArchive, validate = validateChromiumExecutable } = {}) {
  if (process.env.PINORY_RUNTIME_INSTALL_ALLOWED !== "1") throw new Error("Runtime installation requires the host-authorized installation process");
  if (!confirm) throw new Error("Stable browser download requires confirm=true");
  if (!chromiumTarget()) throw new Error(`Managed stable browser is unavailable for ${process.platform}-${process.arch}`);
  const lock = acquireDirectoryLock(join(paths.browsersDir, "chromium.install.lock"), { label: "stable browser installation", timeoutMs: 1000 });
  let archive, stage;
  try {
    let build;
    try {
      const response = await fetchImpl(chromiumStableMetadataUrl, { signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      build = stableChromiumBuild(await response.json());
    } catch (cause) {
      throw Object.assign(new Error(`无法检查官方稳定版浏览器：${cause.message}。已安装的浏览器保持可用，请检查网络后再更新。`, { cause }), { code: "BROWSER_UPDATE_UNAVAILABLE" });
    }
    const existing = listRuntimeInstallations(paths.runtimeRoot, "browsers/chromium").find(item => item.version === build.version);
    if (existing) return { installed: true, path: existing.executable, reused: true, version: build.version, channel: build.channel };
    const installDir = join(paths.browsersDir, "chromium", build.version, `${build.platform}-${build.arch}`);
    stage = `${installDir}.extracting`;
    const downloads = stagingDir || paths.runtimeDownloadsDir;
    mkdirSync(downloads, { recursive: true });
    archive = join(downloads, `chromium-${build.version}-${build.platform}-${build.arch}.zip.partial`);
    rmSync(archive, { force: true });
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(stage, { recursive: true });
    const response = await fetchImpl(build.url, { signal: AbortSignal.timeout(8 * 60000) });
    if (!response.ok || !response.body) throw new Error(`Stable browser download failed: HTTP ${response.status}`);
    const hash = createHash("sha256");
    await pipeline(response.body, new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); callback(null, chunk); } }), createWriteStream(archive));
    await extract(archive, stage);
    const executable = join(stage, build.executable);
    if (!existsSync(executable)) throw new Error(`Official browser archive is missing ${build.executable}`);
    await validate(executable, build.version);
    writeFileSync(join(stage, ".pinory-runtime.json"), JSON.stringify({ language: "chromium", version: build.version,
      platform: build.platform, arch: build.arch, executable: build.executable, provider: build.provider, channel: build.channel,
      source: build.url, sha256: hash.digest("hex") }) + "\n");
    // Active tasks retain their original executable and Profile. Publishing a
    // new version never replaces or deletes the binary of an older version.
    publishBrowserDirectory(stage, installDir);
    return { installed: true, path: join(installDir, build.executable), reused: false, version: build.version, channel: build.channel };
  } finally {
    try { if (stage) rmSync(stage, { recursive: true, force: true }); }
    finally { try { if (archive) rmSync(archive, { force: true }); } finally { lock.release(); } }
  }
}

export async function extractChromiumArchive(archive, destination) {
  if (process.platform === "win32") {
    await runCommand("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${psQuote(archive)}', '${psQuote(destination)}')`], 180000);
  } else if (process.platform === "darwin") {
    await runCommand("/usr/bin/ditto", ["-x", "-k", archive, destination], 180000);
  } else {
    await runCommand("python3", ["-c", "import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", archive, destination], 180000);
    // Python's ZipFile does not restore Unix executable permissions.
    const build = chromiumTarget();
    for (const file of [build.executable, `chrome-${build.assetPlatform}/chrome_crashpad_handler`, `chrome-${build.assetPlatform}/chrome_sandbox`]) {
      const path = join(destination, file);
      if (existsSync(path)) {
        try { chmodSync(path, 0o755); }
        catch (error) {
          // Windows-backed Docker mounts may already allow execution while
          // rejecting Unix chmod. Accept only demonstrably executable files;
          // the native version check below still has to succeed.
          if (!["EPERM", "ENOTSUP"].includes(error.code)) throw error;
          accessSync(path, constants.X_OK);
        }
      }
    }
  }
}

export async function validateChromiumExecutable(executable, version) {
  // Windows Chrome is a GUI executable: --version is not a reliable console
  // query and may open a window. Read its native PE version resource instead.
  const output = process.platform === "win32"
    ? await runCommand("powershell", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Item -LiteralPath '${psQuote(executable)}').VersionInfo.ProductVersion`], 15000)
    : await runCommand(executable, ["--version"], 15000);
  if (!output.split(/\s+/).includes(version)) throw new Error(`Downloaded browser version does not match ${version}: ${output.trim()}`);
}

async function runCommand(command, args, timeoutMs) {
  return await new Promise((resolve, reject) => {
    const child = spawnWithinRunner(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const capture = chunk => { output = (output + String(chunk)).slice(-8192); };
    child.stdout?.on("data", capture); child.stderr?.on("data", capture);
    const timer = setTimeout(async () => { await terminateWithinRunner(child); reject(new Error("Browser preparation command timed out")); }, timeoutMs);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new Error(output.trim() || `Browser preparation command exited ${code}`)); });
  });
}
const psQuote = value => String(value).replaceAll("'", "''");
