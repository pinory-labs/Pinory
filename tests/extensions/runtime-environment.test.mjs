import test from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, dirname, isAbsolute, join, relative, resolve, toNamespacedPath } from "node:path";
import { verificationTemp, isolatedEnvironment } from "../verification/context.mjs";
import { ensureRuntimeLayout, resolveRuntimeCandidates, resolveRuntimeInstallation, resolveRuntimeLayout, resolveVersionedRuntimeDirectory, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { dependencyPlatformKey } from "../../resources/extension-runtime/dependency-layout.mjs";
import { executeProcess, fetchRuntimeDistribution, installRuntimeDistribution, prepareExtensionEnvironment, recoverInterruptedDependencies, resolveDependencyLockFile, resolveLanguageRuntime, resolveSearchRuntime, runtimeExecutablePath, runtimeProxyEnvironment,
  runtimeExecutableTarget, runtimeInstallationDirectory, runtimeVersions, versionMatches, withRuntimeLock } from "../../resources/extension-runtime/runtime-manager.mjs";

const temporary = mkdtempSync(join(verificationTemp(), "extension-environments-"));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const installation = resolve(import.meta.dirname, "../..");

test("abandoned installs restore only a committed tree and never disturb a live install or a linked store", async () => {
  const root = join(temporary, "interrupted"), platform = join(root, dependencyPlatformKey());
  const python = join(platform, "python"), node = join(platform, "node");
  const child = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { withFilesystemLock } from '${new URL("../../resources/extension-runtime/runtime-lock.mjs", import.meta.url).href}';
    const target = process.argv[1];
    await withFilesystemLock(target, async () => {
      mkdirSync(join(target, '.install'), {recursive: true});
      writeFileSync(join(target, '.install', 'partial'), 'download');
      process.exit(17);
    });
  `;
  const crash = target => assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e", child, target]), { status: 17 });
  crash(python);
  const deadOwner = readFileSync(join(python + ".lock", "owner.json"));
  mkdirSync(python + ".previous");
  writeFileSync(join(python + ".previous", ".ready"), "previous");
  mkdirSync(join(node, ".install"), { recursive: true });
  mkdirSync(node + ".lock");
  writeFileSync(join(node + ".lock", "owner.json"), JSON.stringify({ pid: process.pid }));
  await recoverInterruptedDependencies(root);
  assert.equal(readFileSync(join(python, ".ready"), "utf8"), "previous");
  assert.equal(existsSync(join(node, ".install")), true);
  assert.equal(existsSync(node + ".lock"), true);
  assert.equal(existsSync(python + ".lock"), false);
  assert.equal(existsSync(python + ".previous"), false);
  rmSync(node + ".lock", { recursive: true });
  await recoverInterruptedDependencies(root);
  assert.equal(existsSync(node), false);
  mkdirSync(join(node, "command.previous"), { recursive: true });
  writeFileSync(join(node, ".ready"), "dependencies");
  writeFileSync(join(node, "command.previous", ".ready"), "previous source");
  mkdirSync(join(node, "command", ".install"), { recursive: true });
  mkdirSync(node + ".lock");
  writeFileSync(join(node + ".lock", "owner.json"), deadOwner);
  await recoverInterruptedDependencies(root);
  assert.equal(readFileSync(join(node, "command", ".ready"), "utf8"), "previous source");
  assert.equal(existsSync(join(node, "command.previous")), false);
  rmSync(node, { recursive: true });
  const other = join(temporary, "not-install-data");
  mkdirSync(join(other, ".install"), { recursive: true });
  symlinkSync(other, node, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(recoverInterruptedDependencies(root), /Invalid dependency/);
  assert.ok(existsSync(join(other, ".install")));
});

test("a crashed runtime installer loses its staging tree only when the same target is locked again", async () => {
  const target = join(temporary, "runtime-crash", "platform");
  const script = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { withRuntimeLock } from '${new URL("../../resources/extension-runtime/runtime-manager.mjs", import.meta.url).href}';
    await withRuntimeLock(process.argv[1], async stage => {
      mkdirSync(stage);
      writeFileSync(join(stage, 'partial.zip'), 'download');
      process.exit(17);
    });
  `;
  assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e", script, target]), { status: 17 });
  await withRuntimeLock(target + "-other", async () => assert.ok(existsSync(join(target + ".lock", "stage", "partial.zip"))));
  await withRuntimeLock(target, async stage => assert.equal(existsSync(stage), false));
  assert.equal(existsSync(target + ".lock"), false);
});

test("extension dependency locks select the execution platform before the common lock", () => {
  const locks = { default: "requirements.lock", "linux-x64": "requirements-linux-x64.lock" };
  assert.equal(resolveDependencyLockFile(locks, "linux", "x64"), "requirements-linux-x64.lock");
  assert.equal(resolveDependencyLockFile(locks, "win32", "x64"), "requirements.lock");
  assert.throws(() => resolveDependencyLockFile({ "win32-x64": "requirements-win.lock" }, "linux", "x64"), /linux-x64/);
});

test("verified runtime downloads use only the explicitly supplied proxy settings", async () => {
  let requestLine = "";
  const proxy = createServer(socket => {
    let header = "";
    socket.on("data", chunk => {
      header += chunk.toString();
      if (!header.includes("\r\n\r\n")) return;
      requestLine = header.split("\r\n", 1)[0] ?? "";
      socket.end("HTTP/1.1 502 Proxy Fixture\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    });
  });
  await new Promise((resolveListen, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolveListen);
  });
  const address = proxy.address();
  assert.ok(address && typeof address !== "string");
  try {
    await assert.rejects(fetchRuntimeDistribution("https://runtime-source.invalid/archive.tar.gz", {
      signal: AbortSignal.timeout(5000),
    }, { https_proxy: `http://127.0.0.1:${address.port}`, NO_PROXY: "" }), /fetch failed/i);
    assert.equal(requestLine, "CONNECT runtime-source.invalid:443 HTTP/1.1");
  } finally {
    proxy.close();
  }
});

test("runtime preparation forwards only proxy variables and never adds them to extension process env", async () => {
  assert.deepEqual(runtimeProxyEnvironment({
    HTTPS_PROXY: " http://runtime-proxy.example:8080 ", HTTP_PROXY: "", NO_PROXY: "localhost,127.0.0.1",
    OPENAI_API_KEY: "must-not-copy",
  }), {
    HTTPS_PROXY: "http://runtime-proxy.example:8080", NO_PROXY: "localhost,127.0.0.1",
  });
  const root = join(temporary, "proxy-env-isolation");
  mkdirSync(root, { recursive: true });
  const plan = await prepareExtensionEnvironment({
    command: process.execPath, args: ["-e", "process.stdout.write('ok')"], packageRoot: root,
    runtimeDownloadProxy: { HTTPS_PROXY: "http://runtime-proxy.example:8080" },
    layout: resolveRuntimeLayout(root), env: { PATH: process.env.PATH ?? "" },
  });
  assert.equal(plan.env.HTTPS_PROXY, undefined);
  assert.equal(plan.env.HTTP_PROXY, undefined);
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
  const vendor = join(packageRoot, "vendor", `${process.platform}-${process.arch}`);
  mkdirSync(vendor, {recursive:true});
  writeFileSync(join(vendor, "fixture-1.0-py3-none-any.whl"), "fixture");
  writeFileSync(join(packageRoot, "requirements.lock"), "fixture==1.0 --hash=sha256:" + createHash("sha256").update("fixture").digest("hex") + "\n");
  const calls = [];
  const run = async (executable, args) => {
    calls.push([executable, ...args]);
    if (args.at(-1)?.endsWith("wheels.json")) return { code: 0, stdout: "[[4096,7]]", stderr: "" };
    if (executable === python && args.includes("venv")) {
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
    command: "node", packageRoot, dataRoot, dependencyRoot: join(dataRoot, "dependencies"), layout, env: {}, run, allowDependencyInstall: true, offline: true
  });
  assert.equal(prepared.executable, process.execPath);
  assert.ok(prepared.env.PINORY_PYTHON.startsWith(toNamespacedPath(join(dataRoot, "dependencies", dependencyPlatformKey(), "python", "venv"))));
  assert.ok(prepared.env.PINORY_PYTHON.endsWith(process.platform === "win32" ? "Scripts\\python.exe" : "/bin/python"));
  assert.equal(calls.some(call => call[0] === python && call[1] === "--version"), true);
  assert.equal(calls.some(call => call[0].startsWith(toNamespacedPath(join(dataRoot, "dependencies", dependencyPlatformKey(), "python", "venv")))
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
    dependencies: { lockFiles: { default: "requirements.lock" } } }, command: "python", packageRoot, dataRoot, dependencyRoot: join(dataRoot, "dependencies"), layout,
    env: {}, run, allowDependencyInstall: true, download: async () => { throw new Error("Temporary failure in name resolution"); } }), error => {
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

test("cold native search installation resolves the current platform before downloading", async () => {
  const layout = { runtime: join(temporary, "cold-search") };
  for (const [tool, repo] of [["rg", "BurntSushi/ripgrep"], ["fd", "sharkdp/fd"]]) {
    const requests = [];
    await assert.rejects(resolveSearchRuntime({ tool, layout, env: { PATH: "" }, allowInstall: true,
      download: async url => { requests.push(url); return new Response(null, { status: 503 }); }
    }), /503/);
    assert.deepEqual(requests, [`https://api.github.com/repos/${repo}/releases?per_page=100`]);
  }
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
  assert.equal(dirname(archivePath), join(layout.runtime, "node", version, "linux-x64.lock", "stage"));
  assert.equal(existsSync(dirname(archivePath)), false, "releasing the target lock also removes staging");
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
  const checksumUrl = new URL("SHA256SUMS", assetUrl).href;
  const download = async url => {
    if (url === checksumUrl) return new Response(`${digest}  ${name}\n`);
    assert.equal(url, assetUrl, "Python must fetch only the official release assets");
    return new Response(bytes);
  };
  const executable = await installRuntimeDistribution({ language: "python", version, platform: "linux", arch: "x64", layout, run, download });
  assert.equal(executable, join(layout.runtime, "python", version, "linux-x64", "bin", "python3"));
  assert.match(pythonScript, /filter="data"/);
  assert.equal(pythonTarMode, "r:gz");
  assert.equal(existsSync(executable), true);
});

test("real subprocess timeouts retain their diagnostic flag after the process closes", async () => {
  const result = await executeProcess(process.execPath, ["-e", "setTimeout(()=>{}, 30000)"], { timeoutMs: 100 });
  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
});

test("an installed runtime probe failure never requests installation or download", async () => {
  const layout = { runtime: join(temporary, "failed-runtime-probe") };
  const directory = join(layout.runtime, "node", "22.21.1", process.platform + "-" + process.arch);
  const executable = process.platform === "win32" ? "node.exe" : "bin/node";
  mkdirSync(dirname(join(directory, executable)), { recursive: true });
  writeFileSync(join(directory, executable), "fixture");
  writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language: "node", version: "22.21.1",
    platform: process.platform, arch: process.arch, executable }));
  for (const failure of [
    { code: null, stdout: "", stderr: "", timedOut: true },
    { code: 1, stdout: "", stderr: "execution failed" },
    new Error("spawn EACCES")
  ]) {
    let probes = 0;
    await assert.rejects(resolveLanguageRuntime({ language: "node", version: "22", layout, env: {}, allowInstall: true,
      run: async () => { probes++; if (failure instanceof Error) throw failure; return failure; },
      download: async () => { assert.fail("an existing failed runtime must not be downloaded again"); }
    }), error => {
      assert.equal(error.code, "RUNTIME_PROBE_FAILED");
      assert.equal(error.stage, "runtime-probe");
      assert.match(error.message, failure instanceof Error ? /spawn EACCES/ : failure.timedOut ? /timed out/ : /exit 1/);
      return true;
    });
    assert.equal(probes, 1, "do not repeat probes of the same installed executable");
  }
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
    command: "python", packageRoot: pkg, dataRoot: data, dependencyRoot: join(data, "dependencies"), layout, env: {},
    run: async () => { commands++; return { code: 0, stdout: "v22.21.1", stderr: "" }; }
  }), error => error.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED");
  assert.equal(commands, 1, "runtime probing is permitted, but pip is not started");
  assert.equal(existsSync(join(data, "dependencies")), false);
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

test("failed installation retains a pre-existing writable parent and its original error", async () => {
  const layout = resolveRuntimeLayout(installation, { PINORY_RUNTIME_DIR: join(temporary, "mounted-download") });
  const parent = join(layout.runtime, "python", runtimeVersions.python);
  mkdirSync(parent, { recursive: true });
  await assert.rejects(installRuntimeDistribution({ language: "python", platform: "linux", arch: "x64", layout,
    download: async () => { throw new Error("fixture download unavailable"); }
  }), /fixture download unavailable/);
  assert.equal(existsSync(parent), true, "host-provided installation parents belong to the host");
  assert.deepEqual(readdirSync(parent), [], "locks and staging directories must be removed");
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

test("Node dependencies stay in the allocated directory outside business data", async () => {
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
    let installs = 0;
    const run = async (executable, args, settings) => {
      if (args.includes("ci")) {
        installs++;
        for (const flag of ["--no-audit", "--no-fund", "--prefer-offline"]) assert.ok(args.includes(flag));
      }
      return executeProcess(executable, args, settings);
    };
    const options = { environment: { language: "node", version: ">=22.21.1", dependencies: { lockFiles: { default: "package-lock.json" } } }, command: "node", args: ["./main.mjs"], packageRoot: pkg, dataRoot: data, dependencyRoot: data + "-dependencies", layout, env, run, allowDependencyInstall: true };
    await assert.rejects(prepareExtensionEnvironment({ ...options, layout: { ...layout, root: "/pinory" }, dependencyRoot: join(data, "elsewhere") }),
      /allocated dependency directory/);
    assert.equal(existsSync(data), false, "invalid dependency roots are rejected before creating extension data");
    const prepared = await prepareExtensionEnvironment(options);
    const result = await executeProcess(prepared.executable, prepared.args, prepared);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, version);
    assert.ok(prepared.cwd.startsWith(join(options.dependencyRoot, dependencyPlatformKey(), "node")));
    assert.ok(prepared.dependencyModulesRoot.startsWith(options.dependencyRoot));
    assert.ok(existsSync(prepared.dependencyModulesRoot));
    assert.ok(existsSync(options.dependencyRoot));
    assert.ok(!readdirSync(pkg).includes("node_modules"));
    assert.equal((await prepareExtensionEnvironment(options)).cwd, prepared.cwd);
    assert.equal(installs, 1, "a prepared environment is reused without another npm invocation");
    return prepared.cwd;
  };
  assert.notEqual(await execute("1.0.0"), await execute("2.0.0"));
});

test("mapped preparation preserves host-assigned scope and temporary paths", () => {
  const root = join(temporary, "worker-scope-paths"), pkg = join(root, "app");
  mkdirSync(pkg, { recursive: true });
  const layout = { ...resolveRuntimeLayout(root), root: "/pinory" };
  const assigned = { PINORY_PROJECT_DIR: "/workspace", PINORY_AGENT_DIR: "/task/agent",
    TEMP: join(root, "task-temp"), TMP: join(root, "task-temp"), TMPDIR: join(root, "task-temp") };
  const result = JSON.parse(execFileSync(process.execPath, [resolve(installation, "resources/extension-runtime/runtime-worker.mjs")], {
    input: JSON.stringify({ command: "node", packageRoot: pkg, layout, env: { ...process.env, ...assigned },
      environment: { language: "node", executable: process.execPath } }), encoding: "utf8", timeout: 15000
  }));
  for (const [key, value] of Object.entries(assigned)) assert.equal(result.env[key], value, key);
  assert.ok(result.preparationStages.some(item => item.stage === "runtime-layout"));
});

test("npm runs only after authorization, preserves its runtime path and keeps outputs private", async () => {
  for (const success of [true, false]) {
    const root = join(temporary, "installer-path-" + success), pkg = join(root, "app"), data = join(root, "data");
    const layout = { runtime: join(root, "runtime") }, executable = runtimeExecutablePath(layout, "node", runtimeVersions.node);
    const npm = join(dirname(executable), process.platform === "win32" ? "node_modules/npm/bin/npm-cli.js" : "../lib/node_modules/npm/bin/npm-cli.js");
    mkdirSync(pkg, { recursive: true }); mkdirSync(dirname(npm), { recursive: true });
    writeFileSync(executable, "fixture-node"); writeFileSync(npm, "fixture-installer");
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "staging-fixture", dependencies: { value: "1.0.0" } }));
    const digest = createHash("sha512").update("fixture").digest();
    writeFileSync(join(pkg, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {
      "": {dependencies:{ value: "1.0.0" }}, "node_modules/value": {version:"1.0.0",
        resolved:"https://registry.invalid/value.tgz", integrity:"sha512-" + digest.toString("base64")}
    } }));
    mkdirSync(join(pkg,"vendor","npm"), { recursive:true });
    writeFileSync(join(pkg,"vendor","npm",digest.toString("hex") + ".tgz"),"fixture");
    let selectedInstaller, installCwd, installs = 0;
    const options = { command: "node", packageRoot: pkg, dataRoot: data, dependencyRoot: join(data, "dependencies"), layout,
      environment: { language: "node", executable, dependencies: { lockFiles: { default: "package-lock.json" } } },
      run: async (_executable, args, settings) => {
        if (args.includes("--version")) return { code: 0, stdout: "v" + runtimeVersions.node, stderr: "" };
        installs++; selectedInstaller = args[0]; installCwd = settings.cwd;
        assert.equal(settings.env.NPM_CONFIG_CACHE, join(data, "dependencies", dependencyPlatformKey(), "node", ".install", "npm"));
        assert.ok(args.includes("--offline") && args.includes("--ignore-scripts"));
        assert.equal(selectedInstaller, npm); assert.equal(readFileSync(selectedInstaller, "utf8"), "fixture-installer");
        return { code: success ? 0 : 1, stdout: "", stderr: success ? "" : "installer failed" };
      } };
    await assert.rejects(prepareExtensionEnvironment(options), { code: "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED" });
    assert.equal(installs, 0);
    if (success) {
      const prepared = await prepareExtensionEnvironment({ ...options, allowDependencyInstall: true });
      assert.ok(!prepared.env.NPM_CONFIG_CACHE?.includes(".install"), "installer-only variables do not replace the business environment");
      assert.ok(relative(data, prepared.dependencyModulesRoot).startsWith("dependencies"));
      await prepareExtensionEnvironment(options);
      assert.equal(installs, 1, "a ready tree never runs npm again");
    } else await assert.rejects(prepareExtensionEnvironment({ ...options, allowDependencyInstall: true }), { code: "EXTENSION_DEPENDENCY_INSTALL_FAILED" });
    assert.equal(existsSync(selectedInstaller), true, "installation never removes runtime tools");
    assert.ok(relative(data, installCwd).startsWith("dependencies"));
    assert.equal(existsSync(dirname(installCwd)), false, "installer cache is reclaimed on success and failure");
    assert.equal(readFileSync(npm, "utf8"), "fixture-installer");
  }
});

