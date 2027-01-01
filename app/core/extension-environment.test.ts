import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";
import { nodeDependencyLockHash, runtimeExecutableTarget } from "../../resources/extension-runtime/runtime-manager.mjs";
import { runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { createMappedExtensionEnvironment, prepareExtensionPackageForWorker, prepareExtensionCommand, readPreparedNodePackage } from "./extension-environment.ts";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { ExecutionRunner } from "./security/runner.ts";
import { withSecurityContext } from "./security/context.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { changeExtensionDependencies } from "./extension-dependency-lifecycle.ts";
import { dependencyStorage } from "./security/sandbox/dependency-storage.ts";
import { dependencyPlatformKey } from "../../resources/extension-runtime/dependency-layout.mjs";
import { AppPreparationBlocked, AppPreparationView, appEnvironmentPrepared, dependencyPreparationFailed, watchDependencyPreparation, withDependencyPreparation } from "./extension-preparation-events.ts";
import type { DependencyPreparation } from "../shared/extension-runtime.ts";

test("cold runtime and dependency preparation keep the command receipt and return no installer privileges", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-cold-preparation-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    const execution = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      operation: "bash", command: "node run.mjs", constraints: { cwd: root, roots: [root] } });
    const original = structuredClone(execution.result.snapshot.effectiveConstraints);
    let attempts = 0;
    const events: Array<DependencyPreparation | undefined> = [];
    const detach = watchDependencyPreparation(root, "skill", "fixture", state => events.push(state));
    t.after(detach);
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
      if (attempts === 2) return { code: 1, stdout: "", stderr: JSON.stringify({ code: "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED", stage: "runtime-install", language: "node" }) };
      assert.equal(input.allowDependencyInstall, true);
      assert.equal(input.reportProgress, true);
      const stdout = [
        JSON.stringify({ stage: "packages", total: 66, completed: 53, received: 191074714, totalBytes: 240000000 }),
        JSON.stringify({ stage: "runtime", received: 1, env: { private: true } }),
        JSON.stringify({ stage: "packages", total: 1, completed: 2, received: 123 }),
        JSON.stringify({ stage: "installing" }),
        JSON.stringify({ executable: process.execPath, args: ["run.mjs"], env: {} }),
      ].join("\n");
      request.onData?.(Buffer.from(stdout.slice(0, 5)));
      request.onData?.(Buffer.from(stdout.slice(5)));
      return { code: 0, stderr: "", stdout };
    });
    const plan = await prepareExtensionCommand({ projectDir: root, extensionId: "fixture", extensionKind: "skill",
      packageRoot: root, command: "node", args: ["run.mjs"], environment: { language: "node" }, authorization: execution });
    assert.equal(attempts, 3);
    assert.deepEqual(events.filter(state => !state?.progress).map(state => state?.phase).filter(Boolean), ["approval", "online", "approval", "online"]);
    assert.deepEqual(events.flatMap(state => state?.progress ?? []), [
      { stage: "packages", total: 66, completed: 53, received: 191074714, totalBytes: 240000000 }, { stage: "installing" }
    ]);
    assert.equal(events.at(-1), undefined);
    assert.equal(plan.authorization.request, execution.request);
    assert.deepEqual(plan.authorization.result.snapshot.effectiveConstraints, { ...original, runner: plan.backend });
    assert.deepEqual(execution.result.snapshot.effectiveConstraints, original);
    assert.equal(plan.writableMounts.some(mount => mount.target.includes("/runtime/python")), false);
  } finally { t.mock.restoreAll(); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("an authorized waiter rechecks the store and installs only when the first installer left it empty", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-joined-preparation-"));
  t.after(async () => { t.mock.restoreAll(); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); });
  writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  const execution = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
    operation: "bash", command: "python run.py", constraints: { cwd: root, roots: [root] } });
  for (const id of ["interrupted", "committed", "offline"]) {
    const installed = id === "committed";
    const slot = dependencyStorage(root, "native").extension(id, "skill").slot(dependencyPlatformKey(), "python");
    let competing: Promise<void> | undefined;
    const detach = watchDependencyPreparation(root, "skill", id, state => {
      if ((state?.phase === "online" || state?.phase === "offline") && !competing)
        competing = changeExtensionDependencies(slot, () => new Promise<void>(resolve => setImmediate(resolve)));
    });
    t.after(detach);
    const writes: boolean[] = [];
    const mock = t.mock.method(ExecutionRunner.prototype, "run", async (request: Parameters<ExecutionRunner["run"]>[0]) => {
      const input = JSON.parse(String(request.stdin));
      writes.push(input.allowDependencyInstall);
      if (!input.allowDependencyInstall && (writes.length === 1 || !installed)) return { code: 1, stdout: "", stderr: JSON.stringify({
        code: "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED", language: "python", networkRequired: id !== "offline" || writes.length > 1 }) };
      return { code: 0, stderr: "", stdout: JSON.stringify({ executable: process.execPath, args: [], env: {} }) };
    });
    const plan = prepareExtensionCommand({ projectDir: root, extensionId: id, extensionKind: "skill", packageRoot: root, command: "python",
      environment: { language: "python", dependencies: { lockFiles: { [dependencyPlatformKey()]: "requirements.lock" } } },
      authorization: execution });
    if (id === "offline") await assert.rejects(plan, { code: "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED" });
    else await plan;
    assert.ok(competing, "a competing preparation was in progress at approval");
    await competing;
    mock.mock.restore();
    assert.deepEqual(writes, id === "interrupted" ? [false, false, true] : [false, false]);
  }
});

