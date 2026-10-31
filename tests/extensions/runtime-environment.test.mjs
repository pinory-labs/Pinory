import test from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve, toNamespacedPath } from "node:path";
import { verificationTemp, isolatedEnvironment } from "../verification/context.mjs";
import { ensureRuntimeLayout, resolveRuntimeCandidates, resolveRuntimeInstallation, resolveRuntimeLayout, resolveVersionedRuntimeDirectory, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { executeProcess, installRuntimeDistribution, prepareExtensionEnvironment, resolveDependencyLockFile, resolveLanguageRuntime, resolveSearchRuntime, runtimeExecutablePath,
  runtimeExecutableTarget, runtimeInstallationDirectory, runtimeVersions, versionMatches, withRuntimeLock } from "../../resources/extension-runtime/runtime-manager.mjs";

const temporary = mkdtempSync(join(verificationTemp(), "extension-environments-"));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const installation = resolve(import.meta.dirname, "../..");

test("extension dependency locks select the execution platform before the common lock", () => {
  const locks = { default: "requirements.lock", "linux-x64": "requirements-linux-x64.lock" };
  assert.equal(resolveDependencyLockFile(locks, "linux", "x64"), "requirements-linux-x64.lock");
  assert.equal(resolveDependencyLockFile(locks, "win32", "x64"), "requirements.lock");
  assert.throws(() => resolveDependencyLockFile({ "win32-x64": "requirements-win.lock" }, "linux", "x64"), /linux-x64/);
});

test("declared subprocess runtimes are resolved by Pinory and exposed to the parent process", async () => {
  const packageRoot = join(temporary, "subprocess-package");
  const dataRoot = join(temporary, "subprocess-data"), layout = { runtime: join(temporary, "subprocess-runtime") };
  mkdirSync(packageRoot, { recursive: true });
  const python = runtimeExecutablePath(layout, "python", "3.12.10");
  mkdirSync(dirname(python), { recursive: true });
  writeFileSync(python, "managed Python fixture");
  writeFileSync(join(dirname(python), ".pinory-runtime.json"), JSON.stringify({ language: "python", version: "3.12.10",
    platform: process.platform, arch: process.arch, executable: process.platform === "win32" ? "python.exe" : "bin/python3" }));
  writeFileSync(join(packageRoot, "requirements.lock"), "fixture==1.0 --hash=sha256:" + "a".repeat(64) + "\n");
  const calls = [];
  const run = async (executable, args) => {
    calls.push([executable, ...args]);
    if (executable === python && args[0] === "-m" && args[1] === "venv") {
      const venv = args.at(-1);
      const bin = join(venv, process.platform === "win32" ? "Scripts" : "bin");
      mkdirSync(bin, { recursive: true });
      const interpreter = join(bin, process.platform === "win32" ? "python.exe" : "python");
      copyFileSync(process.execPath, interpreter);
      if (process.platform !== "win32") chmodSync(interpreter, 0o755);
    }
    const stdout = executable === process.execPath ? "v24.22.1"
      : executable === python || executable.startsWith(dataRoot) ? "Python 3.12.10" : "";
    return { code: 0, stdout, stderr: "" };
  };
  const prepared = await prepareExtensionEnvironment({
    environment: { language: "node", executable: process.execPath, subprocesses: {
      python: { language: "python", version: "~3.12", dependencies: { lockFiles: { default: "requirements.lock" } } }
    } },
    command: "node", packageRoot, dataRoot, layout, env: {}, run, allowDependencyInstall: true
  });
  assert.equal(prepared.executable, process.execPath);
  assert.ok(prepared.env.PINORY_PYTHON.startsWith(toNamespacedPath(join(dataRoot, "dependencies", "python"))));
  assert.ok(prepared.env.PINORY_PYTHON.endsWith(process.platform === "win32" ? "Scripts\\python.exe" : "/bin/python"));
  assert.equal(calls.some(call => call[0] === python && call[1] === "--version"), true);
  assert.equal(calls.some(call => call[0].startsWith(toNamespacedPath(join(dataRoot, "dependencies", "python")))
    && call[1] === "-I" && call[2] === "-m" && call[3] === "pip"), true);
  const childEnvironment = JSON.parse(execFileSync(process.execPath,
    ["-e", "process.stdout.write(JSON.stringify({python:process.env.PINORY_PYTHON,path:process.env.PATH}))"],
    { env: prepared.env, encoding: "utf8" }));
  assert.equal(childEnvironment.python, prepared.env.PINORY_PYTHON);
  assert.equal(execFileSync(childEnvironment.python, ["-e", "process.stdout.write('selected-runtime-child')"],
    { env: prepared.env, encoding: "utf8" }), "selected-runtime-child");
});

test("dependency installation reports the failing stage and preserves container DNS failures", async () => {
  const packageRoot = join(temporary, "dns-failure-package");
  const dataRoot = join(temporary, "dns-failure-data"), layout = { runtime: join(temporary, "dns-failure-runtime") };
  mkdirSync(packageRoot, { recursive: true });
  const python = runtimeExecutablePath(layout, "python", "3.12.10");
  mkdirSync(dirname(python), { recursive: true });
  writeFileSync(python, "managed Python fixture");
  writeFileSync(join(dirname(python), ".pinory-runtime.json"), JSON.stringify({ language: "python", version: "3.12.10",
    platform: process.platform, arch: process.arch, executable: process.platform === "win32" ? "python.exe" : "bin/python3" }));
  writeFileSync(join(packageRoot, "requirements.lock"), "fixture==1.0 --hash=sha256:" + "a".repeat(64) + "\n");
  const run = async (executable, args) => {
    if (executable === python && args[0] === "-m" && args[1] === "venv") {
      const interpreter = join(args.at(-1), process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
      mkdirSync(dirname(interpreter), { recursive: true }); writeFileSync(interpreter, "venv Python fixture");
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args.includes("ensurepip")) return { code: 0, stdout: "", stderr: "" };
    if (args.includes("pip")) return { code: 1, stdout: "", stderr: "Temporary failure in name resolution" };
    return { code: 0, stdout: "Python 3.12.10", stderr: "" };
  };
  await assert.rejects(prepareExtensionEnvironment({ environment: { language: "python", version: "~3.12",
    dependencies: { lockFiles: { default: "requirements.lock" } } }, command: "python", packageRoot, dataRoot, layout,
    env: {}, run, allowDependencyInstall: true }), error => {
      assert.equal(error.code, "EXTENSION_DEPENDENCY_INSTALL_FAILED");
      assert.equal(error.stage, "dependency-install");
      assert.equal(error.networkRequired, true);
      assert.match(error.message, /Temporary failure in name resolution/);
      return true;
    });
});

test("external userdata owns generated state and public PATH excludes private extension interpreters", () => {
  const layout = resolveRuntimeLayout(installation, { PINORY_HOME: join(temporary, "external") });
  const env = runtimeEnvironment(layout, { PATH: "" });
  assert.equal(env.PI_CODING_AGENT_DIR, join(layout.home, ".pi"));
  assert.equal(env.TMPDIR, join(layout.runtimeHome, "Temp"));
  assert.equal(env.PIP_CACHE_DIR, join(layout.cache, "pip-cache"));
  assert.equal(layout.runtime, join(installation, "runtime"));
  assert.equal(env.PI_OFFLINE, "1");
  assert.ok(!env.PATH.includes("resources/extensions"));
  assert.ok(!env.PATH.split(delimiter).includes(join(layout.agent, "bin")));
});

test("mapped runtime environments use the Runner OS path rules and put its Node first", () => {
  const layout = { root: "/pinory", home: "/data", agent: "/data/.pi", runtime: "/pinory/runtime",
    runtimeHome: "/tmp/pinory", cache: "/tmp/pinory/cache", state: "/tmp/pinory/.pi", logs: "/tmp/pinory/logs" };
  const env = runtimeEnvironment(layout, { PATH: "/usr/local/bin:/usr/bin:/bin" }, {
    platform: "linux", arch: "x64", executable: "/pinory/runtime/node/22.21.1/linux-x64/bin/node"
  });
  assert.ok(env.PATH.startsWith("/pinory/runtime/node/22.21.1/linux-x64/bin:"));
  assert.ok(env.PATH.includes("/pinory/runtime/commands"));
  assert.ok(!env.PATH.includes(";"));
  assert.equal(env.HOME, "/tmp/pinory");
  assert.equal(env.PIP_CACHE_DIR, "/tmp/pinory/cache/pip-cache");
});

test("runtime dispatch bootstraps with the current Node and never shadows it with a recursive shell shim", () => {
  const layout = resolveRuntimeLayout(installation, { PINORY_HOME: join(temporary, "bootstrap-home"), PINORY_RUNTIME_DIR: join(temporary, "bootstrap-runtime") });
  ensureRuntimeLayout(layout);
  const env = runtimeEnvironment(layout, { PATH: "" });
  assert.ok(env.PATH.split(delimiter).includes(dirname(process.execPath)));
  assert.equal(existsSync(join(layout.runtime, "commands", "node")), false);
  assert.equal(existsSync(join(layout.runtime, "commands", "node.cmd")), false);
  assert.equal(existsSync(join(layout.runtime, "commands", "pinory-runtime")), true);
  assert.equal(existsSync(join(layout.runtime, "commands", "runtime-environment.mjs")), true);
});

test("portable selection validates execution/version; an invalid explicit executable never silently falls back", async () => {
  const layout = resolveRuntimeLayout(installation, { PINORY_RUNTIME_DIR: join(temporary, "portable-runtime") });
  const portableExecutable = join(layout.runtime, "node", "22.21.1", `${process.platform}-${process.arch}`, ...(process.platform === "win32" ? ["node.exe"] : ["bin", "node"]));
  mkdirSync(resolve(portableExecutable, ".."), { recursive: true });
  copyFileSync(process.execPath, portableExecutable);
  writeFileSync(join(dirname(portableExecutable), ".pinory-runtime.json"), JSON.stringify({ language: "node", version: "22.21.1",
    platform: process.platform, arch: process.arch, executable: process.platform === "win32" ? "node.exe" : "bin/node" }));
  const env = isolatedEnvironment(join(temporary, "selection"));
  const portable = await resolveLanguageRuntime({ language: "node", version: ">=22.21.1", layout, env });
  assert.equal(portable.source, "portable");
  await assert.rejects(resolveLanguageRuntime({ language: "node", executable: join(temporary, "missing.exe"), layout, env }), /Configured node executable/);
  await assert.rejects(resolveLanguageRuntime({ language: "node", version: ">=22.21.1", layout: { ...layout, runtime: join(temporary, "empty-runtime") },
    env: { ...env, PATH: resolve(process.execPath, "..") }, allowInstall: true, download: async () => { throw new Error("Managed download required"); } }), /Managed download required/);
});

test("Bash lookup selects the highest version for the matching operating system and architecture", () => {
  const runtime = join(temporary, "runtime-catalog");
  for (const [version, platform, arch] of [["5.3.18", "win32", "x64"], ["5.3.20", "win32", "x64"], ["5.3.21", "linux", "x64"]]) {
    const directory = join(runtime, "bash", version, `${platform}-${arch}`);
    mkdirSync(join(directory, "usr", "bin"), { recursive: true });
    writeFileSync(join(directory, "usr", "bin", "bash.exe"), "fixture");
    writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "bash", version, platform, arch, executable: "usr/bin/bash.exe" }));
  }
  assert.equal(resolveVersionedRuntimeDirectory(runtime, "bash", "win32", "x64"), join(runtime, "bash", "5.3.20", "win32-x64"));
  assert.equal(resolveRuntimeInstallation(runtime, "bash", "win32", "x64")?.executable, join(runtime, "bash", "5.3.20", "win32-x64", "usr", "bin", "bash.exe"));
  assert.deepEqual(resolveRuntimeCandidates(runtime, "bash", "win32", "x64").map(item => item.version), ["5.3.20", "5.3.18"]);
  assert.equal(versionMatches("5.3.20"), true);
  assert.equal(resolveVersionedRuntimeDirectory(runtime, "bash", "darwin", "arm64"), undefined);
});

