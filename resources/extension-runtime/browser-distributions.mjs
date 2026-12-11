import { createHash, randomUUID } from "node:crypto";
import { chmodSync, createWriteStream, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { inspectRuntimeInstallation, compareRuntimeVersions, versionMatches } from "./runtime-environment.mjs";
import { withRuntimeLock, renameManagedDirectory, packagePath, extractRuntimeArchive } from "./runtime-manager.mjs";
import { chromiumBuild, chromiumStableMetadataUrl, stableChromiumBuild } from "./chromium-build.mjs";
import { fingerprintBuild } from "./fingerprint-build.mjs";

const github = ["https://api.github.com", "https://github.com", "https://release-assets.githubusercontent.com"];
const targets = ["linux-x64", "linux-arm64", "win32-x64", "darwin-x64", "darwin-arm64"];
const repo = "h4ckf0r0day/obscura";
export const browserComponents = [
  { id: "browsers/obscura", description: "Obscura", targets, origins: github },
  { id: "browsers/chromium", description: "Chrome for Testing", targets, origins: ["https://googlechromelabs.github.io", "https://storage.googleapis.com"] },
  { id: "browsers/fingerprint-chromium", description: "fingerprint-chromium", targets: ["win32-x64", "linux-x64"], origins: github },
].map(item => ({ ...item, directory: item.id, category: "browser" }));

async function json(download, url) {
  const response = await download(url);
  if (!response.ok) throw new Error(`Browser release metadata unavailable (HTTP ${response.status})`);
  return response.json();
}

export async function browserDistribution(id, requirement, platform, arch, download) {
  const exact = requirement.replace(/^=/, "");
  if (id === "browsers/chromium") {
    let build;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(exact)) build = chromiumBuild(platform, arch, exact);
    else if (requirement === "*") build = stableChromiumBuild(await json(download, chromiumStableMetadataUrl), platform, arch);
    else {
      const { versions } = await json(download, "https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json");
      for (const item of versions.filter(item => versionMatches(item.version, requirement))
        .sort((a, b) => compareRuntimeVersions(b.version, a.version))) {
        const candidate = chromiumBuild(platform, arch, item.version);
        if (candidate && item.downloads?.chrome?.some(asset => asset.platform === candidate.assetPlatform && asset.url === candidate.url)) {
          build = candidate;
          break;
        }
      }
    }
    if (!build || !versionMatches(build.version, requirement)) throw new Error("No compatible Chrome for Testing release");
    return { ...build, name: basename(build.url) };
  }
  if (id === "browsers/fingerprint-chromium") {
    const build = fingerprintBuild(platform, arch);
    if (!build || !versionMatches(build.version, requirement)) throw new Error("No compatible app-supported browser build");
    const name = basename(build.url);
    const root = name.replace(/\.tar\.xz$/, "");
    return { ...build, name, root, executable: platform === "win32" ? "chrome.exe" : `${root}/chrome` };
  }
  if (id !== "browsers/obscura") throw new Error("Unknown managed browser");
  const api = `https://api.github.com/repos/${repo}/releases`;
  const releases = /^\d+\.\d+\.\d+$/.test(exact) ? [await json(download, `${api}/tags/v${exact}`)] : await json(download, `${api}?per_page=100`);
  const target = `${{ x64: "x86_64", arm64: "aarch64" }[arch]}-${{ linux: "linux", win32: "windows", darwin: "macos" }[platform]}`;
  const name = `obscura-${target}-stealth.${platform === "win32" ? "zip" : "tar.gz"}`;
  const candidates = releases.flatMap(release => {
    const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
    if (release.draft || release.prerelease || !version || !versionMatches(version, requirement)) return [];
    const url = `https://github.com/${repo}/releases/download/v${version}/${name}`;
    const asset = release.assets?.find(a => a.name === name && a.browser_download_url === url && /^sha256:[a-f0-9]{64}$/.test(a.digest));
    return asset ? [{ version, url, sha256: asset.digest.slice(7), name, executable: platform === "win32" ? "obscura.exe" : "obscura" }] : [];
  }).sort((a, b) => compareRuntimeVersions(b.version, a.version));
  if (!candidates.length) throw new Error("No verified Obscura archive for the requested target and version");
  return candidates[0];
}

