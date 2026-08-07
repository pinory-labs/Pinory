import assert from "node:assert/strict";
import test from "node:test";
import { listMcpRuntimes, registerMcpRuntime } from "./mcp-runtime-registry.ts";
import { SecretBroker } from "./secret-broker.ts";

const secretRef = {
  source: "provider" as const,
  provider: "local",
  id: "local://vault/123"
};

test("secret broker binds approval to project, plugin, runtime, reference, action, and nonce", async () => {
  let resolveCount = 0;
  const broker = new SecretBroker(async (projectPath, ref, options) => {
    resolveCount += 1;
    assert.equal(projectPath, "C:/project");
    assert.deepEqual(ref, secretRef);
    assert.deepEqual(options, { field: "secret" });
    return "resolved-secret";
  });
  const token = broker.registerRuntime({
    projectId: "project-1",
    projectPath: "C:/project",
    pluginId: "browser-plugin",
    runtimeId: "runtime-1",
    permissions: [{ secretRef, actions: ["browser_type"] }]
  });
  const requestBody = {
    projectId: "project-1",
    pluginId: "browser-plugin",
    runtimeId: "runtime-1",
    secretRef,
    action: "browser_type",
    nonce: "nonce_1234567890abcdef"
  };

  const pending = broker.createPending(token, requestBody);
  assert.equal(broker.listPending("project-1").length, 1);
  await assert.rejects(
    broker.consume(token, { runtimeId: "runtime-1", requestId: pending.id, nonce: requestBody.nonce }),
    /not confirmed/
  );
  broker.confirm("project-1", pending.id);
  const lease = await broker.consume(token, { runtimeId: "runtime-1", requestId: pending.id, nonce: requestBody.nonce });
  assert.equal(lease.value, "resolved-secret");
  broker.release(token, { runtimeId: "runtime-1", leaseId: lease.leaseId });
  assert.equal(resolveCount, 1);
  await assert.rejects(
    broker.consume(token, { runtimeId: "runtime-1", requestId: pending.id, nonce: requestBody.nonce }),
    /not confirmed/
  );
  assert.throws(() => broker.createPending(token, requestBody), /nonce was already used/);
  assert.throws(() => broker.createPending(token, { ...requestBody, nonce: "nonce_2234567890abcdef", action: "browser_click" }), /not declared/);
  assert.throws(() => broker.createPending(token, { ...requestBody, nonce: "nonce_3234567890abcdef", projectId: "project-2" }), /not declared/);
});

test("secret broker binds the selected field through approval and consumption", async () => {
  let resolvedField: string | undefined;
  const broker = new SecretBroker(async (_projectPath, _secretRef, options) => {
    resolvedField = options.field;
    return "resolved-username";
  });
  const token = broker.registerRuntime({
    projectId: "project-1",
    projectPath: "C:/project",
    pluginId: "browser-plugin",
    runtimeId: "runtime-field",
    permissions: [{ secretRef, actions: ["browser_type"] }]
  });
  const pending = broker.createPending(token, {
    projectId: "project-1",
    pluginId: "browser-plugin",
    runtimeId: "runtime-field",
    secretRef,
    field: "username",
    action: "browser_type",
    nonce: "nonce_username_123456789"
  });
  assert.equal(pending.field, "username");
  broker.confirm("project-1", pending.id);
  const lease = await broker.consume(token, { runtimeId: "runtime-field", requestId: pending.id, nonce: "nonce_username_123456789" });
  assert.equal(lease.value, "resolved-username");
  assert.equal(resolvedField, "username");
  broker.release(token, { runtimeId: "runtime-field", leaseId: lease.leaseId });
  assert.throws(() => broker.createPending(token, {
    projectId: "project-1",
    pluginId: "browser-plugin",
    runtimeId: "runtime-field",
    secretRef,
    field: "phone",
    action: "browser_type",
    nonce: "nonce_invalid_field_12345"
  }), /Invalid secret broker request/);
});

