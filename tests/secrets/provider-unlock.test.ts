import assert from "node:assert/strict";
import test from "node:test";
import { SecretUnlockRequests, SecretUnlockError } from "../../app/core/secret-unlock.ts";
import { SecretBroker, SecretBrokerError, type SecretAuthorization } from "../../app/core/secret-broker.ts";
import { createMemorySecretAuthorization } from "../../app/core/security/secret-authorization.ts";

const ref = { source: "provider" as const, provider: "demo-keychain", id: "demo://entry" };
const options = { key: "lookup", projectId: "p", projectPath: "C:/fixture", pluginId: "demo-provider", sessionId: "s", provider: ref.provider, target: { scope: "account" } };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function pending(service: SecretUnlockRequests, projectId = "p") {
  for (let i = 0; i < 100; i++) {
    const entry = service.listPending(projectId)[0];
    if (entry) return entry;
    await tick();
  }
  throw new Error("Unlock request was not created");
}
function fixture(ttlMs = 120_000) {
  let locked = true;
  const passwords: string[] = [];
  const service = new SecretUnlockRequests({
    async unlockStatus() { return { requiresUnlock: locked, scope: "account", label: "Demo keychain" }; },
    async unlock(_path, _name, target, password) {
      assert.deepEqual(target, { scope: "account" });
      passwords.push(password);
      if (password !== "fixture-password") throw new Error("wrong password");
      locked = false;
    }
  }, ttlMs);
  return { service, passwords, unlockExternally: () => { locked = false; } };
}

test("any Provider can request an unlock, retry a wrong password and resume without receiving the password", async () => {
  const { service, passwords } = fixture();
  try {
    const waiting = service.wait(options);
    const request = await pending(service);
    assert.equal(request.kind, "unlock");
    assert.equal(request.provider, "demo-keychain");
    assert.equal(request.sessionId, "s");
    assert.equal(JSON.stringify(request).includes("password"), false);
    assert.deepEqual(service.listPending("another-project"), []);
    await assert.rejects(service.confirm("another-project", request.id, "fixture-password"), SecretUnlockError);
    await assert.rejects(service.confirm("p", request.id, "wrong"), /wrong password/);
    assert.equal(service.listPending("p")[0]?.id, request.id);
    await service.confirm("p", request.id, "fixture-password");
    assert.equal(await waiting, undefined);
    assert.deepEqual(passwords, ["wrong", "fixture-password"]);
    assert.deepEqual(service.listPending("p"), []);
  } finally { service.cancelProvider(); }
});

test("parallel polls create one dialog; denial cannot silently recreate it", async () => {
  const { service } = fixture();
  try {
    assert.deepEqual(await Promise.all([service.ensure(options), service.ensure(options)]), [false, false]);
    const request = await pending(service);
    assert.equal(service.listPending("p").length, 1);
    service.deny("p", request.id);
    await assert.rejects(service.ensure(options), error => error instanceof SecretUnlockError && error.code === "cancelled");
    assert.deepEqual(service.listPending("p"), []);
  } finally { service.cancelProvider(); }
});

test("aborted and expired native operations remove their dialogs", async () => {
  for (const action of ["abort", "expire"]) {
    const { service } = fixture(action === "expire" ? 20 : 120_000);
    const controller = new AbortController();
    try {
      const waiting = service.wait(options, controller.signal);
      const rejected = assert.rejects(waiting, SecretUnlockError);
      await pending(service);
      if (action === "abort") controller.abort();
      await rejected;
      assert.deepEqual(service.listPending("p"), []);
    } finally { service.cancelProvider(); }
  }
});

test("unlocking in Provider settings also resumes a waiting native operation", async () => {
  const { service, unlockExternally } = fixture();
  try {
    const waiting = service.wait(options);
    await pending(service);
    unlockExternally();
    await waiting;
    assert.deepEqual(service.listPending("p"), []);
  } finally { service.cancelProvider(); }
});

test("Provider and requester cancellation also stop in-flight status checks without touching another Provider", async () => {
  let finish!: () => void;
  const entered = new Promise<void>(resolve => { finish = resolve; });
  let release!: () => void;
  const statusWait = new Promise<void>(resolve => { release = resolve; });
  const service = new SecretUnlockRequests({
    async unlockStatus(_path, name) {
      if (name === ref.provider) { finish(); await statusWait; }
      return { requiresUnlock: true, scope: "account" };
    }, async unlock() {}
  });
  try {
    await service.ensure({ ...options, key: "other", provider: "other", pluginId: "other-owner" });
    const checking = service.ensure(options);
    const rejected = assert.rejects(checking, SecretUnlockError);
    await entered;
    service.cancelProvider(ref.provider);
    release();
    await rejected;
    assert.deepEqual(service.listPending("p").map(entry => entry.provider), ["other"]);
    service.cancelRequester("other-owner");
    assert.deepEqual(service.listPending("p"), []);
  } finally { service.cancelProvider(); }
});

test("cancellation during password validation never resumes an ended operation", async () => {
  let finish!: () => void;
  const validation = new Promise<void>(resolve => { finish = resolve; });
  const service = new SecretUnlockRequests({ async unlockStatus() { return { requiresUnlock: true }; }, async unlock() { await validation; } });
  try {
    const waiting = service.wait(options);
    const rejected = assert.rejects(waiting, SecretUnlockError);
    const request = await pending(service);
    const confirming = service.confirm("p", request.id, "fixture-password");
    service.cancelRequester(options.pluginId);
    finish();
    await assert.rejects(confirming, SecretUnlockError);
    await rejected;
    assert.deepEqual(service.listPending("p"), []);
  } finally { service.cancelProvider(); }
});

