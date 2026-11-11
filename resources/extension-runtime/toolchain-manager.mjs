import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { executeProcess, packagePath, versionMatches, withRuntimeLock, RuntimeInstallationRequiredError } from "./runtime-manager.mjs";
import { listRuntimeInstallations, resolveRuntimeCandidates } from "./runtime-environment.mjs";

const platformKey = `${process.platform}-${process.arch}`;
const suffix = process.platform === "win32" ? ".exe" : "";
const targetHost = () => ({ "win32-x64": "x86_64-pc-windows-msvc", "win32-arm64": "aarch64-pc-windows-msvc", "linux-x64": "x86_64-unknown-linux-gnu", "linux-arm64": "aarch64-unknown-linux-gnu", "darwin-x64": "x86_64-apple-darwin", "darwin-arm64": "aarch64-apple-darwin" })[platformKey];

/** An open environment contract. Built-in downloaders are conveniences, not a language whitelist. */
export async function resolveToolchain({ language, version, executable, distribution, probeArgs, target, layout, env = process.env,
  run = executeProcess, download = fetch, allowInstall = false }) {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(language)) throw new Error("Invalid environment language identifier");
  const binary = language === "rust" ? "cargo" : language;
  const probe = async candidate => {
    try {
      const result = await run(candidate, probeArgs ?? (language === "go" ? ["version"] : ["--version"]), { env, timeoutMs: 10000 });
      const actual = (result.stdout + result.stderr).match(/(?:^|[^0-9])(?:go|v)?(\d+\.\d+(?:\.\d+)?)/)?.[1];
      const normalized = actual?.split(".").length === 2 ? actual + ".0" : actual;
      return result.code === 0 && normalized && versionMatches(normalized, version) ? normalized : undefined;
    } catch { return undefined; }
  };
  const complete = async (path, actual, source, root) => {
    const bin = dirname(path);
    const tools = language === "rust" ? { cargo: path, rustc: join(bin, "rustc" + suffix), rustdoc: join(bin, "rustdoc" + suffix) } : { [binary]: path };
    const selectedEnv = { PATH: bin + delimiter + (env.PATH ?? env.Path ?? ""),
      ...(language === "go" ? { GOROOT: dirname(bin), GOTOOLCHAIN: "local" } : {}),
      ...(language === "rust" ? { RUSTC: tools.rustc, RUSTDOC: tools.rustdoc, ...(target ? { CARGO_BUILD_TARGET: target } : {}), ...(root ? { RUSTUP_HOME: join(root, "rustup") } : {}) } : {}) };
    if (target && language === "rust") await checkRustTarget({ root, target, tools, env: { ...env, ...selectedEnv }, run, allowInstall });
    return { executable: path, version: actual, source, tools, env: selectedEnv };
  };
  if (executable) {
    const actual = await probe(executable); if (!actual) throw new Error(`Configured ${language} executable is unavailable or incompatible: ${executable}`);
    return complete(executable, actual, "explicit");
  }
  const directory = join(layout.runtime, language);
  const candidates = resolveRuntimeCandidates(layout.runtime, language, process.platform, process.arch, version);
  for (const candidate of candidates) {
    const actual = await probe(candidate.executable);
    if (actual) {
      return complete(candidate.executable, actual, "portable", candidate.directory);
    }
  }
  if (candidates.length) throw Object.assign(new Error(`Installed ${language} runtime failed execution/version check`),
    { code: "RUNTIME_PROBE_FAILED", stage: "runtime-probe" });
  if (!allowInstall) throw new RuntimeInstallationRequiredError(language);
  const asset = distribution ? customDistribution(distribution) : language === "go" ? await goAsset(version, download) : language === "rust" ? await rustAsset(version, download) : undefined;
  if (!asset) throw new Error(`No managed distribution for ${language}; supply an executable or a pinned distribution for ${platformKey}`);
  if (!versionMatches(asset.version, version)) throw new Error("Distribution version does not satisfy environment.version");
  const managed = join(directory, asset.version, platformKey);
  let installed;
  try { installed = await withRuntimeLock(managed, async () => {
    if (existsSync(managed)) {
      const registered = listRuntimeInstallations(layout.runtime, language).find(item => item.directory === managed);
      if (!registered) throw new Error("Managed toolchain has an invalid Pinory runtime manifest: " + managed);
      const path = registered.executable, actual = await probe(path);
      if (!actual) throw new Error("Managed toolchain is corrupt: " + managed);
      return { path, actual };
    }
    const stage = managed + ".partial-" + randomUUID(); mkdirSync(stage, { recursive: true });
    try {
      const response = await download(asset.url);
      if (!response.ok) throw new Error("Toolchain download failed: " + response.status);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) throw new Error("Toolchain archive checksum mismatch");
      let content, relativeExecutable;
      if (asset.rustup) {
        const installer = join(stage, "rustup-init" + suffix); writeFileSync(installer, bytes, { mode: 0o755 });
        content = join(stage, "installed"); mkdirSync(content);
        const installEnv = { ...env, CARGO_HOME: join(content, "cargo"), RUSTUP_HOME: join(content, "rustup") };
        const result = await run(installer, ["-y", "--no-modify-path", "--profile", "minimal", "--default-host", targetHost(), "--default-toolchain", asset.version], { env: installEnv, timeoutMs: 600000 });
        if (result.code !== 0) throw new Error("Rust toolchain installation failed: " + result.stderr);
        relativeExecutable = `rustup/toolchains/${asset.version}-${targetHost()}/bin/cargo${suffix}`;
      } else {
        const archive = join(stage, asset.name); writeFileSync(archive, bytes);
        const unpack = join(stage, "unpack"); mkdirSync(unpack);
        const listing = await run("tar", ["-tf", archive], { env, timeoutMs: 120000 });
        if (listing.code !== 0 || listing.stdout.split(/\r?\n/).some(name => name && (/^(?:[a-z]:|[\\/])/i.test(name) || name.split(/[\\/]/).includes("..")))) throw new Error("Unsafe toolchain archive entries");
        const result = await run("tar", ["-xf", archive, "-C", unpack], { env, timeoutMs: 120000 });
        if (result.code !== 0) throw new Error("Toolchain extraction failed: " + result.stderr);
        content = asset.root ? packagePath(unpack, asset.root) : unpack;
        relativeExecutable = asset.executable;
      }
      const path = packagePath(content, relativeExecutable), actual = await probe(path);
      if (!actual || actual !== asset.version) throw new Error("Downloaded toolchain failed version/execution check");
      writeFileSync(join(content, ".pinory-runtime.json"), JSON.stringify({ language, version: actual, platform: process.platform, arch: process.arch, executable: relativeExecutable }) + "\n");
      renameSync(content, managed);
      return { path: packagePath(managed, relativeExecutable), actual };
    } finally { rmSync(stage, { recursive: true, force: true }); }
  }); } catch (error) {
    try { rmdirSync(join(directory, asset.version)); } catch (cleanupError) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(cleanupError?.code)) throw cleanupError;
    }
    throw error;
  }
  // Installation may be shared; target/linker validation and environment selection belong to each caller.
  return complete(installed.path, installed.actual, "download", managed);
}