test("Node chooses the highest installed version, constrained by an explicit version range", async () => {
  const layout = { runtime: join(temporary, "node-version-selection") };
  for (const version of ["22.21.1", "24.1.0"]) {
    const executable = runtimeExecutablePath(layout, "node", version);
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, version);
    writeFileSync(join(dirname(executable), ".pinory-runtime.json"), JSON.stringify({ language: "node", version, platform: process.platform,
      arch: process.arch, executable: process.platform === "win32" ? "node.exe" : "bin/node" }));
  }
  const run = async candidate => ({ code: 0, stdout: "v" + readFileSync(candidate, "utf8"), stderr: "" });
  const latest = await resolveLanguageRuntime({ language: "node", layout, env: {}, run });
  const constrained = await resolveLanguageRuntime({ language: "node", version: "^22", layout, env: {}, run });
  assert.equal(resolveRuntimeInstallation(layout.runtime, "node")?.version, "24.1.0");
  assert.equal(latest.version, "24.1.0");
  assert.equal(constrained.version, "22.21.1");
});

test("search tools select the installed version and platform directory, never the old flat tools/bin path", async () => {
  const layout = { root: temporary, runtime: join(temporary, "search-runtime") };
  const selected = join(layout.runtime, "tools", "rg", "15.2.0", `${process.platform}-${process.arch}`, process.platform === "win32" ? "rg.exe" : "rg");
  const obsolete = join(layout.runtime, "tools", "bin", process.platform === "win32" ? "rg.exe" : "rg");
  mkdirSync(dirname(selected), { recursive: true });
  mkdirSync(dirname(obsolete), { recursive: true });
  writeFileSync(selected, "managed");
  writeFileSync(join(dirname(selected), ".pinory-runtime.json"), JSON.stringify({ language: "rg", version: "15.2.0", platform: process.platform,
    arch: process.arch, executable: process.platform === "win32" ? "rg.exe" : "rg" }));
  writeFileSync(obsolete, "obsolete");
  const resolved = await resolveSearchRuntime({ tool: "rg", layout, env: { PATH: "" }, run: async candidate => ({
    code: candidate === selected ? 0 : 1, stdout: "ripgrep 15.2.0", stderr: ""
  }) });
  assert.equal(resolved, selected);
});

