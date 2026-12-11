import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { authorizeDependencyInstallation, authorizeRuntimeCatalogDownload, authorizeRuntimeCatalogInstallation, authorizeRuntimeInstallation,
  authorizeRuntimePreparation, installationDirectoryWritable, sharedRuntimeInstallationAvailable } from "./runtime-installation.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import { withSecurityContext } from "./security/context.ts";
import { setSourcePermission } from "./security/permission-settings.ts";
import { runtimeDir } from "./paths.ts";
import { extensionExecutionRequest, prepareExtensionCommand } from "./extension-environment.ts";
import { ExecutionRunner, getRunnerCapabilities } from "./security/runner.ts";
import { browserCall, stopBrowserServices } from "../builtin-apps/browser/service.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";

const testSupervisorImage = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();
if (testSupervisorImage) process.env.PINORY_CONTAINER_IMAGE = testSupervisorImage;
const strictRunnerAvailable = Boolean(testSupervisorImage && getRunnerCapabilities().some(item => item.backend === "isolated-strict" && item.available));

test("install destination selection checks the actual parent without creating it or hiding a damaged tree", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-install-permissions-"));
  try {
    const pending = join(root, "node", "version");
    assert.equal(installationDirectoryWritable(pending), true);
    assert.equal(existsSync(join(root, "node")), false);
    writeFileSync(join(root, "invalid"), "");
    assert.throws(() => installationDirectoryWritable(join(root, "invalid")));
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      chmodSync(root, 0o555);
      assert.equal(installationDirectoryWritable(pending), false);
    }
  } finally { chmodSync(root, 0o755); rmSync(root, { recursive: true, force: true }); }
});