test("Node reuses dependencies for source edits, updates its fixed platform slot and rolls back failed installs", async t => {
  const root = join(temporary, "node-source-reuse");
  const pkg = join(root, "app"), data = join(root, "data");
  mkdirSync(join(pkg, "vendor"), { recursive: true });
  const manifest = { name: "source-reuse", version: "1.0.0", type: "module", dependencies: { "local-value": "file:vendor" } };
  const lock = { name: manifest.name, version: manifest.version, lockfileVersion: 3, packages: {
    "": manifest, "node_modules/local-value": { resolved: "vendor", link: true },
    vendor: { name: "local-value", version: "1.0.0" }
  } };
  writeFileSync(join(pkg, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(pkg, "package-lock.json"), JSON.stringify(lock));
  writeFileSync(join(pkg, "vendor", "package.json"), JSON.stringify({ name: "local-value", version: "1.0.0", main: "index.cjs" }));
  writeFileSync(join(pkg, "vendor", "index.cjs"), 'module.exports = "dependency-v1";');
  const source = value => 'import value from "local-value"; import { createRequire } from "node:module"; '
    + 'const require = createRequire(import.meta.url); process.stdout.write(JSON.stringify([value, require("local-value"), '
    + JSON.stringify(value) + ']));';
  writeFileSync(join(pkg, "main.mjs"), source("source-v1"));
  const env = isolatedEnvironment(join(root, "home"));
  const layout = resolveRuntimeLayout(installation, env);
  let installs = 0, failure = false, reportedVersion = process.versions.node;
  const run = async (executable, args, settings) => {
    if (args.length === 1 && args[0] === "--version") return { code: 0, stdout: "v" + reportedVersion, stderr: "" };
    if (args.includes("ci")) {
      installs++;
      if (failure) return { code: 1, stdout: "", stderr: "Simulated npm failure" };
    }
    return executeProcess(executable, args, settings);
  };
  const options = { environment: { language: "node", version: ">=22.21.1", dependencies: { lockFiles: { default: "package-lock.json" } } },
    command: "node", args: ["./main.mjs"], packageRoot: pkg, dataRoot: data, dependencyRoot: join(data, "dependencies"), layout, env, run };
  const execute = async (prepared, code, dependencyValue) => {
    const result = await executeProcess(prepared.executable, prepared.args, prepared);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [dependencyValue, dependencyValue, code]);
  };
  const coldStart = performance.now();
  const [first, concurrentFirst] = await Promise.all([
    prepareExtensionEnvironment({ ...options, allowDependencyInstall: true }),
    prepareExtensionEnvironment({ ...options, allowDependencyInstall: true })
  ]);
  assert.equal(concurrentFirst.cwd, first.cwd, "concurrent cold starts share one dependency installation");
  const platformDir = join(data, "dependencies", dependencyPlatformKey());
  assert.equal(first.dependencyModulesRoot, join(platformDir, "node", "package", "node_modules"));
  const coldMs = performance.now() - coldStart;
  await execute(first, "source-v1", "dependency-v1");
  writeFileSync(join(pkg, "main.mjs"), source("source-v2"));
  const updateStart = performance.now();
  const updated = await Promise.all(Array.from({ length: 3 }, () => prepareExtensionEnvironment(options)));
  const updateMs = performance.now() - updateStart;
  for (const prepared of updated) {
    assert.equal(prepared.dependencyModulesRoot, first.dependencyModulesRoot);
    assert.notEqual(prepared.cwd, first.cwd);
    assert.equal(prepared.cwd, updated[0].cwd, "concurrent preparations publish a single source snapshot");
    await execute(prepared, "source-v2", "dependency-v1");
  }
  await execute(first, "source-v1", "dependency-v1");
  assert.equal(installs, 1, "a code-only update never runs npm or requests dependency installation authorization");
  const moduleCopy = await prepareExtensionEnvironment({ ...options, nodePackageMode: "module" });
  assert.equal(moduleCopy.dependencyModulesRoot, first.dependencyModulesRoot);
  assert.notEqual(moduleCopy.packageRoot, updated[0].packageRoot, "relocatable Worker snapshots are separate from in-place command snapshots");
  assert.equal(lstatSync(join(moduleCopy.packageRoot, "node_modules")).isDirectory(), true);
  assert.equal(lstatSync(join(moduleCopy.packageRoot, "node_modules")).isSymbolicLink(), false);
  assert.equal(readFileSync(join(moduleCopy.packageRoot, "main.mjs"), "utf8"), source("source-v2"));
  assert.equal(installs, 1, "preparing the Worker view reuses the same locked dependencies");
  assert.equal((await prepareExtensionEnvironment(options)).cwd, updated[0].cwd);
  t.diagnostic(JSON.stringify({ coldMs: Math.round(coldMs), sourceUpdateMs: Math.round(updateMs), npmInstallsAfterSourceUpdate: installs }));

  writeFileSync(join(pkg, "package-lock.json"), JSON.stringify({ ...lock, version: "1.0.1" }));
  await assert.rejects(prepareExtensionEnvironment(options), { code: "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED" });
  failure = true;
  await assert.rejects(prepareExtensionEnvironment({ ...options, allowDependencyInstall: true }), /Simulated npm failure/);
  await execute(updated[0], "source-v2", "dependency-v1");
  assert.deepEqual(readdirSync(platformDir).filter(name => name.startsWith("node")), ["node"]);
  failure = false;
  const relocked = await prepareExtensionEnvironment({ ...options, allowDependencyInstall: true });
  assert.equal(relocked.dependencyModulesRoot, first.dependencyModulesRoot);
  assert.notEqual(relocked.packageFingerprint, first.packageFingerprint);
  assert.equal(installs, 3);

  writeFileSync(join(pkg, "vendor", "index.cjs"), 'module.exports = "dependency-v2";');
  const localChanged = await prepareExtensionEnvironment({ ...options, allowDependencyInstall: true });
  assert.equal(localChanged.dependencyModulesRoot, relocked.dependencyModulesRoot);
  await execute(localChanged, "source-v2", "dependency-v2");
  assert.equal(installs, 4, "local dependencies invalidate installations even when the lock file is unchanged");

  const parts = reportedVersion.split("."); reportedVersion = parts[0] + "." + parts[1] + "." + (Number(parts[2]) + 1);
  const runtimeChanged = await prepareExtensionEnvironment({ ...options, allowDependencyInstall: true });
  assert.equal(runtimeChanged.dependencyModulesRoot, localChanged.dependencyModulesRoot);
  assert.equal(installs, 5, "a changed runtime does not reuse a potentially incompatible dependency tree");
  assert.equal(existsSync(join(pkg, "node_modules")), false, "preparation never writes into the installed extension package");
});

