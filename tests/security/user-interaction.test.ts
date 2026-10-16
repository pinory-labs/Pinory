import assert from "node:assert/strict";
import test from "node:test";
import { UserInputRequests } from "../../app/core/user-input.ts";
import { cancelUserWaits, DEFAULT_USER_WAIT_MS, withExecutionDeadline, beginUserWait, userWaitTimeout } from "../../app/core/user-wait.ts";
import { withSecurityContext } from "../../app/core/security/context.ts";
import { SecretBroker } from "../../app/core/secret-broker.ts";

const owner = { projectId: "project", projectDir: "C:/fixture", extensionId: "example", extensionKind: "plugin" as const, sessionId: "conversation" };
const form = { title: "请输入", fields: [{ id: "password", label: "密码", type: "password" as const }] };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("input waits for its caller, discloses no answers in lists and rejects another project", async () => {
  const inputs = new UserInputRequests(); let continued = false;
  const waiting = inputs.request(owner, form).then(values => { continued = true; return values; });
  try {
    const pending = inputs.list(owner.projectId)[0]!;
    const remaining = Date.parse(pending.expiresAt!) - Date.now();
    assert.ok(remaining > DEFAULT_USER_WAIT_MS - 1000 && remaining <= DEFAULT_USER_WAIT_MS);
    await delay(20); assert.equal(continued, false);
    assert.equal(inputs.list("other").length, 0);
    assert.throws(() => inputs.submit("other", pending.id, { password: "private" }), /取消/);
    assert.throws(() => inputs.submit(owner.projectId, pending.id, { password: "" }), /必填/);
    assert.equal(continued, false);
    assert.equal(JSON.stringify(inputs.list(owner.projectId)).includes("private"), false);
    inputs.submit(owner.projectId, pending.id, { password: "private" });
    assert.equal((await waiting).password, "private");
    assert.equal(continued, true); assert.equal(inputs.list(owner.projectId).length, 0);
    assert.throws(() => inputs.submit(owner.projectId, pending.id, { password: "late" }), /取消/);
  } finally { inputs.cancelWhere(() => true); await waiting.catch(() => {}); }
});

test("default, finite and unlimited human deadlines are independent of execution time", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const inputs = new UserInputRequests();
  assert.equal(userWaitTimeout(undefined), 60_000); assert.equal(userWaitTimeout(null), null);
  for (const invalid of [0, -1, NaN, Infinity, 0.5]) assert.throws(() => userWaitTimeout(invalid));
  const expired = inputs.request(owner, { ...form, timeoutMs: 50 });
  const rejection = assert.rejects(expired, /超时/);
  t.mock.timers.tick(51); await rejection;
  const waiting = inputs.request(owner, { ...form, timeoutMs: null });
  assert.equal(inputs.list(owner.projectId)[0]!.expiresAt, null);
  t.mock.timers.tick(3600_000);
  const pending = inputs.list(owner.projectId)[0]!;
  inputs.submit(owner.projectId, pending.id, { password: "answer" });
  assert.equal((await waiting).password, "answer");
  const defaults = inputs.request(owner, form);
  const defaultRejection = assert.rejects(defaults, /超时/);
  t.mock.timers.tick(60_001); await defaultRejection;
});

test("abort and session shutdown cancel outstanding forms without affecting other sessions", async () => {
  const inputs = new UserInputRequests(), controller = new AbortController();
  const aborted = inputs.request(owner, { ...form, timeoutMs: null }, { signal: controller.signal });
  const abortedCheck = assert.rejects(aborted, /取消/);
  controller.abort(); await abortedCheck;
  const waiting = inputs.request(owner, { ...form, timeoutMs: null });
  const other = inputs.request({ ...owner, sessionId: "another" }, { ...form, timeoutMs: null });
  const cancelledCheck = assert.rejects(waiting, /取消/);
  cancelUserWaits({ sessionId: owner.sessionId }); await cancelledCheck;
  assert.equal(inputs.list(owner.projectId).length, 1);
  const pending = inputs.list(owner.projectId)[0]!;
  inputs.submit(owner.projectId, pending.id, { password: "ok" }); await other;
});

test("human waits pause only the invoking conversation's execution budget", async () => {
  await withSecurityContext(owner, async () => {
    const waiting = withExecutionDeadline(150, undefined, async () => {
      const end = beginUserWait();
      try { await delay(250); } finally { end(); }
      return "resumed";
    });
    const other = withSecurityContext({ ...owner, sessionId: "other" }, () => withExecutionDeadline(80, undefined, () => delay(500)));
    await assert.rejects(other, /timed out/);
    assert.equal(await waiting, "resumed");
    await assert.rejects(withExecutionDeadline(30, undefined, () => delay(100)), /timed out/);
  });
});

test("a broker request on another async context pauses its sessionless caller only", async () => {
  const broker = new SecretBroker(async () => "private");
  let ready!: (token: string) => void, finish!: (value: string) => void;
  const registered = new Promise<string>(resolve => { ready = resolve; });
  const completed = new Promise<string>(resolve => { finish = resolve; });
  const operation = withExecutionDeadline(1000, undefined, async () => {
    ready(broker.registerRuntime({ projectId: "p", projectPath: "C:/fixture", pluginId: "consumer", runtimeId: "sessionless", permissions: [{ provider: "*", actions: ["api_auth"] }] }));
    return completed;
  });
  // The HTTP handler runs outside the initiating tool's AsyncLocalStorage scope.
  const token = await registered;
  try {
    const request = { projectId: "p", pluginId: "consumer", runtimeId: "sessionless", secretRef: { source: "provider", provider: "local", id: "local://vault/123" }, field: "secret", action: "api_auth", nonce: "sessionless_nonce_123456789" };
    const pending = broker.createPending(token, request);
    await assert.rejects(withExecutionDeadline(50, undefined, () => delay(200)), /timed out/);
    await delay(1200);
    broker.confirm("p", pending.id, "once");
    const lease = await broker.consume(token, { runtimeId: request.runtimeId, requestId: pending.id, nonce: request.nonce });
    assert.equal(lease.value, "private");
    broker.release(token, { runtimeId: request.runtimeId, leaseId: lease.leaseId });
    finish("resumed");
    assert.equal(await operation, "resumed");
  } finally { broker.revokeRuntime("sessionless"); finish("cancelled"); await operation.catch(() => {}); }
});
