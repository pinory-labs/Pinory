import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";
import { runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { createMappedExtensionEnvironment, prepareExtensionPackageForLinuxWorker, prepareExtensionCommand } from "./extension-environment.ts";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { ExecutionRunner } from "./security/runner.ts";
import { withSecurityContext } from "./security/context.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";

test("cold runtime and dependency preparation keep the command receipt and return no installer privileges", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-cold-preparation-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    const execution = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      operation: "bash", command: "node run.mjs", constraints: { cwd: root, roots: [root] } });
    const original = structuredClone(execution.result.snapshot.effectiveConstraints);
    let attempts = 0;
    t.mock.method(ExecutionRunner.prototype, "run", async (request: Parameters<ExecutionRunner["run"]>[0]) => {
      attempts++;
      assert.ok(request.authorization);
      assert.equal(request.authorization.request.capability, "process.exec", "a filesystem grant must never launch preparation code");
      assert.equal(request.authorization.request.operation, "bash");
      assert.deepEqual(request.authorization.result.snapshot.effectiveConstraints.roots, [root]);
      const input = JSON.parse(String(request.stdin));
      if (attempts === 1) return { code: 1, stdout: "", stderr: JSON.stringify({ code: "RUNTIME_INSTALLATION_REQUIRED", directory: "python" }) };
      assert.equal(input.allowInstall, true);
      assert.equal(request.authorization.result.snapshot.effectiveConstraints.network, "allow");
      if (attempts === 2) return { code: 1, stdout: "", stderr: JSON.stringify({ code: "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED" }) };
      assert.equal(input.allowDependencyInstall, true);
      return { code: 0, stderr: "", stdout: JSON.stringify({ executable: process.execPath, args: ["run.mjs"], env: {} }) };
    });
    const plan = await prepareExtensionCommand({ projectDir: root, extensionId: "fixture", extensionKind: "skill",
      packageRoot: root, command: "node", args: ["run.mjs"], environment: { language: "node" }, authorization: execution });
    assert.equal(attempts, 3);
    assert.equal(plan.authorization.request, execution.request);
    assert.deepEqual(plan.authorization.result.snapshot.effectiveConstraints, { ...original, runner: plan.backend });
    assert.deepEqual(execution.result.snapshot.effectiveConstraints, original);
    assert.equal(plan.writableMounts.some(mount => mount.target.includes("/runtime/python")), false);
  } finally { t.mock.restoreAll(); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("local callers without shared runtime write access prepare programs only in extension storage", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-private-preparation-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    const execution = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      operation: "bash", command: "python run.py", constraints: { cwd: root, roots: [root] } });
    let attempts = 0;
    t.mock.method(ExecutionRunner.prototype, "run", async (request: Parameters<ExecutionRunner["run"]>[0]) => {
      const input = JSON.parse(String(request.stdin));
      attempts++;
      assert.equal(input.allowInstall, false, "no shared runtime installer may start");
      if (attempts === 1) return { code: 1, stdout: "", stderr: JSON.stringify({ code: "RUNTIME_INSTALLATION_REQUIRED", directory: "python" }) };
      assert.equal(input.runtimeStorage, "extension");
      if (attempts === 2) return { code: 1, stdout: "", stderr: JSON.stringify({ code: "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED", stage: "runtime-install" }) };
      assert.equal(input.allowDependencyInstall, true);
      assert.equal(request.authorization?.request.capability, "process.exec");
      return { code: 0, stderr: "", stdout: JSON.stringify({ executable: process.execPath, args: [], env: {} }) };
    });
    const plan = await withSecurityContext({ projectDir: root, constraints: { roots: [root] } },
      () => prepareExtensionCommand({ projectDir: root, extensionId: "fixture", extensionKind: "skill", packageRoot: root,
        command: "python", environment: { language: "python" }, authorization: execution }));
    assert.equal(attempts, 3);
    assert.deepEqual(plan.authorization.result.snapshot.effectiveConstraints.roots, [root]);
    assert.equal(plan.authorization.result.snapshot.effectiveConstraints.network, execution.result.snapshot.effectiveConstraints.network);
  } finally { t.mock.restoreAll(); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("isolated extension environments use container paths and map only caller variables", () => {
  const windows = process.platform === "win32";
  const projectDir = windows ? "F:\\Pinory\\project" : "/pinory/project";
  const extensionData = windows
    ? `${projectDir}\\.pi\\data\\app.zaoan-cashier`
    : `${projectDir}/.pi/data/app.zaoan-cashier`;
  const hostRuntimeHome = windows ? "F:\\Pinory\\userdata\\runtime-home" : "/pinory/userdata/runtime-home";
  const mapper = new ExecutionPathMapper("mapped", [{ source: projectDir, target: "/workspace" }]);
  const runtimeHome = "/workspace/.pi/data/app.zaoan-cashier/runtime-home";
  const env = createMappedExtensionEnvironment({
    root: "/pinory", home: runtimeHome, agent: `${runtimeHome}/.pi`, runtime: "/pinory/runtime",
    runtimeHome, cache: `${runtimeHome}/cache`, state: `${runtimeHome}/.pi/pinory`, logs: `${runtimeHome}/logs`
  }, {
    APPDATA: `${hostRuntimeHome}${windows ? "\\AppData\\Roaming" : "/AppData/Roaming"}`,
    LOCALAPPDATA: `${hostRuntimeHome}${windows ? "\\AppData\\Local" : "/AppData/Local"}`,
    USERPROFILE: hostRuntimeHome,
    TEMP: hostRuntimeHome,
    LANG: "zh_CN.UTF-8",
    APP_DATA_PATH: extensionData
  }, mapper, { platform: "linux", arch: "x64", executable: "/usr/bin/node" });

  assert.equal(env.HOME, runtimeHome);
  assert.equal(env.APPDATA, undefined);
  assert.equal(env.LOCALAPPDATA, undefined);
  assert.equal(env.TEMP, "/tmp");
  assert.equal(env.TMP, "/tmp");
  assert.equal(env.TMPDIR, "/tmp");
  assert.equal(env.LANG, "zh_CN.UTF-8");
  assert.equal(env.APP_DATA_PATH, "/workspace/.pi/data/app.zaoan-cashier");
  assert.throws(() => createMappedExtensionEnvironment({
    root: "/pinory", home: runtimeHome, agent: `${runtimeHome}/.pi`, runtime: "/pinory/runtime",
    runtimeHome, cache: `${runtimeHome}/cache`, state: `${runtimeHome}/.pi/pinory`, logs: `${runtimeHome}/logs`
  }, { APP_DATA_PATH: windows ? "G:\\outside\\private" : "/outside/private" }, mapper,
  { platform: "linux", arch: "x64", executable: "/usr/bin/node" }),
    /not covered by an execution mount/);
});

test("local Windows runtime keeps its managed APPDATA layout", () => {
  const root = "F:\\Pinory";
  const runtimeHome = `${root}\\userdata\\runtime-home`;
  const env = runtimeEnvironment({
    root, home: `${root}\\userdata`, agent: `${root}\\userdata\\.pi`, runtime: `${root}\\runtime`,
    runtimeHome, cache: `${root}\\userdata\\.pi\\cache`, state: `${root}\\userdata\\.pi\\pinory`,
    logs: `${root}\\userdata\\logs`
  }, { APPDATA: "C:\\Users\\user\\AppData\\Roaming" }, { platform: "win32", arch: "x64", executable: "C:\\node\\node.exe" });

  assert.equal(env.APPDATA, `${runtimeHome}\\AppData\\Roaming`);
  assert.equal(env.LOCALAPPDATA, `${runtimeHome}\\AppData\\Local`);
});

test("Linux Worker dependency preparation skips an extra Runner when the package declares no dependencies", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-no-dependencies-"));
  const packageRoot = join(root, "app"); mkdirSync(packageRoot);
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
  try {
    const result = await prepareExtensionPackageForLinuxWorker({ projectDir: root, extensionId: "fixture", extensionKind: "app",
      packageRoot, authorization: undefined as never });
    assert.deepEqual(result, { packageRoot });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Linux Worker dependency preparation still requires the package lock before starting a Runner", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-dependencies-without-lock-"));
  const packageRoot = join(root, "app"); mkdirSync(packageRoot);
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "fixture", dependencies: { zod: "4.3.6" } }));
  try {
    await assert.rejects(prepareExtensionPackageForLinuxWorker({ projectDir: root, extensionId: "fixture", extensionKind: "app",
      packageRoot, authorization: undefined as never }), /缺少 package-lock\.json/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