test("managed environments are organized by language, version, operating system, and architecture", () => {
  const layout = { runtime: join(temporary, "organized-runtime") };
  assert.equal(runtimeInstallationDirectory(layout, "node", "22.21.1", "linux", "x64"),
    join(layout.runtime, "node", "22.21.1", "linux-x64"));
  assert.equal(runtimeExecutablePath(layout, "python", "3.12.15", "win32", "arm64"),
    join(layout.runtime, "python", "3.12.15", "win32-arm64", "python.exe"));
  assert.equal(runtimeExecutableTarget("node", "22.21.1", "linux", "x64"), "/pinory/runtime/node/22.21.1/linux-x64/bin/node");
});

test("a Linux runtime can be installed into its platform directory from a Windows host", async () => {
  const layout = { runtime: join(temporary, "cross-platform-runtime") };
  const version = "22.21.1", rootName = `node-v${version}-linux-x64`, archiveName = rootName + ".tar.xz";
  const bytes = Buffer.from("verified linux node archive"), digest = createHash("sha256").update(bytes).digest("hex");
  const run = async (executable, args) => {
    if (executable !== "tar") return { code: 1, stdout: "", stderr: "unexpected command" };
    if (args[0] === "-tf") return { code: 0, stdout: `${rootName}/bin/node\n`, stderr: "" };
    mkdirSync(join(args.at(-1), rootName, "bin"), { recursive: true });
    writeFileSync(join(args.at(-1), rootName, "bin", "node"), "linux executable");
    return { code: 0, stdout: "", stderr: "" };
  };
  const download = async url => new Response(url.endsWith("SHASUMS256.txt")
    ? `${digest}  ${archiveName}\n` : bytes);
  const executable = await installRuntimeDistribution({ language: "node", version, platform: "linux", arch: "x64", layout, run, download });
  assert.equal(executable, join(layout.runtime, "node", version, "linux-x64", "bin", "node"));
  assert.equal(readFileSync(join(dirname(executable), "..", ".pinory-runtime.json"), "utf8"), JSON.stringify({ language: "node", version, platform: "linux", arch: "x64", executable: "bin/node" }) + "\n");
  assert.deepEqual(readdirSync(join(layout.runtime, "node", version)), ["linux-x64"]);
});