test("isolated preparation identifies the missing component without requesting host runtime writes", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-maintenance-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "trusted", executionMode: "project-isolated" });
    const execution = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      operation: "bash", command: "node .pi/skills/fixture/run.mjs", constraints: { cwd: root, roots: [root] } });
    const original = structuredClone(execution.result.snapshot.effectiveConstraints);
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { roots: [root] } },
      () => authorizeRuntimePreparation(root, ["python/3.12.15"], execution)), error => {
      assert.equal((error as any).code, "RUNTIME_INSTALLATION_REQUIRED");
      assert.equal((error as any).stage, "runtime-install");
      assert.deepEqual((error as any).runtimeDirectories, ["python/3.12.15"]);
      assert.match((error as Error).message, /隔离项目不能修改宿主共享 runtime.*业务脚本尚未启动/);
      return true;
    });
    assert.deepEqual(execution.result.snapshot.effectiveConstraints, original);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("project scope uses installed tools and separates runtime maintenance from business files", {
  timeout: 60000, skip: strictRunnerAvailable ? false : "Set PINORY_TEST_SUPERVISOR_IMAGE and configure an isolated Runner to execute a real container test"
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-scope-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "trusted", executionMode: "project-isolated" });
    const authorization = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute", command: "node --version", constraints: { cwd: root } });
    const prepared = await prepareExtensionCommand({ projectDir: root, command: "node", args: ["--version"], authorization });
    assert.equal(prepared.constraints.runner, prepared.backend);
    assert.equal(prepared.authorization.result.snapshot.effectiveConstraints.runner, prepared.backend);
    const runtimeMount = prepared.readOnlyMounts.find(mount => mount.source === runtimeDir);
    assert.ok(runtimeMount);
    assert.ok(prepared.executable.replaceAll("\\", "/").startsWith(runtimeMount.target.replaceAll("\\", "/") + "/"));
    const launch = extensionExecutionRequest(prepared);
    assert.equal(launch.authorization.result.snapshot.effectiveConstraints.runner, prepared.backend);
    assert.deepEqual(launch.readOnlyMounts, prepared.readOnlyMounts);
    assert.deepEqual(launch.writableMounts, prepared.writableMounts);
    assert.equal(Object.isFrozen(prepared), true);
    for (const directory of ["node", "python", "browsers", "tools"]) {
      await assert.rejects(authorizeRuntimeInstallation(root, [directory], authorization), /隔离项目不能修改/);
    }
    for (const tool of ["browser_install", "fingerprint_install"]) {
      await assert.rejects(withSecurityContext({ projectDir: root, constraints: { network: "deny" } },
        () => browserCall(root, tool, { confirm: true })), { code: "BROWSER_RUNTIME_READ_ONLY" });
    }
    const environment = await browserCall(root, "browser_environment");
    assert.equal(environment.isError, false);
    const container = projectContainers.status().find(entry => entry.project === root);
    const skillRoot = join(root, ".pi", "skills", "shared-environment-fixture");
    mkdirSync(skillRoot, { recursive: true });
    const script = join(skillRoot, "run.mjs");
    writeFileSync(script, "console.log(JSON.stringify({project:process.env.PINORY_PROJECT_DIR,data:JSON.parse(process.env.PINORY_DATA_DIRS).project}))");
    for (const skill of [false, true]) {
      const plan = await prepareExtensionCommand({ projectDir: root, command: "node", args: skill ? [script] : ["--version"], authorization,
        ...(skill ? { extensionId: "shared-environment-fixture", extensionKind: "skill" as const, packageRoot: skillRoot, environment: { language: "node" } } : {}) });
      const result = await new ExecutionRunner(getSecurityRuntime(root).broker).run(extensionExecutionRequest(plan));
      assert.equal(result.code, 0, result.stderr);
      if (skill) assert.match(JSON.parse(result.stdout).data, /^\/workspace\/\.pi\/data\/skill\./);
      assert.equal(projectContainers.status().find(entry => entry.project === root)?.name, container?.name,
        "ordinary commands and Skills share the live browser's project container");
    }
    assert.equal((await browserCall(root, "browser_environment")).isError, false, "browser Worker remains usable");
  } finally { await stopBrowserServices(root); await projectContainers.removeProject(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("strict Skill execution keeps the prepared backend and writable data mount through the final child", {
  timeout: 60000, skip: strictRunnerAvailable ? false : "Set PINORY_TEST_SUPERVISOR_IMAGE and configure an isolated Runner to execute a real container test"
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-strict-extension-plan-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "trusted", executionMode: "project-isolated" });
    const authorization = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      command: "node -e <managed-data-write>", constraints: { cwd: root, runner: "isolated-strict", network: "deny" } });
    const source = "const fs=require('node:fs');const path=require('node:path');const data=JSON.parse(process.env.PINORY_DATA_DIRS);"
      + "fs.writeFileSync(path.join(data.default,'execution-plan.txt'),'mounted');"
      + "process.stdout.write(JSON.stringify({backend:process.env.PINORY_RUNNER_BACKEND,project:process.env.PINORY_PROJECT_DIR,data:data.default}))";
    const plan = await prepareExtensionCommand({ projectDir: root, extensionId: "plan-fixture", extensionKind: "skill", packageRoot: root,
      command: "node", args: ["-e", source], environment: { language: "node" }, authorization });
    const runner = new ExecutionRunner(getSecurityRuntime(root).broker);
    const result = await runner.run(extensionExecutionRequest(plan));
    assert.equal(result.code, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.backend, plan.backend);
    assert.equal(output.project, "/workspace");
    const dataMount = plan.writableMounts.find(mount => output.data === mount.target || output.data.startsWith(mount.target + "/"));
    assert.ok(dataMount, `No writable mount maps the container data directory ${output.data}`);
    const dataSuffix = output.data.slice(dataMount.target.length).split("/").filter(Boolean);
    assert.equal(readFileSync(join(dataMount.source, ...dataSuffix, "execution-plan.txt"), "utf8"), "mounted");
    assert.equal(plan.authorization.result.snapshot.effectiveConstraints.runner, plan.backend);
  } finally { await projectContainers.removeProject(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("runtime installation respects isolation, parent roots, read-only ceilings, source writes and networking", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-permissions-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "trusted", executionMode: "host-unrestricted" });
    const authorization = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute", command: "node --version" });
    const allowed = await authorizeRuntimeInstallation(root, ["python"], authorization);
    assert.equal(sharedRuntimeInstallationAvailable(root, ["python"], authorization), true);
    assert.equal(allowed.request.resource?.kind === "path" && allowed.request.resource.path, join(runtimeDir, "python"));
    assert.equal(allowed.request.capability, "fs.write");
    assert.equal(allowed.result.snapshot.effectiveConstraints.network, "allow",
      "the transient runtime preparation must receive the approved download network");
    const isolatedAuthorization = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      command: "node --version", constraints: { cwd: root, roots: [root], runner: "isolated-strict" } });
    assert.equal(sharedRuntimeInstallationAvailable(root, ["python"], isolatedAuthorization), false);
    assert.equal(withSecurityContext({ projectDir: root, constraints: { roots: [root] } },
      () => sharedRuntimeInstallationAvailable(root, ["python"], authorization)), false);
    await assert.rejects(authorizeRuntimeInstallation(root, ["browsers"], isolatedAuthorization), /隔离项目不能修改/);
    const appChain = [{ kind: "project" as const, id: root },
      { kind: "app" as const, id: "pinory-browser", version: "0.22.4", fingerprint: "f".repeat(64) }];
    const appAuthorization = await authorizeExecutionAsync({ projectDir: root, source: "app", capability: "browser-control",
      operation: "fingerprint_install", chain: appChain });
    const appInstall = await withSecurityContext({ projectDir: root,
      chain: [{ kind: "project", id: root }, { kind: "app", id: "pinory-browser", label: "浏览器" }] },
    () => authorizeRuntimeInstallation(root, ["browsers"], appAuthorization));
    assert.equal(appInstall.request.principal.chain.find(item => item.kind === "app")?.fingerprint, "f".repeat(64),
      "host installation authorization must preserve the checked extension fingerprint");
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { roots: [root] } }, () => authorizeRuntimeInstallation(root, ["python"])), /范围/);
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { roots: [root] } }, () => authorizeRuntimeInstallation(root, ["python"], authorization)), /范围/);
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { network: "deny" } }, () => authorizeRuntimeInstallation(root, ["python"])), error => {
      assert.match((error as Error).message, /运行组件准备失败（python）.*联网/);
      assert.equal((error as any).stage, "runtime-install");
      assert.deepEqual((error as any).runtimeDirectories, ["python"]);
      return true;
    });
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { roots: [root], readOnly: true } }, () => authorizeRuntimeInstallation(root, ["python"], authorization)), /只允许读取|仅读取/);
    await assert.rejects(authorizeRuntimeInstallation(root, ["../escape"], authorization), /Invalid/);
    const chain = [{ kind: "project" as const, id: root }, { kind: "app" as const, id: "fixture" }];
    setSourcePermission(root, { kind: "app", id: "fixture" }, "files-write", "deny");
    await assert.rejects(withSecurityContext({ projectDir: root, chain }, () => authorizeRuntimeInstallation(root, ["python"])), /阻止|拒绝/);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("allowlisted runtime preparation can request one exact host destination from an isolated project", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-runtime-catalog-permissions-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "trusted", executionMode: "project-isolated" });
    const download = await authorizeRuntimeCatalogDownload(root, "tools/rg");
    assert.equal(download.request.capability, "net.connect");
    assert.equal(download.result.snapshot.effectiveConstraints.network, "allow");
    const install = await authorizeRuntimeCatalogInstallation(root, "tools/rg", "15.2.0", "linux", "x64");
    assert.equal(install.request.capability, "fs.write");
    assert.equal(install.request.operation, "runtime.install");
    assert.equal(install.request.resource?.kind, "path");
    assert.equal(install.request.resource?.path,
      join(runtimeDir, "tools", "rg", "15.2.0", "linux-x64"));
    assert.equal(install.result.snapshot.effectiveConstraints.runner, "isolated-strict");
    await assert.rejects(authorizeRuntimeCatalogInstallation(root, "tools/rg", "15.2.0", "freebsd", "x64"),
      /Unsupported runtime component target/);
    await assert.rejects(withSecurityContext({ projectDir: root, constraints: { readOnly: true } },
      () => authorizeRuntimeCatalogInstallation(root, "node", "22.21.1", "linux", "x64")), /只允许读取/);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("dependency installation refuses to request or use a direct network path when the project denies networking", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-dependency-network-deny-"));
  const execution = { request: { principal: { chain: [{ kind: "project" as const, id: root }] } },
    result: { snapshot: { effectiveConstraints: { network: "deny" as const } } } } as any;
  try {
    await assert.rejects(authorizeDependencyInstallation(root, execution, { kind: "skill", id: "fixture" }), /禁止直接联网下载/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("dependency installation carries approved network access only on the preparation authorization", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-dependency-network-allow-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "smart", executionMode: "project-isolated" });
    const broker = getSecurityRuntime(root).broker;
    broker.addGrant({ capability: "process.exec", category: "execution", scope: "project", effect: "allow",
      principalId: "*", projectId: root, owner: { kind: "runtime", id: "pinory-runtime" } });
    broker.addGrant({ capability: "net.connect", category: "network", operation: "extension.dependencies.install",
      scope: "project", effect: "allow", principalId: "*", projectId: root,
      owner: { kind: "runtime", id: "pinory-runtime" } });
    const execution = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      command: "python scripts/run.py", constraints: { cwd: root, roots: [root], runner: "isolated-strict" } });
    const preparation = await authorizeDependencyInstallation(root, execution, { kind: "skill", id: "fixture" });
    assert.equal(preparation.request.capability, execution.request.capability);
    assert.equal(preparation.result.snapshot.effectiveConstraints.network, "allow");
    assert.equal(preparation.result.snapshot.effectiveConstraints.runner, "isolated-strict");
    assert.deepEqual(preparation.result.snapshot.effectiveConstraints.roots, [root]);
    assert.equal(execution.result.snapshot.effectiveConstraints.network, undefined);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("private preparation respects read-only calls while offline assets retain network denial", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-private-install-ceilings-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "trusted", executionMode: "project-isolated" });
    const owner = { kind: "skill" as const, id: "fixture", dataRoot: join(root, ".pi", "data", "skill.fixture"), networkRequired: false };
    const execution = await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "command-execute",
      command: "python <offline-fixture>", constraints: { cwd: root, roots: [root], network: "deny" } });
    const readOnly = { ...execution, result: { ...execution.result, snapshot: { ...execution.result.snapshot,
      effectiveConstraints: { ...execution.result.snapshot.effectiveConstraints, readOnly: true } } } };
    await assert.rejects(authorizeDependencyInstallation(root, readOnly, owner), /只允许读取/);
    const offline = await authorizeDependencyInstallation(root, execution, owner);
    assert.equal(offline.request.capability, "process.exec");
    assert.equal(offline.result.snapshot.effectiveConstraints.network, "deny");
    assert.deepEqual(offline.result.snapshot.effectiveConstraints.roots, [root]);
    assert.equal(execution.result.snapshot.effectiveConstraints.readOnly, undefined);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});
