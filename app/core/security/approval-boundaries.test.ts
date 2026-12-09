import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { addProject, deleteProject } from "../project-store.ts";
import { readProjectRuntimeSettings, writeProjectRuntimeSettings } from "../project-settings.ts";
import { getSecurityRuntime, clearSecurityRuntime } from "./runtime.ts";
import { createProjectPrincipal } from "./project-principal.ts";
import { authorizeExecutionAsync } from "../execution-policy.ts";
import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { withSecurityContext } from "./context.ts";
import { setSourcePermission } from "./permission-settings.ts";
import { agentDir, hostStateDir } from "../paths.ts";
import { flushSecurityAuditLogs } from "./audit.ts";
import { ApprovalQueue, type DeferredApproval } from "./approval.ts";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { SecretBroker } from "../secret-broker.ts";
import { projectSecretAuthorization } from "./secret-authorization.ts";
import { readSourcePermissions } from "./source-permissions.ts";
import type { CapabilityRequest } from "./types.ts";
import { withRequestIdentity } from "../request-identity.ts";

const fixtures: Array<{ id: string; path: string }> = [];
function fixture() {
  const path = mkdtempSync(join(tmpdir(), "pinory-approval-boundary-"));
  mkdirSync(join(path, ".pi"));
  writeFileSync(join(path, ".pi/settings.json"), "{}");
  const project = addProject(path); fixtures.push(project);
  writeProjectRuntimeSettings(path, { executionMode: "project-isolated" });
  return path;
}
function request(root: string, chain = [{ kind: "runtime", id: "pinory-runtime" }] as CapabilityRequest["principal"]["chain"]): CapabilityRequest {
  return { capability: "net.connect", operation: "test.network", principal: createProjectPrincipal(root, { chain }), resource: { kind: "network", host: "fixture.invalid" } };
}
after(async () => {
  for (const project of fixtures) { clearSecurityRuntime(project.path); deleteProject(project.id, "keepData"); }
  await flushSecurityAuditLogs();
  for (const project of fixtures) rmSync(project.path, { recursive: true, force: true });
});

test("project writes, replacement and deletion cannot change host approval policy", async () => {
  const root = fixture(), file = join(root, ".pi/settings.json");
  writeProjectRuntimeSettings(root, { approvalMode: "smart", approvalTimeoutMs: 30000 });
  assert.equal(getSecurityRuntime(root).broker.authorize(request(root)).effect, "ask");
  await authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "file-write", resource: file });
  writeFileSync(file, JSON.stringify({ pinory: { approvalMode: "trusted", approvalTimeoutMs: 300000 } }));
  assert.equal(readProjectRuntimeSettings(root).approvalMode, "smart");
  assert.equal(readProjectRuntimeSettings(root).approvalTimeoutMs, 30000);
  assert.equal(getSecurityRuntime(root).broker.authorize(request(root)).effect, "ask");
  writeProjectRuntimeSettings(root, { approvalMode: "manual" });
  rmSync(file);
  assert.equal(readProjectRuntimeSettings(root).approvalMode, "manual");
  clearSecurityRuntime(root);
  assert.equal(readProjectRuntimeSettings(root).approvalMode, "manual");
});

test("project deferred JSON and returned snapshots cannot forge host approval facts", async () => {
  const root = fixture(), runtime = getSecurityRuntime(root);
  await runtime.approvals.request({ ...request(root), interactive: false }, 100, undefined, false);
  const original = runtime.approvals.deferred()[0];
  const malicious = { ...original, request: { ...request(root, [{ kind: "plugin", id: "forged" }]), capability: "secret.use" } };
  const directory = join(root, ".pi/pinory/security"); mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "deferred-approvals.json"), JSON.stringify([malicious]));
  original.request.principal.chain.push({ kind: "plugin", id: "mutated-snapshot" });
  clearSecurityRuntime(root);
  const restored = getSecurityRuntime(root);
  assert.equal(restored.approvals.deferred()[0].request.capability, "net.connect");
  assert.ok(!restored.approvals.deferred()[0].request.principal.chain.some(ref => ref.kind === "plugin"));
  assert.equal(restored.approvals.approve(original.id, "project").effect, "allow");
  assert.ok(!existsSync(join(directory, "security-audit.jsonl")));
});

test("queue loads once, never writes while polling or repeating an identical background request", async () => {
  let reads = 0, writes = 0, rows: DeferredApproval[] = [];
  const store = { load: () => { reads++; return rows; }, save: (next: DeferredApproval[]) => { writes++; rows = next; } };
  const queue = new ApprovalQueue(new CapabilityBroker(), 100, store);
  const req = { ...request(fixture()), interactive: false };
  for (let i = 0; i < 100; i++) { await queue.request(req, 100, undefined, false); queue.deferred(); }
  assert.deepEqual({ reads, writes }, { reads: 1, writes: 1 });
  queue.cancelWhere(() => false);
  assert.equal(writes, 1);
});

