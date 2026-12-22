import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync, cpSync, realpathSync, readdirSync, statSync, chmodSync, symlinkSync, readlinkSync, unlinkSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep, toNamespacedPath } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { compareRuntimeVersions, inspectRuntimeInstallation, listRuntimeInstallations, managedRuntimeCandidates, managedRuntimeDirectory, resolveRuntimeCandidates, versionMatches } from "./runtime-environment.mjs";
import { hashExtensionPackage, hashNodeDependencyInputs } from "./package-fingerprint.mjs";
import { withFilesystemLock } from "./runtime-lock.mjs";
import { packageInstallDirectory, platformDependencyDirectory } from "./dependency-layout.mjs";

export { versionMatches };

export const runtimeVersions = { node: "22.21.1", python: "3.12.15" };
const pythonRelease = "20261013";
const pending = new Map();
const runtimeProxyAgents = new Map();
const pythonBuildReleases = new Map();
const proxyEnvironmentNames = ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY", "no_proxy", "NO_PROXY"];

export function runtimeProxyEnvironment(env = process.env) {
  return Object.fromEntries(proxyEnvironmentNames.flatMap(name => {
    const value = env[name]?.trim();
    return value ? [[name, value]] : [];
  }));
}

function proxySettings(env) {
  const value = (...names) => names.map(name => env[name]?.trim()).find(Boolean) ?? "";
  return { httpProxy: value("http_proxy", "HTTP_PROXY"), httpsProxy: value("https_proxy", "HTTPS_PROXY"),
    noProxy: value("no_proxy", "NO_PROXY") };
}

function runtimeProxyAgent(settings) {
  const key = JSON.stringify(settings);
  let pendingAgent = runtimeProxyAgents.get(key);
  if (!pendingAgent) {
    pendingAgent = import("undici").then(({ EnvHttpProxyAgent, fetch: proxyFetch }) => ({
      dispatcher: new EnvHttpProxyAgent(settings), fetch: proxyFetch,
    }));
    runtimeProxyAgents.set(key, pendingAgent);
    if (runtimeProxyAgents.size > 8) runtimeProxyAgents.delete(runtimeProxyAgents.keys().next().value);
  }
  return pendingAgent;
}

/** Runtime archive downloads honor the Pinory host's standard proxy settings.
 * This is intentionally scoped to verified runtime downloads; it does not
 * change model, extension, or general application network routing. */
export async function fetchRuntimeDistribution(url, options = {}, proxyEnvironment = process.env) {
  const signal = options.signal ?? AbortSignal.timeout(180000);
  const settings = proxySettings(proxyEnvironment);
  if (!settings.httpProxy && !settings.httpsProxy) return fetch(url, { ...options, signal });
  const proxy = await runtimeProxyAgent(settings);
  return proxy.fetch(url, { ...options, signal, dispatcher: proxy.dispatcher });
}

const fetchDistribution = fetchRuntimeDistribution;
export function runtimeInstallationDirectory(layout, language, version, platform = process.platform, arch = process.arch) {
  return managedRuntimeDirectory(layout, language, version, platform, arch);
}
export function runtimeExecutablePath(layout, language, version, platform = process.platform, arch = process.arch) {
  const directory = runtimeInstallationDirectory(layout, language, version, platform, arch);
  if (language === "node") return platform === "win32" ? join(directory, "node.exe") : join(directory, "bin", "node");
  if (language === "python") return platform === "win32" ? join(directory, "python.exe") : join(directory, "bin", "python3");
  throw new Error("No managed runtime executable for " + language);
}
export function runtimeExecutableTarget(language, version, platform, arch) {
  if (!["node", "python"].includes(language) || platform !== "linux" || !/^\d+\.\d+\.\d+$/.test(version)
    || !["x64", "arm64"].includes(arch)) throw new Error("No managed Linux runtime executable for " + language);
  const executable = language === "node" ? "bin/node" : "bin/python3";
  return `/pinory/runtime/${language}/${version}/${platform}-${arch}/${executable}`;
}
export async function executeProcess(executable, args, options = {}) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(executable, args, { cwd: options.cwd, env: options.env ?? process.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.end();
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.on("data", value => { stdout = (stdout + value).slice(-1024 * 1024); });
    child.stderr.on("data", value => { stderr = (stderr + value).slice(-1024 * 1024); });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid) spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
      else child.kill("SIGKILL");
    }, options.timeoutMs ?? 120000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => { clearTimeout(timer); resolveResult({ code, stdout, stderr, ...(timedOut ? { timedOut: true } : {}) }); });
  });
}
export function packagePath(root, entry) {
  if (typeof entry !== "string" || !entry || isAbsolute(entry)) throw new Error("Expected a relative package path");
  const path = realpathSync(resolve(root, entry));
  const rel = relative(realpathSync(root), path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("Path escapes extension package: " + entry);
  return path;
}

export async function withRuntimeLock(target, action) {
  if (pending.has(target)) return pending.get(target);
  // The transaction owns its download and extraction tree. Reclaiming a
  // dead installer lock also reclaims that exact tree, never another target.
  const promise = withFilesystemLock(target, () => action(join(target + ".lock", "stage")));
  pending.set(target, promise);
  try { return await promise; } finally { pending.delete(target); }
}

export class RuntimeInstallationRequiredError extends Error {
  constructor(directory) {
    super(`Runtime ${directory} is not installed or needs preparation; ask someone with write access to runtime/${directory} to install it first`);
    this.code = "RUNTIME_INSTALLATION_REQUIRED";
    this.directory = directory;
    this.stage = "runtime-install";
  }
}

export class DependencyInstallationRequiredError extends Error {
  constructor(language, networkRequired = true) {
    super(networkRequired
      ? `Extension ${language} dependencies are not prepared; network authorization is required before installation`
      : `Extension ${language} dependencies are not prepared; use the offline assets in the package`);
    this.code = "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED";
    this.language = language;
    this.networkRequired = networkRequired;
    this.stage = "dependency-preparation";
  }
}

function dependencyInstallFailure(language, stage, cause, networkRequired) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  const error = new Error(`Extension dependency install failed (${language}, ${stage}): ${detail}`, { cause });
  error.code = "EXTENSION_DEPENDENCY_INSTALL_FAILED";
  if (cause?.code === "ENOSPC") error.missingBytes = cause.missingBytes;
  error.stage = stage;
  error.networkRequired = networkRequired;
  return error;
}

export function resolveDependencyLockFile(lockFiles, platform = process.platform, arch = process.arch) {
  const platformKey = platform + "-" + arch;
  const lockFile = lockFiles?.[platformKey] ?? lockFiles?.default;
  if (typeof lockFile !== "string" || !lockFile) throw new Error("Extension package has no dependency lock file for " + platformKey);
  return lockFile;
}

function resolvePythonWheelhouse(packageRoot) {
  const relativePath = `vendor/${process.platform}-${process.arch}`;
  const candidate = join(packageRoot, relativePath);
  if (!existsSync(candidate)) return undefined;
  const directory = packagePath(packageRoot, relativePath);
  if (!statSync(directory).isDirectory()) throw new Error("Python wheelhouse must be a directory: " + relativePath);
  const wheels = readdirSync(directory).filter(name => name.toLowerCase().endsWith(".whl"));
  for (const wheel of wheels) {
    const path = packagePath(packageRoot, `${relativePath}/${wheel}`);
    if (statSync(path).isFile()) return directory;
  }
  return undefined;
}

