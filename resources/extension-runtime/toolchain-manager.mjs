import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { executeProcess, packagePath, renameManagedDirectory, versionMatches, withRuntimeLock, RuntimeInstallationRequiredError } from "./runtime-manager.mjs";
import { compareRuntimeVersions, inspectRuntimeInstallation, managedRuntimeCandidates, managedRuntimeDirectory } from "./runtime-environment.mjs";

const targetHost = (platform = process.platform, arch = process.arch) =>
  ({ "win32-x64": "x86_64-pc-windows-msvc", "win32-arm64": "aarch64-pc-windows-msvc", "linux-x64": "x86_64-unknown-linux-gnu",
    "linux-arm64": "aarch64-unknown-linux-gnu", "darwin-x64": "x86_64-apple-darwin", "darwin-arm64": "aarch64-apple-darwin" })[`${platform}-${arch}`];
const dotnetProfiles = new Map([
  ["dotnet", { release: "runtime", archive: "dotnet-runtime", framework: "Microsoft.NETCore.App" }],
  ["dotnet-aspnetcore", { release: "aspnetcore-runtime", archive: "aspnetcore-runtime", framework: "Microsoft.AspNetCore.App" }],
  ["dotnet-sdk", { release: "sdk", archive: "dotnet-sdk" }],
]);
const dotnetEnvironment = {
  DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: "true",
  DOTNET_GENERATE_ASPNET_CERTIFICATE: "false", DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: "false"
};

