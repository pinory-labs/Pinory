import assert from "node:assert/strict";
import test from "node:test";
import { createMcpWorkerEnvironment } from "./mcp-worker-env.ts";

test("MCP worker environments exclude provider credentials and accept broker-scoped credentials", () => {
  const previous = process.env.VAULT_TOKEN;
  process.env.VAULT_TOKEN = "provider-master-token";
  try {
    const env = createMcpWorkerEnvironment(
      { DEMO: "configured" },
      { PIAGENTUI_SECRET_BROKER_TOKEN: "runtime-token" }
    );
    assert.equal(env.VAULT_TOKEN, undefined);
    assert.equal(env.DEMO, "configured");
    assert.equal(env.PIAGENTUI_SECRET_BROKER_TOKEN, "runtime-token");
    assert.throws(
      () => createMcpWorkerEnvironment({ VAULT_TOKEN: "inline" }),
      /Secret Provider credential/
    );
  } finally {
    if (previous === undefined) delete process.env.VAULT_TOKEN;
    else process.env.VAULT_TOKEN = previous;
  }
});
