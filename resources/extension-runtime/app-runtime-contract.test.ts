import assert from "node:assert/strict";
import test from "node:test";
import {
  APP_RUNTIME_CAPABILITIES,
  isAppRuntimeSnapshot,
  missingRequiredRuntimeCapabilities,
  parseAppRuntimeDeclaration,
} from "./app-runtime-contract.ts";

test("runtime 1.1 accepts only declared Web capabilities and rejects ambiguous declarations", () => {
  assert.deepEqual(parseAppRuntimeDeclaration({ contractVersion: "1.1", requiredCapabilities: ["viewport"], optionalCapabilities: ["wasm"] }, "demo"), {
    contractVersion: "1.1", preferred: ["web"], minimum: "web", requiredCapabilities: ["viewport"], optionalCapabilities: ["wasm"],
  });
  for (const value of [
    { contractVersion: "1.2" },
    { contractVersion: "1.1", requiredCapabilities: ["unknown"] },
    { contractVersion: "1.1", requiredCapabilities: ["wasm", "wasm"] },
    { contractVersion: "1.1", requiredCapabilities: ["wasm"], optionalCapabilities: ["wasm"] },
    { contractVersion: "1.1", optionalCapabilities: ["viewport", "viewport"] },
    { contractVersion: "1.1", unexpected: true },
  ]) assert.throws(() => parseAppRuntimeDeclaration(value, "demo"));
});

test("1.0 keeps the original client protocol without accepting 1.1 options", () => {
  const legacy = { contractVersion: "1.0", requiredCapabilities: ["viewport", "pauseResume"] };
  const runtime = parseAppRuntimeDeclaration(legacy, "legacy");
  assert.deepEqual(runtime, { ...legacy, preferred: ["web"], minimum: "web", optionalCapabilities: [] });
  for (const changes of [{ optionalCapabilities: [] }, { requiredCapabilities: ["wasm"] },
    { requiredCapabilities: ["viewport", "viewport"] }, { preferred: ["native"] }, { contractVersion: "toString" }])
    assert.throws(() => parseAppRuntimeDeclaration({ ...legacy, ...changes }, "legacy"));
});

test("runtime snapshots validate observed capabilities and report every required miss", () => {
  const declaration = parseAppRuntimeDeclaration({ contractVersion: "1.1", requiredCapabilities: ["viewport", "wasm"] }, "demo");
  const snapshot = {
    contractVersion: "1.1" as const,
    adapter: "web" as const,
    capabilities: {
      viewport: { supported: true, available: true },
      wasm: { supported: true, available: false, reasonCode: "HOST_POLICY_BLOCKED" as const, reason: "blocked" },
    },
  };
  assert.equal(isAppRuntimeSnapshot(snapshot), true);
  assert.deepEqual(missingRequiredRuntimeCapabilities(declaration, snapshot).map(item => item.capability), ["wasm"]);
  assert.equal(isAppRuntimeSnapshot({ ...snapshot, capabilities: { wasm: { supported: false, available: true } } }), false);
  assert.equal(APP_RUNTIME_CAPABILITIES.includes("crossOriginIsolated"), true);
});