/** An open environment contract. Built-in downloaders are conveniences, not a language whitelist. */
export async function resolveToolchain({ language, version, executable, distribution, probeArgs, target, layout, env = process.env,
  run = executeProcess, download = fetch, allowInstall = false, targetPlatform = process.platform, targetArch = process.arch }) {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(language)) throw new Error("Invalid environment language identifier");
  const platformKey = `${targetPlatform}-${targetArch}`, suffix = targetPlatform === "win32" ? ".exe" : "";
  const canExecuteTarget = targetPlatform === process.platform && targetArch === process.arch;
  const dotnet = dotnetProfiles.get(language);
  const binary = dotnet ? "dotnet" : language === "rust" ? "cargo" : language;
  const probeFailures = [];
  const probe = async (candidate, expectedVersion) => {
    try {
      const args = dotnet ? [dotnet.framework ? "--list-runtimes" : "--list-sdks"]
        : probeArgs ?? (language === "go" ? ["version"] : ["--version"]);
      const result = await run(candidate, args, { env: dotnet ? { ...env, ...dotnetEnvironment } : env, timeoutMs: 10000 });
      if (dotnet && result.code === 0 && !result.timedOut) {
        const versions = result.stdout.split(/\r?\n/).flatMap(line => {
          const fields = line.trim().split(/\s+/, dotnet.framework ? 3 : 2);
          const value = dotnet.framework ? fields[0] === dotnet.framework && fields[1] : fields[0];
          return /^\d+\.\d+\.\d+$/.test(value) && versionMatches(value, version) && (!expectedVersion || value === expectedVersion) ? [value] : [];
        });
        if (versions.length) return versions.sort((a, b) => compareRuntimeVersions(b, a))[0];
      }
      const actual = (result.stdout + result.stderr).match(/(?:^|[^0-9])(?:go|v)?(\d+\.\d+(?:\.\d+)?)/)?.[1];
      const normalized = actual?.split(".").length === 2 ? actual + ".0" : actual;
      if (!dotnet && result.code === 0 && !result.timedOut && normalized && versionMatches(normalized, version)) return normalized;
      probeFailures.push(result.timedOut ? "version probe timed out" : result.code === 0 ? "no compatible version in the probe output"
        : `version probe exited with code ${result.code}: ${result.stderr.trim()}`);
    } catch (error) { probeFailures.push(error.message); }
    return undefined;
  };
  const complete = async (path, actual, source, root) => {
    const bin = dirname(path);
    const tools = language === "rust" ? { cargo: path, rustc: join(bin, "rustc" + suffix), rustdoc: join(bin, "rustdoc" + suffix) } : { [binary]: path };
    const pathDelimiter = targetPlatform === "win32" ? ";" : ":";
    const selectedEnv = { PATH: bin + pathDelimiter + (env.PATH ?? env.Path ?? ""),
      ...(language === "go" ? { GOROOT: dirname(bin), GOTOOLCHAIN: "local" } : {}),
      ...(language === "rust" ? { RUSTC: tools.rustc, RUSTDOC: tools.rustdoc, ...(target ? { CARGO_BUILD_TARGET: target } : {}), ...(root ? { RUSTUP_HOME: join(root, "rustup") } : {}) } : {}),
      ...(dotnet ? { ...dotnetEnvironment, ...(isAbsolute(path) ? { DOTNET_ROOT: dirname(realpathSync(path)) } : {}) } : {}) };
    if (target && language === "rust") await checkRustTarget({ root, target, tools, env: { ...env, ...selectedEnv }, run, allowInstall });
    return { executable: path, version: actual, source, tools, env: selectedEnv };
  };
  if (executable) {
    const actual = await probe(executable);
    if (!actual) throw new Error(`Configured ${language} executable is unavailable or incompatible: ${executable}: ${probeFailures.at(-1)}`);
    return complete(executable, actual, "explicit");
  }
  const candidates = managedRuntimeCandidates(layout, language, targetPlatform, targetArch, version);
  for (const candidate of candidates) {
    if (!canExecuteTarget) return complete(candidate.executable, candidate.version, "portable", candidate.directory);
    const actual = await probe(candidate.executable, candidate.version);
    if (actual) {
      return complete(candidate.executable, actual, "portable", candidate.directory);
    }
  }
  if (candidates.length) throw Object.assign(new Error(`Installed ${language} runtime failed execution/version check: ${probeFailures.join("; ")}`),
    { code: "RUNTIME_PROBE_FAILED", stage: "runtime-probe" });
  if (!allowInstall) throw new RuntimeInstallationRequiredError(language);
  if (language === "rust" && !canExecuteTarget) throw new Error(`Rust cross-target preparation is not supported for ${platformKey}`);
  const asset = distribution ? customDistribution(distribution, platformKey) : dotnet ? await dotnetAsset(dotnet, version, targetPlatform, targetArch, download)
    : language === "go" ? await goAsset(version, targetPlatform, targetArch, download)
      : language === "rust" ? await rustAsset(version, targetPlatform, targetArch, download) : undefined;
  if (!asset) throw new Error(`No managed distribution for ${language}; supply an executable or a pinned distribution for ${platformKey}`);
  if (!versionMatches(asset.version, version)) throw new Error("Distribution version does not satisfy environment.version");
  const managed = managedRuntimeDirectory(layout, language, asset.version, targetPlatform, targetArch);
  let installed;
  try { installed = await withRuntimeLock(managed, async () => {
    if (existsSync(managed)) {
      const registered = inspectRuntimeInstallation(managed, language, asset.version, targetPlatform, targetArch);
      if (!registered) throw new Error("Managed toolchain has an invalid Pinory runtime manifest: " + managed);
      const path = registered.executable, actual = canExecuteTarget ? await probe(path, asset.version) : asset.version;
      if (!actual) throw new Error(`Managed toolchain is corrupt: ${managed}: ${probeFailures.at(-1)}`);
      return { path, actual };
    }
    const stage = managed + ".partial-" + randomUUID(); mkdirSync(stage, { recursive: true });
    try {
      const response = await download(asset.url);
      if (!response.ok) throw new Error("Toolchain download failed: " + response.status);
      if (!response.body) throw new Error("Toolchain download returned an empty body");
      const archive = join(stage, asset.rustup ? "rustup-init" + suffix : asset.name);
      const hash = createHash(asset.sha512 ? "sha512" : "sha256");
      await pipeline(response.body, async function* (chunks) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(archive, { flags: "wx", mode: asset.rustup ? 0o755 : 0o644 }));
      if (hash.digest("hex") !== (asset.sha512 ?? asset.sha256)) throw new Error("Toolchain archive checksum mismatch");
      let content, relativeExecutable;
      if (asset.rustup) {
        content = join(stage, "installed"); mkdirSync(content);
        const installEnv = { ...env, CARGO_HOME: join(content, "cargo"), RUSTUP_HOME: join(content, "rustup") };
        const result = await run(archive, ["-y", "--no-modify-path", "--profile", "minimal", "--default-host", targetHost(targetPlatform, targetArch), "--default-toolchain", asset.version], { env: installEnv, timeoutMs: 600000 });
        if (result.code !== 0) throw new Error("Rust toolchain installation failed: " + result.stderr);
        relativeExecutable = `rustup/toolchains/${asset.version}-${targetHost(targetPlatform, targetArch)}/bin/cargo${suffix}`;
      } else {
        const unpack = join(stage, "unpack"); mkdirSync(unpack);
        const listing = await run("tar", ["-tf", archive], { env, timeoutMs: 120000 });
        if (listing.code !== 0 || listing.stdout.split(/\r?\n/).some(name => name && (/^(?:[a-z]:|[\\/])/i.test(name) || name.split(/[\\/]/).includes("..")))) throw new Error("Unsafe toolchain archive entries");
        const result = await run("tar", ["-xf", archive, "-C", unpack], { env, timeoutMs: 120000 });
        if (result.code !== 0) throw new Error(result.timedOut ? "Toolchain extraction timed out" :
          `Toolchain extraction failed (exit ${result.code ?? result.signal ?? "unknown"}): ${result.stderr}`);
        content = asset.root ? packagePath(unpack, asset.root) : unpack;
        relativeExecutable = asset.executable;
      }
      const path = packagePath(content, relativeExecutable);
      const actual = canExecuteTarget ? await probe(path, asset.version) : asset.version;
      if (!existsSync(path) || !actual || actual !== asset.version)
        throw new Error(`Downloaded toolchain failed version/execution check: ${probeFailures.at(-1) ?? actual ?? "executable missing"}`);
      writeFileSync(join(content, ".pinory-runtime.json"), JSON.stringify({ language, version: actual, platform: targetPlatform, arch: targetArch, executable: relativeExecutable }) + "\n");
      await renameManagedDirectory(content, managed);
      return { path: packagePath(managed, relativeExecutable), actual };
    } finally { rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  }); } catch (error) {
    try { if (!layout.extensionDependencies) rmdirSync(dirname(managed)); } catch (cleanupError) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(cleanupError?.code)) throw cleanupError;
    }
    throw error;
  }
  // Installation may be shared; target/linker validation and environment selection belong to each caller.
  return complete(installed.path, installed.actual, "download", managed);
}