for (const mode of ["already allowed", "remembered category"] as const) {
  test(`${mode} credentials still wait for Provider unlock, retain the nonce and create no extra grant`, async () => {
    const { service } = fixture();
    let grants = 0;
    let reads = 0;
    const memory = createMemorySecretAuthorization();
    const authorization: SecretAuthorization = {
      evaluate: mode === "already allowed" ? () => "allow" : (...args) => memory.evaluate(...args),
      approve(...args) { grants++; memory.approve(...args); }
    };
    const broker = new SecretBroker(async () => { reads++; return "fixture-secret"; }, undefined, undefined, authorization, {
      async ensure(runtime, request) {
        try { return await service.ensure({ ...options, key: request.id, pluginId: runtime.pluginId, target: { secretRef: request.secretRef } }); }
        catch (error) { if (error instanceof SecretUnlockError) throw new SecretBrokerError(410, error.message); throw error; }
      }, cancel: id => service.cancel(id)
    });
    const token = broker.registerRuntime({ projectId: "p", projectPath: options.projectPath, pluginId: "consumer", runtimeId: "r", permissions: [{ provider: "*", actions: ["*"] }] });
    broker.registerTask("r", "task");
    try {
      const request = broker.createPending(token, { projectId: "p", pluginId: "consumer", runtimeId: "r", secretRef: ref, action: "api_auth", taskId: "task", nonce: "fixture_nonce_123456789" });
      if (mode === "remembered category") broker.confirm("p", request.id, "project");
      const consume = () => broker.consume(token, { runtimeId: "r", requestId: request.id, nonce: "fixture_nonce_123456789" });
      await assert.rejects(consume(), error => error instanceof SecretBrokerError && error.statusCode === 409);
      assert.equal(reads, 0);
      assert.deepEqual(broker.listPending("p"), []);
      const unlock = await pending(service);
      await service.confirm("p", unlock.id, "fixture-password");
      const lease = await consume();
      assert.equal(lease.value, "fixture-secret");
      assert.equal(reads, 1);
      assert.equal(grants, mode === "remembered category" ? 1 : 0);
      broker.release(token, { runtimeId: "r", leaseId: lease.leaseId });
      await assert.rejects(consume(), /not found/);
      assert.deepEqual(service.listPending("p"), []);
    } finally { broker.revokeRuntime("r"); service.cancelProvider(); }
  });
}

test("ending a Broker task or runtime cancels its unlock dialog", async () => {
  for (const kind of ["task", "runtime"]) {
    const { service } = fixture();
    const broker = new SecretBroker(async () => "unused", undefined, undefined, { evaluate: () => "allow", approve() {} }, {
      ensure: (_runtime, request) => service.ensure({ ...options, key: request.id, target: { secretRef: ref } }), cancel: id => service.cancel(id)
    });
    const token = broker.registerRuntime({ projectId: "p", projectPath: options.projectPath, pluginId: "consumer", runtimeId: "r", permissions: [{ provider: "*", actions: ["*"] }] });
    broker.registerTask("r", "task");
    try {
      const request = broker.createPending(token, { projectId: "p", pluginId: "consumer", runtimeId: "r", secretRef: ref, action: "api_auth", taskId: "task", nonce: "fixture_nonce_123456789" });
      await assert.rejects(broker.consume(token, { runtimeId: "r", requestId: request.id, nonce: "fixture_nonce_123456789" }), /Waiting for Provider unlock/);
      await pending(service);
      if (kind === "task") broker.revokeTask("task", "r"); else broker.revokeRuntime("r");
      assert.deepEqual(service.listPending("p"), []);
    } finally { broker.revokeRuntime("r"); service.cancelProvider(); }
  }
});

test("denying a Broker unlock ends its request instead of creating another dialog", async () => {
  const { service } = fixture();
  const broker = new SecretBroker(async () => "unused", undefined, undefined, { evaluate: () => "allow", approve() {} }, {
    async ensure(_runtime, request) {
      try { return await service.ensure({ ...options, key: request.id, target: { secretRef: ref } }); }
      catch (error) { if (error instanceof SecretUnlockError) throw new SecretBrokerError(410, error.message); throw error; }
    }, cancel: id => service.cancel(id)
  });
  const token = broker.registerRuntime({ projectId: "p", projectPath: options.projectPath, pluginId: "consumer", runtimeId: "r", permissions: [{ provider: "*", actions: ["*"] }] });
  try {
    const request = broker.createPending(token, { projectId: "p", pluginId: "consumer", runtimeId: "r", secretRef: ref, action: "api_auth", nonce: "fixture_nonce_123456789" });
    const consume = () => broker.consume(token, { runtimeId: "r", requestId: request.id, nonce: "fixture_nonce_123456789" });
    await assert.rejects(consume(), /Waiting for Provider unlock/);
    service.deny("p", (await pending(service)).id);
    await assert.rejects(consume(), error => error instanceof SecretBrokerError && error.statusCode === 410);
    await assert.rejects(consume(), /not found/);
    assert.deepEqual(service.listPending("p"), []);
  } finally { broker.revokeRuntime("r"); service.cancelProvider(); }
});

test("SecretRef fields placed inside a reference are rejected by the Broker", () => {
  const broker = new SecretBroker(async () => "unused");
  const token = broker.registerRuntime({ projectId: "p", projectPath: options.projectPath, pluginId: "consumer", runtimeId: "r", permissions: [{ provider: "*", actions: ["*"] }] });
  assert.throws(() => broker.createPending(token, { projectId: "p", pluginId: "consumer", runtimeId: "r", secretRef: { ...ref, field: "username" }, action: "api_auth", nonce: "fixture_nonce_123456789" }), /Invalid secret broker request/);
  broker.revokeRuntime("r");
});
