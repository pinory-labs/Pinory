import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createExtensionAuthorizer } from "./extension-authorization.ts";
import { authorizeExecutionAsync, evaluateExecutionRequest, resolveExecutionContext } from "./execution-policy.ts";
import { agentDir, resourcesDir, resourceExtensionsDir } from "./paths.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { canAccessExecutionDirectory, canUseExecutionCwd, isExtensionPackageDirectory } from "./security/directory-access.ts";
import { ExecutionRunner, getRunnerCapabilities } from "./security/runner.ts";
import { prepareExtensionCommand, extensionExecutionRequest } from "./extension-environment.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";
import { installedPackageReadPath, markExtensionPackage, markInstalledPackageRead } from "./extension-code.ts";
import { writeSourcePermission } from "./security/source-permissions.ts";

const testSupervisorImage = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();
if (testSupervisorImage) process.env.PINORY_CONTAINER_IMAGE = testSupervisorImage;

function fixture(t: test.TestContext, scope: "project" | "global" = "project") {
  const root = mkdtempSync(join(tmpdir(), "pinory-extension-code-")), project = join(root, "project");
  if (scope === "global") mkdirSync(join(agentDir, "apps"), { recursive: true });
  const pkg = scope === "project" ? join(project, ".pi/apps/example") : mkdtempSync(join(agentDir, "apps/pinory-code-test-")); mkdirSync(pkg, { recursive: true });
  const id = basename(pkg);
  writeFileSync(join(pkg, "app.json"), JSON.stringify({ id }));
  writeFileSync(join(pkg, "runtime.mjs"), "export const value = 42;");
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({ apps: { entries: { [id]: { enabled: true } } } }));
  writeProjectRuntimeSettings(project, { approvalMode: "trusted", executionMode: "project-isolated" });
  const fixture = { root, project, pkg, id, usesContainer: false };
  t.after(async () => {
    try { if (fixture.usesContainer) await projectContainers.removeProject(project); }
    finally {
      await flushSecurityAuditLogs(); clearSecurityRuntime(project);
      rmSync(root, { recursive: true, force: true });
      if (scope === "global") rmSync(pkg, { recursive: true, force: true });
    }
  });
  return fixture;
}

test("global installed code reads stay read-only for Agent, user inspect and App", async t => {
  const f = fixture(t, "global"), resource = join(f.pkg, "runtime.mjs");
  for (const source of ["pi", "system", "app"] as const) {
    const request = { projectDir: f.project, source, capability: "file-read" as const, resource,
      ...(source === "app" ? { extensionId: f.id, extensionKind: "app" as const } : {}) };
    const receipt = await authorizeExecutionAsync(request);
    assert.equal(receipt.result.effect, "allow");
    assert.equal(receipt.result.snapshot.effectiveConstraints.readOnly, true);
    const write = evaluateExecutionRequest({ ...request, capability: "file-write" });
    assert.equal(write.effect, "deny");
    assert.match(write.reason ?? "", /资源|更新/);
    const marked = markInstalledPackageRead(request);
    assert.ok(installedPackageReadPath(marked));
    assert.equal(installedPackageReadPath(JSON.parse(JSON.stringify(marked))), undefined);
    assert.equal(installedPackageReadPath({ ...marked, resource: join(f.pkg, "auth.json") }), undefined);
  }
  mkdirSync(join(f.pkg, "runtime")); writeFileSync(join(f.pkg, "runtime/helper.ts"), "export const helper = 1;");
  assert.equal((await authorizeExecutionAsync({ projectDir: f.project, source: "pi", capability: "file-read", resource: join(f.pkg, "runtime/helper.ts") })).result.effect, "allow");
  writeSourcePermission(f.project, { kind: "agent", id: "project-agent" }, "files-read", "deny");
  await assert.rejects(authorizeExecutionAsync({ projectDir: f.project, source: "pi", capability: "file-read", resource }), /禁止/);
});

