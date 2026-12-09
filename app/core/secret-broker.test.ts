import assert from "node:assert/strict";
import test from "node:test";
import { listMcpRuntimes, registerMcpRuntime } from "./mcp-runtime-registry.ts";
import { SecretBroker } from "./secret-broker.ts";
import type { SecretField } from "./secret-ref.ts";

const secretRef = {
  source: "provider" as const,
  provider: "local",
  id: "local://vault/123"
};

function taskFixture(resolver = async (_path: string, _ref: unknown, options: { field?: SecretField }) => `test-${options.field}`) {
  const broker = new SecretBroker(resolver);
  const token = broker.registerRuntime({ projectId: "p", projectPath: "C:/test", pluginId: "consumer", runtimeId: "r", permissions: [{ provider: "*", actions: ["browser_type", "api_auth", "database_connect"] }] });
  broker.registerTask("r", "task-1");
  let nonce = 0;
  const request = (patch: Record<string, unknown> = {}) => {
    const body = { projectId: "p", pluginId: "consumer", runtimeId: "r", secretRef, field: "username", action: "browser_type", taskId: "task-1", origin: "https://example.test", nonce: `unique_nonce_${++nonce}_123456789`, ...patch };
    const pending = broker.createPending(token, body);
    return { pending, consume: () => broker.consume(token, { runtimeId: body.runtimeId, requestId: pending.id, nonce: body.nonce }) };
  };
  return { broker, token, request };
}

test("one task approval covers both credential fields with fresh single-use leases", async () => {
  const { broker, token, request } = taskFixture();
  const username = request();
  const password = request({ field: "secret" });
  assert.deepEqual(username.pending.approvalFields, ["username"]);
  assert.deepEqual(broker.listPending("p")[0].approvalFields, ["username", "secret"]);
  broker.confirm("p", username.pending.id, "task", ["username", "secret"]);
  assert.equal(broker.listPending("p").length, 0);
  for (const entry of [username, password, request({ field: "secret" })]) {
    const lease = await entry.consume();
    assert.equal(lease.value, `test-${entry.pending.field}`);
    broker.release(token, { runtimeId: "r", leaseId: lease.leaseId });
    await assert.rejects(entry.consume(), /not found/);
  }
});

test("group denial removes displayed fields without touching another account or website", () => {
  const { broker, request } = taskFixture();
  const username = request(), password = request({ field: "secret" });
  const otherAccount = request({ secretRef: { ...secretRef, id: "local://vault/other" } });
  const otherWebsite = request({ origin: "https://other.test" });
  broker.deny("p", username.pending.id, ["username", "secret"]);
  assert.throws(() => broker.getPending("p", password.pending.id), /not found/);
  assert.deepEqual(new Set(broker.listPending("p").map(row => row.id)), new Set([otherAccount.pending.id, otherWebsite.pending.id]));
  broker.revokeRuntime("r");
});

test("late credential fields and another once request cannot inherit an earlier approval", async () => {
  const { broker, request } = taskFixture();
  const username = request(), displayed = broker.getPending("p", username.pending.id);
  displayed.secretRef.id = "mutated-view";
  const password = request({ field: "secret" }), duplicate = request();
  broker.confirm("p", username.pending.id, "once", displayed.approvalFields);
  assert.equal((await username.consume()).value, "test-username");
  await assert.rejects(password.consume(), /not confirmed/);
  await assert.rejects(duplicate.consume(), /not confirmed/);
  broker.revokeRuntime("r");
});

