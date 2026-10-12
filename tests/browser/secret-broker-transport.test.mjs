import assert from "node:assert/strict";
import test from "node:test";
import { usesSecretBrokerHostTransport } from "../../resources/extensions/pinory-browser/lib/secret-broker-transport.mjs";

test("only the explicit stdio transport flag enables the host Secret Broker tunnel", () => {
  assert.equal(usesSecretBrokerHostTransport({ PINORY_SECRET_BROKER_TRANSPORT: "stdio" }), true);
  assert.equal(usesSecretBrokerHostTransport({ PINORY_SECRET_BROKER_TRANSPORT: "http" }), false);
  assert.equal(usesSecretBrokerHostTransport({ PINORY_REQUIRE_RUNNER: "1" }), false);
  assert.equal(usesSecretBrokerHostTransport({ PINORY_REQUIRE_RUNNER: "1", PINORY_RUNNER_MANAGED: "1" }), false);
  assert.equal(usesSecretBrokerHostTransport({}), false);
});
