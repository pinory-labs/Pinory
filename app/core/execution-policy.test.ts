import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { authorizeExecutionAsync, enforceExecution, enforceExecutionAsync, evaluateExecutionRequest, ExecutionPolicyError, extensionDataRoot, findDangerousCommandReason } from "./execution-policy.ts";
import type { ProjectRuntimeSettings } from "./project-settings.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { agentDir, resourcesDir } from "./paths.ts";

const baseSettings: ProjectRuntimeSettings = {
  directoryRestriction: "unrestricted",
  disabledCapabilityTools: [],
  codemodeEnabled: false,
  executionProfile: "trusted-local",
  approvalMode: "smart",
  approvalTimeoutMs: 60_000
};

test("caller roots cannot enlarge strict isolation and empty roots remain denied", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-root-intersection-"));
  try {
    const request = { projectDir, capability: "file-read" as const, source: "plugin" as const,
      resource: join(dirname(projectDir), "outside.txt"), constraints: { roots: [dirname(projectDir)] } };
    assert.equal(evaluateExecutionRequest(request, { ...baseSettings, executionProfile: "isolated-strict" }).effect, "deny");
    assert.equal(evaluateExecutionRequest({ ...request, resource: join(projectDir, "inside.txt"), constraints: { roots: [] } }, baseSettings).effect, "deny");
    const strict = { ...baseSettings, executionProfile: "isolated-strict" as const };
    const dataRequest = { ...request, extensionId: "demo", constraints: undefined };
    assert.equal(evaluateExecutionRequest({ ...dataRequest, resource: join(extensionDataRoot(projectDir, "demo")!, "state.json") }, strict).effect, "allow");
    assert.equal(evaluateExecutionRequest({ ...dataRequest, resource: join(projectDir, "sibling.txt") }, strict).effect, "allow");
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("local policy allows ordinary project commands", () => {
  assert.deepEqual(evaluateExecutionRequest({
    projectDir: "C:/project",
    capability: "command-execute",
    source: "rpc",
    command: "pnpm test"
  }, baseSettings), { effect: "allow" });
});

test("local policy blocks privilege escalation and shell command substitution", () => {
  assert.match(findDangerousCommandReason("sudo rm -rf ./tmp") ?? "", /sudo/);
  assert.match(findDangerousCommandReason("node -e \"console.log($(Get-Location))\"") ?? "", /命令替换/);
});

test("project restriction applies to explicit resources", () => {
  assert.deepEqual(evaluateExecutionRequest({
    projectDir: "C:/project",
    capability: "file-write",
    source: "pi",
    resource: "../outside.txt"
  }, { ...baseSettings, directoryRestriction: "project" }), {
    effect: "deny",
    reason: "资源路径超出当前项目目录"
  });
});

test("extension file access follows the host project directory boundary", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-data-scope-"));
  try {
    const privateFile = join(projectDir, ".pi", "data", "plugin.demo", "state.json");
    const siblingFile = join(projectDir, ".pi", "data", "plugin.other", "state.json");
    const privateDecision = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: privateFile,
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, directoryRestriction: "project" });
    const siblingDecision = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: siblingFile,
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, directoryRestriction: "project" });
    const outsideDecision = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: join(dirname(projectDir), "pinory-data-scope-outside.txt"),
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, directoryRestriction: "project" });
    assert.equal(privateDecision.effect, "allow");
    assert.equal(siblingDecision.effect, "allow");
    assert.equal(outsideDecision.effect, "deny");
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("a host supplied data root may only narrow the extension root", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-data-root-"));
  try {
    const instanceRoot = join(projectDir, ".pi", "data", "app.pkg", "editor", "default");
    const allowed = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: join(instanceRoot, "state.json"),
      extensionId: "pkg:editor", extensionKind: "app", directoryRoot: instanceRoot
    }, baseSettings);
    const escaped = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: join(projectDir, "outside.txt"),
      extensionId: "pkg:editor", extensionKind: "app", directoryRoot: projectDir
    }, baseSettings);
    assert.equal(allowed.effect, "allow");
    assert.equal(escaped.effect, "deny");
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("declared extension roots are intersected with strict isolation roots", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-data-isolation-"));
  try {
    const inside = join(projectDir, ".pi", "data", "plugin.demo", "state.json");
    const outside = join(projectDir, "..", "outside.txt");
    const insideDecision = evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: inside,
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, executionProfile: "isolated-strict" });
    const outsideDecision = evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: outside,
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, executionProfile: "isolated-strict" });
    assert.equal(insideDecision.effect, "allow");
    assert.equal(outsideDecision.effect, "deny");
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("unrestricted extension access is not silently reduced to the project root", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-unrestricted-scope-"));
  try {
    const outside = join(dirname(projectDir), "pinory-unrestricted-target.txt");
    const decision = evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: outside,
      extensionId: "demo", extensionKind: "plugin"
    }, baseSettings);
    assert.equal(decision.effect, "allow");
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("system extension data stays read-only even when its general directory scope is unrestricted", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-system-data-"));
  try {
    const systemFile = join(extensionDataRoot(resourcesDir, "demo", "plugin")!, "state.json");
    const decision = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: systemFile,
      extensionId: "demo", extensionKind: "plugin",
      extensionInstallationScope: "system"
    }, baseSettings);
    assert.deepEqual(decision, { effect: "deny", reason: "System extension data is read-only" });
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("installation scope limits which named data layers an extension can use", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-install-scope-"));
  try {
    const projectRoot = extensionDataRoot(projectDir, "demo", "plugin")!;
    const globalRoot = extensionDataRoot(dirname(agentDir), "demo", "plugin")!;
    assert.throws(() => evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: join(globalRoot, "state.json"),
      extensionId: "demo", extensionKind: "plugin", extensionDataScopes: ["global"], extensionInstallationScope: "project"
    }, baseSettings), /not available from a project installation/);
    const globalInstallProject = evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: join(projectRoot, "state.json"),
      extensionId: "demo", extensionKind: "plugin", extensionDataScopes: ["project", "global"], extensionInstallationScope: "global"
    }, baseSettings);
    const globalInstallGlobal = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: join(globalRoot, "state.json"),
      extensionId: "demo", extensionKind: "plugin", extensionDataScopes: ["project", "global"], extensionInstallationScope: "global"
    }, baseSettings);
    const projectInstallProject = evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: join(projectRoot, "state.json"),
      extensionId: "demo", extensionKind: "plugin", extensionDataScopes: ["project"], extensionInstallationScope: "project"
    }, baseSettings);
    const systemRoot = extensionDataRoot(resourcesDir, "demo", "plugin")!;
    assert.equal(globalInstallProject.effect, "allow");
    assert.equal(globalInstallGlobal.effect, "allow");
    assert.equal(projectInstallProject.effect, "allow");
    const systemWrite = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: join(systemRoot, "state.json"),
      extensionId: "demo", extensionKind: "plugin", extensionDataScopes: ["system"], extensionInstallationScope: "system"
    }, baseSettings);
    assert.equal(systemWrite.effect, "deny");
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("strict profile does not turn smart approval into manual approval", () => {
  assert.deepEqual(evaluateExecutionRequest({
    projectDir: "C:/project",
    capability: "mcp-start",
    source: "mcp",
    networkHost: "https://example.test"
  }, { ...baseSettings, executionProfile: "isolated-strict" }), {
    effect: "allow"
  });
});