test("credential bindings require approval when account, action, website, task or owner changes", async () => {
  const { broker, request } = taskFixture();
  broker.confirm("p", request().pending.id, "task");
  broker.registerTask("r", "task-2");
  for (const patch of [
    { secretRef: { ...secretRef, id: "local://vault/other" } },
    { action: "api_auth", origin: undefined },
    { origin: "https://other.test" }
  ]) {
    const next = request(patch);
    await assert.rejects(next.consume(), /not confirmed/);
  }
  await assert.rejects(request({ taskId: "task-2" }).consume(), /not confirmed/);
  const otherToken = broker.registerRuntime({ projectId: "p", projectPath: "C:/test", pluginId: "other-plugin", runtimeId: "other-runtime", permissions: [{ provider: "*", actions: ["browser_type"] }] });
  broker.registerTask("other-runtime", "task-1");
  const pending = broker.createPending(otherToken, { projectId: "p", pluginId: "other-plugin", runtimeId: "other-runtime", secretRef, action: "browser_type", taskId: "task-1", origin: "https://example.test", nonce: "other_runtime_nonce_12345" });
  await assert.rejects(broker.consume(otherToken, { runtimeId: "other-runtime", requestId: pending.id, nonce: "other_runtime_nonce_12345" }), /not confirmed/);
});

test("non-browser credentials reuse an approved field without widening to another action", async () => {
  const { broker, token, request } = taskFixture();
  const account = request({ action: "database_connect", origin: undefined });
  assert.equal(account.pending.origin, undefined);
  broker.confirm("p", account.pending.id, "task");
  const password = request({ action: "database_connect", origin: undefined, field: "secret" });
  await assert.rejects(password.consume(), /not confirmed/);
  broker.confirm("p", password.pending.id, "task");
  const lease = await password.consume();
  assert.equal(lease.value, "test-secret");
  broker.release(token, { runtimeId: "r", leaseId: lease.leaseId });
  await assert.rejects(request({ action: "api_auth", origin: undefined }).consume(), /not confirmed/);
});

test("once approval permits only the selected request even for identical credential calls", async () => {
  const { broker, request } = taskFixture();
  const first = request(), second = request();
  broker.confirm("p", first.pending.id);
  assert.equal((await first.consume()).value, "test-username");
  await assert.rejects(second.consume(), /not confirmed/);
  assert.equal(broker.listPending("p").length, 1);
  broker.deny("p", second.pending.id);
});

test("project credential permission survives a fresh task but never grants another project", async () => {
  const { broker, request } = taskFixture();
  broker.confirm("p", request().pending.id, "project");
  broker.registerTask("r", "task-2");
  assert.equal((await request({ taskId: "task-2" }).consume()).value, "test-username");
  await assert.rejects(request({ taskId: "task-2", origin: "https://other.test", action: "api_auth" }).consume(), /not confirmed/);
  const token = broker.registerRuntime({ projectId: "other", projectPath: "C:/other", pluginId: "consumer", runtimeId: "other", permissions: [{ provider: "*", actions: ["api_auth"] }] });
  const pending = broker.createPending(token, { projectId: "other", pluginId: "consumer", runtimeId: "other", secretRef, action: "api_auth", nonce: "other_project_nonce_12345" });
  await assert.rejects(broker.consume(token, { runtimeId: "other", requestId: pending.id, nonce: "other_project_nonce_12345" }), /not confirmed/);
});

test("parent task termination revokes child requests, leases, and prevents scope resurrection", async () => {
  const { broker, token, request } = taskFixture();
  const child = broker.startTask(token, { runtimeId: "r", parentTaskId: "task-1" });
  const pending = request({ taskId: child.id });
  broker.confirm("p", pending.pending.id);
  const lease = await pending.consume();
  const waiting = request({ taskId: child.id, origin: "https://other.test" });
  broker.revokeTask("task-1");
  assert.equal(broker.listPending("p").length, 0);
  assert.throws(() => broker.registerTask("r", "task-1"), /has ended/);
  assert.throws(() => broker.registerTask("r", child.id), /has ended/);
  assert.throws(() => broker.release(token, { runtimeId: "r", leaseId: lease.leaseId }), /not found/);
  await assert.rejects(waiting.consume(), /has ended/);
  assert.throws(() => request({ taskId: child.id }), /has ended/);
  assert.throws(() => broker.startTask("wrong-token", { runtimeId: "r" }), /credentials are invalid/);
});

