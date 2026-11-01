import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync, cpSync, realpathSync, readdirSync, statSync, chmodSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep, toNamespacedPath } from "node:path";
import { spawn } from "node:child_process";
import { listRuntimeInstallations, resolveRuntimeCandidates, versionMatches } from "./runtime-environment.mjs";

export { versionMatches };

export const runtimeVersions = { node: "22.21.1", python: "3.12.15" };
const pythonRelease = "20261013";
const pending = new Map();
const fetchDistribution = (url, options = {}) => fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(180000) });
export function runtimeInstallationDirectory(layout, language, version, platform = process.platform, arch = process.arch) {
  return join(layout.runtime, language, version, `${platform}-${arch}`);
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
    let stdout = "", stderr = "";
    child.stdout.on("data", value => { stdout = (stdout + value).slice(-1024 * 1024); });
    child.stderr.on("data", value => { stderr = (stderr + value).slice(-1024 * 1024); });
    const timer = setTimeout(() => {
      if (process.platform === "win32" && child.pid) spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
      else child.kill("SIGKILL");
    }, options.timeoutMs ?? 120000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => { clearTimeout(timer); resolveResult({ code, stdout, stderr }); });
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
  const promise = (async () => {
    mkdirSync(dirname(target), { recursive: true });
    const lock = target + ".lock";
    const deadline = Date.now() + 300000;
    for (;;) {
      try { mkdirSync(lock); writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: process.pid })); break; }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        try {
          const owner = JSON.parse(readFileSync(join(lock, "owner.json"), "utf8"));
          try { process.kill(owner.pid, 0); } catch (failure) { if (failure.code === "ESRCH") { rmSync(lock, { recursive: true }); continue; } }
        } catch {
          // A crash between mkdir and writing the owner must not leave a permanent lock.
          try { if (Date.now() - statSync(lock).mtimeMs > 30000 && !existsSync(join(lock, "owner.json"))) { rmSync(lock, { recursive: true, force: true }); continue; } } catch {}
        }
        if (Date.now() > deadline) throw new Error("Runtime preparation is busy: " + target);
        await new Promise(done => setTimeout(done, 200));
      }
    }
    try { return await action(); } finally { rmSync(lock, { recursive: true, force: true }); }
  })();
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
      : `Extension ${language} dependencies are not prepared; the package includes an offline wheelhouse`);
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

export async function resolveLanguageRuntime({ language, version, executable, distribution, probeArgs, target, layout, env = process.env, run = executeProcess, download = fetchDistribution, allowInstall = false }) {
  if (!["node", "python"].includes(language) || distribution) {
    const { resolveToolchain } = await import("./toolchain-manager.mjs");
    return resolveToolchain({ language, version, executable, distribution, probeArgs, target, layout, env, run, download, allowInstall });
  }
  const probe = async candidate => {
    try {
      const result = await run(candidate, ["--version"], { env, timeoutMs: 10000 });
      const actual = (result.stdout + result.stderr).match(/(?:v|Python\s+)(\d+\.\d+\.\d+)/)?.[1];
      return result.code === 0 && actual && versionMatches(actual, version) ? { executable: candidate, version: actual } : undefined;
    } catch { return undefined; }
  };
  if (executable) {
    const explicit = await probe(executable);
    if (!explicit) throw new Error(`Configured ${language} executable is unavailable or incompatible: ${executable} (${version ?? "any"})`);
    return { ...explicit, source: "explicit" };
  }
  const portableCandidates = resolveRuntimeCandidates(layout.runtime, language, process.platform, process.arch, version);
  for (const candidate of portableCandidates) {
    const result = await probe(candidate.executable);
    if (result) return { ...result, source: "portable" };
  }
  const installVersion = runtimeVersions[language];
  if (!versionMatches(installVersion, version)) throw new Error(`No compatible ${language} found; automatic distribution is ${installVersion}, requested ${version}. Supply an explicit executable.`);
  const installedExecutable = runtimeExecutablePath(layout, language, installVersion);
  const installationScope = relative(layout.runtime, dirname(dirname(installedExecutable))).split(sep).join("/");
  if (!allowInstall) throw new RuntimeInstallationRequiredError(installationScope);
  await installRuntimeDistribution({ language, version: installVersion, platform: process.platform, arch: process.arch, layout, env, run, download });
  const valid = await probe(installedExecutable);
  if (!valid) throw new Error("Downloaded runtime failed version/execution check: " + installedExecutable);
  return { ...valid, source: "download" };
}

