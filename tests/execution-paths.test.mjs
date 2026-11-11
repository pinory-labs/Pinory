import assert from "node:assert/strict";
import test from "node:test";
import { ExecutionPathMapper } from "../resources/extension-runtime/execution-paths.mjs";

test("execution paths map both ways through the longest granted mount", () => {
  const mapper = new ExecutionPathMapper("mapped", [
    { source: "F:\\Pinory\\project\\.pi\\apps\\cashier", target: "/pinory/packages/cashier" },
    { source: "F:\\Pinory\\project", target: "/workspace" }
  ]);
  assert.equal(mapper.mapPath("F:\\Pinory\\project\\.pi\\apps\\cashier\\runtime\\mcp.ts", "host", "execution"),
    "/pinory/packages/cashier/runtime/mcp.ts");
  assert.equal(mapper.mapPath("/pinory/packages/cashier/runtime/mcp.ts", "execution", "host"),
    "F:\\Pinory\\project\\.pi\\apps\\cashier\\runtime\\mcp.ts");
  assert.equal(mapper.mapPath("F:\\Pinory\\project\\.pi\\data\\app.cashier\\runs\\result.json", "host", "execution"),
    "/workspace/.pi/data/app.cashier/runs/result.json");
  assert.equal(mapper.mapPath("/pinory/packages/cashier/runtime/mcp.ts", "either", "execution"),
    "/pinory/packages/cashier/runtime/mcp.ts", "execution paths are idempotent");
  assert.equal(mapper.mapPath("F:\\Pinory\\project\\.pi\\apps\\cashier\\runtime\\mcp.ts", "execution", "host"), undefined,
    "host paths are not accepted in the execution-to-host direction");
});

test("unmapped container paths stay container-only and traversal never maps", () => {
  const mapper = new ExecutionPathMapper("mapped", [{ source: "F:\\Pinory\\project", target: "/workspace" }]);
  assert.equal(mapper.mapPath("/tmp/job/result.json", "execution", "host"), undefined);
  assert.equal(mapper.mapPath("/workspace/../etc/passwd", "execution", "host"), undefined);
  assert.equal(mapper.mapPath("F:\\Pinory\\outside\\secret.txt", "host", "execution"), undefined);
  assert.throws(() => mapper.requirePath("/tmp/job/result.json", "execution", "host"), /not covered by an execution mount/);
  assert.throws(() => mapper.requirePath("F:\\Pinory\\outside\\secret.txt", "host", "execution"), /not covered by an execution mount/);
});

test("nested execution targets resolve back to the most specific host mount", () => {
  const mapper = new ExecutionPathMapper("mapped", [
    { source: "F:\\Pinory\\project", target: "/workspace" },
    { source: "F:\\Pinory\\shared", target: "/workspace/.shared" }
  ]);
  assert.equal(mapper.mapPath("/workspace/.shared/report.json", "execution", "host"), "F:\\Pinory\\shared\\report.json");
  assert.equal(mapper.mapPath("F:\\Pinory\\shared\\report.json", "host", "execution"), "/workspace/.shared/report.json");
});

test("container paths can be remapped between worker mount views", () => {
  const mapper = new ExecutionPathMapper("mapped", [
    { source: "/pinory/runtime", target: "/pinory/shared-runtime" },
    { source: "F:\\Pinory\\userdata\\project\\.pi\\apps\\cashier", target: "/pinory/packages/cashier" }
  ]);
  assert.equal(mapper.mapPath("/pinory/runtime/node/22/bin/node", "host", "execution"), "/pinory/shared-runtime/node/22/bin/node");
  assert.equal(mapper.mapPath("/pinory/packages/cashier/runtime/mcp.ts", "either", "execution"), "/pinory/packages/cashier/runtime/mcp.ts");
});

test("host execution keeps native paths unchanged", () => {
  const mapper = new ExecutionPathMapper("host", [{ source: "F:\\Pinory\\project", target: "/workspace" }]);
  assert.equal(mapper.mapPath("F:\\Pinory\\project\\.pi\\data\\result.json", "host", "execution"),
    "F:\\Pinory\\project\\.pi\\data\\result.json");
  assert.equal(mapper.mapPath("/tmp/result.json", "execution", "host"), "/tmp/result.json");
});

test("mixed path inputs are rejected when host and execution mounts overlap", () => {
  const mapper = new ExecutionPathMapper("mapped", [
    { source: "/srv/pinory/project", target: "/workspace" },
    { source: "/workspace/nested", target: "/pinory/auxiliary" }
  ]);
  assert.equal(mapper.mapPath("/workspace/nested/report.json", "host", "execution"), "/pinory/auxiliary/report.json");
  assert.equal(mapper.mapPath("/workspace/nested/report.json", "execution", "host"), "/srv/pinory/project/nested/report.json");
  assert.throws(() => mapper.mapPath("/workspace/nested/report.json", "either", "host"), /belongs to both host and execution mounts/);
});
