import assert from "node:assert/strict";
import test from "node:test";
import { parseTurnPlanResult } from "./turn-plan.ts";

test("parses a valid turn plan tool result", () => {
  assert.deepEqual(parseTurnPlanResult({
    details: {
      turnPlan: {
        version: 1,
        revision: 3,
        items: [{ id: "inspect", title: "Inspect", status: "in_progress" }]
      }
    }
  }), {
    version: 1,
    revision: 3,
    items: [{ id: "inspect", title: "Inspect", status: "in_progress" }]
  });
});

test("rejects malformed or oversized plan results", () => {
  assert.equal(parseTurnPlanResult({ details: { turnPlan: { version: 1, items: [{ id: "bad" }] } } }), undefined);
  assert.equal(parseTurnPlanResult({
    details: {
      turnPlan: {
        version: 1,
        items: Array.from({ length: 9 }, (_, index) => ({ id: `${index}`, title: "Step", status: "pending" }))
      }
    }
  }), undefined);
});
