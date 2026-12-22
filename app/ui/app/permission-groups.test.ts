import assert from "node:assert/strict";
import test from "node:test";
import { groupPermissionGrants } from "./permission-groups.ts";
import type { Grant } from "./security-approvals.ts";

function grant(id: string, patch: Partial<Grant> = {}): Grant {
  return { id, capability: "process.exec", scope: "project", createdAt: new Date().toISOString(), owner: { kind: "app", id: "demo", label: "示例应用" }, ...patch };
}

test("permissions group by real owner and category while preserving scope details and revoke IDs", () => {
  const groups = groupPermissionGrants([
    grant("first"), grant("second", { capability: "codemode.run", scope: "session", sessionId: "chat" }),
    grant("network", { capability: "net.connect" }),
    grant("plugin", { owner: { kind: "plugin", id: "demo", label: "示例应用" } }),
    grant("host", { owner: { kind: "runtime", id: "pinory-runtime", label: "Pinory / Agent" }, capability: "plugin.load" })
  ]);
  assert.equal(groups.length, 3);
  const app = groups.find(group => group.kind === "app")!;
  assert.equal(app.permissions.length, 2);
  const commands = app.permissions.find(permission => permission.key === "allow:execution")!;
  assert.deepEqual(commands.grants.map(grant => grant.id), ["first", "second"]);
  assert.equal(commands.grants[1].sessionId, "chat");
  assert.equal(groups.find(group => group.kind === "plugin")!.permissions[0].grants.length, 1);
});

test("deny permissions and explicit policy grants remain distinguishable", () => {
  const groups = groupPermissionGrants([
    grant("allow"), grant("deny", { effect: "deny" }),
    grant("policy", { owner: undefined, principalId: "*", resourcePattern: "explicit-target", operation: "write" })
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups.find(group => group.kind === "app")!.permissions.length, 2);
  const policy = groups.find(group => group.kind === "principal")!;
  assert.match(policy.label, /Policy grant/);
  assert.match(groupPermissionGrants(policy.permissions[0].grants, "zh-CN")[0].label, /策略授权/);
  assert.equal(policy.permissions[0].grants[0].resourcePattern, "explicit-target");
});

test("legacy browser grants and App MCP grants share the generic tools row without losing revoke IDs", () => {
  const groups = groupPermissionGrants([
    grant("browser", { capability: "browser.control", category: "browser" }),
    grant("mcp", { capability: "mcp.invoke", category: "external-tools" })
  ]);
  assert.equal(groups[0].permissions.length, 1);
  assert.equal(groups[0].permissions[0].category, "external-tools");
  assert.deepEqual(groups[0].permissions[0].grants.map(grant => grant.id), ["browser", "mcp"]);
});
