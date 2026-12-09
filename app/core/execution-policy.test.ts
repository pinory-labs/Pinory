import '../../tests/isolated-host.ts';
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { authorizeExecutionAsync, authorizeNonInteractiveExecution, enforceExecution, enforceExecutionAsync, evaluateExecutionRequest, resolveExecutionContext, ExecutionPolicyError, extensionDataRoot, findDangerousCommandReason } from "./execution-policy.ts";
import type { ProjectRuntimeSettings } from "./project-settings.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { agentDir, globalSettingsFile, resourcesDir, runtimeDir } from "./paths.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { markExtensionPackage } from "./extension-code.ts";
import { writeSourcePermission } from "./security/source-permissions.ts";
import { addProject } from "./project-store.ts";
import { withSecurityContext } from "./security/context.ts";

const baseSettings: ProjectRuntimeSettings = {
  executionMode: "host-unrestricted",
  disabledCapabilityTools: [],
  codemodeEnabled: false,
  approvalMode: "smart",
  approvalTimeoutMs: 60_000
};

test("file denials identify the operation and effective scope without exposing host paths or commands", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-denial-context-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "trusted" });
    await assert.rejects(authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "file-write",
      operation: "runtime.install", resource: join(runtimeDir, "python"), constraints: { roots: [root], cwd: root } }), error => {
      assert.ok(error instanceof ExecutionPolicyError);
      assert.equal(error.code, "PINORY_EXECUTION_POLICY_DENIED");
      assert.equal(error.details.operation, "runtime.install");
      assert.equal(error.details.target, "Pinory 运行组件/python");
      assert.deepEqual(error.details.allowedRoots, ["."]);
      assert.equal(error.details.cwd, ".");
      assert.equal(error.message.includes(root), false);
      assert.equal(error.message.includes(runtimeDir), false);
      return true;
    });
    const error = new ExecutionPolicyError({ effect: "deny", reason: "test" }, {
      projectDir: root, source: "pi", capability: "command-execute", operation: "bash", command: "secret business command" });
    assert.equal(error.message.includes("secret business command"), false);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("caller roots cannot enlarge project scope and empty roots remain denied", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-root-intersection-"));
  try {
    const request = { projectDir, capability: "file-read" as const, source: "plugin" as const,
      resource: join(dirname(projectDir), "outside.txt"), constraints: { roots: [dirname(projectDir)] } };
    assert.equal(evaluateExecutionRequest(request, { ...baseSettings, executionMode: "project-isolated" }).effect, "deny");
    assert.equal(evaluateExecutionRequest({ ...request, resource: join(projectDir, "inside.txt"), constraints: { roots: [] } }, baseSettings).effect, "deny");
    const strict = { ...baseSettings, executionMode: "project-isolated" as const };
    const dataRequest = { ...request, extensionId: "demo", constraints: undefined };
    assert.equal(evaluateExecutionRequest({ ...dataRequest, resource: join(extensionDataRoot(projectDir, "demo")!, "state.json") }, strict).effect, "allow");
    assert.equal(evaluateExecutionRequest({ ...dataRequest, resource: join(projectDir, "sibling.txt") }, strict).effect, "allow");
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("local policy allows ordinary project commands", () => {
  assert.deepEqual(evaluateExecutionRequest({
    projectDir: "C:/project",
    capability: "command-execute",
    source: "rpc",
    command: "pnpm test"
  }, baseSettings), { effect: "allow" });
});

test("the project Agent may edit project Pinory state, while extension-originated work cannot", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-project-state-authority-"));
  const target = join(projectDir, ".pi", "pinory", "app-launches.json");
  const settings = { ...baseSettings, executionMode: "project-isolated" as const, approvalMode: "trusted" as const };
  try {
    mkdirSync(dirname(target), { recursive: true });
    const directAgent = evaluateExecutionRequest({ projectDir, capability: "file-write", source: "pi", resource: target }, settings);
    assert.deepEqual(directAgent, { effect: "allow" });
    assert.equal(evaluateExecutionRequest({ projectDir, capability: "file-write", source: "pi",
      resource: join(projectDir, ".pi", "pinory", "made-up.json") }, settings).effect, "deny");

    const extensionChain = [{ kind: "project" as const, id: projectDir }, { kind: "app" as const, id: "fixture" }];
    const delegatedAgent = withSecurityContext({ projectDir, chain: extensionChain }, () =>
      evaluateExecutionRequest(resolveExecutionContext({ projectDir, capability: "file-write", source: "pi", resource: target }, settings), settings));
    assert.equal(delegatedAgent.effect, "deny");

    const extension = withSecurityContext({ projectDir, chain: extensionChain }, () =>
      evaluateExecutionRequest({ projectDir, capability: "file-write", source: "app", extensionId: "fixture",
        extensionKind: "app", resource: target }, settings));
    assert.equal(extension.effect, "deny");
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});

test("strict command runners use network only when the Agent has an explicit network grant", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-command-network-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "smart", executionMode: "project-isolated" });
    const broker = getSecurityRuntime(projectDir).broker;
    const grant = (capability: "process.exec" | "net.connect", category: "execution" | "network") => broker.addGrant({
      capability, category, scope: "project", effect: "allow", principalId: "*", projectId: projectDir,
      owner: { kind: "runtime", id: "pinory-runtime" }
    });
    grant("process.exec", "execution");
    const request = { projectDir, capability: "command-execute" as const, source: "pi" as const,
      operation: "bash", command: "python scripts/run.py", constraints: { cwd: projectDir } };
    const offline = await authorizeExecutionAsync(request);
    assert.equal(offline.result.snapshot.effectiveConstraints.network, undefined);

    grant("net.connect", "network");
    const online = await authorizeExecutionAsync(request);
    assert.equal(online.request.capability, "process.exec");
    assert.equal(online.result.snapshot.effectiveConstraints.network, "allow");

    const denied = await authorizeExecutionAsync({ ...request, constraints: { cwd: projectDir, network: "deny" } });
    assert.equal(denied.result.snapshot.effectiveConstraints.network, "deny");
  } finally { await flushSecurityAuditLogs(); clearSecurityRuntime(projectDir); rmSync(projectDir, { recursive: true, force: true }); }
});

