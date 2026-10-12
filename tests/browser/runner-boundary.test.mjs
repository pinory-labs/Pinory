import test from "node:test";
import assert from "node:assert/strict";
import { spawnWithinRunner, terminateWithinRunner } from "../../resources/extensions/pinory-browser/lib/runner-boundary.mjs";

test("browser child launch fails closed when the host requires Runner ownership", () => {
  const previousRequired = process.env.PINORY_REQUIRE_RUNNER;
  const previousManaged = process.env.PINORY_RUNNER_MANAGED;
  process.env.PINORY_REQUIRE_RUNNER = "1";
  delete process.env.PINORY_RUNNER_MANAGED;
  try {
    assert.throws(() => spawnWithinRunner(process.execPath, ["-e", "setTimeout(() => {}, 1000)"]), /requires a Pinory ExecutionRunner-owned MCP worker/);
  } finally {
    if (previousRequired === undefined) delete process.env.PINORY_REQUIRE_RUNNER;
    else process.env.PINORY_REQUIRE_RUNNER = previousRequired;
    if (previousManaged === undefined) delete process.env.PINORY_RUNNER_MANAGED;
    else process.env.PINORY_RUNNER_MANAGED = previousManaged;
  }
});

test("managed browser child can be terminated through the runner boundary", async () => {
  const previousRequired = process.env.PINORY_REQUIRE_RUNNER;
  const previousManaged = process.env.PINORY_RUNNER_MANAGED;
  process.env.PINORY_REQUIRE_RUNNER = "1";
  process.env.PINORY_RUNNER_MANAGED = "1";
  const child = spawnWithinRunner(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    stdio: "ignore",
    env: { ...process.env, PINORY_REQUIRE_RUNNER: "1", PINORY_RUNNER_MANAGED: "1" }
  });
  try {
    assert.equal(child.exitCode, null);
    await terminateWithinRunner(child);
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolve) => child.once("close", resolve));
    }
    assert.notEqual(child.exitCode, null);
  } finally {
    if (child.exitCode === null) await terminateWithinRunner(child);
    if (previousRequired === undefined) delete process.env.PINORY_REQUIRE_RUNNER;
    else process.env.PINORY_REQUIRE_RUNNER = previousRequired;
    if (previousManaged === undefined) delete process.env.PINORY_RUNNER_MANAGED;
    else process.env.PINORY_RUNNER_MANAGED = previousManaged;
  }
});