test("no-prompt mode refuses an ungranted background operation without leaving it pending", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-off-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "off" });
    const runtime = getSecurityRuntime(projectDir);
    await assert.rejects(enforceExecutionAsync({ projectDir, capability: "command-execute", source: "task",
      command: "node --version", background: true, taskId: "test-task" }), /不等待确认/);
    assert.equal(runtime.approvals.list().length, 0);
    await enforceExecutionAsync({ projectDir, capability: "command-execute", source: "rpc", command: "node --version" });
  } finally {
    clearSecurityRuntime(projectDir);
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("no-prompt mode accepts a previously approved matching project operation", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-granted-"));
  const request = { projectDir, capability: "command-execute" as const, source: "task" as const,
    command: "node --version", background: true, taskId: "test-task" };
  try {
    const runtime = getSecurityRuntime(projectDir);
    const first = enforceExecutionAsync(request);
    runtime.approvals.approve(runtime.approvals.list()[0].id, "project");
    await first;
    writeProjectRuntimeSettings(projectDir, { approvalMode: "off" });
    await enforceExecutionAsync(request);
    assert.equal(runtime.approvals.list().length, 0);
  } finally {
    clearSecurityRuntime(projectDir);
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("looking up approval and grant lists preserves the strict pending execution policy", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-poll-"));
  try {
    writeProjectRuntimeSettings(projectDir, { executionProfile: "isolated-strict", approvalMode: "manual" });
    const runtime = getSecurityRuntime(projectDir);
    const pending = authorizeExecutionAsync({ projectDir, capability: "command-execute", source: "rpc", command: "node --version" });
    const lookup = getSecurityRuntime(projectDir, { ...baseSettings, executionProfile: "isolated-strict", approvalMode: "manual" });
    lookup.approvals.list(); lookup.broker.listGrants();
    lookup.approvals.approve(lookup.approvals.list()[0].id, "once");
    assert.equal((await pending).result.snapshot.effectiveConstraints.runner, "isolated-strict");
    assert.equal(runtime.broker.getPolicy().runner?.defaultBackend, "isolated-strict");
  } finally {
    clearSecurityRuntime(projectDir);
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("smart ordinary operations never enter the queue and retain the selected execution boundary", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-smart-"));
  try {
    for (const executionProfile of ["trusted-local", "isolated-strict"] as const) {
      writeProjectRuntimeSettings(projectDir, { executionProfile, approvalMode: "smart" });
      const runtime = getSecurityRuntime(projectDir);
      for (const request of [
        { capability: "command-execute" as const, command: "node --version" },
        { capability: "file-write" as const, resource: join(projectDir, "note.txt") },
        { capability: "mcp-invoke" as const, resourceKind: "mcp" as const, resource: "example-tool" }
      ]) {
        const authorization = await authorizeExecutionAsync({ projectDir, source: "pi", ...request });
        assert.equal(authorization.result.effect, "allow");
        assert.equal(runtime.approvals.list().length, 0);
        assert.equal(authorization.result.snapshot.effectiveConstraints.runner, executionProfile === "isolated-strict" ? "isolated-strict" : "restricted-local");
      }
    }
  } finally { clearSecurityRuntime(projectDir); rmSync(projectDir, { recursive: true, force: true }); }
});

for (const kind of ["plugin", "app"] as const) {
  test(`only supervisor-authorized enabled ${kind} service starts skip smart background approval`, async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "pinory-service-smart-"));
    const request = { projectDir, capability: kind === "app" ? "app-run" as const : "plugin-run" as const, source: kind,
      operation: "service.start", resourceKind: kind, resource: "demo:worker", background: true,
      chain: [{ kind: "project" as const, id: projectDir }, { kind, id: "demo", label: "示例扩展" }] };
    try {
      writeProjectRuntimeSettings(projectDir, { approvalMode: "smart" });
      const runtime = getSecurityRuntime(projectDir);
      await authorizeExecutionAsync({ ...request, source: "system", chain: [{ kind: "runtime", id: "pinory-runtime" }], enabledPluginServiceStart: true });
      assert.equal(runtime.approvals.list().length, 0);
      const ordinaryStart = authorizeExecutionAsync(request);
      assert.equal(runtime.approvals.list().length, 1, "A worker-supplied service.start string cannot claim the exemption");
      assert.match(runtime.approvals.list()[0].decisionReason, /后台任务/);
      runtime.approvals.approve(runtime.approvals.list()[0].id);
      await ordinaryStart;
      const sideEffect = authorizeExecutionAsync({ ...request, enabledPluginServiceStart: true,
        capability: "command-execute", command: "node --version" });
      assert.equal(runtime.approvals.list().length, 1, "The lifecycle exemption cannot allow background commands");
      runtime.approvals.approve(runtime.approvals.list()[0].id);
      await sideEffect;
      await assert.rejects(authorizeExecutionAsync({ ...request, enabledPluginServiceStart: true,
        capability: "command-execute", command: "sudo node --version" }), /sudo/);
      writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
      const manualStart = authorizeExecutionAsync({ ...request, enabledPluginServiceStart: true });
      const pending = runtime.approvals.list()[0];
      assert.ok(pending, "Manual mode must still confirm enabled extension startup");
      assert.equal(pending.request.capability, `${kind}.load`);
      assert.equal(pending.request.resource?.kind, kind);
      assert.equal(pending.request.principal.chain[1].label, "示例扩展");
      assert.match(pending.decisionReason, /手动审批/);
      runtime.approvals.approve(pending.id);
      await manualStart;
    } finally { clearSecurityRuntime(projectDir); rmSync(projectDir, { recursive: true, force: true }); }
  });
}

test("remembered App authorization covers different services and does not authorize a same-name plugin", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-app-grant-"));
  const request = { projectDir, capability: "app-run" as const, source: "app" as const,
    operation: "service.start", resourceKind: "app" as const, resource: "demo:worker", background: true,
    chain: [{ kind: "app" as const, id: "demo" }] };
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    const runtime = getSecurityRuntime(projectDir);
    const pending = authorizeExecutionAsync(request);
    runtime.approvals.approve(runtime.approvals.list()[0].id, "project");
    await pending;
    writeProjectRuntimeSettings(projectDir, { approvalMode: "off" });
    await authorizeExecutionAsync(request);
    assert.equal(runtime.approvals.list().length, 0);
    await authorizeExecutionAsync({ ...request, resource: "demo:other" });
    await assert.rejects(authorizeExecutionAsync({ ...request, capability: "plugin-run", source: "plugin", resourceKind: "plugin",
      chain: [{ kind: "plugin", id: "demo" }] }), /不等待确认/);
  } finally { clearSecurityRuntime(projectDir); rmSync(projectDir, { recursive: true, force: true }); }
});

