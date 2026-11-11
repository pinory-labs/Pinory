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