test("two Python extensions install hash-locked wheels into separate environments", async () => {
  const env = isolatedEnvironment(join(temporary, "python-home"));
  const layout = resolveRuntimeLayout(installation, env);
  const interpreter = (await resolveLanguageRuntime({ language: "python", version: "3.12", layout, env })).executable;
  for (const version of ["1.0.0", "2.0.0"]) {
    const pkg = join(temporary, `python-package-${version}`), base = join(temporary, `python-data-${version}`);
    const deep = process.platform === "win32" && version === "2.0.0";
    const data = deep ? join(base, "nested-" + "x".repeat(Math.max(1, 180 - base.length))) : base;
    const wheelhouse = join(pkg, "vendor", `${process.platform}-${process.arch}`);
    mkdirSync(wheelhouse, { recursive: true });
    const wheel = join(wheelhouse, `isolation_value-${version}-py3-none-any.whl`);
    const created = await executeProcess(interpreter, ["-c", `import sys,zipfile
p,v=sys.argv[1:]
d='isolation_value-'+v+'.dist-info/'
with zipfile.ZipFile(p,'w') as z:
 z.writestr('isolation_value.py','value = '+repr(v))
 z.writestr(d+'METADATA','Metadata-Version: 2.1\\nName: isolation-value\\nVersion: '+v+'\\n')
 z.writestr(d+'WHEEL','Wheel-Version: 1.0\\nGenerator: fixture\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
 script='isolation_value-'+v+'.data/scripts/fixture'
 z.writestr(script,'#!python\\nprint(1)\\n')
 z.writestr(d+'RECORD',script+',,\\n')`, wheel, version], { env });
    assert.equal(created.code, 0, created.stderr);
    const sha = createHash("sha256").update(readFileSync(wheel)).digest("hex");
    writeFileSync(join(pkg, "requirements.lock"), `isolation-value==${version} --hash=sha256:${sha}\n`);
    const options = { environment: { language: "python", version: "3.12", dependencies: { lockFiles: { default: "requirements.lock" } } },
      command: "python", args: ["-c", "from isolation_value import value; print(value,end='')"], packageRoot: pkg, dataRoot: data, dependencyRoot: join(data, "dependencies"), layout, env };
    await assert.rejects(prepareExtensionEnvironment(options), error => error.code === "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED"
      && error.networkRequired === false, "a packaged wheelhouse must not request network authorization");
    const prepared = await prepareExtensionEnvironment({ ...options, isolated: process.platform === "linux", allowDependencyInstall: true });
    assert.ok(existsSync(join(dirname(prepared.executable), "fixture")));
    assert.equal(readdirSync(join(layout.runtimeHome, "Temp")).some(name => name.startsWith("py-")), false);
    const result = await executeProcess(prepared.executable, prepared.args, prepared);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, version);
    const locations = await executeProcess(prepared.executable, ["-I", "-c", "import sys,isolation_value,json; print(json.dumps([sys.prefix,isolation_value.__file__]))"], prepared);
    assert.equal(locations.code, 0, locations.stderr);
    for (const location of JSON.parse(locations.stdout)) {
      const rel = relative(realpathSync.native(data), realpathSync.native(location));
      assert.ok(rel && !rel.startsWith("..") && !isAbsolute(rel), `Expected private environment under ${data}: ${location}`);
    }
    assert.ok(!readdirSync(pkg).includes("__pycache__"));
  }
});
