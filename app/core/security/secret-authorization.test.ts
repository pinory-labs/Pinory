import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SecretBroker } from "../secret-broker.ts";
import { projectSecretAuthorization } from "./secret-authorization.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./runtime.ts";
import { writeProjectRuntimeSettings } from "../project-settings.ts";

test("credentials use the project grant ledger, real App identity and mode changes", async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-secret-policy-"));
  try {
    writeProjectRuntimeSettings(project, { approvalMode: "manual" });
    const broker = new SecretBroker(async () => "test-value", undefined, undefined, projectSecretAuthorization);
    const runtime = getSecurityRuntime(project);
    const token = broker.registerRuntime({ projectId: "p", projectPath: project, pluginId: "demo", runtimeId: "app", chain: [{ kind: "app", id: "demo" }], permissions: [{ provider: "*", actions: ["api_auth"] }] });
    let nonce = 0;
    const request = () => {
      const value = `test_secret_nonce_${++nonce}`;
      const pending = broker.createPending(token, { projectId: "p", pluginId: "demo", runtimeId: "app", secretRef: { source: "provider", provider: "local", id: `ref-${nonce}` }, action: "api_auth", nonce: value });
      return { pending, consume: () => broker.consume(token, { runtimeId: "app", requestId: pending.id, nonce: value }) };
    };
    const first = request();
    broker.confirm("p", first.pending.id, "project");
    const grant = runtime.broker.listGrants()[0];
    assert.equal(grant.category, "credentials");
    assert.equal(grant.owner?.kind, "app");
    assert.equal((await first.consume()).value, "test-value");
    assert.equal((await request().consume()).value, "test-value");
    runtime.broker.revokeGrant(grant.id);
    await assert.rejects(request().consume(), /not confirmed/);
    writeProjectRuntimeSettings(project, { approvalMode: "trusted" });
    assert.equal(broker.listPending("p").length, 0);
    assert.equal((await request().consume()).value, "test-value");
    writeProjectRuntimeSettings(project, { approvalMode: "off" });
    assert.throws(request, /denied/);
    assert.equal(broker.listPending("p").length, 0);
    broker.revokeRuntime("app");
  } finally { clearSecurityRuntime(project); rmSync(project, { recursive: true, force: true }); }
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
  } finally { clearSecurityRuntime(project); rmSync(project, { recursive: true, force: true }); }
});
