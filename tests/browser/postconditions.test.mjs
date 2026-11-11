import test from "node:test";
import assert from "node:assert/strict";

const { createPostconditionError, waitForPostcondition } = await import(`../../resources/apps/pinory-browser/lib/postconditions.mjs?postconditions=${Date.now()}`);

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

test("aborted postconditions stop polling immediately and retain the owner's timeout reason", async () => {
  const controller = new AbortController();
  const reason = Object.assign(new Error("owner deadline"), { code: "BROWSER_WAIT_TIMEOUT" });
  let samples = 0;
  const waiting = waitForPostcondition(async () => { samples++; return false; }, Boolean,
    { timeoutMs: 5000, pollMs: 1000, signal: controller.signal });
  await new Promise(resolve => setTimeout(resolve, 20));
  controller.abort(reason);
  await assert.rejects(waiting, error => error === reason);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(samples, 1);
});

test("postcondition durations use a monotonic clock when the wall clock jumps", async t => {
  let wallTime = Date.now();
  t.mock.method(Date, "now", () => { wallTime -= 10000; return wallTime; });
  const result = await waitForPostcondition(async () => false, Boolean, { timeoutMs: 100, pollMs: 25 });
  assert.ok(result.waitedMs >= 90 && result.waitedMs < 1000);
});
