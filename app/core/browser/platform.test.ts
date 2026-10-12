import test from "node:test";
import assert from "node:assert/strict";
import { browserProviderDescriptor, browserProviderDescriptors, normalizeBrowserSessionRequest } from "./platform.ts";

test("browser platform exposes host providers without exposing plugin business tools", () => {
  assert.deepEqual(browserProviderDescriptors().map((item) => item.id), ["chrome", "fingerprint"]);
  assert.equal(browserProviderDescriptor("chrome").supportsProfiles, true);
  assert.equal(browserProviderDescriptor("fingerprint").supportsProfiles, true);
});

test("browser session requests keep only an opaque profile reference in the Core request", () => {
  assert.deepEqual(normalizeBrowserSessionRequest({
    provider: "fingerprint",
    sessionId: "task-123",
    profile: { id: "account-1", scope: "global" },
    url: "https://example.test/path",
    viewport: { width: 1280, height: 720 }
  }), {
    provider: "fingerprint",
    sessionId: "task-123",
    profile: { id: "account-1", scope: "global" },
    url: "https://example.test/path",
    viewport: { width: 1280, height: 720 }
  });
  assert.throws(() => normalizeBrowserSessionRequest({ provider: "fingerprint", sessionId: "x", profile: { id: "account-1" } }), /profile.scope/);
  assert.throws(() => normalizeBrowserSessionRequest({ provider: "chrome", sessionId: "x", url: "file:///secret" }), /valid about/);
});
