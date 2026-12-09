import { flushSecurityAuditLogs } from "./audit.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SecretBroker } from "../secret-broker.ts";
import { projectSecretAuthorization } from "./secret-authorization.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./runtime.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";
import { setSourcePermission } from "./permission-settings.ts";
import { readSourcePermissions } from "./source-permissions.ts";

test("automatic use applies only to the approved Agent, extension, credential field, action and origin", async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-secret-automatic-"));
  const values = new Map<string, string>();
  let unlockChecks = 0;
  try {
    writeProjectRuntimeSettings(project, { approvalMode: "manual" });
    const broker = new SecretBroker(async () => { throw new Error("vault locked"); }, undefined, undefined, projectSecretAuthorization,
      { async ensure() { unlockChecks++; return false; }, cancel() {} }, {
        async save(_project, id) { values.set(id, "one approved field"); },
        async load(_project, id) { return values.get(id); },
        async remove(id) { values.delete(id); },
      });
    const register = (runtimeId: string, agentId: string, pluginId = "demo") =>
      ({ runtimeId, pluginId, token: broker.registerRuntime({ projectId: "p", projectPath: project, agentId, runtimeId, pluginId,
        chain: [{ kind: "app", id: pluginId }], permissions: [{ provider: "local", actions: ["*"] }] }) });
    const original = register("owner", "agent-one");
    let sequence = 0;
    const request = ({ token, runtimeId, pluginId }: ReturnType<typeof register>, patch?: Record<string, unknown>) => {
      const nonce = `secret_automation_nonce_${++sequence}`;
      const pending = broker.createPending(token, { projectId: "p", runtimeId, pluginId, action: "browser_type",
        origin: "https://example.test", secretRef: { source: "provider", provider: "local", id: "credential" }, nonce, ...patch });
      return { pending, consume: () => broker.consume(token, { requestId: pending.id, runtimeId, nonce }) };
    };
    const first = request(original);
    await broker.confirmAutomatic("p", first.pending.id);
    assert.equal((await first.consume()).value, "one approved field");
    broker.revokeRuntime(original.runtimeId);
    const anotherRun = register("owner-new", "agent-one");
    assert.equal((await request(anotherRun).consume()).value, "one approved field");
    for (const other of [
      request(register("different-agent", "agent-two")),
      request(register("different-app", "agent-one", "other-app")),
      request(anotherRun, { field: "username" }),
      request(anotherRun, { origin: "https://different.test" }),
      request(anotherRun, { action: "api_auth" }),
      request(anotherRun, { secretRef: { source: "provider", provider: "local", id: "another-credential" } }),
    ]) await assert.rejects(other.consume(), /not confirmed/);
    assert.equal(unlockChecks, 0);
    const grant = getSecurityRuntime(project).broker.listGrants().find(item => item.automaticSecretAgentId === "agent-one");
    assert.ok(grant);
    getSecurityRuntime(project).broker.revokeGrant(grant.id);
    await assert.rejects(request(anotherRun).consume(), /not confirmed/);
  } finally { clearSecurityRuntime(project); await flushSecurityAuditLogs(); rmSync(project, { recursive: true, force: true }); }
});

test("credentials use the project grant ledger, real App identity and mode changes", async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-secret-policy-"));
  try {
    writeProjectRuntimeSettings(project, { approvalMode: "manual" });
    const broker = new SecretBroker(async () => "test-value", undefined, undefined, projectSecretAuthorization);
    const runtime = getSecurityRuntime(project);
    const token = broker.registerRuntime({ projectId: "p", projectPath: project, pluginId: "demo", runtimeId: "app", chain: [{ kind: "app", id: "demo" }], permissions: [{ provider: "*", actions: ["api_auth"] }] });
    let nonce = 0;
    const request = (id = "ref-1") => {
      const value = `test_secret_nonce_${++nonce}`;
      const pending = broker.createPending(token, { projectId: "p", pluginId: "demo", runtimeId: "app", secretRef: { source: "provider", provider: "local", id }, action: "api_auth", nonce: value });
      return { pending, consume: () => broker.consume(token, { runtimeId: "app", requestId: pending.id, nonce: value }) };
    };
    const first = request();
    broker.confirm("p", first.pending.id, "project");
    const grant = runtime.broker.listGrants()[0];
    assert.equal(grant.category, "credentials");
    assert.equal(grant.owner?.kind, "app");
    assert.equal((await first.consume()).value, "test-value");
    assert.equal((await request().consume()).value, "test-value");
    await assert.rejects(request("another-account").consume(), /not confirmed/);
    runtime.broker.revokeGrant(grant.id);
    await assert.rejects(request().consume(), /not confirmed/);
    writeProjectRuntimeSettings(project, { approvalMode: "trusted" });
    assert.ok(broker.listPending("p").length > 0);
    await assert.rejects(request().consume(), /not confirmed/);
    writeProjectRuntimeSettings(project, { approvalMode: "off" });
    assert.throws(request, /denied/);
    assert.equal(broker.listPending("p").length, 0);
    broker.revokeRuntime("app");
  } finally { clearSecurityRuntime(project); await flushSecurityAuditLogs(); rmSync(project, { recursive: true, force: true }); }
});