export async function resolveLanguageRuntime({ language, version, executable, distribution, probeArgs, target, layout, env = process.env, run = executeProcess, download = fetchDistribution, allowInstall = false, policy, onProgress }) {
  if (!["node", "python"].includes(language) || distribution) {
    const { resolveToolchain } = await import("./toolchain-manager.mjs");
    return resolveToolchain({ language, version, executable, distribution, probeArgs, target, layout, env, run, download, allowInstall, policy, onProgress });
  }
  const probeFailures = [];
  const probe = async candidate => {
    try {
      const result = await run(candidate, ["--version"], { env, timeoutMs: 10000 });
      const actual = (result.stdout + result.stderr).match(/(?:v|Python\s+)(\d+\.\d+\.\d+)/)?.[1];
      if (result.code === 0 && actual && versionMatches(actual, version)) return { executable: candidate, version: actual };
      probeFailures.push(new Error(candidate + ": " + (result.timedOut ? "version probe timed out"
        : "version probe failed (exit " + result.code + ", version " + (actual ?? "unknown") + ")")));
    } catch (cause) { probeFailures.push(new Error(candidate + ": " + (cause instanceof Error ? cause.message : String(cause)), { cause })); }
  };
  if (executable) {
    const explicit = await probe(executable);
    if (!explicit) throw new Error(`Configured ${language} executable is unavailable or incompatible: ${executable} (${version ?? "any"})`);
    return { ...explicit, source: "explicit" };
  }
  const portableCandidates = managedRuntimeCandidates(layout, language, process.platform, process.arch, version);
  for (const candidate of portableCandidates) {
    const result = await probe(candidate.executable);
    if (result) return { ...result, source: "portable" };
  }
  // An installed runtime that cannot execute is not a missing runtime. Do not
  // turn load/permission/probe failures into another download authorization.
  if (portableCandidates.length) {
    const error = new AggregateError(probeFailures, "Installed " + language + " runtime failed execution/version check: "
      + probeFailures.map(failure => failure.message).join("; "));
    error.code = "RUNTIME_PROBE_FAILED";
    error.stage = "runtime-probe";
    throw error;
  }
  const installVersion = runtimeVersions[language];
  if (!versionMatches(installVersion, version)) throw Object.assign(new Error(`No compatible ${language} found; automatic distribution is ${installVersion}, requested ${version}. Supply an explicit executable.`),
    { code: "RUNTIME_VERSION_UNAVAILABLE", stage: "runtime-resolution" });
  const installedExecutable = runtimeExecutablePath(layout, language, installVersion);
  // Installers need a sibling lock and staging directory. Derive their scope
  // from the installation directory, not the executable's OS-dependent depth.
  const installationScope = layout.extensionDependencies ? language
    : relative(layout.runtime, dirname(runtimeInstallationDirectory(layout, language, installVersion))).split(sep).join("/");
  if (!allowInstall) throw new RuntimeInstallationRequiredError(installationScope);
  await installRuntimeDistribution({ language, version: installVersion, platform: process.platform, arch: process.arch, layout, env, run, download, policy, onProgress });
  // The installed manifest resolver canonicalizes links (Python's python3 is
  // often a link to python3.12). Return that same identity on the cold path so
  // dependency fingerprints do not change at the next warm start.
  const valid = await probe(realpathSync(installedExecutable));
  if (!valid) throw new Error("Downloaded runtime failed version/execution check: " + installedExecutable);
  return { ...valid, source: "download" };
}

export async function installRuntimeDistribution({ language, version = runtimeVersions[language], platform, arch, layout, env = process.env, run = executeProcess, download = fetchDistribution, policy, onProgress }) {
  if (version === "*" || version?.startsWith("^") || version?.startsWith("~") || version?.startsWith(">=")
    || !/^\d+\.\d+\.\d+$/.test(version ?? "")) {
    version = await resolveRuntimeDistributionVersion({ language, version, platform, arch, download });
  }
  if (!["node", "python"].includes(language) || !/^\d+\.\d+\.\d+$/.test(version ?? "")
    || !["win32", "linux", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch))
    throw new Error(`Unsupported runtime target: ${language}/${version}/${platform}-${arch}`);
  const managed = runtimeInstallationDirectory(layout, language, version, platform, arch);
  const executable = runtimeExecutablePath(layout, language, version, platform, arch);
  const parentExisted = existsSync(dirname(managed));
  try {
    return await withRuntimeLock(managed, async stage => {
      if (existsSync(managed)) {
        const installed = inspectRuntimeInstallation(managed, language, version, platform, arch);
        if (installed) return installed.executable;
        throw new Error("Incomplete managed runtime; repair it explicitly: " + managed);
      }
      mkdirSync(stage);
      if (policy === null) throw new Error("Host download policy not synced");
      const asset = await runtimeAsset(language, version, platform, arch, download);
      const archive = join(stage, asset.name);
      const { fetchRuntimeArchive } = await import("./runtime-archive.mjs");
      await fetchRuntimeArchive(asset, archive, language, download, policy, onProgress);
      const unpack = join(stage, "unpack"); mkdirSync(unpack);
      await extractRuntimeArchive({ archive, asset, destination: unpack, layout, env, run });
      const root = packagePath(unpack, asset.root);
      const relativeCandidate = language === "node" ? platform === "win32" ? "node.exe" : "bin/node"
        : platform === "win32" ? "python.exe" : "bin/python3";
      if (!existsSync(join(root, relativeCandidate))) throw new Error("Runtime archive is missing its executable");
      writeFileSync(join(root, ".pinory-runtime.json"), JSON.stringify({ language, version, platform, arch,
        executable: language === "node" ? platform === "win32" ? "node.exe" : "bin/node" : platform === "win32" ? "python.exe" : "bin/python3" }) + "\n");
      mkdirSync(dirname(managed), { recursive: true });
      await renameManagedDirectory(root, managed);
      return executable;
    });
  } finally {
    // A host-provided writable mount is not ours to remove. In particular,
    // cleanup must not replace an installation error with EBUSY or EROFS.
    try { if (!parentExisted) rmdirSync(dirname(managed)); }
    catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error?.code)) throw error; }
  }
}

export async function renameManagedDirectory(source, destination) {
  for (let attempt = 0; ; attempt++) {
    try { renameSync(source, destination); return; }
    catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error?.code) || attempt >= 9) throw error;
      await new Promise(done => setTimeout(done, 100 * (attempt + 1)));
    }
  }
}

