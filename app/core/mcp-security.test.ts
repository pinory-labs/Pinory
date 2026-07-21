import assert from "node:assert/strict";
import test from "node:test";
import {
  collectSensitiveValues,
  externalizeMcpSensitiveValues,
  hydrateMcpSensitiveValues,
  mcpSensitiveMask,
  redactMcpText,
  redactMcpValue
} from "./mcp-security.ts";

const schema = {
  type: "object",
  properties: {
    username: { type: "string" },
    password: { type: "string", "x-piagentui-sensitive": true }
  }
};

test("MCP sensitive schema fields use opaque references and fixed masks", () => {
  const secrets = new Map<string, unknown>();
  const externalized = externalizeMcpSensitiveValues(
    { username: "alice", password: "top-secret" },
    schema,
    (value) => {
      const reference = "piagentui-secret://test";
      secrets.set(reference, value);
      return reference;
    }
  ) as Record<string, unknown>;

  assert.equal(externalized.username, "alice");
  assert.equal(externalized.password, "piagentui-secret://test");
  assert.deepEqual(hydrateMcpSensitiveValues(externalized, secrets), { username: "alice", password: "top-secret" });
  assert.deepEqual(redactMcpValue({ username: "alice", password: "top-secret" }, schema), {
    username: "alice",
    password: mcpSensitiveMask
  });
  assert.deepEqual(collectSensitiveValues({ username: "alice", password: "top-secret" }, schema), ["top-secret"]);
});

test("MCP text redaction hides common credentials without leaking their length", () => {
  const result = redactMcpText('Authorization: Bearer abc.def password=top-secret {"api_key":"json-secret"} echoed=top-secret', ["top-secret"]);
  assert.equal(result.includes("abc.def"), false);
  assert.equal(result.includes("top-secret"), false);
  assert.equal(result.includes("json-secret"), false);
  assert.equal(result.includes(mcpSensitiveMask), true);
});

test("expired opaque sensitive references fail closed", () => {
  assert.throws(
    () => hydrateMcpSensitiveValues({ password: "piagentui-secret://expired" }, new Map()),
    /provide it again/
  );
});