test("task/provider revocation during resolution never delivers a late secret", async () => {
  for (const revoke of ["task", "provider"]) {
    let finish!: (value: string) => void;
    const { broker, request } = taskFixture(() => new Promise<string>((resolve) => { finish = resolve; }));
    const pending = request();
    broker.confirm("p", pending.pending.id);
    const consuming = pending.consume();
    if (revoke === "task") broker.revokeTask("task-1");
    else broker.revokeProvider("local");
    finish("late-private-value");
    await assert.rejects(consuming, /no longer active/);
  }
});

test("vault locking revokes only its provider leases and leaves category permission intact", async () => {
  let locked = false;
  const { broker, token, request } = taskFixture(async (_path, ref, options) => {
    if (locked && (ref as typeof secretRef).provider === "local") throw new Error("locked");
    return `test-${options.field}`;
  });
  broker.confirm("p", request().pending.id, "project");
  const externalRef = { ...secretRef, provider: "external" };
  const local = await request().consume();
  const externalRequest = request({ secretRef: externalRef });
  broker.confirm("p", externalRequest.pending.id, "project");
  const external = await externalRequest.consume();
  locked = true;
  broker.revokeProvider("local");
  assert.throws(() => broker.release(token, { runtimeId: "r", leaseId: local.leaseId }), /not found/);
  await assert.rejects(request().consume(), /could not be resolved/);
  broker.release(token, { runtimeId: "r", leaseId: external.leaseId });
  assert.equal(broker.listPending("p").length, 0);
  locked = false;
  assert.equal((await request().consume()).value, "test-username");
  const denied = request();
  broker.deny("p", denied.pending.id);
  await assert.rejects(denied.consume(), /not found/);
  for (const origin of [undefined, "null", "file://", "https://example.test/path", "https://user:pass@example.test"]) {
    assert.throws(() => request({ origin }), /Invalid secret task or website origin/);
  }
});

test("a restarted runtime can rejoin the host task only with fresh approval and identity", async () => {
  const { broker, request } = taskFixture();
  const old = request();
  broker.confirm("p", old.pending.id);
  const nextToken = broker.registerRuntime({ projectId: "p", projectPath: "C:/test", pluginId: "consumer", runtimeId: "r", permissions: [{ provider: "local", actions: ["browser_type"] }] });
  broker.registerTask("r", "task-1");
  await assert.rejects(old.consume(), /credentials are invalid/);
  const pending = broker.createPending(nextToken, { projectId: "p", pluginId: "consumer", runtimeId: "r", taskId: "task-1", secretRef, action: "browser_type", origin: "https://example.test", nonce: "fresh_generation_nonce_1234" });
  await assert.rejects(broker.consume(nextToken, { runtimeId: "r", requestId: pending.id, nonce: "fresh_generation_nonce_1234" }), /not confirmed/);
});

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
    /not found or has ended/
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

test("secret broker wildcard permissions authorize any declared SecretRef action", () => {
  const broker = new SecretBroker(async () => "resolved-secret");
  const token = broker.registerRuntime({
    projectId: "project-1",
    projectPath: "C:/project",
    pluginId: "browser-plugin",
    runtimeId: "runtime-wildcard-scope",
    permissions: [{ provider: "*", actions: ["*"] }]
  });
  const request = {
    projectId: "project-1",
    pluginId: "browser-plugin",
    runtimeId: "runtime-wildcard-scope",
    secretRef,
    action: "browser_click",
    nonce: "nonce_wildcard_scope_12345"
  };

  assert.doesNotThrow(() => broker.createPending(token, request));
  assert.doesNotThrow(() => broker.createPending(token, {
    ...request,
    action: "database_connect",
    nonce: "nonce_wildcard_scope_67890"
  }));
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
      nonce: "nonce_redaction_12345678",
      timeoutMs: null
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