test("manual execution waits in the shared approval queue and resumes after approval", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    clearSecurityRuntime(projectDir);
    const runtime = getSecurityRuntime(projectDir);
    const pending = enforceExecutionAsync({
      projectDir,
      capability: "command-execute",
      source: "rpc",
      operation: "bash",
      command: "node --version",
      sessionId: "test-session"
    });
    const approval = runtime.approvals.list()[0];
    assert.ok(approval);
    runtime.approvals.approve(approval.id, "once");
    await pending;
  } finally {
    clearSecurityRuntime(projectDir);
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("synchronous enforcement reuses the same saved category authorization as async enforcement", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-sync-grant-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    const runtime = getSecurityRuntime(projectDir);
    const request = { projectDir, capability: "command-execute" as const, source: "rpc" as const, command: "node --version" };
    const pending = authorizeExecutionAsync(request);
    runtime.approvals.approve(runtime.approvals.list()[0].id, "project");
    await pending;
    assert.doesNotThrow(() => enforceExecution({ ...request, command: "node -e console.log(1)" }));
    assert.throws(() => enforceExecution({ ...request, chain: [{ kind: "app", id: "other" }] }), /权限确认/);
  } finally { clearSecurityRuntime(projectDir); rmSync(projectDir, { recursive: true, force: true }); }
});

