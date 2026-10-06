import assert from "node:assert/strict";
import test from "node:test";
import { createMcpWorkerEnvironment } from "./mcp-worker-env.ts";

test("Windows installation directories survive mixed-case environment names for Chrome discovery", () => {
  const previous = process.env.ProgramFiles;
  process.env.ProgramFiles = "C:/Program Files";
  try {
    const env = createMcpWorkerEnvironment();
    assert.equal(Object.entries(env).find(([key]) => key.toUpperCase() === "PROGRAMFILES")?.[1], "C:/Program Files");
  } finally { if (previous === undefined) delete process.env.ProgramFiles; else process.env.ProgramFiles = previous; }
});

test("MCP worker environments exclude provider credentials and accept broker-scoped credentials", () => {
  const previous = process.env.VAULT_TOKEN;
  process.env.VAULT_TOKEN = "provider-master-token";
  try {
    const env = createMcpWorkerEnvironment(
      { DEMO: "configured", PINORY_AGENT_DIR: "bad-global", PIAGENTUI_PROJECT_DIR: "bad-project", PIAGENTUI_RUNTIME_DIR: "bad-runtime" },
      { PIAGENTUI_SECRET_BROKER_TOKEN: "runtime-token", PIAGENTUI_AGENT_DIR: "global", PIAGENTUI_PROJECT_DIR: "project", PIAGENTUI_RUNTIME_DIR: "runtime" }
    );
    assert.equal(env.VAULT_TOKEN, undefined);
    assert.equal(env.DEMO, "configured");
    assert.equal(env.PIAGENTUI_SECRET_BROKER_TOKEN, "runtime-token");
    assert.equal(env.PIAGENTUI_AGENT_DIR, "global");
    assert.equal(env.PINORY_AGENT_DIR, "global");
    assert.equal(env.PIAGENTUI_PROJECT_DIR, "project");
    assert.equal(env.PIAGENTUI_RUNTIME_DIR, "runtime");
    assert.throws(
      () => createMcpWorkerEnvironment({ VAULT_TOKEN: "inline" }),
      /Secret Provider credential/
    );
    assert.throws(() => createMcpWorkerEnvironment({ PINORY_SECRET_BROKER_TOKEN: "inline" }), /Secret Provider credential/);
  } finally {
    if (previous === undefined) delete process.env.VAULT_TOKEN;
    else process.env.VAULT_TOKEN = previous;
  }
});
