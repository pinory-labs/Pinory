import assert from "node:assert/strict";
import test from "node:test";
import { retryServiceRead } from "./http.ts";

const reset = () => new TypeError("connection reset", { cause: { code: "ECONNRESET" } });

test("account GET retries a reset once, including errors while consuming the response", async () => {
  let attempts = 0;
  const signal = AbortSignal.timeout(2_000);
  const value = await retryServiceRead("GET", async () => {
    if (++attempts === 1) throw reset();
    return "success";
  }, signal);
  assert.equal(value, "success");
  assert.equal(attempts, 2);
  attempts = 0;
  await assert.rejects(retryServiceRead("GET", async () => { attempts++; throw reset(); }, signal), /connection reset/);
  assert.equal(attempts, 2);
});

test("account writes and unrelated failures are never retried", async () => {
  let attempts = 0;
  const signal = new AbortController().signal;
  for (const method of ["POST", "PUT"]) {
    await assert.rejects(retryServiceRead(method, async () => { attempts++; throw reset(); }, signal), /connection reset/);
  }
  await assert.rejects(retryServiceRead("GET", async () => { attempts++; throw new Error("invalid data"); }, signal), /invalid data/);
  assert.equal(attempts, 3);
});

test("account reads do not start another request after cancellation", async () => {
  const abort = new AbortController();
  let attempts = 0;
  const read = retryServiceRead("GET", async () => { attempts++; throw reset(); }, abort.signal);
  queueMicrotask(() => abort.abort());
  await assert.rejects(read, { name: "AbortError" });
  assert.equal(attempts, 1);
});
