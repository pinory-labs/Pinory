import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, cpSync, realpathSync, readdirSync, statSync, chmodSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep, toNamespacedPath } from "node:path";
import { spawn } from "node:child_process";

export const runtimeVersions = { node: "22.21.1", python: "3.12.15" };
const pythonRelease = "20261013";
const pending = new Map();
const fetchDistribution = (url, options = {}) => fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(180000) });
export async function executeProcess(executable, args, options = {}) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(executable, args, { cwd: options.cwd, env: options.env ?? process.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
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
export function versionMatches(actual, requirement) {
  if (!/^\d+\.\d+\.\d+$/.test(actual)) return false;
  if (!requirement || requirement === "*") return true;
  const match = /^(>=|\^|~|=)?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(requirement);
  if (!match) throw new Error("Runtime version must be a version, >=version, ^version or ~version");
  const current = actual.split(".").map(Number), expected = match.slice(2).map(value => Number(value ?? 0));
  const compare = current.reduce((value, part, index) => value || Math.sign(part - expected[index]), 0);
  if (match[1] === ">=") return compare >= 0;
  if (match[1] === "^") return compare >= 0 && current[0] === expected[0] && (expected[0] > 0 || current[1] === expected[1] && (expected[1] > 0 || current[2] === expected[2]));
  if (match[1] === "~") return current[0] === expected[0] && (match[3] === undefined || current[1] === expected[1]) && compare >= 0;
  return current.every((part, index) => match[index + 2] === undefined || part === expected[index]);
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

export async function resolveLanguageRuntime({ language, version, executable, distribution, probeArgs, target, layout, env = process.env, run = executeProcess, download = fetchDistribution }) {
  if (!["node", "python"].includes(language) || distribution) {
    const { resolveToolchain } = await import("./toolchain-manager.mjs");
    return resolveToolchain({ language, version, executable, distribution, probeArgs, target, layout, env, run, download });
  }
  const win = process.platform === "win32";
  const name = language === "node" ? "node" : "python";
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
  const directory = join(layout.runtime, language);
  const portableCandidates = win ? [join(directory, `${name}.exe`)] : [join(directory, "bin", name === "python" ? "python3" : name), join(directory, name === "python" ? "python3" : name)];
  if (existsSync(directory)) for (const item of readdirSync(directory).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
    if (item.endsWith(`-${process.platform}-${process.arch}`)) portableCandidates.push(join(directory, item, win ? `${name}.exe` : `bin/${name === "python" ? "python3" : name}`));
  }
  for (const candidate of portableCandidates) if (existsSync(candidate)) { const result = await probe(candidate); if (result) return { ...result, source: "portable" }; }
  const installVersion = runtimeVersions[language];
  if (!versionMatches(installVersion, version)) throw new Error(`No compatible ${language} found; automatic distribution is ${installVersion}, requested ${version}. Supply an explicit executable.`);
  const managed = join(directory, `${installVersion}-${process.platform}-${process.arch}`);
  const installedExecutable = join(managed, win ? `${name}.exe` : `bin/${name === "python" ? "python3" : name}`);
  return withRuntimeLock(managed, async () => {
    if (existsSync(installedExecutable)) { const result = await probe(installedExecutable); if (result) return { ...result, source: "download" }; throw new Error("Managed runtime is corrupt; remove or repair it explicitly: " + managed); }
    if (existsSync(managed)) throw new Error("Incomplete managed runtime; remove or repair it explicitly: " + managed);
    const stage = managed + ".partial-" + randomUUID();
    mkdirSync(stage, { recursive: true });
    try {
      const asset = await runtimeAsset(language, installVersion, download);
      const response = await download(asset.url);
      if (!response.ok) throw new Error(`Runtime download failed: ${response.status} ${asset.url}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256) throw new Error("Runtime archive checksum mismatch");
      const archive = join(stage, asset.name);
      writeFileSync(archive, bytes);
      const unpack = join(stage, "unpack"); mkdirSync(unpack);
      const extracted = await run("tar", ["-xf", archive, "-C", unpack], { env, timeoutMs: 120000 });
      if (extracted.code !== 0) throw new Error("Runtime extraction failed: " + extracted.stderr);
      const root = join(unpack, asset.root);
      const candidate = join(root, win ? `${name}.exe` : `bin/${name === "python" ? "python3" : name}`);
      const valid = await probe(candidate);
      if (!valid) throw new Error("Downloaded runtime failed version/execution check");
      renameSync(root, managed);
      return { executable: installedExecutable, version: valid.version, source: "download" };
    } finally { rmSync(stage, { recursive: true, force: true }); }
  });
}

async function runtimeAsset(language, version, download) {
  if (language === "node") {
    if (!["win32", "linux", "darwin"].includes(process.platform) || !["x64", "arm64"].includes(process.arch)) throw new Error("No portable Node distribution for this platform");
    const platform = process.platform === "win32" ? "win" : process.platform;
    const root = `node-v${version}-${platform}-${process.arch}`;
    const name = root + (process.platform === "win32" ? ".zip" : ".tar.gz");
    const base = `https://nodejs.org/dist/v${version}/`;
    const sums = await download(base + "SHASUMS256.txt");
    if (!sums.ok) throw new Error("Cannot download Node checksum manifest");
    const sha256 = (await sums.text()).split(/\r?\n/).find(line => line.endsWith("  " + name))?.split(/\s+/)[0];
    if (!sha256) throw new Error("Missing Node archive checksum");
    return { name, root, url: base + name, sha256 };
  }
  const target = ({ "win32-x64": "x86_64-pc-windows-msvc", "linux-x64": "x86_64-unknown-linux-gnu", "linux-arm64": "aarch64-unknown-linux-gnu", "darwin-x64": "x86_64-apple-darwin", "darwin-arm64": "aarch64-apple-darwin" })[`${process.platform}-${process.arch}`];
  if (!target) throw new Error("No portable Python distribution for this platform");
  const response = await download("https://api.github.com/repos/astral-sh/python-build-standalone/releases/tags/" + pythonRelease);
  if (!response.ok) throw new Error("Cannot resolve portable Python release");
  const release = await response.json();
  const asset = release.assets.find(item => item.name.startsWith(`cpython-${version}+`) && item.name.endsWith(`-${target}-install_only_stripped.tar.gz`));
  if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "")) throw new Error("No verified Python archive for " + target + " / " + version);
  return { name: asset.name, root: "python", url: asset.browser_download_url, sha256: asset.digest.slice(7) };
}

export async function prepareExtensionEnvironment({ environment, command, args = [], packageRoot, dataRoot, layout, env = process.env, run = executeProcess, download = fetchDistribution }) {
  command = command.replaceAll("{platform}", process.platform).replaceAll("{arch}", process.arch).replaceAll("{exe}", process.platform === "win32" ? ".exe" : "");
  const language = environment?.language ?? (/^(node|python|python3|go|cargo|rustc|rustdoc)(\.exe)?$/.test(command) ? (/^node/.test(command) ? "node" : /^python/.test(command) ? "python" : command.replace(/\.exe$/, "") === "go" ? "go" : "rust") : undefined);
  if (!language) return { executable: command.startsWith(".") ? packagePath(packageRoot, command) : command, args, cwd: packageRoot, env };
  const explicit = environment?.executable ?? (!/^(node|python|python3|go|cargo|rustc|rustdoc)(\.exe)?$/.test(command) && (!environment || command !== environment.language) ? command : undefined);
  const executable = explicit?.startsWith(".") ? packagePath(packageRoot, explicit) : explicit;
  const runtime = await resolveLanguageRuntime({ language, ...environment, executable, layout, env, run, download });
  env = { ...env, ...runtime.env };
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
  const lock = packagePath(packageRoot, dependency.lockFile);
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
    mkdirSync(target, { recursive: true });
    try {
      if (language === "python") {
        const created = await run(runtime.executable, ["-m", "venv", "--without-pip", target], { env, timeoutMs: 120000 });
        if (created.code !== 0) throw new Error("Cannot create extension Python environment: " + created.stderr);
        const interpreter = join(target, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
        // Launch the selected venv explicitly so its Windows extended path is
        // retained, and expose the real pip error instead of venv's wrapper.
        const bootstrapped = await run(interpreter, ["-I", "-m", "ensurepip", "--upgrade", "--default-pip"], { env, cwd: target, timeoutMs: 120000 });
        if (bootstrapped.code !== 0) throw new Error("Cannot initialize extension Python dependencies: " + bootstrapped.stderr);
        const installed = await run(interpreter, ["-I", "-m", "pip", "install", "--require-hashes", "-r", lock], { env, cwd: packageRoot, timeoutMs: 300000 });
        if (installed.code !== 0) throw new Error("Extension dependency install failed: " + installed.stderr);
      } else {
        if (relative(packageRoot, lock) !== "package-lock.json") throw new Error("Managed Node dependencies require package-lock.json at the package root");
        const stage = join(target, "package");
        cpSync(packageRoot, stage, { recursive: true, dereference: true, filter: path => {
          const rel = relative(packageRoot, path);
          if (rel.split(sep).some(part => ["node_modules", ".git", ".pi", "__pycache__"].includes(part))) return false;
          // Reject symlink escapes before copying a package into private mutable storage.
          packagePath(packageRoot, rel || "."); return true;
        } });
        const npm = join(dirname(runtime.executable), process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
        if (!existsSync(npm)) throw new Error("Selected Node runtime does not include npm; bundle dependencies or select a full Node distribution");
        const installed = await run(runtime.executable, [npm, "ci", "--omit=dev", "--ignore-scripts"], { env, cwd: stage, timeoutMs: 300000 });
        if (installed.code !== 0) throw new Error("Extension dependency install failed: " + installed.stderr);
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
export async function resolveSearchRuntime({ tool, layout, env = process.env, run = executeProcess, download = fetchDistribution }) {
  if (!["rg", "fd"].includes(tool)) throw new Error("Unsupported search executable: " + tool);
  const filename = tool + (process.platform === "win32" ? ".exe" : "");
  const destination = join(layout.runtime, "tools", "bin", filename);
  const probe = async candidate => { try { return (await run(candidate, ["--version"], { env, timeoutMs: 10000 })).code === 0; } catch { return false; } };
  for (const candidate of [destination, join(layout.root, "resources", "tools", process.platform, "bin", filename),
    ...(env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).flatMap(entry => [filename, ...(tool === "fd" && process.platform !== "win32" ? ["fdfind"] : [])].map(binary => join(entry, binary)))]) {
    if (existsSync(candidate) && await probe(candidate)) return candidate;
  }
  return withRuntimeLock(destination, async () => {
    if (existsSync(destination) && await probe(destination)) return destination;
    if (existsSync(destination)) throw new Error("Managed search executable is corrupt: " + destination);
    const repository = tool === "rg" ? "BurntSushi/ripgrep" : "sharkdp/fd";
    const response = await download(`https://api.github.com/repos/${repository}/releases/latest`);
    if (!response.ok) throw new Error(`Cannot resolve ${tool} release (${response.status})`);
    const release = await response.json();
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
      renameSync(binary, destination); return destination;
    } finally { rmSync(stage, { recursive: true, force: true }); }
  });
}
