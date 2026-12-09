import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { verificationTemp } from "../verification/context.mjs";
import { prepareExtensionEnvironment, runtimeExecutablePath } from "../../resources/extension-runtime/runtime-manager.mjs";
import { dependencyPlatformKey } from "../../resources/extension-runtime/dependency-layout.mjs";

const root = mkdtempSync(join(verificationTemp(), "private-runtime-"));
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function fixture(name) {
  const directory = join(root, name), dataRoot = join(directory, "data"), packageRoot = join(directory, "package");
  mkdirSync(packageRoot, { recursive: true });
  const layout = { runtime: join(directory, "shared-runtime") };
  return { packageRoot, dataRoot, dependencyRoot: join(directory, ".pi", "dependencies", "fixture"), layout, runtimeStorage: "extension", env: {} };
}

function installed(layout, language, version) {
  const executable = runtimeExecutablePath(layout, language, version);
  const directory = join(layout.runtime, language, version, `${process.platform}-${process.arch}`);
  mkdirSync(dirname(executable), { recursive: true });
  writeFileSync(executable, "runtime fixture");
  writeFileSync(join(directory, ".pinory-runtime.json"), JSON.stringify({ language, version, platform: process.platform,
    arch: process.arch, executable: language === "node" ? process.platform === "win32" ? "node.exe" : "bin/node"
      : process.platform === "win32" ? "python.exe" : "bin/python3" }));
  return executable;
}

test("shared interpreter reuse creates no private runtime directory and never downloads", async () => {
  const options = fixture("shared-first"), shared = installed(options.layout, "python", "3.12.15");
  const prepared = await prepareExtensionEnvironment({ ...options, command: "python", environment: { language: "python" },
    run: async executable => { assert.equal(executable, shared); return { code: 0, stdout: "Python 3.12.15", stderr: "" }; },
    download: () => assert.fail("an available shared program must not download") });
  assert.equal(prepared.executable, shared);
  assert.equal(existsSync(options.dataRoot), false);
});

test("native and isolated modes reuse private interpreters without another installation request", async () => {
  for (const runtimeStorage of ["shared", "extension"]) {
    for (const [language, version, range, output] of [["node", "24.1.0", "^24", "v24.1.0"], ["python", "3.12.15", "~3.12", "Python 3.12.15"]]) {
      const options = fixture(`private-ready-${runtimeStorage}-${language}`);
      const executable = installed({ runtime: join(options.dependencyRoot, "runtimes") }, language, version);
      let probes = 0;
      const prepared = await prepareExtensionEnvironment({ ...options, runtimeStorage, command: language, environment: { language, version: range },
        run: async candidate => { probes++; assert.equal(candidate, executable); return { code: 0, stdout: output, stderr: "" }; },
        download: () => assert.fail("private reuse must not download") });
      assert.equal(prepared.executable, executable);
      assert.equal(probes, 1, "an existing private program needs only one execution probe");
      assert.equal(existsSync(options.layout.runtime), false);
    }
  }
});

test("missing private toolchain requests approval before download, installs once and keeps shared runtime untouched", async () => {
  const options = fixture("private-install"), bytes = Buffer.from("verified archive");
  const environment = { language: "fixture-tool", version: "^1", distribution: { version: "1.2.3", platforms: {
    [`${process.platform}-${process.arch}`]: { url: "https://fixture.invalid/tool.tar.gz", sha256: createHash("sha256").update(bytes).digest("hex"),
      root: "tool", executable: "bin/tool" }
  } } };
  let downloads = 0, extractions = 0;
  const run = async (executable, args) => {
    if (executable !== "tar") return { code: 0, stdout: "fixture-tool 1.2.3", stderr: "" };
    if (args[0] === "-tf") return { code: 0, stdout: "tool/bin/tool\n", stderr: "" };
    extractions++;
    mkdirSync(join(args.at(-1), "tool", "bin"), { recursive: true });
    writeFileSync(join(args.at(-1), "tool", "bin", "tool"), "program fixture");
    return { code: 0, stdout: "", stderr: "" };
  };
  const prepare = overrides => prepareExtensionEnvironment({ ...options, command: "fixture-tool", environment, run,
    download: async () => { downloads++; return new Response(bytes); }, ...overrides });
  await assert.rejects(prepare({}), error => {
    assert.equal(error.code, "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED");
    assert.equal(error.stage, "runtime-install");
    assert.equal(error.storage, "extension");
    return true;
  });
  assert.equal(downloads, 0);
  const [first, concurrent] = await Promise.all([prepare({ allowDependencyInstall: true }), prepare({ allowDependencyInstall: true })]);
  assert.equal(first.executable, concurrent.executable);
  const platformRoot = join(options.dependencyRoot, dependencyPlatformKey());
  assert.equal(first.executable, join(platformRoot, "fixture-tool@1.2.3", "bin", "tool"));
  assert.equal((await prepare({})).executable, first.executable);
  assert.equal(downloads, 1);
  assert.equal(extractions, 1);
  assert.equal(existsSync(options.layout.runtime), false);
  assert.deepEqual(readdirSync(platformRoot), ["fixture-tool@1.2.3"]);
});

test("failed private runtime installation preserves readonly error codes when adding host context", async () => {
  const options = fixture("readonly-code-error");
  const environment = { language: "fixture-tool", version: "^1", distribution: { version: "1.2.3", platforms: {
    [`${process.platform}-${process.arch}`]: { url: "https://fixture.invalid/tool.tar.gz", sha256: "a".repeat(64),
      root: "tool", executable: "bin/tool" }
  } } };
  const cause = new Error("download failed");
  Object.defineProperty(cause, "code", { get: () => "EHOSTUNREACH" });
  await assert.rejects(prepareExtensionEnvironment({ ...options, command: "fixture-tool", environment, allowDependencyInstall: true,
    run: async () => ({ code: 0, stdout: "fixture-tool 1.2.3", stderr: "" }),
    download: async () => { throw cause; }
  }), error => {
    assert.equal(error.code, "EXTENSION_RUNTIME_INSTALL_FAILED");
    assert.equal(error.stage, "runtime-install");
    assert.equal(error.storage, "extension");
    assert.equal(error.language, "fixture-tool");
    assert.equal(error.cause, cause);
    assert.equal(cause.code, "EHOSTUNREACH");
    assert.equal(cause.stage, undefined);
    return true;
  });
});

test("broken shared runtime and invalid explicit executable never trigger private fallback or downloads", async () => {
  const options = fixture("broken-shared");
  installed(options.layout, "python", "3.12.15");
  for (const explicit of [undefined, "explicit-missing-program"]) {
    await assert.rejects(prepareExtensionEnvironment({ ...options, command: "python",
      environment: { language: "python", executable: explicit }, allowDependencyInstall: true,
      run: async () => ({ code: 1, stdout: "", stderr: "cannot execute" }),
      download: () => assert.fail("execution failures must not trigger downloads") }),
    explicit ? /Configured python executable/ : { code: "RUNTIME_PROBE_FAILED" });
  }
  assert.equal(existsSync(options.dataRoot), false);
});

test("a foreign dependency directory is rejected before any private runtime preparation", async () => {
  const options = fixture("foreign-root");
  await assert.rejects(prepareExtensionEnvironment({ ...options, command: "python", layout: { ...options.layout, root: "/pinory" }, dependencyRoot: join(root, "another-extension"),
    allowDependencyInstall: true, run: () => assert.fail("no interpreter may run for an invalid destination"),
    download: () => assert.fail("no download may run for an invalid destination") }), /allocated dependency directory/);
  assert.equal(existsSync(options.dataRoot), false);
});