test("switching project approval mode resumes pending work and preserves isolation", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-trusted-policy-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual", directoryRestriction: "project" });
    const runtime = getSecurityRuntime(projectDir);
    const pending = authorizeExecutionAsync({ projectDir, capability: "command-execute", source: "rpc", command: "node --version" });
    writeProjectRuntimeSettings(projectDir, { approvalMode: "trusted" });
    getSecurityRuntime(projectDir);
    await pending;
    assert.equal(runtime.approvals.list().length, 0);
    await authorizeExecutionAsync({ projectDir, capability: "network-access", source: "app", networkHost: "any.test", background: true });
    await authorizeExecutionAsync({ projectDir, capability: "command-execute", source: "rpc", command: "sudo node --version" });
    await assert.rejects(authorizeExecutionAsync({ projectDir, capability: "file-write", source: "rpc", resource: join(projectDir, "..", "outside.txt") }), /目录/);
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    const refused = authorizeExecutionAsync({ projectDir, capability: "file-write", source: "rpc", resource: "inside.txt" });
    writeProjectRuntimeSettings(projectDir, { approvalMode: "off" });
    getSecurityRuntime(projectDir);
    await assert.rejects(refused, /不等待确认/);
    assert.equal(runtime.approvals.list().length, 0);
  } finally { clearSecurityRuntime(projectDir); rmSync(projectDir, { recursive: true, force: true }); }
});

test("manual execution is blocked after an approval denial", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    clearSecurityRuntime(projectDir);
    const runtime = getSecurityRuntime(projectDir);
    const pending = enforceExecutionAsync({
      projectDir,
      capability: "command-execute",
      source: "rpc",
      command: "node --version",
      sessionId: "test-session"
    });
    const approval = runtime.approvals.list()[0];
    assert.ok(approval);
    runtime.approvals.deny(approval.id);
    await assert.rejects(pending, ExecutionPolicyError);
  } finally {
    clearSecurityRuntime(projectDir);
    rmSync(projectDir, { recursive: true, force: true });
  }
});
