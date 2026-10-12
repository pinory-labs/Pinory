import test from "node:test";
import assert from "node:assert/strict";

const { createPostconditionError, waitForPostcondition } = await import(`../../resources/extensions/pinory-browser/lib/postconditions.mjs?postconditions=${Date.now()}`);

test("postconditions require a stable match and keep re-sampling current state", async () => {
  const values = [false, true, false, true, true, true, true];
  let samples = 0;
  const result = await waitForPostcondition(
    async () => ({ checked: values[Math.min(samples++, values.length - 1)], sample: samples }),
    (state) => state.checked,
    { timeoutMs: 500, pollMs: 25, stableMs: 50 }
  );

  assert.equal(result.matched, true);
  assert.equal(result.value.checked, true);
  assert.ok(result.samples >= 5);
  assert.ok(result.stableMs >= 50);
});

test("postcondition failures expose one bounded diagnostic contract", async () => {
  const result = await waitForPostcondition(
    async () => ({ selectedIndex: 0 }),
    (state) => state.selectedIndex === 2,
    { timeoutMs: 100, pollMs: 25, stableMs: 50 }
  );
  const error = createPostconditionError({
    action: "selectOption",
    condition: "selectedIndex",
    selector: "#status",
    locator: { version: 1, candidates: [{ strategy: "selector", value: "#status" }] },
    expected: { selectedIndex: 2 },
    before: { selectedIndex: 0 },
    result
  });

  assert.equal(error.code, "BROWSER_POSTCONDITION_TIMEOUT");
  assert.equal(error.postconditionDiagnostics.action, "selectOption");
  assert.deepEqual(error.postconditionDiagnostics.last, { selectedIndex: 0 });
  assert.ok(error.postconditionDiagnostics.samples >= 2);
});