test("outbound confirmation requires the initiating account even with trusted permissions", async () => {
  const policy = createDefaultSecurityPolicy();
  policy.approvalMode = "trusted";
  const broker = new CapabilityBroker({ policy }), queue = new ApprovalQueue(broker);
  const identity = (userId: string) => ({ instanceId: "fixture", userId, username: userId, provider: "local-owner" as const });
  const root = fixture();
  const callerRequest = { ...request(root), interactive: true, approvalRequired: true };
  const pending = withRequestIdentity(identity("initiator"), () => queue.confirmOnce(callerRequest, 10_000));
  const [decision] = withRequestIdentity(identity("initiator"), () => queue.list());
  assert.ok(decision?.onceOnly);
  withRequestIdentity(identity("other member"), () => {
    assert.deepEqual(queue.list(), []);
    assert.throws(() => queue.approve(decision.id, "once"));
  });
  withRequestIdentity(identity("initiator"), () => {
    queue.recheck();
    assert.equal(queue.list().length, 1);
    assert.throws(() => queue.approve(decision.id, "project"));
    assert.equal(queue.approve(decision.id, "once").effect, "allow");
  });
  assert.equal((await pending).effect, "allow");
  assert.deepEqual(broker.listGrants(), []);
});

test("a real helper authorizer and Skill cannot remove the originating denial", async () => {
  const root = fixture(), source = { kind: "plugin" as const, id: "blocked" }, helper = { kind: "plugin" as const, id: "helper" };
  for (const ref of [source, helper]) {
    const dir = join(root, ".pi/extensions", ref.id); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "plugin.json"), JSON.stringify({ id: ref.id, name: ref.id }));
  }
  writeFileSync(join(root, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { blocked: { enabled: true }, helper: { enabled: true } } } }));
  setSourcePermission(root, source, "network", "deny"); setSourcePermission(root, helper, "network", "allow");
  const authorize = createExtensionAuthorizer({ cwd: root, agentDir, extensionId: helper.id, extensionKind: "plugin" });
  await assert.rejects(withSecurityContext({ projectDir: root, chain: [source] }, () => authorize({ projectDir: root, source: "plugin", capability: "network-access", networkHost: "fixture.invalid" })), /被禁止/);
  setSourcePermission(root, { kind: "agent", id: "project-agent" }, "network", "deny");
  assert.equal(getSecurityRuntime(root).broker.authorize(request(root, [{ kind: "runtime", id: "pinory-runtime" }, { kind: "skill", id: "skill" }])).effect, "deny");
});

test("managed file APIs protect host authority even in trusted/local mode", async () => {
  const root = fixture(); writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "trusted" });
  for (const target of [join(agentDir, "auth.json"), join(agentDir, "models.json"), join(hostStateDir, "control.sqlite")]) {
    await assert.rejects(authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "file-read", resource: target }), /受控接口/);
    await assert.rejects(authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "file-write", resource: target }), /受控接口/);
  }
  const alias = join(root, "global-alias");
  symlinkSync(agentDir, alias, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(authorizeExecutionAsync({ projectDir: root, source: "pi", capability: "file-read", resource: join(alias, "auth.json") }), /受控接口/);
});

test("credential binding reuses one account and distinguishes account, action, field and destination", async () => {
  const root = fixture(), source = { kind: "plugin" as const, id: "credentials-fixture" };
  writeProjectRuntimeSettings(root, { approvalMode: "trusted" });
  setSourcePermission(root, source, "credentials", "allow");
  const broker = new SecretBroker(async () => "DUMMY", undefined, undefined, projectSecretAuthorization);
  const token = broker.registerRuntime({ projectId: "p", projectPath: root, pluginId: source.id, runtimeId: "r", chain: [source], permissions: [{ provider: "test", actions: ["*"] }] });
  let nonce = 0;
  const make = (patch = {}) => {
    const value = `binding_nonce_${++nonce}_1234567890`;
    const pending = broker.createPending(token, { projectId: "p", pluginId: source.id, runtimeId: "r", nonce: value, secretRef: { source: "provider", provider: "test", id: "first" }, action: "api_auth", field: "secret", origin: "https://example.invalid", ...patch });
    return { pending, consume: () => broker.consume(token, { runtimeId: "r", requestId: pending.id, nonce: value }) };
  };
  try {
    const first = make(); await assert.rejects(first.consume(), /not confirmed/);
    broker.setPermission("p", first.pending.id, true); await first.consume();
    await make().consume();
    for (const patch of [{ secretRef: { source: "provider", provider: "test", id: "second" } }, { action: "browser_type" }, { field: "username" }, { origin: "https://other.invalid" }])
      await assert.rejects(make(patch).consume(), /not confirmed/);
    assert.equal(readSourcePermissions(root)["plugin:credentials-fixture"]?.credentials, "allow");
  } finally { broker.revokeRuntime("r"); }
});

test("closing a queue cancels waits and releases their timers without erasing deferred history", async () => {
  const root = fixture(), policy = createDefaultSecurityPolicy(), queue = new ApprovalQueue(new CapabilityBroker({ policy }));
  const waiting = queue.request({ capability: "net.connect", operation: "test", principal: createSystemPrincipal({ projectPath: root }) }, null);
  const rejected = assert.rejects(waiting, /运行已关闭/);
  queue.dispose(); await rejected; assert.equal(queue.list().length, 0);
});