export async function extractRuntimeArchive({ archive, asset, destination, layout, env, run }) {
  const pythonTarFallback = process.platform === "win32" && asset.root && /\.tar\.(?:xz|gz)$/.test(asset.name);
  const listing = await run("tar", ["-tf", archive], { env, timeoutMs: 120000 });
  if (listing.code === 0) {
    const unsafe = listing.stdout.split(/\r?\n/).some(entry => entry
      && (/^(?:[a-z]:|[\\/])/i.test(entry) || entry.split(/[\\/]/).includes("..")));
    if (unsafe) throw new Error("Unsafe runtime archive entries");
    const extracted = await run("tar", ["-xf", archive, "-C", destination], { env, timeoutMs: 120000 });
    if (extracted.code === 0) return;
    if (!pythonTarFallback)
      throw new Error("Runtime extraction failed: " + extracted.stderr);
  } else if (!pythonTarFallback) {
    throw new Error("Cannot inspect runtime archive: " + (listing.stderr.trim() || `tar exited with ${listing.code}`));
  }

  const python = resolveRuntimeCandidates(layout.runtime, "python", process.platform, process.arch)[0]?.executable;
  if (!python) throw new Error("Windows tar cannot extract this POSIX runtime archive and no Pinory-managed Python runtime is installed to unpack it");
  const pythonTarMode = asset.name.endsWith(".tar.xz") ? "r:xz" : "r:gz";
  const script = String.raw`import posixpath, sys, tarfile
archive_path, destination, expected_root, mode = sys.argv[1:]
with tarfile.open(archive_path, mode) as archive:
    members = archive.getmembers()
    for member in members:
        name = member.name
        parts = name.rstrip("/").split("/")
        normalized = posixpath.normpath(name)
        if not name or name.startswith("/") or chr(92) in name or ":" in parts[0] or any(part in ("", ".", "..") for part in parts):
            raise ValueError("Unsafe runtime archive entry: " + name)
        if normalized != expected_root and not normalized.startswith(expected_root + "/"):
            raise ValueError("Runtime archive entry is outside its package root: " + name)
        if not (member.isdir() or member.isfile() or member.issym() or member.islnk()):
            raise ValueError("Unsupported runtime archive entry type: " + name)
        if member.issym() or member.islnk():
            link = member.linkname
            if not link or link.startswith("/") or chr(92) in link or ":" in link.split("/", 1)[0]:
                raise ValueError("Unsafe runtime archive link: " + name)
            target = posixpath.normpath(posixpath.join(posixpath.dirname(normalized), link) if member.issym() else link)
            if target != expected_root and not target.startswith(expected_root + "/"):
                raise ValueError("Runtime archive link escapes its package root: " + name)
    archive.extractall(destination, members=members, filter="data")`;
  const extracted = await run(python, ["-c", script, archive, destination, asset.root, pythonTarMode], { env, timeoutMs: 300000 });
  if (extracted.code !== 0) throw new Error("Runtime extraction failed with Pinory Python: " + (extracted.stderr.trim() || `process exited with ${extracted.code}`));
}

async function runtimeAsset(language, version, platform, arch, download) {
  if (language === "node") {
    if (!["win32", "linux", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch)) throw new Error("No portable Node distribution for this platform");
    const nodePlatform = platform === "win32" ? "win" : platform;
    const root = `node-v${version}-${nodePlatform}-${arch}`;
    const name = root + (platform === "win32" ? ".zip" : ".tar.xz");
    const base = `https://nodejs.org/dist/v${version}/`;
    const sha256 = await distributionChecksum(download, base + "SHASUMS256.txt", name, "Node");
    return { name, root, url: base + name, sha256 };
  }
  const target = ({ "win32-x64": "x86_64-pc-windows-msvc", "linux-x64": "x86_64-unknown-linux-gnu", "linux-arm64": "aarch64-unknown-linux-gnu", "darwin-x64": "x86_64-apple-darwin", "darwin-arm64": "aarch64-apple-darwin" })[`${platform}-${arch}`];
  if (!target) throw new Error("No portable Python distribution for this platform");
  const release = await findPythonBuildRelease(version, target, download);
  const base = `https://github.com/astral-sh/python-build-standalone/releases/download/${release}/`;
  const name = `cpython-${version}+${release}-${target}-install_only_stripped.tar.gz`;
  // Use checksums published with the pinned archive rather than fetching
  // release metadata through GitHub's anonymous REST API quota.
  const sha256 = await distributionChecksum(download, base + "SHA256SUMS", name, "Python");
  return { name, root: "python", url: base + name, sha256 };
}

export async function resolveRuntimeDistributionVersion({ language, version = "*", platform, arch, download = fetchDistribution }) {
  if (!["node", "python"].includes(language) || !["win32", "linux", "darwin"].includes(platform)
    || !["x64", "arm64"].includes(arch)) throw new Error(`Unsupported runtime target: ${language}/${platform}-${arch}`);
  if (/^\d+\.\d+\.\d+$/.test(version ?? "")) return version;
  versionMatches("0.0.0", version);
  if (language === "node") {
    const response = await download("https://nodejs.org/dist/index.json");
    if (!response.ok) throw new Error(`Cannot resolve Node.js releases (${response.status})`);
    const releases = await response.json();
    const candidates = releases.flatMap(item => {
      const actual = /^v(\d+\.\d+\.\d+)$/.exec(item.version ?? "")?.[1];
      return actual && versionMatches(actual, version) && (!(!version || version === "*") || item.lts) ? [actual] : [];
    }).sort((left, right) => compareRuntimeVersions(right, left));
    if (!candidates.length) throw new Error(`No supported Node.js release satisfies ${version ?? "*"}`);
    return candidates[0];
  }
  const target = ({ "win32-x64": "x86_64-pc-windows-msvc", "linux-x64": "x86_64-unknown-linux-gnu",
    "linux-arm64": "aarch64-unknown-linux-gnu", "darwin-x64": "x86_64-apple-darwin",
    "darwin-arm64": "aarch64-apple-darwin" })[`${platform}-${arch}`];
  if (!target) throw new Error(`No portable Python distribution for ${platform}-${arch}`);
  const releases = await pythonStandaloneReleases(download);
  const candidates = new Set();
  for (const release of releases) for (const asset of release.assets ?? []) {
    const match = /^cpython-(\d+\.\d+\.\d+)\+(\d{8})-(.+)-install_only_stripped\.tar\.gz$/.exec(asset.name ?? "");
    if (match && match[3] === target && versionMatches(match[1], version)) candidates.add(match[1]);
  }
  const selected = [...candidates].sort((left, right) => compareRuntimeVersions(right, left))[0];
  if (!selected) throw new Error(`No supported Python release for ${platform}-${arch} satisfies ${version ?? "*"}`);
  return selected;
}

async function pythonStandaloneReleases(download) {
  const key = download;
  if (!pythonBuildReleases.has(key)) {
    const pendingReleases = (async () => {
      const response = await download("https://api.github.com/repos/astral-sh/python-build-standalone/releases?per_page=100");
      if (!response.ok) throw new Error(`Cannot resolve Python releases (${response.status})`);
      const releases = await response.json();
      if (!Array.isArray(releases)) throw new Error("Invalid Python release metadata");
      return releases.filter(release => /^\d{8}$/.test(release.tag_name ?? "") && Array.isArray(release.assets));
    })();
    pythonBuildReleases.set(key, pendingReleases);
    if (pythonBuildReleases.size > 8) pythonBuildReleases.delete(pythonBuildReleases.keys().next().value);
    pendingReleases.catch(() => { if (pythonBuildReleases.get(key) === pendingReleases) pythonBuildReleases.delete(key); });
  }
  return pythonBuildReleases.get(key);
}

async function findPythonBuildRelease(version, target, download) {
  if (version === runtimeVersions.python && pythonRelease) return pythonRelease;
  const releases = await pythonStandaloneReleases(download);
  for (const release of releases) {
    if (release.assets.some(asset => asset.name === `cpython-${version}+${release.tag_name}-${target}-install_only_stripped.tar.gz`))
      return release.tag_name;
  }
  throw new Error(`No verified Python standalone build for ${version} (${target})`);
}

