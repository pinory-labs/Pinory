import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { authorizeExecutionAsync, evaluateExecutionRequest, resolveExecutionContext, type ExecutionRequest } from "../../app/core/execution-policy.ts";
import { readProjectRuntimeSettings, writeProjectRuntimeSettings } from "../../app/core/project-settings.ts";
import { agentDir, buildDir } from "../../app/core/paths.ts";
import { withSecurityContext } from "../../app/core/security/context.ts";
import { createSystemPrincipal } from "../../app/core/security/broker.ts";
import { canUseExecutionCwd, extensionStorageAccess, planExtensionDataAccess } from "../../app/core/security/directory-access.ts";
import { createDefaultSecurityPolicy, evaluateCapabilityRequest } from "../../app/core/security/policy.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "../../app/core/security/runtime.ts";
import { writeSourcePermission } from "../../app/core/security/source-permissions.ts";
import { flushSecurityAuditLogs } from "../../app/core/security/audit.ts";
import { planRunnerWorker } from "../../app/core/security/worker-client.ts";
import { RunnerUnavailableError } from "../../app/core/security/runner.ts";
import { prepareExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";

test("own storage remains usable under manual, background, project and parent restrictions for either extension kind", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-own-storage-"));
  const projectDir = join(root, "project"); mkdirSync(projectDir);
  mkdirSync(join(root, "userdata"));
  try {
    for (const extensionKind of ["app", "plugin"] as const) {
      const base = { projectDir, source: extensionKind, extensionKind, extensionId: "fixture",
        extensionDataScopes: ["project", "global", "system"] as ExecutionRequest["extensionDataScopes"],
        extensionInstallationScope: "system" as const, extensionAgentDir: join(root, "userdata", ".pi") };
      prepareExtensionDataDirectories({ id: base.extensionId, kind: extensionKind, projectDir,
        agentDir: base.extensionAgentDir, dataScopes: base.extensionDataScopes, installationScope: base.extensionInstallationScope });
      for (const approvalMode of ["manual", "smart", "off", "trusted"] as const) {
        writeProjectRuntimeSettings(projectDir, { approvalMode, executionMode: "project-isolated" });
        const context = resolveExecutionContext({ ...base, capability: "file-read" as const });
        const data = context.constraints!.extensionStorage!.data;
        for (const layer of ["project", "global"] as const) for (const capability of ["file-read", "file-write"] as const) {
          const receipt = await withSecurityContext({ projectDir, constraints: { roots: [] }, background: true }, () =>
            authorizeExecutionAsync({ ...base, capability, resource: join(data[layer]!, "state.json") }));
          assert.equal(receipt.result.effect, "allow");
          assert.deepEqual(receipt.result.snapshot.effectiveConstraints.roots, []);
          assert.equal(receipt.result.snapshot.effectiveConstraints.extensionStorage?.data.global, data.global);
        }
        assert.equal(getSecurityRuntime(projectDir).approvals.list().length, 0);
        assert.equal(evaluateExecutionRequest({ ...base, capability: "file-write", resource: join(data.system!, "immutable.json") }).effect, "deny");
        const policy = createDefaultSecurityPolicy([projectDir]);
        const principal = createSystemPrincipal({ projectPath: projectDir, chain: [{ kind: extensionKind, id: "fixture" }] });
        const request = { principal, constraints: context.constraints, operation: "fixture", approvalRequired: true };
        for (const capability of ["process.exec", "net.connect", "secret.use"] as const) {
          assert.equal(evaluateCapabilityRequest({ ...request, capability }, { policy }).effect, "ask");
        }
      }
    }
  } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("global extension data can be used as a worker directory without granting the rest of the host state", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-global-worker-cwd-"));
  try {
    const context = resolveExecutionContext({ projectDir: root, extensionId: "fixture", extensionKind: "plugin",
      extensionDataScopes: ["global"], extensionInstallationScope: "global" }, {
      ...readProjectRuntimeSettings(root), executionMode: "project-isolated"
    });
    const data = context.constraints!.extensionStorage!.data;
    assert.equal(canUseExecutionCwd(context.constraints!, data.global!, root), true);
    assert.equal(canUseExecutionCwd(context.constraints!, agentDir, root), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("project configuration needs a grant before ordinary approval and outer boundaries apply", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-other-storage-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "manual", executionMode: "project-isolated" });
    const request = { projectDir: root, source: "app" as const, capability: "file-write" as const,
      extensionKind: "app" as const, extensionId: "fixture-files" };
    const runtime = getSecurityRuntime(root);
    const settings = readProjectRuntimeSettings(root);
    mkdirSync(join(root, ".pi", "apps", "other"), { recursive: true });
    mkdirSync(join(root, ".pi", "extensions", "other"), { recursive: true });
    const projectPaths = [join(root, ".pi", "settings.json"), join(root, ".pi", "apps", "other", "main.mjs"),
      join(root, ".pi", "extensions", "other", "index.ts"), join(root, ".pi", "agents", "default", "sessions", "chat.jsonl")];
    for (const resource of projectPaths) {
      assert.equal(evaluateExecutionRequest(resolveExecutionContext({ ...request, resource }, settings), settings).effect, "deny");
    }
    assert.equal(runtime.approvals.list().length, 0);
    for (const target of ["plugin.other", "app.other"]) {
      assert.equal(evaluateExecutionRequest(resolveExecutionContext({ ...request, resource: join(root, ".pi", "data", target, "state.json") }, settings), settings).effect, "deny");
      assert.equal(runtime.approvals.list().length, 0);
    }
    await assert.rejects(authorizeExecutionAsync({ ...request, resource: join(root, "..", "outside.txt") }), /资源路径/);
    await assert.rejects(authorizeExecutionAsync({ ...request, resource: join(agentDir, "settings.json") }), /资源路径|文件范围/);
    writeSourcePermission(root, { kind: "app", id: "fixture-files" }, "project-config", "allow");
    for (const resource of projectPaths) {
      assert.equal(evaluateExecutionRequest(resolveExecutionContext({ ...request, resource }, settings), settings).effect, "ask");
    }
    for (const executionMode of ["project-isolated", "host-unrestricted"] as const) {
      writeProjectRuntimeSettings(root, { approvalMode: "off", executionMode });
      for (const extensionKind of ["app", "plugin"] as const) for (const resource of projectPaths) {
        writeSourcePermission(root, { kind: extensionKind, id: "fixture-files" }, "project-config", "allow");
        const allowed = await authorizeExecutionAsync({ ...request, source: extensionKind, extensionKind, resource });
        assert.equal(allowed.result.effect, "allow");
      }
    }
  } finally { clearSecurityRuntime(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("a different extension or kind cannot inherit another owner's automatic data access", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-storage-owner-"));
  try {
    const context = resolveExecutionContext({ projectDir: root, extensionId: "fixture", extensionKind: "plugin",
      extensionInstallationScope: "global", extensionDataScopes: ["global"], extensionAgentDir: join(root, "userdata", ".pi") });
    const constraints = context.constraints!;
    const resource = { kind: "path" as const, path: join(constraints.extensionStorage!.data.global!, "state.json") };
    const policy = createDefaultSecurityPolicy([root]);
    for (const owner of [{ kind: "plugin", id: "other" }, { kind: "app", id: "fixture" }] as const) {
      const result = evaluateCapabilityRequest({ capability: "fs.write", operation: "fixture", resource, constraints,
        principal: createSystemPrincipal({ projectPath: root, chain: [owner] }) }, { policy });
      assert.equal(result.effect, "ask", "Other owners fall back to ordinary project-file approval");
      assert.equal(result.snapshot.effectiveConstraints.extensionStorage, undefined);
    }
    const inherited = withSecurityContext({ projectDir: root, constraints }, () => resolveExecutionContext({ projectDir: root }));
    assert.equal(inherited.constraints?.extensionStorage, undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("linked children and replaced allocation roots cannot claim automatic data access", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-storage-links-"));
  try {
    const data = prepareExtensionDataDirectories({ projectDir: root, id: "fixture", kind: "plugin" });
    const constraints = { roots: [], extensionStorage: { id: "fixture", kind: "plugin" as const, data } };
    const outside = join(root, "outside"); mkdirSync(outside);
    const linkType = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(outside, join(data.default!, "escape"), linkType);
    assert.equal(extensionStorageAccess(constraints, join(data.default!, "escape", "new.txt")), undefined);
    rmSync(data.default!, { recursive: true }); symlinkSync(outside, data.default!, linkType);
    assert.equal(extensionStorageAccess(constraints, join(data.default!, "new.txt")), undefined);
    assert.throws(() => planExtensionDataAccess(data, "container"), /contains a link/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("strict worker planning mounts only host-approved project roots and owned data", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-data-worker-plan-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "project-isolated" });
    const context = resolveExecutionContext({ projectDir: root, extensionId: "fixture", extensionKind: "plugin" }, readProjectRuntimeSettings(root));
    const constraints = { ...context.constraints!, runner: "container" as const };
    const request = { capability: "plugin.load" as const, operation: "service.start", constraints,
      principal: createSystemPrincipal({ projectPath: root, chain: [{ kind: "plugin", id: "fixture" }] }) };
    const result = evaluateCapabilityRequest(request, { policy: { ...createDefaultSecurityPolicy(), approvalMode: "trusted" } });
    if (!existsSync(join(buildDir, "server", "security-worker.mjs"))) {
      assert.throws(() => planRunnerWorker(root, { request, result }),
        (error: unknown) => error instanceof RunnerUnavailableError && error.backend === "container");
      return;
    }
    const plan = planRunnerWorker(root, { request, result });
    assert.equal(plan.cwd, root);
    assert.equal(plan.projectDir, "/workspace");
    assert.equal(plan.mounts.some(mount => mount.source === root), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