export async function installRuntimeDistribution({ language, version = runtimeVersions[language], platform, arch, layout, env = process.env, run = executeProcess, download = fetchDistribution }) {
  if (!["node", "python"].includes(language) || !/^\d+\.\d+\.\d+$/.test(version ?? "")
    || !["win32", "linux", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch))
    throw new Error(`Unsupported runtime target: ${language}/${version}/${platform}-${arch}`);
  const managed = runtimeInstallationDirectory(layout, language, version, platform, arch);
  const executable = runtimeExecutablePath(layout, language, version, platform, arch);
  try {
    return await withRuntimeLock(managed, async () => {
      if (existsSync(managed)) {
        const installed = listRuntimeInstallations(layout.runtime, language, platform, arch).find(item => item.version === version);
        if (installed) return installed.executable;
        throw new Error("Incomplete managed runtime; repair it explicitly: " + managed);
      }
      const runtimeParent = dirname(managed);
      const stageParent = process.platform === "win32" && layout.home && existsSync(layout.home)
        && statSync(layout.home).dev === statSync(runtimeParent).dev ? layout.home : runtimeParent;
      const stage = join(stageParent, `.pinory-runtime-${randomUUID()}`);
      mkdirSync(stage, { recursive: true });
      try {
        const asset = await runtimeAsset(language, version, platform, arch, download);
        const response = await download(asset.url);
        if (!response.ok) throw new Error(`Runtime download failed: ${response.status} ${asset.url}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) throw new Error("Runtime archive checksum mismatch");
        const archive = join(stage, asset.name);
        writeFileSync(archive, bytes);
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
      } finally { rmSync(stage, { recursive: true, force: true }); }
    });
  } finally {
    try { rmdirSync(dirname(managed)); }
    catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error?.code)) throw error; }
  }
}

async function renameManagedDirectory(source, destination) {
  for (let attempt = 0; ; attempt++) {
    try { renameSync(source, destination); return; }
    catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error?.code) || attempt >= 9) throw error;
      await new Promise(done => setTimeout(done, 100 * (attempt + 1)));
    }
  }
}

async function extractRuntimeArchive({ archive, asset, destination, layout, env, run }) {
  const pythonTarFallback = process.platform === "win32" && /\.tar\.(?:xz|gz)$/.test(asset.name);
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
    const sums = await download(base + "SHASUMS256.txt");
    if (!sums.ok) throw new Error("Cannot download Node checksum manifest");
    const sha256 = (await sums.text()).split(/\r?\n/).find(line => line.endsWith("  " + name))?.split(/\s+/)[0];
    if (!sha256) throw new Error("Missing Node archive checksum");
    return { name, root, url: base + name, sha256 };
  }
  const target = ({ "win32-x64": "x86_64-pc-windows-msvc", "linux-x64": "x86_64-unknown-linux-gnu", "linux-arm64": "aarch64-unknown-linux-gnu", "darwin-x64": "x86_64-apple-darwin", "darwin-arm64": "aarch64-apple-darwin" })[`${platform}-${arch}`];
  if (!target) throw new Error("No portable Python distribution for this platform");
  const response = await download("https://api.github.com/repos/astral-sh/python-build-standalone/releases/tags/" + pythonRelease);
  if (!response.ok) throw new Error("Cannot resolve portable Python release");
  const release = await response.json();
  const asset = release.assets.find(item => item.name.startsWith(`cpython-${version}+`) && item.name.endsWith(`-${target}-install_only_stripped.tar.gz`));
  if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "")) throw new Error("No verified Python archive for " + target + " / " + version);
  return { name: asset.name, root: "python", url: asset.browser_download_url, sha256: asset.digest.slice(7) };
}

export async function prepareExtensionEnvironment({ environment, command, args = [], packageRoot, dataRoot, layout, env = process.env, run = executeProcess, download = fetchDistribution, allowInstall = false, allowDependencyInstall = false }) {
  command = command.replaceAll("{platform}", process.platform).replaceAll("{arch}", process.arch).replaceAll("{exe}", process.platform === "win32" ? ".exe" : "");
  const language = environment?.language ?? (/^(node|python|python3|go|cargo|rustc|rustdoc)(\.exe)?$/.test(command) ? (/^node/.test(command) ? "node" : /^python/.test(command) ? "python" : command.replace(/\.exe$/, "") === "go" ? "go" : "rust") : undefined);
  if (!language) return { executable: command.startsWith(".") ? packagePath(packageRoot, command) : command, args, cwd: packageRoot, env };
  const explicit = environment?.executable ?? (!/^(node|python|python3|go|cargo|rustc|rustdoc)(\.exe)?$/.test(command) && (!environment || command !== environment.language) ? command : undefined);
  const executable = explicit?.startsWith(".") ? packagePath(packageRoot, explicit) : explicit;
  const runtime = await resolveLanguageRuntime({ language, ...environment, executable, layout, env, run, download, allowInstall });
  env = { ...env, ...runtime.env };
  for (const [name, childEnvironment] of Object.entries(environment?.subprocesses ?? {})) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(name) || childEnvironment.language !== name || childEnvironment.subprocesses)
      throw new Error("Invalid subprocess runtime declaration: " + name);
    const child = await prepareExtensionEnvironment({ environment: childEnvironment, command: name,
      packageRoot, dataRoot, layout, env, run, download, allowInstall, allowDependencyInstall });
    env[`PINORY_${name.replaceAll("-", "_").toUpperCase()}`] = child.executable;
  }
  const selectedExecutable = runtime.tools?.[basename(command).replace(/\.exe$/, "")] ?? runtime.executable;
  if (!["node", "python"].includes(language)) {
    if (environment?.dependencies) throw new Error("Managed dependency locks apply to Node/Python; use the language's locked build workflow for other environments");
    if (dataRoot) env = { ...env, ...(language === "go" ? { GOPATH: join(dataRoot, "build", "go"), GOCACHE: join(dataRoot, "build", "go-cache"), GOMODCACHE: join(dataRoot, "build", "go-mod") } : {}),
      ...(language === "rust" ? { CARGO_HOME: join(dataRoot, "build", "cargo"), CARGO_TARGET_DIR: join(dataRoot, "build", "rust-target") } : {}) };
    return { executable: selectedExecutable, args, cwd: packageRoot, env };
  }
  const dependency = environment?.dependencies;
  if (!dependency) return { executable: runtime.executable, args, cwd: packageRoot, env };
  if (!dataRoot) throw new Error("Dependency preparation requires the extension's own data directory");
  const lockFile = resolveDependencyLockFile(dependency.lockFiles);
  const lock = packagePath(packageRoot, lockFile);
  if (!existsSync(lock)) throw new Error("Extension package is missing the dependency lock file for " + process.platform + "-" + process.arch + ": " + lockFile);
  const pythonWheelhouse = language === "python" ? resolvePythonWheelhouse(packageRoot) : undefined;
  const digest = createHash("sha256").update(readFileSync(lock)).update(JSON.stringify({ executable: runtime.executable, version: runtime.version, platform: process.platform, arch: process.arch }));
  if (language === "node") hashPackage(packageRoot, digest);
  const hash = digest.digest("hex").slice(0, 24);
  const dependencyPath = join(dataRoot, "dependencies", language, hash);
  // Python/pip creates deeply nested packages. Preserve the actual data
  // directory while opting these Windows paths into extended-length APIs.
  const target = process.platform === "win32" && language === "python" ? toNamespacedPath(dependencyPath) : dependencyPath;
  await withRuntimeLock(target, async () => {
    if (existsSync(join(target, ".ready"))) {
      const ready = JSON.parse(readFileSync(join(target, ".ready"), "utf8"));
      const required = language === "python" ? join(target, process.platform === "win32" ? "Scripts/python.exe" : "bin/python") : join(target, "package", "package-lock.json");
      if (ready.lockHash === hash && existsSync(required)) return;
      throw new Error("Extension dependency environment is incomplete; remove it to rebuild: " + target);
    }
    if (!allowDependencyInstall) throw new DependencyInstallationRequiredError(language, !pythonWheelhouse);
    mkdirSync(target, { recursive: true });
    try {
      if (language === "python") {
        let created;
        try { created = await run(runtime.executable, ["-m", "venv", "--without-pip", target], { env, timeoutMs: 120000 }); }
        catch (error) { throw dependencyInstallFailure(language, "dependency-environment", error, !pythonWheelhouse); }
        if (created.code !== 0) throw dependencyInstallFailure(language, "dependency-environment", created.stderr, !pythonWheelhouse);
        const interpreter = join(target, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
        // Launch the selected venv explicitly so its Windows extended path is
        // retained, and expose the real pip error instead of venv's wrapper.
        let bootstrapped;
        try { bootstrapped = await run(interpreter, ["-I", "-m", "ensurepip", "--upgrade", "--default-pip"], { env, cwd: target, timeoutMs: 120000 }); }
        catch (error) { throw dependencyInstallFailure(language, "dependency-bootstrap", error, !pythonWheelhouse); }
        if (bootstrapped.code !== 0) throw dependencyInstallFailure(language, "dependency-bootstrap", bootstrapped.stderr, !pythonWheelhouse);
        const pipArgs = ["-I", "-m", "pip", "install", "--require-hashes",
          ...(pythonWheelhouse ? ["--no-index", "--find-links", pythonWheelhouse] : []), "-r", lock];
        let installed;
        try { installed = await run(interpreter, pipArgs, { env, cwd: packageRoot, timeoutMs: 300000 }); }
        catch (error) { throw dependencyInstallFailure(language, "dependency-install", error, !pythonWheelhouse); }
        if (installed.code !== 0) throw dependencyInstallFailure(language, "dependency-install", installed.stderr, !pythonWheelhouse);
      } else {
        const stage = join(target, "package");
        cpSync(packageRoot, stage, { recursive: true, dereference: true, filter: path => {
          const rel = relative(packageRoot, path);
          if (rel.split(sep).some(part => ["node_modules", ".git", ".pi", "__pycache__"].includes(part))) return false;
          // Reject symlink escapes before copying a package into private mutable storage.
          packagePath(packageRoot, rel || "."); return true;
        } });
        writeFileSync(join(stage, "package-lock.json"), readFileSync(lock));
        const npm = join(dirname(runtime.executable), process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
        if (!existsSync(npm)) throw new Error("Selected Node runtime does not include npm; bundle dependencies or select a full Node distribution");
        let installed;
        try { installed = await run(runtime.executable, [npm, "ci", "--omit=dev", "--ignore-scripts"], { env, cwd: stage, timeoutMs: 300000 }); }
        catch (error) { throw dependencyInstallFailure(language, "dependency-install", error, true); }
        if (installed.code !== 0) throw dependencyInstallFailure(language, "dependency-install", installed.stderr, true);
      }
      writeFileSync(join(target, ".ready"), JSON.stringify({ runtime, lockHash: hash }));
    } catch (error) { rmSync(target, { recursive: true, force: true }); throw error; }
  });
  if (language === "python") return { executable: join(target, process.platform === "win32" ? "Scripts/python.exe" : "bin/python"), args, cwd: packageRoot,
    env: { ...env, VIRTUAL_ENV: target, PATH: join(target, process.platform === "win32" ? "Scripts" : "bin") + delimiter + env.PATH } };
  const copy = join(target, "package");
  const copiedArgs = args.map(arg => {
    if (arg.startsWith("-")) return arg;
    const source = resolve(packageRoot, arg), rel = relative(packageRoot, source);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !existsSync(source)) return arg;
    packagePath(packageRoot, rel || ".");
    return join(copy, rel);
  });
  return { executable: runtime.executable, args: copiedArgs, cwd: copy, env };
}

function hashPackage(root, digest, directory = root, ancestors = new Set()) {
  const physical = realpathSync(directory);
  if (ancestors.has(physical)) throw new Error("Cyclic directory link in extension package: " + directory);
  const branch = new Set([...ancestors, physical]);
  for (const name of readdirSync(directory).sort()) {
    if (["node_modules", ".git", ".pi", "__pycache__"].includes(name)) continue;
    const file = join(directory, name);
    packagePath(root, relative(root, file));
    if (statSync(file).isDirectory()) hashPackage(root, digest, file, branch);
    else digest.update(relative(root, file)).update(readFileSync(file));
  }
}

/** General search executables are installation tools, never extension dependencies. */
export async function resolveSearchRuntime({ tool, layout, env = process.env, run = executeProcess, download = fetchDistribution, allowInstall = false }) {
  if (!["rg", "fd"].includes(tool)) throw new Error("Unsupported search executable: " + tool);
  const filename = tool + (process.platform === "win32" ? ".exe" : "");
  const toolRoot = join(layout.runtime, "tools", tool);
  const platformKey = `${process.platform}-${process.arch}`;
  const probe = async candidate => { try { return (await run(candidate, ["--version"], { env, timeoutMs: 10000 })).code === 0; } catch { return false; } };
  const installed = listRuntimeInstallations(layout.runtime, `tools/${tool}`).map(item => item.executable);
  for (const candidate of [...installed,
    ...(env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).flatMap(entry => [filename, ...(tool === "fd" && process.platform !== "win32" ? ["fdfind"] : [])].map(binary => join(entry, binary)))]) {
    if (existsSync(candidate) && await probe(candidate)) return candidate;
  }
  if (!allowInstall) throw new RuntimeInstallationRequiredError(`tools/${tool}`);
  const repository = tool === "rg" ? "BurntSushi/ripgrep" : "sharkdp/fd";
  const response = await download(`https://api.github.com/repos/${repository}/releases/latest`);
  if (!response.ok) throw new Error(`Cannot resolve ${tool} release (${response.status})`);
  const release = await response.json();
  const version = /^v?(\d+(?:\.\d+){2,3}(?:\.[A-Za-z0-9-]+)*)$/.exec(release.tag_name ?? "")?.[1];
  if (!version) throw new Error(`Invalid ${tool} release version: ${release.tag_name ?? "missing"}`);
  const destination = join(toolRoot, version, platformKey);
  const binaryPath = join(destination, filename);
  return withRuntimeLock(destination, async () => {
    if (existsSync(destination)) {
      const installed = listRuntimeInstallations(layout.runtime, `tools/${tool}`).find(item => item.directory === destination);
      if (installed && await probe(installed.executable)) return installed.executable;
      throw new Error("Managed search executable is corrupt: " + destination);
    }
    const arch = { x64: "x86_64", arm64: "aarch64" }[process.arch];
    const platform = { win32: "pc-windows-msvc.zip", linux: "unknown-linux-musl.tar.gz", darwin: "apple-darwin.tar.gz" }[process.platform];
    if (!arch || !platform) throw new Error("No search executable for this platform");
    const asset = release.assets.find(item => item.name.endsWith(`-${arch}-${platform}`));
    if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "")) throw new Error("No verified search executable archive");
    const stage = destination + ".partial-" + randomUUID(); mkdirSync(stage);
    try {
      const archiveResponse = await download(asset.browser_download_url);
      if (!archiveResponse.ok) throw new Error(`Search executable download failed (${archiveResponse.status})`);
      const bytes = Buffer.from(await archiveResponse.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== asset.digest.slice(7)) throw new Error("Search executable checksum mismatch");
      const archive = join(stage, asset.name); writeFileSync(archive, bytes);
      const unpacked = join(stage, "unpacked"); mkdirSync(unpacked);
      const extracted = await run("tar", ["-xf", archive, "-C", unpacked], { env });
      if (extracted.code !== 0) throw new Error("Search executable extraction failed: " + extracted.stderr);
      const locate = directory => { for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const path = join(directory, entry.name);
        if (entry.isFile() && entry.name === filename) return path;
        if (entry.isDirectory()) { const found = locate(path); if (found) return found; }
      } };
      const binary = locate(unpacked);
      if (!binary) throw new Error("Downloaded search executable archive has no executable");
      if (process.platform !== "win32") chmodSync(binary, 0o755);
      if (!await probe(binary)) throw new Error("Downloaded search executable failed execution check");
      const payload = dirname(binary);
      writeFileSync(join(payload, ".pinory-runtime.json"), JSON.stringify({ language: tool, version, platform: process.platform, arch: process.arch, executable: filename }) + "\n");
      mkdirSync(dirname(destination), { recursive: true });
      renameSync(payload, destination);
      if (!await probe(binaryPath)) throw new Error("Installed search executable failed execution check");
      return binaryPath;
    } finally { rmSync(stage, { recursive: true, force: true }); }
  });
}