test("App and plugin workers receive only their own approved network access", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-service-network-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "smart", executionMode: "project-isolated" });
    for (const kind of ["app", "plugin"] as const) {
      const id = `network-${kind}`, packagePath = join(projectDir, ".pi", kind === "app" ? "apps" : "extensions", id);
      mkdirSync(packagePath, { recursive: true });
      writeFileSync(join(packagePath, `${kind}.json`), JSON.stringify({ id, name: id }));
      const request = markExtensionPackage({ projectDir, capability: kind === "app" ? "app-run" as const : "plugin-run" as const,
        source: "system" as const, operation: "service.start", resourceKind: kind, resource: `${id}:package-handlers`,
        background: true, enabledPluginServiceStart: true, extensionId: id, extensionKind: kind,
        chain: [{ kind: "project" as const, id: projectDir }, { kind, id }] }, packagePath);
      // A different owner's preference cannot open this worker's network.
      writeSourcePermission(projectDir, { kind, id: "other-owner" }, "network", "allow");
      assert.equal((await authorizeExecutionAsync(request)).result.snapshot.effectiveConstraints.network, undefined);
      writeSourcePermission(projectDir, { kind, id }, "network", "allow");
      assert.equal((await authorizeExecutionAsync(request)).result.snapshot.effectiveConstraints.network, "allow");
      assert.equal((await authorizeExecutionAsync({ ...request, constraints: { network: "deny" } })).result.snapshot.effectiveConstraints.network, "deny");
      assert.equal((await authorizeExecutionAsync({ ...request, constraints: { network: "proxy" } })).result.snapshot.effectiveConstraints.network, "proxy");
      writeSourcePermission(projectDir, { kind, id }, "network", "deny");
      assert.equal((await authorizeExecutionAsync(request)).result.snapshot.effectiveConstraints.network, undefined);
    }
  } finally { await flushSecurityAuditLogs(); clearSecurityRuntime(projectDir); rmSync(projectDir, { recursive: true, force: true }); }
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
  }, { ...baseSettings, executionMode: "project-isolated" }), {
    effect: "deny",
    reason: "资源路径超出当前项目及已加入共享的范围"
  });
});

