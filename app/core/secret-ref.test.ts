import assert from "node:assert/strict";
import test from "node:test";
import { readSecretAction, readSecretRef, sameSecretRef, secretRefKey } from "./secret-ref.ts";

test("SecretRef accepts the single provider reference contract", () => {
  const ref = readSecretRef({ source: "provider", provider: "Local", id: "local://vault/123" });
  assert.deepEqual(ref, {
    source: "provider",
    provider: "local",
    id: "local://vault/123"
  });
  assert.equal(secretRefKey(ref!), "provider:local:local://vault/123");
  assert.equal(sameSecretRef(ref!, { ...ref! }), true);
});

test("SecretRef and action parsing fail closed", () => {
  assert.equal(readSecretRef({ source: "inline", provider: "local", id: "secret" }), undefined);
  assert.equal(readSecretRef({ source: "provider", provider: "bad provider", id: "secret" }), undefined);
  assert.equal(readSecretRef({ source: "provider", provider: "local", id: "" }), undefined);
  assert.equal(readSecretAction("browser_type"), "browser_type");
  assert.equal(readSecretAction("browser type"), undefined);
});
