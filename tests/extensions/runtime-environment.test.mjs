import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { verificationTemp, isolatedEnvironment } from "../verification/context.mjs";
import { ensureRuntimeLayout, resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { executeProcess, prepareExtensionEnvironment, resolveLanguageRuntime, withRuntimeLock } from "../../resources/extension-runtime/runtime-manager.mjs";

const temporary = mkdtempSync(join(verificationTemp(), "extension-environments-"));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const installation = resolve(import.meta.dirname, "../..");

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

test("runtime dispatch bootstraps with the current Node and never shadows it with a recursive shell shim", () => {
  const layout = resolveRuntimeLayout(installation, { PINORY_HOME: join(temporary, "bootstrap-home"), PINORY_RUNTIME_DIR: join(temporary, "bootstrap-runtime") });
  ensureRuntimeLayout(layout);
  const env = runtimeEnvironment(layout, { PATH: "" });
  assert.ok(env.PATH.split(delimiter).includes(dirname(process.execPath)));
  assert.equal(existsSync(join(layout.runtime, "commands", "node")), false);
  assert.equal(existsSync(join(layout.runtime, "commands", "node.cmd")), false);
  assert.equal(existsSync(join(layout.runtime, "commands", "pinory-runtime")), true);
});

test("portable selection validates execution/version; an invalid explicit executable never silently falls back", async () => {
  const layout = resolveRuntimeLayout(installation, { PINORY_RUNTIME_DIR: join(temporary, "portable-runtime") });
  const portableExecutable = join(layout.runtime, "node", ...(process.platform === "win32" ? ["node.exe"] : ["bin", "node"]));
  mkdirSync(resolve(portableExecutable, ".."), { recursive: true });
  copyFileSync(process.execPath, portableExecutable);
  const env = isolatedEnvironment(join(temporary, "selection"));
  const portable = await resolveLanguageRuntime({ language: "node", version: ">=22.21.1", layout, env });
  assert.equal(portable.source, "portable");
  await assert.rejects(resolveLanguageRuntime({ language: "node", executable: join(temporary, "missing.exe"), layout, env }), /Configured node executable/);
  await assert.rejects(resolveLanguageRuntime({ language: "node", version: ">=22.21.1", layout: { ...layout, runtime: join(temporary, "empty-runtime") },
    env: { ...env, PATH: resolve(process.execPath, "..") }, download: async () => { throw new Error("Managed download required"); } }), /Managed download required/);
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
  const archive = root + (process.platform === "win32" ? ".zip" : ".tar.gz");
  const download = async url => new Response(url.endsWith("SHASUMS256.txt") ? `${"0".repeat(64)}  ${archive}\n` : "corrupt archive");
  await assert.rejects(resolveLanguageRuntime({ language: "node", layout, env: { PATH: "" }, download }), /checksum mismatch/i);
  assert.deepEqual(readdirSync(join(layout.runtime, "node")), []);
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
    const options = { environment: { language: "node", version: ">=22.21.1", dependencies: { lockFile: "package-lock.json" } }, command: "node", args: ["./main.mjs"], packageRoot: pkg, dataRoot: data, layout, env };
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
    mkdirSync(pkg);
    const wheel = join(pkg, `isolation_value-${version}-py3-none-any.whl`);
    const created = await executeProcess(interpreter, ["-c", `import sys,zipfile\np,v=sys.argv[1:]\nd='isolation_value-'+v+'.dist-info/'\nwith zipfile.ZipFile(p,'w') as z:\n z.writestr('isolation_value.py','value = '+repr(v))\n z.writestr(d+'METADATA','Metadata-Version: 2.1\\nName: isolation-value\\nVersion: '+v+'\\n')\n z.writestr(d+'WHEEL','Wheel-Version: 1.0\\nGenerator: fixture\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')\n z.writestr(d+'RECORD','')`, wheel, version], { env });
    assert.equal(created.code, 0, created.stderr);
    const sha = createHash("sha256").update(readFileSync(wheel)).digest("hex");
    writeFileSync(join(pkg, "requirements.lock"), `./${wheel.split(/[\\/]/).at(-1)} --hash=sha256:${sha}\n`);
    const prepared = await prepareExtensionEnvironment({ environment: { language: "python", version: "3.12", dependencies: { lockFile: "requirements.lock" } }, command: "python", args: ["-c", "from isolation_value import value; print(value,end='')"], packageRoot: pkg, dataRoot: data, layout, env });
    const result = await executeProcess(prepared.executable, prepared.args, prepared);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, version);
    assert.ok(realpathSync.native(prepared.executable).startsWith(realpathSync.native(data)));
    assert.ok(!readdirSync(pkg).includes("__pycache__"));
  }
});