test("secret broker provider permissions authorize only the declared action", () => {
  const broker = new SecretBroker(async () => "resolved-secret");
  const token = broker.registerRuntime({
    projectId: "project-1",
    projectPath: "C:/project",
    pluginId: "browser-plugin",
    runtimeId: "runtime-provider-scope",
    permissions: [{ provider: "*", actions: ["browser_type"] }]
  });
  const request = {
    projectId: "project-1",
    pluginId: "browser-plugin",
    runtimeId: "runtime-provider-scope",
    secretRef,
    action: "browser_type",
    nonce: "nonce_provider_scope_12345"
  };

  assert.doesNotThrow(() => broker.createPending(token, request));
  assert.throws(() => broker.createPending(token, {
    ...request,
    action: "browser_click",
    nonce: "nonce_provider_scope_67890"
  }), /not declared/);
});

test("secret broker expires requests, revokes credentials, and adds runtime redaction", async () => {
  const notifiedValues: string[] = [];
  const runtime = registerMcpRuntime({
    id: "runtime-redaction",
    ownerId: "test",
    cwd: process.cwd(),
    pluginId: "browser-plugin",
    pluginPath: process.cwd(),
    serverName: "browser",
    transport: "stdio",
    onSensitiveValues: (values) => notifiedValues.push(...values),
    stop: async () => {}
  });
  const broker = new SecretBroker(async () => "dynamic-secret", 10);
  const token = broker.registerRuntime({
    projectId: "project-1",
    projectPath: process.cwd(),
    pluginId: "browser-plugin",
    runtimeId: "runtime-redaction",
    permissions: [{ secretRef, actions: ["browser_type"] }]
  });

  try {
    const expired = broker.createPending(token, {
      projectId: "project-1",
      pluginId: "browser-plugin",
      runtimeId: "runtime-redaction",
      secretRef,
      action: "browser_type",
      nonce: "nonce_expired_123456789"
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    assert.equal(broker.listPending("project-1").length, 0);
    assert.throws(() => broker.confirm("project-1", expired.id), /not found/);

    const pending = broker.createPending(token, {
      projectId: "project-1",
      pluginId: "browser-plugin",
      runtimeId: "runtime-redaction",
      secretRef,
      action: "browser_type",
      nonce: "nonce_redaction_12345678"
    });
    broker.confirm("project-1", pending.id);
    const lease = await broker.consume(token, { runtimeId: "runtime-redaction", requestId: pending.id, nonce: "nonce_redaction_12345678" });
    assert.deepEqual(notifiedValues, ["dynamic-secret"]);
    runtime.appendStderr("worker echoed dynamic-secret");
    const snapshot = JSON.stringify(listMcpRuntimes({ pluginId: "browser-plugin" }));
    assert.equal(snapshot.includes("dynamic-secret"), false);
    assert.equal(snapshot.includes("[REDACTED]"), true);
    broker.release(token, { runtimeId: "runtime-redaction", leaseId: lease.leaseId });

    broker.revokeRuntime("runtime-redaction");
    assert.throws(() => broker.createPending(token, {
      projectId: "project-1",
      pluginId: "browser-plugin",
      runtimeId: "runtime-redaction",
      secretRef,
      action: "browser_type",
      nonce: "nonce_revoked_123456789"
    }), /credentials are invalid/);
  } finally {
    await runtime.unregister("stopped");
  }
});

test("secret broker does not return a value after its runtime is revoked during resolution", async () => {
  let finishResolution: (() => void) | undefined;
  const broker = new SecretBroker(() => new Promise<string>((resolvePromise) => {
    finishResolution = () => resolvePromise("late-secret");
  }));
  const token = broker.registerRuntime({
    projectId: "project-1",
    projectPath: process.cwd(),
    pluginId: "browser-plugin",
    runtimeId: "runtime-race",
    permissions: [{ secretRef, actions: ["browser_type"] }]
  });
  const request = broker.createPending(token, {
    projectId: "project-1",
    pluginId: "browser-plugin",
    runtimeId: "runtime-race",
    secretRef,
    action: "browser_type",
    nonce: "nonce_runtime_race_123456"
  });
  broker.confirm("project-1", request.id);
  const consuming = broker.consume(token, {
    runtimeId: "runtime-race",
    requestId: request.id,
    nonce: "nonce_runtime_race_123456"
  });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  broker.revokeRuntime("runtime-race");
  finishResolution?.();
  await assert.rejects(consuming, /no longer active/);
});