async function distributionChecksum(download, url, name, label) {
  const response = await download(url);
  if (!response.ok) throw new Error(`Cannot download ${label} checksum manifest (HTTP ${response.status})`);
  for (const line of (await response.text()).split(/\r?\n/)) {
    const entry = /^([a-f\d]{64})[ \t]+\*?(.+)$/i.exec(line);
    if (entry?.[2] === name) return entry[1].toLowerCase();
  }
  throw new Error(`Missing ${label} archive checksum: ${name}`);
}

const standardCommands = new Map([
  ["node", "node"], ["python", "python"], ["python3", "python"], ["go", "go"],
  ["cargo", "rust"], ["rustc", "rust"], ["rustdoc", "rust"], ["dotnet", "dotnet"]
]);
export function runtimeLanguageForCommand(command) {
  return standardCommands.get(command.replace(/\.exe$/, ""));
}
const npmArguments = ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"];
const dependencyDigest = (lock, runtime, platform, arch) => createHash("sha256").update(lock)
  .update(JSON.stringify({ executable: runtime.executable, version: runtime.version, platform, arch }));
/** Shared by the installer and read-only consumers of its readiness record. */
export function nodeDependencyLockHash(lock, nodeInputs, runtime, platform = process.platform, arch = process.arch) {
  return dependencyDigest(lock, runtime, platform, arch).update("node-dependencies-v2").update(JSON.stringify(npmArguments))
    .update(nodeInputs).digest("hex").slice(0, 24);
}

export function pythonDependencyLockHash(lock, runtime, platform = process.platform, arch = process.arch) {
  return dependencyDigest(lock, runtime, platform, arch).digest("hex").slice(0, 24);
}

