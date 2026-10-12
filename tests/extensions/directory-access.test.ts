import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { authorizeExecutionAsync, evaluateExecutionRequest, resolveExecutionContext, type ExecutionRequest } from "../../app/core/execution-policy.ts";
import { readProjectRuntimeSettings, writeProjectRuntimeSettings } from "../../app/core/project-settings.ts";
import { buildDir } from "../../app/core/paths.ts";
import { withSecurityContext } from "../../app/core/security/context.ts";
import { createSystemPrincipal } from "../../app/core/security/broker.ts";
import { extensionStorageAccess, planExtensionDataAccess } from "../../app/core/security/directory-access.ts";
import { createDefaultSecurityPolicy, evaluateCapabilityRequest } from "../../app/core/security/policy.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "../../app/core/security/runtime.ts";
import { planRunnerWorker } from "../../app/core/security/worker-client.ts";
import { RunnerUnavailableError } from "../../app/core/security/runner.ts";
import { prepareExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";

test("own storage remains usable under manual, background, project and parent restrictions for either extension kind", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-own-storage-"));
  const projectDir = join(root, "project"); mkdirSync(projectDir);
  try {
    for (const extensionKind of ["app", "plugin"] as const) {
      const base = { projectDir, source: extensionKind, extensionKind, extensionId: "fixture",
        extensionDataScopes: ["project", "global", "system"] as ExecutionRequest["extensionDataScopes"],
        extensionInstallationScope: "system" as const, extensionAgentDir: join(root, "userdata", ".pi"), directoryAccess: "data" as const };
      for (const approvalMode of ["manual", "smart", "off", "trusted"] as const) {
        writeProjectRuntimeSettings(projectDir, { approvalMode, directoryRestriction: "project", executionProfile: "isolated-strict" });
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
  } finally { clearSecurityRuntime(projectDir); rmSync(root, { recursive: true, force: true }); }
});

test("project file access can manage .pi and other extension data through reusable ordinary approval", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-other-storage-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "manual", directoryRestriction: "project" });
    const request = { projectDir: root, source: "app" as const, capability: "file-write" as const,
      extensionKind: "app" as const, extensionId: "fixture-files", directoryAccess: "project" as const };
    const runtime = getSecurityRuntime(root);
    const first = authorizeExecutionAsync({ ...request, resource: join(root, ".pi", "settings.json") });
    assert.equal(runtime.approvals.list().length, 1);
    assert.equal(runtime.approvals.list()[0].request.capability, "fs.write");
    runtime.approvals.approve(runtime.approvals.list()[0].id, "project");
    await first;
    for (const target of ["plugin.other", "app.other"]) {
      const receipt = await authorizeExecutionAsync({ ...request, resource: join(root, ".pi", "data", target, "state.json") });
      assert.equal(receipt.result.effect, "allow");
      assert.equal(runtime.approvals.list().length, 0);
    }
    await assert.rejects(authorizeExecutionAsync({ ...request, resource: join(root, "..", "outside.txt") }), /资源路径/);
  } finally { clearSecurityRuntime(root); rmSync(root, { recursive: true, force: true }); }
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

test("data-only worker planning keeps project identity separate from mounted business directories", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-data-worker-plan-"));
  try {
    const context = resolveExecutionContext({ projectDir: root, extensionId: "fixture", extensionKind: "plugin", directoryAccess: "data" }, readProjectRuntimeSettings(root));
    const constraints = { ...context.constraints!, runner: "container" as const };
    const request = { capability: "plugin.load" as const, operation: "service.start", constraints,
      principal: createSystemPrincipal({ projectPath: root, chain: [{ kind: "plugin", id: "fixture" }] }) };
    const result = evaluateCapabilityRequest(request, { policy: { ...createDefaultSecurityPolicy(), approvalMode: "trusted" } });
    if (!existsSync(join(buildDir, "server", "security-worker.js"))) {
      assert.throws(() => planRunnerWorker(root, { request, result }),
        (error: unknown) => error instanceof RunnerUnavailableError && error.backend === "container");
      return;
    }
    const plan = planRunnerWorker(root, { request, result });
    assert.equal(plan.cwd, context.constraints?.extensionStorage?.data.default);
    assert.equal(plan.projectDir, "/pinory/project");
    assert.equal(plan.mounts.some(mount => mount.source === root), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