function customDistribution(distribution) {
  const asset = distribution.platforms?.[platformKey];
  if (!/^\d+\.\d+\.\d+$/.test(distribution.version ?? "") || !asset || !/^https:\/\//.test(asset.url ?? "") || !/^[a-f0-9]{64}$/.test(asset.sha256 ?? "")) throw new Error("A pinned HTTPS distribution with SHA256 is required for " + platformKey);
  for (const path of [asset.root, asset.executable].filter(value => value !== undefined)) if (typeof path !== "string" || !path || /^(?:[a-z]:|[\\/])/i.test(path) || path.split(/[\\/]/).includes("..")) throw new Error("Distribution paths must stay inside the archive");
  if (!asset.executable) throw new Error("Distribution executable is required");
  return { ...asset, version: distribution.version, name: "distribution" + (new URL(asset.url).pathname.endsWith(".zip") ? ".zip" : ".tar.gz") };
}
async function goAsset(version, download) {
  const response = await download("https://go.dev/dl/?mode=json&include=all");
  if (!response.ok) throw new Error("Cannot resolve Go release");
  const release = (await response.json()).find(item => item.stable && versionMatches(item.version.replace(/^go/, ""), version));
  const file = release?.files.find(item => item.os === ({ win32: "windows", darwin: "darwin", linux: "linux" })[process.platform]
    && item.arch === ({ x64: "amd64", arm64: "arm64" })[process.arch] && item.kind === "archive");
  if (!file || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error("No compatible verified Go release");
  return { version: release.version.slice(2), url: "https://go.dev/dl/" + file.filename, name: file.filename, root: "go", executable: "bin/go" + suffix, sha256: file.sha256 };
}
async function rustAsset(version, download) {
  if (!targetHost()) throw new Error("No managed Rust host for " + platformKey);
  const channel = /^=?\d+\.\d+\.\d+$/.test(version ?? "") ? version.replace(/^=/, "") : "stable";
  const response = await download(`https://static.rust-lang.org/dist/channel-rust-${channel}.toml`);
  if (!response.ok) throw new Error("Cannot resolve Rust release");
  const actual = (await response.text()).match(/\[pkg\.rust\]\s*version\s*=\s*"(\d+\.\d+\.\d+)/)?.[1];
  if (!actual || !versionMatches(actual, version)) throw new Error("No compatible Rust release");
  const url = `https://static.rust-lang.org/rustup/dist/${targetHost()}/rustup-init${suffix}`;
  const sums = await download(url + ".sha256");
  if (!sums.ok) throw new Error("Cannot resolve rustup checksum");
  const sha256 = (await sums.text()).match(/^([a-f0-9]{64})\b/)?.[1];
  if (!sha256) throw new Error("Missing rustup checksum");
  return { version: actual, url, sha256, rustup: true };
}
async function checkRustTarget({ root, target, tools, env, run, allowInstall }) {
  if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(target)) throw new Error("Invalid Rust target");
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