const pythonVenvExecutable = root => join(root, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

// Windows' venv launcher can run at an extended path, but ensurepip starts
// it a second time via CreateProcess' command-line executable lookup (MAX_PATH).
// Run pip from the same stdlib-bundled wheels in the selected venv instead.
const windowsPipBootstrap = `import os, pathlib, runpy, sys, ensurepip
wheels = sorted((pathlib.Path(ensurepip.__file__).parent / "_bundled").glob("*.whl"))
if not any(w.name.startswith("pip-") for w in wheels): raise RuntimeError("Managed Python has no bundled pip wheel")
os.environ["PIP_CONFIG_FILE"] = os.devnull
sys.path[:0] = list(map(str, wheels))
sys.argv = ["pip", "--isolated", "--no-cache-dir", "--disable-pip-version-check", "install", "--no-index", "--no-deps", *map(str, wheels)]
runpy.run_module("pip", run_name="__main__", alter_sys=True)`;

// pip resolves wheel RECORD paths such as ../../Scripts/tool against its
// prefix. Windows verbatim paths disallow that traversal. Keep sys.executable
// at its final location, shortening only the installer prefix when necessary.
function windowsPipAlias(target, runtimeHome) {
  if (process.platform !== "win32" || !runtimeHome) return;
  const venv = toNamespacedPath(join(target, "venv"));
  if (join(venv, "Lib", "site-packages", "__pycache__").length < 248) return;
  const key = createHash("sha256").update(venv.toLowerCase()).digest("hex").slice(0, 24);
  const path = join(runtimeHome, "Temp", `py-${key}`);
  return { path, remove() {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return;
    if (!entry.isSymbolicLink() || toNamespacedPath(readlinkSync(path)).toLowerCase() !== venv.toLowerCase())
      throw new Error("Unexpected Python installer alias");
    unlinkSync(path);
  } };
}

function dependencyReceipt(directory, hash) {
  let ready;
  try { ready = JSON.parse(readFileSync(join(directory, ".ready"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
  if (ready?.lockHash !== hash || ready.schema !== 1) return;
  if (ready.inventory) {
    const { root, entries } = ready.inventory;
    if (typeof root !== "string" || isAbsolute(root) || root.split(/[\\/]/).includes("..") || !Array.isArray(entries)) return;
    // One non-recursive directory read detects removed packages without walking installed trees.
    try {
      const present = new Set(readdirSync(join(directory, root)));
      if (entries.some(name => !present.has(name))) return;
    } catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return; throw error; }
  }
  return ready;
}

function dependencyInventory(target, language, version) {
  const root = language === "node" ? join("package", "node_modules") : process.platform === "win32"
    ? join("venv", "Lib", "site-packages") : join("venv", "lib", `python${version.split(".").slice(0,2).join(".")}`, "site-packages");
  if (!existsSync(join(target, root))) return;
  return { root, entries: readdirSync(join(target, root)).filter(name => !name.startsWith(".") && name !== "__pycache__") };
}

function pythonLaunch(venv, env) {
  const executable = pythonVenvExecutable(venv);
  return { executable, env: { ...env, VIRTUAL_ENV: venv, PATH: dirname(executable) + delimiter + (env.PATH ?? "") } };
}

export async function prepareExtensionEnvironment({ environment, command, args = [], packageRoot, dataRoot, dependencyRoot, packageHash, dependencyInputsHash, nodePackageMode = "command", runtimeStorage = "shared", offline = false, policy, layout, isolated = layout.root === "/pinory", env = process.env, run = executeProcess, download: configuredDownload, runtimeDownloadProxy, allowInstall = false, allowDependencyInstall = false, allowDependencyMutation = true, reuseOnly, onProgress }) {
  if (!["command", "module"].includes(nodePackageMode)) throw new Error("Invalid Node package execution mode");
  if (!["shared", "extension"].includes(runtimeStorage)) throw new Error("Invalid runtime storage");
  if (reuseOnly && (allowInstall || allowDependencyInstall)) throw new Error("Read-only launch cannot install dependencies");
  const download = offline || policy === null ? () => { throw new Error(offline ? "Offline import cannot download a runtime" : "Host download policy not synced"); } : configuredDownload ?? ((url, options = {}) =>
    fetchRuntimeDistribution(url, options, runtimeDownloadProxy ?? process.env));
  // Validate the host-assigned destination before any interpreter installer can
  // write. Packages cannot choose another extension's dependency directory.
  if (runtimeStorage === "extension" && !dependencyRoot ||
    dependencyRoot && (!isAbsolute(dependencyRoot) ||
      layout.root === "/pinory" && !/^\/pinory\/dependencies\/[a-f0-9]{32}$/.test(dependencyRoot)))
    throw new Error("Extension runtimes and dependencies require an allocated dependency directory");
  command = command.replaceAll("{platform}", process.platform).replaceAll("{arch}", process.arch).replaceAll("{exe}", process.platform === "win32" ? ".exe" : "");
  const inferredLanguage = runtimeLanguageForCommand(command);
  const language = environment?.language ?? inferredLanguage;
  if (!language) return { executable: command.startsWith(".") ? packagePath(packageRoot, command) : command, args, cwd: packageRoot, env };
  const explicit = environment?.executable ?? (!inferredLanguage && command !== language ? command : undefined);
  const executable = explicit?.startsWith(".") ? packagePath(packageRoot, explicit) : explicit;
  const runtimeProgress = onProgress && (progress => onProgress(progress.verified ? { stage: "extracting" } : { stage: "runtime", ...progress }));
  let runtime;
  try {
    runtime = await resolveLanguageRuntime({ language, ...environment, executable, layout, env, run, download, policy,
      allowInstall: runtimeStorage === "shared" && allowInstall, onProgress: runtimeProgress });
  } catch (error) {
    if (offline || !dependencyRoot || executable || !["RUNTIME_INSTALLATION_REQUIRED", "RUNTIME_VERSION_UNAVAILABLE"].includes(error.code)) throw error;
    // Reuse shared programs when present. A genuinely missing program can be
    // prepared in this extension's existing dependency storage, never by
    // making the shared runtime writable or switching to host execution.
    const privateLayout = { ...layout, extensionDependencies: dependencyRoot };
    try {
      runtime = await resolveLanguageRuntime({ language, ...environment, layout: privateLayout, env, run, download, policy,
        allowInstall: runtimeStorage === "extension" && allowDependencyInstall, onProgress: runtimeProgress });
    } catch (cause) {
      if (cause.code === "RUNTIME_INSTALLATION_REQUIRED") {
        // Native mode also reuses a previously prepared private environment.
        // A missing private program still follows the original shared-install
        // permission check; only the selected private installer can write here.
        if (runtimeStorage === "shared") throw error;
        const required = new DependencyInstallationRequiredError(language, true);
        Object.assign(required, { stage: "runtime-install", storage: "extension", directory: cause.directory });
        required.message = `Missing ${language} runtime; prepare it in the extension's dependency directory`;
        throw required;
      }
      if (!cause.stage) {
        const failure = new Error(cause instanceof Error ? cause.message : String(cause), { cause });
        Object.defineProperties(failure, {
          code: { value: "EXTENSION_RUNTIME_INSTALL_FAILED", enumerable: true },
          stage: { value: "runtime-install", enumerable: true },
          storage: { value: "extension", enumerable: true },
          language: { value: language, enumerable: true }
        });
        throw failure;
      }
      throw cause;
    }
  }
  env = { ...env, ...runtime.env };
  for (const [name, childEnvironment] of Object.entries(environment?.subprocesses ?? {})) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(name) || childEnvironment.language !== name || childEnvironment.subprocesses)
      throw new Error("Invalid subprocess runtime declaration: " + name);
    const child = await prepareExtensionEnvironment({ environment: childEnvironment, command: name,
      packageRoot, dataRoot, dependencyRoot, packageHash, runtimeStorage, layout, isolated, offline, policy, env, run, download, allowInstall, allowDependencyInstall, allowDependencyMutation, reuseOnly, onProgress });
    env[`PINORY_${name.replaceAll("-", "_").toUpperCase()}`] = child.executable;
    if (reuseOnly) env.PATH = [dirname(child.executable), env.PATH].filter(Boolean).join(delimiter);
  }
  const selectedExecutable = runtime.tools?.[basename(command).replace(/\.exe$/, "")] ?? runtime.executable;
  reuseOnly?.assertExecutable(selectedExecutable);
  if (!["node", "python"].includes(language)) {
    if (environment?.dependencies) throw new Error("Managed dependency locks apply to Node/Python; use the language's locked build workflow for other environments");
    if (dataRoot && !reuseOnly) env = { ...env, ...(language === "go" ? { GOPATH: join(dataRoot, "build", "go"), GOCACHE: join(dataRoot, "build", "go-cache"), GOMODCACHE: join(dataRoot, "build", "go-mod") } : {}),
      ...(language === "rust" ? { CARGO_HOME: join(dataRoot, "build", "cargo"), CARGO_TARGET_DIR: join(dataRoot, "build", "rust-target") } : {}),
      ...(language === "dotnet-sdk" ? { NUGET_PACKAGES: join(dataRoot, "build", "nuget", "packages"), NUGET_HTTP_CACHE_PATH: join(dataRoot, "build", "nuget", "http-cache") } : {}) };
    return { executable: selectedExecutable, args, cwd: packageRoot, env };
  }
  const dependency = environment?.dependencies;
  if (!dependency) return { executable: runtime.executable, args, cwd: packageRoot, env };
  const mayMutate = allowDependencyMutation === true || allowDependencyMutation === language;
  const lockFile = resolveDependencyLockFile(dependency.lockFiles);
  if (reuseOnly && language === "node") {
    if (reuseOnly.node?.lockFile !== lockFile || reuseOnly.node.executable !== runtime.executable)
      throw new DependencyInstallationRequiredError(language);
    return { executable: runtime.executable, args, cwd: packageRoot, env };
  }
  if (!dependencyRoot) {
    if (reuseOnly) throw new DependencyInstallationRequiredError(language);
    throw new Error("Dependency preparation requires an allocated dependency directory");
  }
  const lock = packagePath(packageRoot, lockFile);
  if (!existsSync(lock)) throw new Error("Extension package is missing the dependency lock file for " + process.platform + "-" + process.arch + ": " + lockFile);
  const lockBytes = readFileSync(lock);
  let sourceHash, nodeInputs;
  if (language === "node") {
    // The host hashes inputs before crossing WSL. Keep dependency validity
    // separate from source identity, including file: dependencies/workspaces.
    sourceHash = packageHash ?? await hashExtensionPackage(packageRoot);
    if (!/^[a-f0-9]{64}$/.test(sourceHash) || (dependencyInputsHash !== undefined && !/^[a-f0-9]{64}$/.test(dependencyInputsHash)))
      throw new Error("Invalid extension package/dependency fingerprint");
    nodeInputs = dependencyInputsHash ?? await hashNodeDependencyInputs(packageRoot, lockFile);
  }
  const hash = nodeInputs ? nodeDependencyLockHash(lockBytes, nodeInputs, runtime)
    : pythonDependencyLockHash(lockBytes, runtime);
  const packageFingerprint = sourceHash ? createHash("sha256").update(JSON.stringify([hash, sourceHash])).digest("hex") : undefined;
  const platformDirectory = platformDependencyDirectory(dependencyRoot);
  const dependencyPath = join(platformDirectory, language);
  // Package-manager caches are installation data, not runtime-home state. Keep
  // them on the same owned filesystem as the installed tree (including a
  // project's native Linux backing store), and never leak this install env
  // into the business process returned below.
  // Python/pip creates deeply nested packages. Preserve the actual data
  // directory while opting these Windows paths into extended-length APIs.
  const nativePath = path => process.platform === "win32" && language === "python" ? toNamespacedPath(path) : path;
  const target = nativePath(dependencyPath);
  const venvExecutable = pythonVenvExecutable;
  function readyAt(directory) {
    const ready = dependencyReceipt(directory, hash);
    return ready && existsSync(join(directory, "package", "package-lock.json")) &&
      existsSync(join(directory, "package", "node_modules")) ? ready : undefined;
  }
  const storedPackage = (directory, ready) => {
    const copy = ready.packageHash === sourceHash ? join(directory, "package")
      : join(directory, nodePackageMode, "package");
    try {
      return existsSync(join(copy, "node_modules")) &&
        readFileSync(join(copy, ".pinory-package-ready"), "utf8") === packageFingerprint ? copy : undefined;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  };
  async function prepareAt(directory, ready, mutate = false) {
    if (language === "python") return { directory, venv: join(directory, "venv") };
    const copy = storedPackage(directory, ready);
    if (copy) return { directory, copy };
    if (!mutate) throw dependencyMutationRequired(language);
    const modules = join(directory, "package", "node_modules");
    const updated = ready.packageHash === sourceHash ? join(directory, "package")
      : await prepareNodeSourceCopy(packageRoot, directory, modules, lock, nodePackageMode, packageFingerprint);
    if (ready.packageHash === sourceHash) writeFileSync(join(updated, ".pinory-package-ready"), packageFingerprint);
    return { directory, copy: updated };
  }
  async function prepareSlot(mutate = false) {
    if (mutate) recoverDependencyDirectory(target, layout.runtimeHome);
    else if (!reuseOnly && interruptedInstall(target)) throw dependencyMutationRequired(language);
    if (language === "python") {
      const venv = join(target, "venv");
      if (dependencyReceipt(target, hash) && existsSync(venvExecutable(venv))) return { venv };
    } else {
      const current = readyAt(target);
      if (current) return prepareAt(target, current, mutate);
    }
    if (reuseOnly) throw new DependencyInstallationRequiredError(language, false);
    if (allowDependencyInstall && !mutate) throw dependencyMutationRequired(language);
    const { planInstall, installPythonWheels } = await import("./dependency-install.mjs");
    const pythonWheelhouse = language === "python" ? resolvePythonWheelhouse(packageRoot) : undefined;
    const plan = await planInstall({ packageRoot, language, lockBytes, pythonWheelhouse, runtime, offline, policy, verify: allowDependencyInstall && mutate });
    if (!allowDependencyInstall) throw new DependencyInstallationRequiredError(language, plan.missing.length > 0);
    const ready = await replaceDependencyDirectory(target, async cacheRoot => {
      if (plan.missing.length) {
        try { await plan.download(cacheRoot, download, onProgress); }
        catch (error) { throw dependencyInstallFailure(language, "dependency-install", error, true); }
      }
      onProgress?.({ stage: "installing" });
      const installationEnv = { ...env, TEMP: cacheRoot, TMP: cacheRoot, TMPDIR: cacheRoot,
        NPM_CONFIG_CACHE: join(cacheRoot, "npm"), NPM_CONFIG_USERCONFIG: join(cacheRoot, "user.npmrc"),
        NPM_CONFIG_GLOBALCONFIG: join(cacheRoot, "global.npmrc"), PIP_DISABLE_PIP_VERSION_CHECK: "1",
        PIP_CONFIG_FILE: process.platform === "win32" ? "NUL" : "/dev/null", PIP_CACHE_DIR: join(cacheRoot, "pip") };
      if (language === "python") {
        const venv = join(target, "venv");
        let created;
        try { created = await run(runtime.executable, ["-I", "-m", "venv", "--without-pip", venv], { env: installationEnv, cwd: target, timeoutMs: 120000 }); }
        catch (error) { throw dependencyInstallFailure(language, "dependency-environment", error, !pythonWheelhouse); }
        if (created.code !== 0) throw dependencyInstallFailure(language, "dependency-environment", created.stderr, !pythonWheelhouse);
        const interpreter = venvExecutable(venv);
        let bootstrapped;
        const bootstrap = process.platform === "win32" ? ["-I", "-c", windowsPipBootstrap] : ["-I", "-m", "ensurepip", "--upgrade", "--default-pip"];
        try { bootstrapped = await run(interpreter, bootstrap, { env: installationEnv, cwd: target, timeoutMs: 120000 }); }
        catch (error) { throw dependencyInstallFailure(language, "dependency-bootstrap", error, false); }
        if (bootstrapped.code !== 0) throw dependencyInstallFailure(language, "dependency-bootstrap", bootstrapped.stderr, false);
        const alias = windowsPipAlias(target, layout.runtimeHome);
        const pipArgs = ["-I", "-m", "pip", "--isolated", "--disable-pip-version-check", "--no-cache-dir", "install",
          ...(process.platform === "win32" ? ["--prefix", alias?.path ?? relative(target, venv)] : []),
          "--require-hashes", "--only-binary=:all:", "--no-deps", "--no-index", "--no-compile",
          ...(pythonWheelhouse ? ["--find-links", pythonWheelhouse] : []), "--find-links", cacheRoot, "-r"];
        if (alias) symlinkSync(venv, alias.path, "junction");
        try {
          const deadline = Date.now() + 300000;
          const execute = args => run(interpreter, args, { env: installationEnv, cwd: target, timeoutMs: Math.max(1, deadline - Date.now()) });
          await installPythonWheels({ requirements: plan.requirements, cacheRoot, lock, run: execute, install: input => execute([...pipArgs, input]) });
        }
        catch (error) { throw dependencyInstallFailure(language, "dependency-install", error, false); }
        finally { alias?.remove(); }
        {
          onProgress?.({ stage: "checking" });
          const checked = await run(interpreter, ["-I", "-m", "pip", "check"], { env: installationEnv, cwd: target, timeoutMs: 30000 });
          if (checked.code !== 0) throw dependencyInstallFailure(language, "dependency-install", checked.stdout || checked.stderr, false);
        }
      } else {
        const stage = join(target, "package");
        copyNodePackage(packageRoot, stage);
        writeFileSync(join(stage, "package-lock.json"), lockBytes);
        const npm = join(dirname(runtime.executable), process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
        if (!existsSync(npm)) throw new Error("Selected Node runtime does not include npm; bundle dependencies or select a full Node distribution");
        let installed;
        // The trusted Supervisor may overlay npm with its persistent read-only
        // native copy. The installer path and extension-owned output stay stable.
        const installDir = plan.inputs ? join(cacheRoot, "registry-install") : stage;
        if (plan.inputs) {
          const manifest = JSON.parse(readFileSync(packagePath(packageRoot, "package.json"), "utf8"));
          const original = JSON.parse(lockBytes);
          // A private, minimal install root keeps development packages, arbitrary
          // package .npmrc settings, scripts and remote URLs out of the installer.
          mkdirSync(installDir);
          const clean = Object.fromEntries(["name", "version", "dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta"]
            .filter(k => Object.hasOwn(manifest, k)).map(k => [k, manifest[k]]));
          const packages = { "": clean };
          for (const [name, asset] of plan.inputs) {
            const record = original.packages[name];
            const local = asset.local ?? join(cacheRoot, basename(asset.path));
            packages[name] = { ...Object.fromEntries(["version", "name", "integrity", "bin", "dependencies", "optionalDependencies",
              "peerDependencies", "peerDependenciesMeta", "os", "cpu", "libc", "optional"].filter(k => Object.hasOwn(record, k)).map(k => [k, record[k]])),
              resolved: pathToFileURL(local).href };
          }
          writeFileSync(join(installDir, "package.json"), JSON.stringify(clean));
          writeFileSync(join(installDir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
        }
        try { installed = await run(runtime.executable, [npm, ...npmArguments, "--offline"], { env: installationEnv, cwd: installDir, timeoutMs: 300000 }); }
        catch (error) { throw dependencyInstallFailure(language, "dependency-install", error, false); }
        if (installed.code !== 0) throw dependencyInstallFailure(language, "dependency-install", installed.stderr, false);
        if (plan.inputs) {
          if (existsSync(join(installDir, "node_modules"))) renameSync(join(installDir, "node_modules"), join(stage, "node_modules"));
        }
        mkdirSync(join(stage, "node_modules"), { recursive: true });
        writeFileSync(join(stage, ".pinory-package-ready"), packageFingerprint);
      }
      return { schema: 1, runtime, lockHash: hash, inventory: dependencyInventory(target, language, runtime.version),
        ...(sourceHash ? { packageHash: sourceHash, nodeInputs } : {}) };
    });
    return prepareAt(target, ready, mutate);
  }
  // A hit is a receipt/entry check only. Mutation is separately admitted by
  // the host and serialized on disk, even for concurrent standalone installers.
  let installation;
  try { installation = await prepareSlot(); }
  catch (error) {
    if (error.code !== "EXTENSION_DEPENDENCY_MUTATION_REQUIRED" || !mayMutate) throw error;
    installation = await withFilesystemLock(target, () => prepareSlot(true));
  }
  if (language === "python") {
    const result = pythonLaunch(installation.venv, { ...env, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" });
    reuseOnly?.assertExecutable(result.executable);
    return { ...result, args, cwd: packageRoot, packageRoot };
  }
  const modules = join(installation.directory, "package", "node_modules");
  const copy = installation.copy;
  const copiedArgs = args.map(arg => {
    if (arg.startsWith("-")) return arg;
    const source = resolve(packageRoot, arg), rel = relative(packageRoot, source);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !existsSync(source)) return arg;
    packagePath(packageRoot, rel || ".");
    return join(copy, rel);
  });
  return { executable: runtime.executable, args: copiedArgs, cwd: copy, packageRoot: copy,
    dependencyModulesRoot: modules, packageFingerprint, env };
}

function dependencyMutationRequired(language) {
  return Object.assign(new Error(`Extension ${language} package view needs preparation`),
    { code: "EXTENSION_DEPENDENCY_MUTATION_REQUIRED", stage: "dependency-environment", language });
}

// Npm may create absolute junctions and Python launchers encode their final
// location. Build at that location while the previous tree is unavailable to
// launchers; keep it only for rollback, then remove it on success.
function removeInstallTree(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
const nodeViews = ["command", "module"];
function interruptedInstall(target) {
  const interrupted = directory => existsSync(directory + ".previous") || existsSync(join(directory, ".install"));
  return interrupted(target) || (basename(target) === "node" && nodeViews.some(mode => interrupted(join(target, mode))));
}
function recoverDependencyDirectory(target, runtimeHome) {
  if (basename(target) === "python") windowsPipAlias(target, runtimeHome)?.remove();
  const previous = target + ".previous";
  for (const directory of [target, previous]) {
    const entry = lstatSync(directory, { throwIfNoEntry: false });
    if (!entry) continue;
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error("Invalid dependency installation directory");
    const cache = join(directory, ".install");
    if (existsSync(cache)) removeInstallTree(existsSync(join(directory, ".ready")) ? cache : directory);
  }
  if (existsSync(join(previous, ".ready"))) {
    if (existsSync(join(target, ".ready"))) removeInstallTree(previous);
    else {
      // A crash can leave the newly created, still-empty slot. Without a
      // transaction marker we must not recursively delete unknown contents.
      if (existsSync(target)) rmdirSync(target);
      renameSync(previous, target);
    }
  }
  if (basename(target) === "node" && existsSync(join(target, ".ready"))) {
    for (const mode of nodeViews) recoverDependencyDirectory(join(target, mode));
  }
}

// Native recovery runs once on startup and on abnormal installer exit. Never
// descend into packages or user data, and never wait on a live installer.
export async function recoverInterruptedDependencies(root, { language: only, reserve, runtimeHome } = {}) {
  const platform = platformDependencyDirectory(root);
  for (const path of [root, platform]) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry?.isDirectory() || entry.isSymbolicLink()) return;
  }
  for (const language of ["node", "python"]) {
    if (only && language !== only) continue;
    const target = join(platform, language);
    if (!existsSync(target + ".lock") && !interruptedInstall(target)) continue;
    // Check host ownership before touching a lock whose PID may belong to a container.
    const release = reserve?.();
    if (reserve && !release) continue;
    try {
      await withFilesystemLock(target, () => recoverDependencyDirectory(target, runtimeHome), undefined, platform, true);
    } finally { release?.(); }
  }
}
async function replaceDependencyDirectory(target, prepare) {
  const previous = target + ".previous";
  const stage = join(target, ".install");
  if (existsSync(join(target, ".ready"))) await renameManagedDirectory(target, previous);
  else if (existsSync(target)) removeInstallTree(target);
  let receipt;
  try {
    mkdirSync(stage, { recursive: true });
    receipt = await prepare(stage);
    writeFileSync(join(stage, ".ready"), typeof receipt === "string" ? receipt : JSON.stringify(receipt));
    renameSync(join(stage, ".ready"), join(target, ".ready"));
  } catch (error) {
    removeInstallTree(target);
    if (existsSync(join(previous, ".ready"))) await renameManagedDirectory(previous, target);
    throw error;
  }
  // The receipt has committed. Cleanup must never roll this generation back.
  removeInstallTree(stage);
  if (existsSync(previous)) removeInstallTree(previous);
  return receipt;
}

function copyNodePackage(root, destination) {
  const filter = path => {
    const rel = relative(root, path);
    if (rel === join("vendor", "npm") || rel.split(sep)[0] === packageInstallDirectory) return false;
    if (rel.split(sep).some(part => ["node_modules", ".git", ".pi", "__pycache__"].includes(part))) return false;
    packagePath(root, rel || "."); return true;
  };
  mkdirSync(destination, { recursive: true });
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    if (filter(path)) cpSync(path, join(destination, name), { recursive: true, dereference: true, filter });
  }
}

async function prepareNodeSourceCopy(packageRoot, target, modules, lock, nodePackageMode, fingerprint) {
  const source = join(target, nodePackageMode);
  const copy = join(source, "package");
  await replaceDependencyDirectory(source, async () => {
    copyNodePackage(packageRoot, copy);
    writeFileSync(join(copy, "package-lock.json"), readFileSync(lock));
    if (nodePackageMode === "module") {
      // The Worker binds the locked dependencies here after relocating the
      // package. A relative symlink would resolve against the new mount path.
      mkdirSync(join(copy, "node_modules"));
    } else {
      // Command copies execute in place and keep their portable data link.
      symlinkSync(process.platform === "win32" ? resolve(modules) : relative(copy, modules),
        join(copy, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    }
    writeFileSync(join(copy, ".pinory-package-ready"), fingerprint);
    return fingerprint;
  });
  return copy;
}

/** General search executables are installation tools, never extension dependencies. */
export async function resolveSearchRuntime({ tool, layout, env = process.env, run = executeProcess, download = fetchDistribution, allowInstall = false }) {
  if (!["rg", "fd"].includes(tool)) throw new Error("Unsupported search executable: " + tool);
  const filename = tool + (process.platform === "win32" ? ".exe" : "");
  const probe = async candidate => { try { return (await run(candidate, ["--version"], { env, timeoutMs: 10000 })).code === 0; } catch { return false; } };
  const installed = listRuntimeInstallations(layout.runtime, `tools/${tool}`).map(item => item.executable);
  for (const candidate of [...installed,
    ...(env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).flatMap(entry => [filename, ...(tool === "fd" && process.platform !== "win32" ? ["fdfind"] : [])].map(binary => join(entry, binary)))]) {
    if (existsSync(candidate) && await probe(candidate)) return candidate;
  }
  if (!allowInstall) throw new RuntimeInstallationRequiredError(`tools/${tool}`);
  return installSearchRuntime({ tool, platform: process.platform, arch: process.arch, layout, env, run, download });
}

export async function resolveSearchRuntimeVersion({ tool, version = "*", platform, arch, download = fetchDistribution }) {
  if (!["rg", "fd"].includes(tool)) throw new Error("Unsupported search executable: " + tool);
  const repository = tool === "rg" ? "BurntSushi/ripgrep" : "sharkdp/fd";
  const response = await download(`https://api.github.com/repos/${repository}/releases?per_page=100`);
  if (!response.ok) throw new Error(`Cannot resolve ${tool} releases (${response.status})`);
  const releases = await response.json();
  if (!Array.isArray(releases)) throw new Error(`Invalid ${tool} release metadata`);
  const target = searchArchiveTarget(tool, platform, arch);
  const candidates = releases.flatMap(release => {
    if (release.draft || release.prerelease) return [];
    const actual = /^v?(\d+(?:\.\d+){1,3})$/.exec(release.tag_name ?? "")?.[1];
    if (!actual || !versionMatches(actual, version)) return [];
    const prefix = tool === "rg" ? `ripgrep-${actual}-${target}` : `fd-v${actual}-${target}`;
    const asset = release.assets?.find(item => item.name === prefix && item.name.startsWith(tool === "rg" ? "ripgrep-" : "fd-v"));
    if (!asset || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest ?? "")) return [];
    return [{ version: actual }];
  }).sort((left, right) => compareRuntimeVersions(right.version, left.version));
  if (!candidates.length) throw new Error(`No verified ${tool} release supports ${platform}-${arch} and ${version}`);
  return candidates[0].version;
}

function searchArchiveTarget(tool, platform, arch) {
  const architecture = { x64: "x86_64", arm64: "aarch64" }[arch];
  if (!architecture) throw new Error(`No ${tool} executable for ${platform}-${arch}`);
  const suffix = {
    win32: "pc-windows-msvc.zip",
    darwin: "apple-darwin.tar.gz",
    linux: "unknown-linux-musl.tar.gz",
  }[platform];
  if (!suffix) throw new Error(`No ${tool} executable for ${platform}-${arch}`);
  const target = `${architecture}-${suffix}`;
  if (tool === "fd" && platform === "linux") return `${architecture}-unknown-linux-musl.tar.gz`;
  return target;
}

export async function installSearchRuntime({ tool, version = "*", platform, arch, layout, env = process.env,
  run = executeProcess, download = fetchDistribution }) {
  if (!["rg", "fd"].includes(tool)) throw new Error("Unsupported search executable: " + tool);
  if (!["win32", "linux", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch))
    throw new Error(`No ${tool} executable for ${platform}-${arch}`);
  version = await resolveSearchRuntimeVersion({ tool, version, platform, arch, download });
  const hostTarget = platform === process.platform && arch === process.arch;
  const filename = tool + (platform === "win32" ? ".exe" : "");
  const toolRoot = join(layout.runtime, "tools", tool);
  const platformKey = `${platform}-${arch}`;
  const repository = tool === "rg" ? "BurntSushi/ripgrep" : "sharkdp/fd";
  const response = await download(`https://api.github.com/repos/${repository}/releases?per_page=100`);
  if (!response.ok) throw new Error(`Cannot resolve ${tool} release ${version} (${response.status})`);
  const releases = await response.json();
  const release = releases.find(item => item.tag_name?.replace(/^v/, "") === version && !item.draft && !item.prerelease);
  if (!release) throw new Error(`Cannot find verified ${tool} release ${version}`);
  const target = searchArchiveTarget(tool, platform, arch);
  const expectedPrefix = tool === "rg" ? `ripgrep-${version}-${target}` : `fd-v${version}-${target}`;
  const asset = release.assets?.find(item => item.name === expectedPrefix && /^sha256:[a-f0-9]{64}$/i.test(item.digest ?? ""));
  if (!asset || !/^https:\/\/github\.com\//.test(asset.browser_download_url ?? ""))
    throw new Error(`No verified ${tool} archive for ${platform}-${arch} at ${version}`);
  const destination = join(toolRoot, version, platformKey);
  const binaryPath = join(destination, filename);
  return withRuntimeLock(destination, async stage => {
    if (existsSync(destination)) {
      const installed = listRuntimeInstallations(layout.runtime, `tools/${tool}`).find(item => item.directory === destination);
      if (installed && (!hostTarget || await probeSearch(installed.executable, run, env))) return installed.executable;
      throw new Error("Managed search executable is corrupt: " + destination);
    }
    const versionRelease = release.tag_name?.replace(/^v/, "");
    if (versionRelease !== version) throw new Error(`Resolved ${tool} release tag changed during installation`);
    mkdirSync(stage);
    const archiveResponse = await download(asset.browser_download_url);
    if (!archiveResponse.ok) throw new Error(`Search executable download failed (${archiveResponse.status})`);
    if (!archiveResponse.body) throw new Error("Search executable download returned an empty body");
    const archive = join(stage, asset.name);
    const checksum = createHash("sha256");
    await pipeline(archiveResponse.body, async function* (chunks) { for await (const chunk of chunks) { checksum.update(chunk); yield chunk; } },
      createWriteStream(archive, { flags: "wx" }));
    if (checksum.digest("hex") !== asset.digest.slice(7).toLowerCase()) throw new Error("Search executable checksum mismatch");
    const unpacked = join(stage, "unpacked"); mkdirSync(unpacked);
    const listing = await run("tar", ["-tf", archive], { env, timeoutMs: 120000 });
    if (listing.code !== 0 || listing.stdout.split(/\r?\n/).some(entry => entry
      && (/^(?:[a-z]:|[\\/])/i.test(entry) || entry.split(/[\\/]/).includes(".."))))
      throw new Error("Unsafe search executable archive entries");
    const extracted = await run("tar", ["-xf", archive, "-C", unpacked], { env, timeoutMs: 120000 });
    if (extracted.code !== 0) throw new Error("Search executable extraction failed: " + extracted.stderr);
    const locate = directory => { for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isFile() && entry.name === filename) return path;
      if (entry.isDirectory()) { const found = locate(path); if (found) return found; }
    } };
    const binary = locate(unpacked);
    if (!binary) throw new Error("Downloaded search executable archive has no executable");
    if (platform !== "win32") chmodSync(binary, 0o755);
    if (hostTarget && !await probeSearch(binary, run, env)) throw new Error("Downloaded search executable failed execution check");
    const payload = dirname(binary);
    writeFileSync(join(payload, ".pinory-runtime.json"), JSON.stringify({ language: tool, version, platform, arch, executable: filename }) + "\n");
    mkdirSync(dirname(destination), { recursive: true });
    await renameManagedDirectory(payload, destination);
    if (!existsSync(binaryPath) || hostTarget && !await probeSearch(binaryPath, run, env))
      throw new Error("Installed search executable failed execution check");
    return binaryPath;
  });
}

async function probeSearch(candidate, run, env) {
  try { return (await run(candidate, ["--version"], { env, timeoutMs: 10000 })).code === 0; }
  catch { return false; }
}
