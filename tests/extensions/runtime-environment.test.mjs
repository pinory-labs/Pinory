import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { verificationTemp, isolatedEnvironment } from "../verification/context.mjs";
import { resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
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
  assert.ok(!env.PATH.includes("mempalace"));
  assert.ok(!env.PATH.split(delimiter).includes(join(layout.agent, "bin")));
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
  const system = await resolveLanguageRuntime({ language: "node", version: ">=22.21.1", layout: { ...layout, runtime: join(temporary, "empty-runtime") }, env: { ...env, PATH: resolve(process.execPath, "..") } });
  assert.equal(system.source, "system");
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
    const pkg = join(temporary, `python-package-${version}`), data = join(temporary, `python-data-${version}`);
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
    assert.ok(prepared.executable.startsWith(data));
    assert.ok(!readdirSync(pkg).includes("__pycache__"));
  }
});