test("extension file access follows the host project directory boundary", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-data-scope-"));
  try {
    const privateFile = join(projectDir, ".pi", "data", "plugin.demo", "state.json");
    mkdirSync(dirname(privateFile), {recursive:true});
    const siblingFile = join(projectDir, ".pi", "data", "plugin.other", "state.json");
    const privateDecision = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: privateFile,
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, executionMode: "project-isolated" });
    const siblingDecision = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: siblingFile,
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, executionMode: "project-isolated" });
    const outsideDecision = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: join(dirname(projectDir), "pinory-data-scope-outside.txt"),
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, executionMode: "project-isolated" });
    assert.equal(privateDecision.effect, "allow");
    assert.equal(siblingDecision.effect, "deny");
    assert.equal(outsideDecision.effect, "deny");
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("project-scoped extensions can use explicitly shared roots with their granted access", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-shared-roots-"));
  const projectDir = join(root, "project"), sharedDir = join(root, "shared");
  mkdirSync(projectDir); mkdirSync(sharedDir); writeFileSync(join(sharedDir, "shared.txt"), "shared");
  let resource: Awaited<ReturnType<typeof workspaceAccess.save>> | undefined;
  try {
    const project = addProject(projectDir);
    resource = await workspaceAccess.save(projectDir, { name: "Shared", path: sharedDir,
      participants: [{ projectId: project.id, projectPath: projectDir, access: "read" }] });
    const request = markExtensionPackage({ projectDir, source: "app" as const, extensionId: "pinory-files", extensionKind: "app" as const,
      extensionInstallationScope: "system" as const, resource: join(sharedDir, "shared.txt"), resourceKind: "path" as const },
    join(resourcesDir, "apps", "pinory-files"));
    assert.equal(evaluateExecutionRequest({ ...request, capability: "file-read" },
      { ...baseSettings, executionMode: "project-isolated" }).effect, "allow");
    assert.equal(evaluateExecutionRequest({ ...request, capability: "file-write" },
      { ...baseSettings, executionMode: "project-isolated" }).effect, "deny");
  } finally {
    if (resource) await workspaceAccess.remove(projectDir, resource.id, resource.revision);
    await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true });
  }
});