test("Windows unpacks Linux Node XZ archives with the managed Python runtime when tar lacks XZ support", async t => {
  if (process.platform !== "win32") return t.skip("Windows archive handling");
  const layout = { home: join(temporary, "ignored-runtime-staging"), runtime: join(temporary, "cross-platform-xz-runtime") };
  mkdirSync(layout.home, { recursive: true });
  const python = join(layout.runtime, "python", "3.12.10", "win32-x64", "python.exe");
  mkdirSync(dirname(python), { recursive: true });
  writeFileSync(python, "managed Python fixture");
  writeFileSync(join(dirname(python), ".pinory-runtime.json"), JSON.stringify({ language: "python", version: "3.12.10",
    platform: "win32", arch: "x64", executable: "python.exe" }));
  const version = "22.21.1", rootName = `node-v${version}-linux-x64`, archiveName = rootName + ".tar.xz";
  const bytes = Buffer.from("verified linux node archive"), digest = createHash("sha256").update(bytes).digest("hex");
  let pythonScript = "";
  let archivePath = "";
  let pythonTarMode = "";
  const run = async (executable, args) => {
    if (executable === "tar" && args[0] === "-tf") return { code: 1, stdout: "", stderr: "Unsupported compression" };
    if (executable === python && args[0] === "-c") {
      pythonScript = args[1];
      archivePath = args[2];
      pythonTarMode = args[args.length - 1];
      mkdirSync(join(args[3], rootName, "bin"), { recursive: true });
      writeFileSync(join(args[3], rootName, "bin", "node"), "linux executable");
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected command" };
  };
  const download = async url => new Response(url.endsWith("SHASUMS256.txt")
    ? `${digest}  ${archiveName}\n` : bytes);
  const executable = await installRuntimeDistribution({ language: "node", version, platform: "linux", arch: "x64", layout, run, download });
  assert.equal(executable, join(layout.runtime, "node", version, "linux-x64", "bin", "node"));
  assert.match(pythonScript, /filter="data"/);
  assert.equal(pythonTarMode, "r:xz");
  assert.ok(archivePath.startsWith(layout.home), "Windows staging stays outside the Vite watched runtime tree");
  assert.equal(existsSync(executable), true);
});

test("Windows uses managed Python when tar cannot restore links from a Linux Python gzip archive", async t => {
  if (process.platform !== "win32") return t.skip("Windows archive handling");
  const layout = { home: join(temporary, "python-gzip-staging"), runtime: join(temporary, "cross-platform-python-gzip") };
  mkdirSync(layout.home, { recursive: true });
  const python = join(layout.runtime, "python", "3.12.10", "win32-x64", "python.exe");
  mkdirSync(dirname(python), { recursive: true });
  writeFileSync(python, "managed Python fixture");
  writeFileSync(join(dirname(python), ".pinory-runtime.json"), JSON.stringify({ language: "python", version: "3.12.10",
    platform: "win32", arch: "x64", executable: "python.exe" }));
  const version = "3.12.15", name = `cpython-${version}+20261013-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz`;
  const bytes = Buffer.from("verified linux Python archive"), digest = createHash("sha256").update(bytes).digest("hex");
  let pythonScript = "";
  let pythonTarMode = "";
  const assetUrl = `https://github.com/astral-sh/python-build-standalone/releases/download/20261013/${name}`;
  const run = async (executable, args) => {
    if (executable === "tar" && args[0] === "-tf") return { code: 0, stdout: "python/bin/python3\n", stderr: "" };
    if (executable === "tar" && args[0] === "-xf") return { code: 1, stdout: "", stderr: "Cannot create archive symlink" };
    if (executable === python && args[0] === "-c") {
      pythonScript = args[1];
      pythonTarMode = args[args.length - 1];
      mkdirSync(join(args[3], "python", "bin"), { recursive: true });
      writeFileSync(join(args[3], "python", "bin", "python3"), "linux executable");
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected command" };
  };
  const apiUrl = "https://api.github.com/repos/astral-sh/python-build-standalone/releases/tags/20261013";
  const download = async url => url === apiUrl ? new Response(JSON.stringify({ assets: [{ name, browser_download_url: assetUrl, digest: `sha256:${digest}` }] })) : new Response(bytes);
  const executable = await installRuntimeDistribution({ language: "python", version, platform: "linux", arch: "x64", layout, run, download });
  assert.equal(executable, join(layout.runtime, "python", version, "linux-x64", "bin", "python3"));
  assert.match(pythonScript, /filter="data"/);
  assert.equal(pythonTarMode, "r:gz");
  assert.equal(existsSync(executable), true);
});

test("image-provided Node is not selected as an extension runtime", async () => {
  const layout = { runtime: join(temporary, "image-runtime") };
  await assert.rejects(resolveLanguageRuntime({ language: "node", version: ">=22", layout, env: { PATH: "" },
    run: async () => ({ code: 0, stdout: "v24.1.0", stderr: "" }) }), error => {
    assert.equal(error.code, "RUNTIME_INSTALLATION_REQUIRED");
    assert.equal(error.directory, "node/22.21.1");
    return true;
  });
  assert.equal(existsSync(layout.runtime), false);
});

test("missing extension dependencies request authorization before package-manager writes or network access", async () => {
  const root = join(temporary, "dependency-authorization");
  const pkg = join(root, "package"), data = join(root, "data");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "requirements.lock"), "fixture==1.0 --hash=sha256:" + "a".repeat(64) + "\n");
  const layout = { runtime: join(root, "runtime") };
  let commands = 0;
  await assert.rejects(prepareExtensionEnvironment({
    environment: { language: "python", executable: process.execPath, dependencies: { lockFiles: { default: "requirements.lock" } } },
    command: "python", packageRoot: pkg, dataRoot: data, layout, env: {},
    run: async () => { commands++; return { code: 0, stdout: "v22.21.1", stderr: "" }; }
  }), error => error.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED");
  assert.equal(commands, 1, "runtime probing is permitted, but pip is not started");
  assert.equal(readdirSync(join(data, "dependencies", "python")).length, 0);
});

test("Agent shell Python and App/plugin preparation execute the same shared interpreter and preserve stdin and exit status", async () => {
  const layout = resolveRuntimeLayout(installation, { PINORY_HOME: join(temporary, "shell-home"), PINORY_RUNTIME_DIR: join(temporary, "shared-runtime") });
  mkdirSync(layout.runtime, { recursive: true });
  const original = resolveRuntimeLayout(installation);
  for (const language of ["python", "node"]) symlinkSync(join(original.runtime, language), join(layout.runtime, language), "junction");
  ensureRuntimeLayout(layout);
  const env = runtimeEnvironment(layout, process.env);
  const prepared = await prepareExtensionEnvironment({ command: "python3", args: [], packageRoot: temporary, layout, env });
  const shell = process.platform === "win32" ? process.env.ComSpec : "/bin/sh";
  const script = join(temporary, "shared worker.py");
  writeFileSync(script, "import sys;print(sys.executable);print(sys.stdin.read());sys.exit(7)");
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(shell, process.platform === "win32" ? ["/d", "/c", `python3 "${script}"`] : ["-c", `python3 '${script}'`], {
    env, input: "shared runtime input", encoding: "utf8", timeout: 30000, windowsHide: true, windowsVerbatimArguments: true
  });
  assert.equal(run.status, 7, run.stderr);
  const [interpreter, input] = run.stdout.trim().split(/\r?\n/);
  assert.equal(realpathSync(interpreter), realpathSync(prepared.executable));
  assert.equal(input, "shared runtime input");
  const pip = spawnSync(shell, process.platform === "win32" ? ["/d", "/c", "pip3 --version"] : ["-c", "pip3 --version"], { env, encoding: "utf8", timeout: 30000, windowsHide: true });
  assert.equal(pip.status, 0, pip.stderr);
  assert.match(pip.stdout, /python 3\.12/);
});

test("checksum failure leaves no managed interpreter, lock, or staging directory", async () => {
  const layout = resolveRuntimeLayout(installation, { PINORY_RUNTIME_DIR: join(temporary, "bad-download") });
  const root = `node-v22.21.1-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
  const archive = root + (process.platform === "win32" ? ".zip" : ".tar.xz");
  const download = async url => new Response(url.endsWith("SHASUMS256.txt") ? `${"0".repeat(64)}  ${archive}\n` : "corrupt archive");
  await assert.rejects(resolveLanguageRuntime({ language: "node", layout, env: { PATH: "" }, download, allowInstall: true }), /checksum mismatch/i);
  assert.deepEqual(readdirSync(join(layout.runtime, "node")), []);
});

test("missing runtimes fail without downloads, locks or runtime writes in use-only mode", async () => {
  for (const language of ["node", "python", "go", "rust", "custom-language"]) {
    const layout = { runtime: join(temporary, "read-only-" + language) };
    let downloads = 0;
    await assert.rejects(resolveLanguageRuntime({ language, layout, env: { PATH: "" }, download: async () => { downloads++; throw new Error("unexpected download"); } }),
      error => error.code === "RUNTIME_INSTALLATION_REQUIRED" && error.directory === (["node", "python"].includes(language)
        ? `${language}/${runtimeVersions[language]}` : language));
    assert.equal(downloads, 0);
    assert.equal(existsSync(layout.runtime), false);
  }
});

test("concurrent preparations share one operation and release their lock", async () => {
  const target = join(temporary, "concurrent", "runtime");
  let executions = 0;
  const action = async () => { executions++; await new Promise(done => setTimeout(done, 25)); return 42; };
  assert.deepEqual(await Promise.all([withRuntimeLock(target, action), withRuntimeLock(target, action)]), [42, 42]);
  assert.equal(executions, 1);
  assert.deepEqual(readdirSync(join(temporary, "concurrent")), []);
});

test("two Node extensions execute conflicting private dependency versions without modifying their packages", async () => {
  const env = isolatedEnvironment(join(temporary, "node-home"));
  const layout = resolveRuntimeLayout(installation, env);
  const execute = async version => {
    const pkg = join(temporary, `node-package-${version}`), data = join(temporary, `node-data-${version}`);
    mkdirSync(join(pkg, "vendor"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", type: "module", dependencies: { "isolation-value": "file:vendor" } }));
    writeFileSync(join(pkg, "vendor/package.json"), JSON.stringify({ name: "isolation-value", version, type: "module", exports: "./index.mjs" }));
    writeFileSync(join(pkg, "vendor/index.mjs"), `export default ${JSON.stringify(version)};`);
    writeFileSync(join(pkg, "main.mjs"), 'import value from "isolation-value"; process.stdout.write(value);');
    writeFileSync(join(pkg, "package-lock.json"), JSON.stringify({ name: "fixture", version: "1.0.0", lockfileVersion: 3, packages: {
      "": { name: "fixture", version: "1.0.0", dependencies: { "isolation-value": "file:vendor" } },
      "node_modules/isolation-value": { resolved: "vendor", link: true }, "vendor": { name: "isolation-value", version }
    } }));
    const options = { environment: { language: "node", version: ">=22.21.1", dependencies: { lockFiles: { default: "package-lock.json" } } }, command: "node", args: ["./main.mjs"], packageRoot: pkg, dataRoot: data, layout, env, allowDependencyInstall: true };
    const prepared = await prepareExtensionEnvironment(options);
    const result = await executeProcess(prepared.executable, prepared.args, prepared);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, version);
    assert.ok(prepared.cwd.startsWith(data));
    assert.ok(!readdirSync(pkg).includes("node_modules"));
    assert.equal((await prepareExtensionEnvironment(options)).cwd, prepared.cwd);
    return prepared.cwd;
  };
  assert.notEqual(await execute("1.0.0"), await execute("2.0.0"));
});

test("two Python extensions install hash-locked wheels into separate environments", async () => {
  const env = isolatedEnvironment(join(temporary, "python-home"));
  const layout = resolveRuntimeLayout(installation, env);
  const interpreter = (await resolveLanguageRuntime({ language: "python", version: "3.12", layout, env })).executable;
  for (const version of ["1.0.0", "2.0.0"]) {
    const pkg = join(temporary, `python-package-${version}`), base = join(temporary, `python-data-${version}`);
    const data = process.platform === "win32" ? join(base, "nested-" + "x".repeat(Math.max(1, 180 - base.length))) : base;
    const wheelhouse = join(pkg, "vendor", `${process.platform}-${process.arch}`);
    mkdirSync(wheelhouse, { recursive: true });
    const wheel = join(wheelhouse, `isolation_value-${version}-py3-none-any.whl`);
    const created = await executeProcess(interpreter, ["-c", `import sys,zipfile\np,v=sys.argv[1:]\nd='isolation_value-'+v+'.dist-info/'\nwith zipfile.ZipFile(p,'w') as z:\n z.writestr('isolation_value.py','value = '+repr(v))\n z.writestr(d+'METADATA','Metadata-Version: 2.1\\nName: isolation-value\\nVersion: '+v+'\\n')\n z.writestr(d+'WHEEL','Wheel-Version: 1.0\\nGenerator: fixture\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')\n z.writestr(d+'RECORD','')`, wheel, version], { env });
    assert.equal(created.code, 0, created.stderr);
    const sha = createHash("sha256").update(readFileSync(wheel)).digest("hex");
    writeFileSync(join(pkg, "requirements.lock"), `isolation-value==${version} --hash=sha256:${sha}\n`);
    const options = { environment: { language: "python", version: "3.12", dependencies: { lockFiles: { default: "requirements.lock" } } },
      command: "python", args: ["-c", "from isolation_value import value; print(value,end='')"], packageRoot: pkg, dataRoot: data, layout, env };
    await assert.rejects(prepareExtensionEnvironment(options), error => error.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED"
      && error.networkRequired === false, "a packaged wheelhouse must not request network authorization");
    const prepared = await prepareExtensionEnvironment({ ...options, allowDependencyInstall: true });
    const result = await executeProcess(prepared.executable, prepared.args, prepared);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, version);
    assert.ok(realpathSync.native(prepared.executable).startsWith(realpathSync.native(data)));
    assert.ok(!readdirSync(pkg).includes("__pycache__"));
  }
});
