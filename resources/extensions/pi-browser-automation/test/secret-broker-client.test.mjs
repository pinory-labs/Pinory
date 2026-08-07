import test from "node:test";
import assert from "node:assert/strict";
import { acquireSecretLease, normalizeSecretField, normalizeSecretRef, redactSensitiveError } from "../lib/secret-broker-client.mjs";

const secretRef = { source: "provider", provider: "1Password", id: "op://PiAgentUI/browser-test/password" };
const env = {
  PIAGENTUI_SECRET_BROKER_URL: "http://127.0.0.1:30143",
  PIAGENTUI_SECRET_BROKER_RUNTIME_ID: "runtime-test",
  PIAGENTUI_SECRET_BROKER_TOKEN: "runtime-token",
  PIAGENTUI_SECRET_BROKER_PROJECT_ID: "project-test",
  PIAGENTUI_SECRET_BROKER_PLUGIN_ID: "pi-browser-automation"
};

test("SecretRef normalization accepts only provider references", () => {
  assert.deepEqual(normalizeSecretRef(secretRef), { ...secretRef, provider: "1password" });
  assert.equal(normalizeSecretRef({ source: "inline", provider: "1password", id: "plaintext" }), null);
  assert.equal(normalizeSecretRef({ source: "provider", provider: "bad provider", id: "x" }), null);
  assert.equal(normalizeSecretField(undefined), "secret");
  assert.equal(normalizeSecretField("username"), "username");
  assert.equal(normalizeSecretField("phone"), null);
});

test("broker client requests, consumes, and releases one approved lease", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, authorization: init.headers.authorization, body });
    if (url.endsWith("/request")) return Response.json({ request: { id: "request-1" } }, { status: 202 });
    if (url.endsWith("/consume")) return Response.json({ value: "resolved-value", leaseId: "lease-1", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    if (url.endsWith("/release")) return Response.json({ success: true });
    throw new Error(`unexpected URL: ${url}`);
  };
  try {
    const lease = await acquireSecretLease(secretRef, "browser_type", { env, field: "username" });
    assert.equal(lease.value, "resolved-value");
    await lease.release();
    await lease.release();
    assert.equal(lease.value, "");
    assert.equal(calls.length, 3);
    assert.equal(calls[0].authorization, "Bearer runtime-token");
    assert.deepEqual(calls[0].body.secretRef, { ...secretRef, provider: "1password" });
    assert.equal(calls[0].body.action, "browser_type");
    assert.equal(calls[0].body.field, "username");
    assert.equal(calls[1].body.requestId, "request-1");
    assert.equal(calls[2].body.leaseId, "lease-1");
    assert.equal(JSON.stringify(calls).includes("resolved-value"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("broker client fails closed without injected runtime identity", async () => {
  await assert.rejects(() => acquireSecretLease(secretRef, "browser_type", { env: {} }), /Broker is unavailable/);
});

test("resolved values are removed from structured errors before lease release", () => {
  const error = new Error("input private-value failed");
  error.details = { actual: "private-value", nested: ["prefix-private-value-suffix"] };
  const redacted = redactSensitiveError(error, "private-value");
  assert.equal(JSON.stringify({ message: redacted.message, details: redacted.details }).includes("private-value"), false);
  assert.equal(redacted.message, "input [REDACTED] failed");
});
