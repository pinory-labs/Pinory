import assert from "node:assert/strict";
import test from "node:test";
import { retryableCleanup } from "./lifecycle.ts";

test("cleanup shares in-flight work, retries failure, and retains success", async () => {
  let calls = 0;
  let release!: () => void;
  const cleanup = retryableCleanup(async () => {
    calls++;
    if (calls === 1) {
      await new Promise<void>(resolve => { release = resolve; });
      throw new Error("engine unavailable");
    }
  });
  const first = cleanup(), concurrent = cleanup();
  assert.equal(first, concurrent);
  const failed = assert.rejects(first, /engine unavailable/);
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  await failed;
  const recovered = cleanup();
  await recovered;
  assert.equal(cleanup(), recovered);
  assert.equal(calls, 2);
});

test("nested runner cleanup and termination both recover without rerunning commands", async () => {
  let calls = 0;
  const controllerCleanup = retryableCleanup(async () => {
    if (++calls === 1) throw new Error("engine unavailable");
  });
  const processTerminate = retryableCleanup(controllerCleanup);
  const runnerCleanup = retryableCleanup(controllerCleanup);
  const runnerTerminate = retryableCleanup(async () => {
    await processTerminate();
    await runnerCleanup();
  });
  await assert.rejects(runnerTerminate(), /engine unavailable/);
  await Promise.all([runnerTerminate(), runnerTerminate(), runnerCleanup()]);
  await runnerTerminate();
  assert.equal(calls, 2);
});