test("extensions share Agent global reads while writes and outside paths stay restricted", async t => {
  const f = fixture(t, "global");
  const request = (resource: string) => ({ projectDir: f.project, source: "plugin" as const, capability: "file-read" as const,
    resource, extensionId: "reader", extensionKind: "plugin" as const });
  for (const part of [".env", "auth.json", "credentials.txt", "data/state.txt", "state.db", "config.json", "node_modules/mod/index.js"]) {
    const path = join(f.pkg, part); mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, "private");
    assert.equal(evaluateExecutionRequest(request(path)).effect,
      evaluateExecutionRequest({ projectDir: f.project, source: "pi", capability: "file-read", resource: path }).effect, part);
    assert.equal(evaluateExecutionRequest({ ...request(path), capability: "file-write" }).effect, "deny", part);
  }
  const uninstalled = join(f.root, "not-installed/readme.md");
  mkdirSync(join(uninstalled, ".."), { recursive: true }); writeFileSync(uninstalled, "private");
  assert.equal(evaluateExecutionRequest(request(uninstalled)).effect, "deny");
  const outside = join(f.root, "private"); mkdirSync(outside); writeFileSync(join(outside, "secret.md"), "private");
  symlinkSync(outside, join(f.pkg, "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(evaluateExecutionRequest(request(join(f.pkg, "escape/secret.md"))).effect, "deny");
  assert.equal(evaluateExecutionRequest({ ...request(join(f.pkg, "runtime.mjs")), source: "app", extensionId: "reader", extensionKind: "app" }).effect, "allow");
});

test("verified MCP package cwd is executable without widening business roots", async t => {
  const f = fixture(t);
  const plugin = "pi-knowledge", packagePath = join(f.project, ".pi", "extensions", plugin);
  mkdirSync(packagePath, { recursive: true });
  writeFileSync(join(packagePath, "plugin.json"), JSON.stringify({ id: plugin }));
  writeFileSync(join(f.project, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { [plugin]: { enabled: true } } } }));
  const authorize = createExtensionAuthorizer({ cwd: f.project, agentDir, extensionId: plugin, extensionKind: "plugin", expectedPath: packagePath });
  const request = { projectDir: f.project, source: "plugin" as const, capability: "mcp-start" as const, resourceKind: "command" as const,
    resource: process.execPath, constraints: { cwd: packagePath } };
  const authorization = await authorize(request);
  const constraints = authorization.result.snapshot.effectiveConstraints;
  assert.equal(canUseExecutionCwd(constraints, packagePath), true);
  assert.equal(canAccessExecutionDirectory(constraints, packagePath, f.project), true);
  assert.equal(isExtensionPackageDirectory(constraints, packagePath), true);
  assert.deepEqual(constraints.roots, [resolve(f.project), agentDir, resourcesDir]);
  // Managed Workers derive their boundary a second time after authorization.
  // That derivation must retain the host-issued package identity, otherwise a
  // mapped Worker receives /pinory/packages/<id> in its init message without
  // an allowed Supervisor mount for that package.
  const rebound = resolveExecutionContext(markExtensionPackage({ projectDir: f.project, extensionId: plugin,
    extensionKind: "plugin" as const, extensionDataScopes: ["project" as const], extensionInstallationScope: "project" as const,
    constraints }, packagePath)).constraints;
  assert.equal(rebound?.extensionStorage?.packagePath, packagePath);
  await t.test("package execution uses the managed runtime for its backend", {
    skip: testSupervisorImage && getRunnerCapabilities().some(item => item.backend === "isolated-strict" && item.available)
      ? false : "Set PINORY_TEST_SUPERVISOR_IMAGE and configure an isolated Runner to execute a real container test"
  }, async () => {
    f.usesContainer = true;
    const plan = await prepareExtensionCommand({ projectDir: f.project, extensionId: plugin, extensionKind: "plugin",
      packageRoot: packagePath, command: "node", args: ["-e", "process.stdout.write(process.cwd())"], cwd: packagePath, authorization });
    const result = await new ExecutionRunner(getSecurityRuntime(f.project).broker).run(extensionExecutionRequest(plan));
    assert.equal(result.code, 0, result.stderr);
    const packageMount = plan.readOnlyMounts.find(mount => resolve(mount.source) === resolve(packagePath));
    assert.ok(packageMount, "the verified package must have an execution-owned read-only mount");
    assert.equal(result.stdout.replaceAll("\\", "/"), packageMount.target.replaceAll("\\", "/"));
  });
  await assert.rejects(authorize({ ...request, constraints: { cwd: resourceExtensionsDir } }), /工作目录/);
  const packageWrite = { ...request, capability: "file-write" as const, resourceKind: "path" as const, resource: join(packagePath, "runtime.mjs") };
  await assert.rejects(authorize(packageWrite), /修改项目配置/);
  writeSourcePermission(f.project, { kind: "plugin", id: plugin }, "project-config", "allow");
  assert.equal((await authorize(packageWrite)).result.effect, "allow");
  assert.equal(evaluateExecutionRequest({ ...request, extensionId: plugin, extensionKind: "plugin",
    constraints: { cwd: resourceExtensionsDir, extensionStorage: { id: plugin, kind: "plugin", data: {}, packagePath: resourceExtensionsDir } } }).effect, "deny", "plain fields cannot forge an outside-project installation identity");
});

test("third-party installed MCP uses the same package cwd entitlement", async t => {
  const f = fixture(t), id = "external-worker", pkg = join(f.project, ".pi/extensions", id);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "plugin.json"), JSON.stringify({ id }));
  writeFileSync(join(f.project, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { [id]: { enabled: true } } } }));
  const authorize = createExtensionAuthorizer({ cwd: f.project, agentDir, extensionId: id, extensionKind: "plugin", expectedPath: pkg });
  const receipt = await authorize({ projectDir: f.project, source: "plugin", capability: "mcp-start", resourceKind: "command",
    resource: process.execPath, constraints: { cwd: pkg } });
  assert.equal(receipt.result.effect, "allow");
  assert.equal(canUseExecutionCwd(receipt.result.snapshot.effectiveConstraints, pkg), true);
  assert.equal(canAccessExecutionDirectory(receipt.result.snapshot.effectiveConstraints, pkg, f.project), true);
  assert.equal(canUseExecutionCwd(receipt.result.snapshot.effectiveConstraints, f.project, f.project), true);
});