test("an App view reconnects to live progress only within its project and preparation lifetime", async () => {
  const states: Array<DependencyPreparation | undefined> = [];
  const progress = { stage: "packages", completed: 4, total: 10, received: 500 } as const;
  let detach: () => void;
  await withDependencyPreparation("project-a", "app", "fixture", "online", async report => {
    report(progress);
    await new Promise(resolve => setTimeout(resolve, 10));
    watchDependencyPreparation("project-b", "app", "fixture", state => assert.equal(state, undefined))();
    detach = watchDependencyPreparation("project-a", "app", "fixture", state => states.push(state));
    await withDependencyPreparation("project-a", "app", "fixture", "approval", async () => {});
    await dependencyPreparationFailed("project-a", "app", "fixture", "timeout");
    assert.deepEqual(states.at(-1)?.progress, progress, "another failure cannot hide the remaining download");
  });
  detach!();
  assert.ok(states[0]!.elapsedMs > 0);
  assert.deepEqual(states.map(state => state && [state.phase, state.progress]), [["online", progress], ["approval", undefined], ["online", progress], undefined]);
  watchDependencyPreparation("project-a", "app", "fixture", state => assert.equal(state, undefined))();
});

test("a disconnected view cannot interrupt an install or another view's progress", async t => {
  const states: Array<DependencyPreparation | undefined> = [];
  let failed = 0;
  t.after(watchDependencyPreparation("project", "app", "shared", state => {
    if (state?.progress) { failed++; throw new Error("connection closed"); }
  }));
  t.after(watchDependencyPreparation("project", "app", "shared", state => states.push(state)));
  const result = await withDependencyPreparation("project", "app", "shared", "online", async report => {
    report({ stage: "installing" });
    report({ stage: "checking" });
    return "ready";
  });
  assert.equal(result, "ready");
  assert.equal(failed, 1);
  assert.deepEqual(states.flatMap(state => state?.progress?.stage ?? []), ["installing", "checking"]);
  assert.equal(states.at(-1), undefined);
});

test("install failures are scoped to the current app and never leak into a new launch", async () => {
  const events: Array<DependencyPreparation | undefined> = [];
  const detach = watchDependencyPreparation("project", "app", "drawing", state => events.push(state));
  try {
    await dependencyPreparationFailed("project", "app", "drawing", "timeout");
    assert.equal(events.at(-1)?.failure, "timeout");
  } finally { detach(); }
  watchDependencyPreparation("project", "app", "drawing", state => assert.equal(state, undefined))();
});