test("only an unrestricted local Agent may edit system resources and installed packages", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-agent-system-scope-"));
  try {
    const request = { projectDir, source: "pi" as const, capability: "file-write" as const, resource: join(resourcesDir, "models.json") };
    assert.equal(evaluateExecutionRequest(request, { ...baseSettings, executionMode: "project-isolated" }).effect, "deny");
    assert.equal(evaluateExecutionRequest({ ...request, capability: "file-read" },
      { ...baseSettings, executionMode: "host-unrestricted" }).effect, "allow");
    assert.equal(evaluateExecutionRequest({ ...request, resource: globalSettingsFile },
      { ...baseSettings, executionMode: "host-unrestricted" }).effect, "deny");
    const unrestrictedLocal = { ...baseSettings, executionMode: "host-unrestricted" as const };
    assert.equal(evaluateExecutionRequest(request, unrestrictedLocal).effect, "allow");
    assert.equal(evaluateExecutionRequest({ ...request, resource: join(resourcesDir, "apps", "pinory-files", "app.json") }, unrestrictedLocal).effect, "allow");
    assert.equal(evaluateExecutionRequest({ ...request, constraints: { unrestrictedLocalAgent: true } },
      { ...unrestrictedLocal, executionMode: "project-isolated" }).effect, "deny", "a caller-supplied marker cannot weaken isolation");
    assert.equal(evaluateExecutionRequest({ ...request, constraints: { unrestrictedLocalAgent: true } },
      { ...unrestrictedLocal, executionMode: "project-isolated" }).effect, "deny", "a caller-supplied marker cannot expand project scope");
    assert.equal(evaluateExecutionRequest({ ...request, source: "plugin", extensionId: "fixture", extensionKind: "plugin",
      constraints: { unrestrictedLocalAgent: true } }, unrestrictedLocal).effect, "deny", "extensions cannot borrow the Agent exception");
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("system resources can be a command working directory only for an unrestricted local Agent", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-agent-system-cwd-"));
  try {
    const request = { projectDir, source: "pi" as const, capability: "command-execute" as const,
      command: "node --version", constraints: { cwd: resourcesDir } };
    assert.equal(evaluateExecutionRequest(request, { ...baseSettings, executionMode: "host-unrestricted" }).effect, "allow");
    assert.equal(evaluateExecutionRequest(request, { ...baseSettings, executionMode: "project-isolated" }).effect, "deny");
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("only an unrestricted local Agent may change system resources through shell commands", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-agent-system-command-"));
  try {
    const unrestrictedLocal = { ...baseSettings, executionMode: "host-unrestricted" as const };
    for (const command of [
      `Set-Content '${join(resourcesDir, "settings.json")}' '{}'`,
      `node -e "require('fs').writeFileSync('${join(resourcesDir, "models.json")}', '{}')"`,
      `python -c "open('${join(resourcesDir, "settings.json")}', 'w').write('{}')"`,
      "echo '{}' > resources\\settings.json",
      `Remove-Item '${join(resourcesDir, "apps", "pinory-files")}' -Recurse`
    ]) {
      assert.equal(evaluateExecutionRequest({ projectDir, source: "pi", capability: "command-execute", command }, unrestrictedLocal).effect, "allow", command);
      assert.equal(evaluateExecutionRequest({ projectDir, source: "pi", capability: "command-execute", command },
        { ...unrestrictedLocal, executionMode: "project-isolated" }).effect, "deny", command);
    }
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("absolute command paths do not count as system resources and JS arrows are not redirects", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-command-resource-match-"));
  try {
    const command = `${process.execPath} -e "console.log(process.pid);setInterval(()=>{},1000)"`;
    assert.deepEqual(evaluateExecutionRequest({ projectDir, source: "plugin", capability: "command-execute", command }, baseSettings), { effect: "allow" });
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("App file access follows the project execution mode", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-app-file-scope-"));
  try {
    const projectFile = join(projectDir, "README.md");
    const privateFile = join(projectDir, ".pi", "settings.json");
    const appDataFile = join(projectDir, ".pi", "data", "plugin.scope-test", "state.json");
    const systemModelsFile = join(resourcesDir, "models.json");
    const outsideFile = join(dirname(projectDir), "pinory-app-file-scope-outside.txt");
    const request = (resource: string) => ({ projectDir, source: "plugin" as const, capability: "file-read" as const,
      resource, extensionId: "scope-test", extensionKind: "plugin" as const });
    const projectSettings = { ...baseSettings, executionMode: "project-isolated" as const };
    assert.equal(evaluateExecutionRequest(request(projectFile), projectSettings).effect, "allow");
    assert.equal(evaluateExecutionRequest(request(privateFile), projectSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest(request(appDataFile), projectSettings).effect, "allow");

    assert.equal(evaluateExecutionRequest(request(privateFile), projectSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest(request(appDataFile), projectSettings).effect, "allow");
    assert.equal(evaluateExecutionRequest(request(globalSettingsFile), projectSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest({ ...request(globalSettingsFile), capability: "file-write" }, projectSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest({ ...request(systemModelsFile), capability: "file-write" }, projectSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest(request(outsideFile), projectSettings).effect, "deny");

    const unrestrictedSettings = { ...baseSettings, executionMode: "host-unrestricted" as const };
    assert.equal(evaluateExecutionRequest({ ...request(globalSettingsFile), constraints: { globalAccess: "deny" } }, unrestrictedSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest({ ...request(globalSettingsFile), capability: "file-write", constraints: { globalAccess: "read" } }, unrestrictedSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest({ ...request(projectFile), constraints: { globalAccess: "deny" } }, unrestrictedSettings).effect, "allow");
    assert.equal(evaluateExecutionRequest(request(appDataFile), unrestrictedSettings).effect, "allow");
    assert.equal(evaluateExecutionRequest({ ...request(globalSettingsFile), capability: "file-write" }, unrestrictedSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest({ ...request(systemModelsFile), capability: "file-write" }, unrestrictedSettings).effect, "deny");
    assert.equal(evaluateExecutionRequest(request(privateFile), unrestrictedSettings).effect, "deny");
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("a host supplied data root may only narrow the extension root", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-data-root-"));
  try {
    const instanceRoot = join(projectDir, ".pi", "data", "app.pkg", "editor", "default");
    mkdirSync(instanceRoot, {recursive:true});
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
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("declared extension roots are intersected with strict isolation roots", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-data-isolation-"));
  try {
    const inside = join(projectDir, ".pi", "data", "plugin.demo", "state.json");
    const outside = join(projectDir, "..", "outside.txt");
    const insideDecision = evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: inside,
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, executionMode: "project-isolated" });
    const outsideDecision = evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: outside,
      extensionId: "demo", extensionKind: "plugin"
    }, { ...baseSettings, executionMode: "project-isolated" });
    assert.equal(insideDecision.effect, "allow");
    assert.equal(outsideDecision.effect, "deny");
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("unrestricted extension access is not silently reduced to the project root", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-unrestricted-scope-"));
  try {
    const outside = join(dirname(projectDir), "pinory-unrestricted-target.txt");
    const decision = evaluateExecutionRequest({
      projectDir, capability: "file-read", source: "plugin", resource: outside,
      extensionId: "demo", extensionKind: "plugin"
    }, baseSettings);
    assert.equal(decision.effect, "allow");
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("system extension data stays read-only even when its general directory scope is unrestricted", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-system-data-"));
  try {
    const systemFile = join(extensionDataRoot(resourcesDir, "demo", "plugin")!, "state.json");
    const decision = evaluateExecutionRequest({
      projectDir, capability: "file-write", source: "plugin", resource: systemFile,
      extensionId: "demo", extensionKind: "plugin",
      extensionInstallationScope: "system"
    }, baseSettings);
    assert.deepEqual(decision, { effect: "deny", reason: "System extension data is read-only" });
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("installation scope limits which named data layers an extension can use", async () => {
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
  } finally { await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("strict profile does not turn smart approval into manual approval", () => {
  assert.deepEqual(evaluateExecutionRequest({
    projectDir: "C:/project",
    capability: "mcp-start",
    source: "mcp",
    networkHost: "https://example.test"
  }, { ...baseSettings, executionMode: "project-isolated" }), {
    effect: "allow"
  });
});

test("no-prompt mode refuses an ungranted background operation without leaving it pending", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-off-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "off" });
    const runtime = getSecurityRuntime(projectDir);
    await assert.rejects(enforceExecutionAsync({ projectDir, capability: "command-execute", source: "task",
      command: "node --version", background: true, taskId: "test-task" }), /PERMISSION_REQUIRED/);
    assert.equal(runtime.approvals.list().length, 0);
    await enforceExecutionAsync({ projectDir, capability: "command-execute", source: "rpc", command: "node --version" });
  } finally {
    clearSecurityRuntime(projectDir);
    await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true });
  }
});

test("no-prompt mode accepts a previously approved matching project operation", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-granted-"));
  const request = { projectDir, capability: "command-execute" as const, source: "task" as const,
    command: "node --version", background: true, taskId: "test-task" };
  try {
    const runtime = getSecurityRuntime(projectDir);
    writeProjectRuntimeSettings(projectDir,{approvalMode:"manual"});
    const first = enforceExecutionAsync({...request,background:false});
    runtime.approvals.approve(runtime.approvals.list()[0].id, "project");
    await first;
    writeProjectRuntimeSettings(projectDir, { approvalMode: "off" });
    await enforceExecutionAsync(request);
    assert.equal(runtime.approvals.list().length, 0);
  } finally {
    clearSecurityRuntime(projectDir);
    await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true });
  }
});

test("detached execution inherits saved approvals but never opens an interactive approval request", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-noninteractive-approval-"));
  const request = { projectDir, capability: "command-execute" as const, source: "pi" as const,
    operation: "bash", command: "node --version", constraints: { cwd: projectDir, network: "deny" as const } };
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    const runtime = getSecurityRuntime(projectDir);
    await assert.rejects(authorizeNonInteractiveExecution(request), /PERMISSION_REQUIRED/);
    assert.equal(runtime.approvals.list().length, 0);

    const foreground = authorizeExecutionAsync(request);
    const pending = runtime.approvals.list()[0];
    assert.ok(pending);
    runtime.approvals.approve(pending.id, "project");
    await foreground;
    const approved = await authorizeNonInteractiveExecution(request);
    assert.equal(approved.result.effect, "allow");
    assert.equal(approved.result.snapshot.effectiveConstraints.network, "deny");
    assert.equal(runtime.approvals.list().length, 0);
  } finally {
    clearSecurityRuntime(projectDir);
    await flushSecurityAuditLogs();
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("looking up approval and grant lists preserves the strict pending execution policy", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-poll-"));
  try {
    writeProjectRuntimeSettings(projectDir, { executionMode: "project-isolated", approvalMode: "manual" });
    const runtime = getSecurityRuntime(projectDir);
    const pending = authorizeExecutionAsync({ projectDir, capability: "command-execute", source: "rpc", command: "node --version" });
    const lookup = getSecurityRuntime(projectDir, { ...baseSettings, executionMode: "project-isolated", approvalMode: "manual" });
    lookup.approvals.list(); lookup.broker.listGrants();
    lookup.approvals.approve(lookup.approvals.list()[0].id, "once");
    assert.equal((await pending).result.snapshot.effectiveConstraints.runner, "isolated-strict");
    assert.equal(runtime.broker.getPolicy().runner?.defaultBackend, "isolated-strict");
  } finally {
    clearSecurityRuntime(projectDir);
    await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true });
  }
});

test("smart ordinary operations never enter the queue and retain the selected execution boundary", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-smart-"));
  try {
    for (const executionMode of ["project-isolated", "host-unrestricted"] as const) {
      writeProjectRuntimeSettings(projectDir, { executionMode, approvalMode: "smart" });
      const runtime = getSecurityRuntime(projectDir);
      for (const request of [
        { capability: "command-execute" as const, command: "node --version" },
        { capability: "file-write" as const, resource: join(projectDir, "note.txt") },
        { capability: "mcp-invoke" as const, resourceKind: "mcp" as const, resource: "example-tool" }
      ]) {
        const authorization = await authorizeExecutionAsync({ projectDir, source: "pi", ...request });
        assert.equal(authorization.result.effect, "allow");
        assert.equal(runtime.approvals.list().length, 0);
        assert.equal(authorization.result.snapshot.effectiveConstraints.runner, executionMode === "project-isolated" ? "isolated-strict" : "restricted-local");
      }
    }
  } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("unrestricted local Agent writes to system resources still follow manual approval", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-policy-system-approval-"));
  try {
    writeProjectRuntimeSettings(projectDir, {
      executionMode: "host-unrestricted", approvalMode: "manual"
    });
    const runtime = getSecurityRuntime(projectDir);
    const operation = authorizeExecutionAsync({ projectDir, source: "pi", capability: "file-write",
      resource: join(resourcesDir, "models.json") });
    const pending = runtime.approvals.list()[0];
    assert.ok(pending, "system resource write should request approval");
    assert.equal(pending.request.constraints?.unrestrictedLocalAgent, true);
    runtime.approvals.approve(pending.id, "once");
    assert.equal((await operation).result.effect, "allow");
  } finally {
    await flushSecurityAuditLogs();
    clearSecurityRuntime(projectDir);
    rmSync(projectDir, { recursive: true, force: true });
  }
});

for (const kind of ["plugin", "app"] as const) {
  test(`only supervisor-authorized enabled ${kind} service starts skip smart background approval`, async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "pinory-service-smart-"));
    const request = { projectDir, capability: kind === "app" ? "app-run" as const : "plugin-run" as const, source: kind,
      operation: "service.start", resourceKind: kind, resource: "demo:worker", background: true,
      chain: [{ kind: "project" as const, id: projectDir }, { kind, id: "demo", label: "示例扩展" }] };
    try {
      const packageDir = join(projectDir, ".pi", kind === "app" ? "apps" : "extensions", "demo");
      mkdirSync(packageDir, { recursive: true });
      writeFileSync(join(packageDir, `${kind}.json`), JSON.stringify({ id: "demo", name: "Demo",
        ...(kind === "app" ? { apps: [{ id: "main", label: "Demo", entry: "index.html", connection: "page", instanceScope: "project" }] } : {}) }));
      writeFileSync(join(packageDir, "index.html"), "fixture");
      writeFileSync(join(projectDir, ".pi/settings.json"), JSON.stringify({ [kind === "app" ? "apps" : "plugins"]: { entries: { demo: { enabled: true } } } }));
      writeProjectRuntimeSettings(projectDir, { approvalMode: "smart" });
      const runtime = getSecurityRuntime(projectDir);
      await authorizeExecutionAsync({ ...request, source: "system", chain: [{ kind: "runtime", id: "pinory-runtime" }], enabledPluginServiceStart: true });
      assert.equal(runtime.approvals.list().length, 0);
      await assert.rejects(authorizeExecutionAsync(request),/PERMISSION_REQUIRED/);
      assert.equal(runtime.approvals.list().length,0,"Background work must prepare permissions in the foreground");
      await assert.rejects(authorizeExecutionAsync({...request,enabledPluginServiceStart:true,capability:"command-execute",command:"node --version"}),/PERMISSION_REQUIRED/);
      await assert.rejects(authorizeExecutionAsync({ ...request, enabledPluginServiceStart: true,
        capability: "command-execute", command: "sudo node --version" }), /sudo/);
      writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
      const manualStart = authorizeExecutionAsync({ ...request, background:false, enabledPluginServiceStart: true });
      const pending = runtime.approvals.list()[0];
      assert.ok(pending, "Manual mode must still confirm enabled extension startup");
      assert.equal(pending.request.capability, `${kind}.load`);
      assert.equal(pending.request.resource?.kind, kind);
      assert.equal(pending.request.principal.chain[1].label, "示例扩展");
      assert.match(pending.decisionReason, /手动审批/);
      runtime.approvals.approve(pending.id);
      await manualStart;
    } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
  });
}

test("remembered App authorization covers different services and does not authorize a same-name plugin", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-app-grant-"));
  const request = { projectDir, capability: "app-run" as const, source: "app" as const,
    operation: "service.start", resourceKind: "app" as const, resource: "demo:worker", background: true,
    chain: [{ kind: "app" as const, id: "demo" }] };
  try {
    const pluginDir = join(projectDir, ".pi/extensions/demo"); mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ id: "demo", name: "Demo" }));
    writeFileSync(join(projectDir, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { demo: { enabled: true } } } }));
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    const runtime = getSecurityRuntime(projectDir);
    const pending = authorizeExecutionAsync({...request,background:false});
    runtime.approvals.approve(runtime.approvals.list()[0].id, "project");
    await pending;
    writeProjectRuntimeSettings(projectDir, { approvalMode: "off" });
    await authorizeExecutionAsync(request);
    assert.equal(runtime.approvals.list().length, 0);
    await authorizeExecutionAsync({ ...request, resource: "demo:other" });
    await assert.rejects(authorizeExecutionAsync({ ...request, capability: "plugin-run", source: "plugin", resourceKind: "plugin",
      chain: [{ kind: "plugin", id: "demo" }] }), /PERMISSION_REQUIRED/);
  } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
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
    await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true });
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
  } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
});

test("switching project approval mode resumes pending work and preserves isolation", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-trusted-policy-"));
  try {
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual", executionMode: "project-isolated" });
    const runtime = getSecurityRuntime(projectDir);
    const pending = authorizeExecutionAsync({ projectDir, capability: "command-execute", source: "rpc", command: "node --version" });
    writeProjectRuntimeSettings(projectDir, { approvalMode: "trusted" });
    getSecurityRuntime(projectDir);
    await pending;
    assert.equal(runtime.approvals.list().length, 0);
    await authorizeExecutionAsync({ projectDir, capability: "network-access", source: "app", networkHost: "any.test", background: true });
    await authorizeExecutionAsync({ projectDir, capability: "command-execute", source: "rpc", command: "sudo node --version" });
    await assert.rejects(authorizeExecutionAsync({ projectDir, capability: "file-write", source: "rpc", resource: join(projectDir, "..", "outside.txt") }), /范围/);
    writeProjectRuntimeSettings(projectDir, { approvalMode: "manual" });
    const refused = authorizeExecutionAsync({ projectDir, capability: "file-write", source: "rpc", resource: "inside.txt" });
    writeProjectRuntimeSettings(projectDir, { approvalMode: "off" });
    getSecurityRuntime(projectDir);
    await assert.rejects(refused, /不等待确认/);
    assert.equal(runtime.approvals.list().length, 0);
  } finally { clearSecurityRuntime(projectDir); await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true }); }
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
    await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true });
  }
});