export async function resolveToolchainVersion({ language, version = "*", platform, arch, download = fetch }) {
  const dotnet = dotnetProfiles.get(language);
  const asset = dotnet ? await dotnetAsset(dotnet, version, platform, arch, download)
    : language === "go" ? await goAsset(version, platform, arch, download) : undefined;
  if (!asset) throw new Error(`No version resolver for ${language}`);
  return asset.version;
}

async function dotnetAsset(profile, requirement, platform, arch, download) {
  const os = { win32: "win", darwin: "osx", linux: "linux" }[platform];
  const platformKey = `${platform}-${arch}`;
  if (!os || !["x64", "arm64"].includes(arch)) throw new Error("No managed .NET archive for " + platformKey);
  const rid = `${os}-${arch}`;
  const name = `${profile.archive}-${rid}.${os === "win" ? "zip" : "tar.gz"}`;
  const base = "https://builds.dotnet.microsoft.com/dotnet/";
  versionMatches("0.0.0", requirement); // Validate before making a network request.
  const requestedMajor = /^(?:[=~^])?(\d+)/.exec(requirement ?? "")?.[1];
  const metadata = async path => {
    const response = await download(base + "release-metadata/" + path);
    if (!response.ok) throw new Error(`Cannot resolve .NET release metadata (${response.status}): ${path}`);
    return response.json();
  };
  const candidates = (await metadata("releases-index.json"))["releases-index"]
    .filter(channel => /^\d+\.\d+$/.test(channel["channel-version"])
      && (!requestedMajor || channel["channel-version"].startsWith(requestedMajor + "."))
      && ["active", "maintenance"].includes(channel["support-phase"])
      && (requirement && requirement !== "*" || channel["release-type"] === "lts"))
    .sort((a, b) => compareRuntimeVersions(b["channel-version"], a["channel-version"]));
  for (const channel of candidates) {
    const channelVersion = channel["channel-version"];
    const listing = await metadata(`${channelVersion}/releases.json`);
    const releases = listing.releases.flatMap(release => profile.release === "sdk"
      ? release.sdks ?? (release.sdk ? [release.sdk] : []) : release[profile.release] ? [release[profile.release]] : []);
    const compatible = releases.filter(release => /^\d+\.\d+\.\d+$/.test(release.version) && versionMatches(release.version, requirement))
      .sort((a, b) => compareRuntimeVersions(b.version, a.version));
    for (const release of compatible) {
      const file = release.files?.find(file => file.rid === rid && file.name === name);
      if (!file) continue;
      if (!/^https:\/\/builds\.dotnet\.microsoft\.com\/dotnet\//.test(file.url ?? "") || !/^[a-f0-9]{128}$/i.test(file.hash ?? ""))
        throw new Error(`Missing verified .NET archive metadata for ${name} (${release.version})`);
      return { version: release.version, url: file.url, name, executable: "dotnet" + (platform === "win32" ? ".exe" : ""), sha512: file.hash.toLowerCase() };
    }
  }
  throw new Error(`No compatible .NET ${profile.release} archive for ${rid} (${requirement ?? "supported LTS"}); supply a compatible executable or pinned distribution`);
}

function customDistribution(distribution, platformKey) {
  const asset = distribution.platforms?.[platformKey];
  if (!/^\d+\.\d+\.\d+$/.test(distribution.version ?? "") || !asset || !/^https:\/\//.test(asset.url ?? "") || !/^[a-f0-9]{64}$/.test(asset.sha256 ?? "")) throw new Error("A pinned HTTPS distribution with SHA256 is required for " + platformKey);
  for (const path of [asset.root, asset.executable].filter(value => value !== undefined)) if (typeof path !== "string" || !path || /^(?:[a-z]:|[\\/])/i.test(path) || path.split(/[\\/]/).includes("..")) throw new Error("Distribution paths must stay inside the archive");
  if (!asset.executable) throw new Error("Distribution executable is required");
  return { url: asset.url, sha256: asset.sha256, root: asset.root, executable: asset.executable, version: distribution.version,
    name: "distribution" + (new URL(asset.url).pathname.endsWith(".zip") ? ".zip" : ".tar.gz") };
}
async function goAsset(version, platform, arch, download) {
  const response = await download("https://go.dev/dl/?mode=json&include=all");
  if (!response.ok) throw new Error("Cannot resolve Go release");
  const release = (await response.json()).find(item => item.stable && versionMatches(item.version.replace(/^go/, ""), version));
  const file = release?.files.find(item => item.os === ({ win32: "windows", darwin: "darwin", linux: "linux" })[platform]
    && item.arch === ({ x64: "amd64", arm64: "arm64" })[arch] && item.kind === "archive");
  if (!file || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error("No compatible verified Go release");
  return { version: release.version.slice(2), url: "https://go.dev/dl/" + file.filename, name: file.filename, root: "go",
    executable: "bin/go" + (platform === "win32" ? ".exe" : ""), sha256: file.sha256 };
}
async function rustAsset(version, platform, arch, download) {
  const platformKey = `${platform}-${arch}`;
  if (!targetHost(platform, arch)) throw new Error("No managed Rust host for " + platformKey);
  const channel = /^=?\d+\.\d+\.\d+$/.test(version ?? "") ? version.replace(/^=/, "") : "stable";
  const response = await download(`https://static.rust-lang.org/dist/channel-rust-${channel}.toml`);
  if (!response.ok) throw new Error("Cannot resolve Rust release");
  const actual = (await response.text()).match(/\[pkg\.rust\]\s*version\s*=\s*"(\d+\.\d+\.\d+)/)?.[1];
  if (!actual || !versionMatches(actual, version)) throw new Error("No compatible Rust release");
  const url = `https://static.rust-lang.org/rustup/dist/${targetHost(platform, arch)}/rustup-init${platform === "win32" ? ".exe" : ""}`;
  const sums = await download(url + ".sha256");
  if (!sums.ok) throw new Error("Cannot resolve rustup checksum");
  const sha256 = (await sums.text()).match(/^([a-f0-9]{64})\b/)?.[1];
  if (!sha256) throw new Error("Missing rustup checksum");
  return { version: actual, url, sha256, rustup: true };
}
async function checkRustTarget({ root, target, tools, env, run, allowInstall }) {
  if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(target)) throw new Error("Invalid Rust target");
  const suffix = process.platform === "win32" ? ".exe" : "";
  if (root) {
    const rustup = join(root, "cargo", "bin", "rustup" + suffix);
    if (allowInstall && existsSync(rustup)) {
      const added = await run(rustup, ["target", "add", target], { env: { ...env, CARGO_HOME: join(root, "cargo") }, timeoutMs: 300000 });
      if (added.code !== 0) throw new Error("Rust target standard library is unavailable: " + added.stderr);
    }
  }
  const { mkdtempSync } = await import("node:fs"), { tmpdir } = await import("node:os");
  const scratch = mkdtempSync(join(tmpdir(), "pinory-linker-probe-"));
  try {
    const source = join(scratch, "probe.rs"); writeFileSync(source, "fn main() {}\n");
    const result = await run(tools.rustc, [source, "--target", target, "-o", join(scratch, "probe" + suffix)], { env, timeoutMs: 30000 });
    if (result.code !== 0) {
      if (root && !allowInstall) throw new RuntimeInstallationRequiredError("rust");
      throw new Error("Rust target cannot link; install its linker/system SDK: " + result.stderr);
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