test("failed preparation blocks only its backend and live views, not unrelated operations", async t => {
  const project = "scoped", id = "editor", view = new AppPreparationView(project, id, "first");
  t.after(() => view.close());
  const states: Array<DependencyPreparation | undefined> = [];
  t.after(watchDependencyPreparation(project, "app", id, state => states.push(state), view));
  const check = (api: string) => AppPreparationView.assertCanPrepare(project, id, "first", api);
  await dependencyPreparationFailed(project, "app", id, "approval", { target: "api:draw" });
  assert.throws(() => check("draw"), AppPreparationBlocked);
  check("read");
  AppPreparationView.assertCanPrepare("another", id, "first", "draw");
  AppPreparationView.assertCanPrepare(project, "other", "first", "draw");
  await dependencyPreparationFailed(project, "app", id, "timeout", { target: "worker" });
  assert.throws(() => check("read"), AppPreparationBlocked);
  appEnvironmentPrepared(project, id, "worker");
  assert.equal(states.at(-1)?.failure, "approval");
  check("read");
  assert.throws(() => check("draw"), AppPreparationBlocked);
  view.close();
  check("draw");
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

test("Worker dependency preparation skips an extra Runner when the package declares no dependencies", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-no-dependencies-"));
  const packageRoot = join(root, "app"); mkdirSync(packageRoot);
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "fixture", type: "module" }));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    const authorization = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      operation: "bash", command: "node", constraints: { cwd: root } });
    const result = await prepareExtensionPackageForWorker({ projectDir: root, extensionId: "fixture", extensionKind: "app",
      packageRoot, authorization });
    assert.deepEqual(result, { packageRoot });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Worker dependency preparation still requires the package lock before starting a Runner", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-dependencies-without-lock-"));
  const packageRoot = join(root, "app"); mkdirSync(packageRoot);
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "fixture", dependencies: { zod: "4.3.6" } }));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    const authorization = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      operation: "bash", command: "node", constraints: { cwd: root } });
    await assert.rejects(prepareExtensionPackageForWorker({ projectDir: root, extensionId: "fixture", extensionKind: "app",
      packageRoot, authorization }), /缺少 package-lock\.json/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("prepared Linux Node receipts can be reused only while lock, package and runtime identities match", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-prepared-node-receipt-"));
  const packageRoot = join(root, "app"), dependencyRoot = join(root, ".pi", "dependencies", "fixture");
  const runtimeVersion = "22.21.1", arch = process.arch;
  const packageHash = "a".repeat(64), dependencyInputsHash = "b".repeat(64);
  const lockBytes = Buffer.from(JSON.stringify({ lockfileVersion: 3, packages: {} }));
  const nodeRoot = join(dependencyRoot, `linux-${arch}`, "node"), packageCopy = join(nodeRoot, "package");
  const expectedExecutable = runtimeExecutableTarget("node", runtimeVersion, "linux", arch);
  const lockHash = nodeDependencyLockHash(lockBytes, dependencyInputsHash,
    { executable: expectedExecutable, version: runtimeVersion }, "linux", arch);
  const packageFingerprint = createHash("sha256").update(JSON.stringify([lockHash, packageHash])).digest("hex");
  const prepare = () => {
    mkdirSync(join(packageRoot), { recursive: true });
    mkdirSync(join(packageCopy, "node_modules"), { recursive: true });
    writeFileSync(join(packageRoot, "package-lock.json"), lockBytes);
    writeFileSync(join(packageCopy, "package-lock.json"), lockBytes);
    writeFileSync(join(packageCopy, ".pinory-package-ready"), packageFingerprint);
    writeFileSync(join(nodeRoot, ".ready"), JSON.stringify({ schema: 1, runtime: { executable: expectedExecutable, version: runtimeVersion },
      lockHash, packageHash, nodeInputs: dependencyInputsHash }));
  };
  try {
    prepare();
    const options = { packageRoot, dependencyRoot, packageHash, dependencyInputsHash, lockFile: "package-lock.json", runtimeVersion, arch };
    assert.deepEqual(readPreparedNodePackage(options), { packageRoot: packageCopy, dependencyModulesRoot: join(packageCopy, "node_modules"),
      packageFingerprint });

    writeFileSync(join(packageRoot, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/changed": {} } }));
    assert.equal(readPreparedNodePackage(options), undefined, "current lock changes invalidate the old artifact");
    writeFileSync(join(packageRoot, "package-lock.json"), lockBytes);

    writeFileSync(join(nodeRoot, ".ready"), JSON.stringify({ schema: 1, runtime: { executable: expectedExecutable, version: "20.0.0" },
      lockHash, packageHash, nodeInputs: dependencyInputsHash }));
    assert.equal(readPreparedNodePackage(options), undefined, "a receipt from another runtime version is never reused");
    writeFileSync(join(nodeRoot, ".ready"), JSON.stringify({ schema: 1, runtime: { executable: expectedExecutable, version: runtimeVersion },
      lockHash, packageHash, nodeInputs: dependencyInputsHash }));

    rmSync(join(packageCopy, "node_modules"), { recursive: true });
    assert.equal(readPreparedNodePackage(options), undefined, "a missing modules tree falls back to normal preparation");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("native Node receipt reuse rejects missing dependencies, an interrupted install, and a different executable", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-native-node-receipt-"));
  const packageRoot = join(root, "app"), dependencyRoot = join(root, "dependencies");
  const { platform, arch } = process;
  const runtimeVersion = "22.21.1", executable = join(root, "runtime", "node");
  const packageHash = "a".repeat(64), dependencyInputsHash = "b".repeat(64), lockFile = "package-lock.json";
  const lockBytes = Buffer.from("{}");
  const nodeRoot = join(dependencyRoot, dependencyPlatformKey(platform, arch), "node"), packageCopy = join(nodeRoot, "package");
  const dependencyModulesRoot = join(packageCopy, "node_modules");
  const library = join(dependencyModulesRoot, "library");
  const lockHash = nodeDependencyLockHash(lockBytes, dependencyInputsHash, { executable, version: runtimeVersion }, platform, arch);
  const packageFingerprint = createHash("sha256").update(JSON.stringify([lockHash, packageHash])).digest("hex");
  const options = { packageRoot, dependencyRoot, packageHash, dependencyInputsHash, lockFile, runtimeVersion, arch,
    nativeRuntime: { platform, executable } };
  try {
    mkdirSync(packageRoot, { recursive: true });
    mkdirSync(library, { recursive: true });
    writeFileSync(join(packageRoot, lockFile), lockBytes);
    writeFileSync(join(packageCopy, lockFile), lockBytes);
    writeFileSync(join(packageCopy, ".pinory-package-ready"), packageFingerprint);
    writeFileSync(join(nodeRoot, ".ready"), JSON.stringify({ schema: 1, runtime: { executable, version: runtimeVersion },
      lockHash, packageHash, nodeInputs: dependencyInputsHash, inventory: { root: join("package", "node_modules"), entries: ["library"] } }));
    assert.deepEqual(readPreparedNodePackage(options), { packageRoot: packageCopy, dependencyModulesRoot, packageFingerprint });
    assert.equal(readPreparedNodePackage({ ...options, nativeRuntime: { platform, executable: executable + "-new" } }), undefined);
    for (const path of [`${nodeRoot}.lock`, `${nodeRoot}.previous`, join(nodeRoot, ".install"), join(nodeRoot, "command", ".install")]) {
      mkdirSync(path, { recursive: true });
      assert.equal(readPreparedNodePackage(options), undefined);
      rmdirSync(path);
    }
    rmdirSync(library);
    assert.equal(readPreparedNodePackage(options), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