test("revoking credential permission during resolution prevents delivery", async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-secret-revoke-"));
  let finish!: (value: string) => void;
  try {
    const broker = new SecretBroker(() => new Promise(resolve => { finish = resolve; }), undefined, undefined, projectSecretAuthorization);
    const token = broker.registerRuntime({ projectId: "p", projectPath: project, pluginId: "demo", runtimeId: "r", permissions: [{ provider: "local", actions: ["api_auth"] }] });
    const pending = broker.createPending(token, { projectId: "p", pluginId: "demo", runtimeId: "r", secretRef: { source: "provider", provider: "local", id: "ref" }, action: "api_auth", nonce: "revoke_test_nonce_12345" });
    broker.confirm("p", pending.id, "project");
    const consuming = broker.consume(token, { runtimeId: "r", requestId: pending.id, nonce: "revoke_test_nonce_12345" });
    const runtime = getSecurityRuntime(project);
    runtime.broker.revokeGrant(runtime.broker.listGrants()[0].id);
    finish("private-value");
    await assert.rejects(consuming, /no longer active/);
    broker.revokeRuntime("r");
  } finally { clearSecurityRuntime(project); await flushSecurityAuditLogs(); rmSync(project, { recursive: true, force: true }); }
});

test('credential first-use switches share host preferences, preserve App identity and remember rejection',async()=>{
  const project=mkdtempSync(join(tmpdir(),'pinory-secret-switch-'));
  const broker=new SecretBroker(async()=> 'private-value',undefined,undefined,projectSecretAuthorization);
  try{
    writeProjectRuntimeSettings(project,{approvalMode:'manual'});
    const source={kind:'app' as const,id:'demo'};
    const token=broker.registerRuntime({projectId:'p',projectPath:project,pluginId:'transport',runtimeId:'r',chain:[source],permissions:[{provider:'local',actions:['api_auth']}]});
    let nonce=0;
    const create=()=>{const value='remembered_secret_nonce_'+ ++nonce;return {nonce:value,pending:broker.createPending(token,{projectId:'p',pluginId:'transport',runtimeId:'r',secretRef:{source:'provider',provider:'local',id:'ref'},action:'api_auth',nonce:value})};};
    const first=create();assert.deepEqual(first.pending.permissionSource,source);
    assert.throws(()=>broker.setPermission('other',first.pending.id,true),/not found/);
    broker.setPermission('p',first.pending.id,true);
    assert.equal(readSourcePermissions(project)['app:demo']?.credentials,undefined);
    assert.equal(readSourcePermissions(project)['plugin:transport'],undefined);
    assert.equal((await broker.consume(token,{runtimeId:'r',requestId:first.pending.id,nonce:first.nonce})).value,'private-value');
    clearSecurityRuntime(project);
    const next=create();assert.equal(broker.listPending('p').length,0);
    assert.equal((await broker.consume(token,{runtimeId:'r',requestId:next.pending.id,nonce:next.nonce})).value,'private-value');
    setSourcePermission(project,source,'credentials','ask');
    const last=create();broker.setPermission('p',last.pending.id,false);
    assert.equal(readSourcePermissions(project)['app:demo']?.credentials,'deny');
    assert.throws(create,/denied/);
  }finally{broker.revokeRuntime('r');clearSecurityRuntime(project);await flushSecurityAuditLogs(); rmSync(project,{recursive:true,force:true});}
});