export async function installBrowserDistribution({ id, version, platform, arch, layout, env, run, download, onProgress }) {
  const language = id.split("/")[1], destination = join(layout.runtime, id, version, `${platform}-${arch}`);
  return withRuntimeLock(destination, async () => {
    if (existsSync(destination)) {
      if (inspectRuntimeInstallation(destination, language, version, platform, arch)) return;
      throw new Error("Existing browser installation has an invalid manifest; it was not replaced");
    }
    const build = await browserDistribution(id, `=${version}`, platform, arch, download);
    const stage = `${destination}.partial-${randomUUID()}`, payload = join(stage, "files");
    try {
      mkdirSync(payload, { recursive: true });
      const archive = join(stage, build.name);
      const digest = await downloadArchive(archive, build, id, download, onProgress);
      if (process.platform === "linux" && build.name.endsWith(".zip")) {
        await extractLinuxZip(archive, payload);
      } else {
        await extractRuntimeArchive({ archive, asset: build, destination: payload, layout, env, run });
      }
      const required = [build.executable];
      if (language === "obscura") required.push(platform === "win32" ? "obscura-worker.exe" : "obscura-worker");
      for (const file of required) {
        const program = packagePath(payload, file);
        if (!lstatSync(program).isFile()) throw new Error("Browser archive lacks a required executable");
        if (platform !== "win32") chmodSync(program, 0o755);
      }
      writeFileSync(join(payload, ".pinory-runtime.json"), JSON.stringify({ language, version, platform, arch, executable: build.executable, sha256: digest }) + "\n", { flag: "wx" });
      await renameManagedDirectory(payload, destination);
    } finally { rmSync(stage, { recursive: true, force: true, maxRetries: 3 }); }
  });
}

async function downloadArchive(archive, build, id, download, onProgress) {
  const idle = new AbortController(), signal = AbortSignal.any([idle.signal, AbortSignal.timeout(60 * 60_000)]);
  const timer = setTimeout(() => idle.abort(new Error("Browser archive transfer stalled")), 120_000);
  try {
    const response = await download(build.url, { signal });
    if (!response.ok || !response.body) throw new Error(`Browser archive unavailable (HTTP ${response.status})`);
    const sha = createHash("sha256"), md5 = id === "browsers/chromium" ? createHash("md5") : undefined;
    const total = Number(response.headers.get("content-length")) || undefined;
    let received = 0;
    await pipeline(response.body, async function* (chunks) {
      for await (const chunk of chunks) {
        timer.refresh();
        received += chunk.length;
        onProgress?.({ received, total });
        sha.update(chunk); md5?.update(chunk); yield chunk;
      }
    }, createWriteStream(archive, { flags: "wx" }), { signal });
    const digest = sha.digest("hex");
    if (md5 ? md5.digest("base64") !== /(?:^|,\s*)md5=([^,]+)/.exec(response.headers.get("x-goog-hash") ?? "")?.[1]
      : digest !== build.sha256) throw new Error("Browser archive checksum mismatch");
    return digest;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error;
  } finally { clearTimeout(timer); }
}

// GNU tar cannot read ZIP. Use the shipped ZIP reader and preserve executable
// bits for Linux helpers without ever restoring ownership, links or special bits.
async function extractLinuxZip(archive, payload) {
  const { openPromise } = await import("yauzl");
  const zip = await openPromise(archive, { strictFileNames: true, autoClose: false });
  try {
    for await (const entry of zip.eachEntry()) {
      const mode = entry.externalFileAttributes >>> 16, kind = mode & 0o170000;
      const name = entry.fileName.replace(/\/$/, "");
      if (!name || name.split("/").some(part => !part || part === "." || part === "..") || /[:\\]/.test(name)
        || (kind && ![0o100000, 0o040000].includes(kind))) throw new Error("Invalid browser ZIP entry");
      const path = join(payload, name);
      if (entry.fileName.endsWith("/")) mkdirSync(path, { recursive: true });
      else {
        mkdirSync(dirname(path), { recursive: true });
        await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(path, { flags: "wx", mode: mode & 0o111 ? 0o755 : 0o644 }));
      }
    }
  } finally { zip.close(); }
}
