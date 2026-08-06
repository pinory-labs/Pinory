import assert from "node:assert/strict";
import test from "node:test";
import {
  capabilityProtocolKinds,
  capabilityProtocolOptions,
  defaultCapabilityProtocols,
  isSupportedCapabilityProtocol
} from "./model-capability-protocols.ts";

test("capability configuration exposes only protocols with registered core adapters", () => {
  for (const kind of capabilityProtocolKinds) {
    assert.ok(capabilityProtocolOptions[kind].length > 0);
    assert.equal(isSupportedCapabilityProtocol(kind, defaultCapabilityProtocols[kind]), true);
  }

  assert.equal(isSupportedCapabilityProtocol("imageGeneration", "openai-images"), true);
  assert.equal(isSupportedCapabilityProtocol("imageGeneration", "google-generative-ai"), true);
  assert.equal(isSupportedCapabilityProtocol("imageGeneration", "plugin-provider"), false);
  assert.equal(isSupportedCapabilityProtocol("imageGeneration", "custom-http"), false);
  assert.equal(isSupportedCapabilityProtocol("imageGeneration", "pi-ai-images"), false);
});
