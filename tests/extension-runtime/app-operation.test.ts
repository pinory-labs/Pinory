import assert from "node:assert/strict";
import { test } from "node:test";
import { runAppCall, AppCallError } from "../../resources/extension-runtime/app-operation.ts";

test("App call timeout includes initialization and never runs or retries the operation", async () => {
  let calls = 0;
  const states: string[] = [];
  await assert.rejects(runAppCall(new Promise(() => {}), async () => { calls++; }, { timeout: 25, onstate: state => states.push(state) }),
    (error: unknown) => error instanceof AppCallError && error.code === "TIMEOUT" && /尚未确认/.test(error.message));
  assert.equal(calls, 0); assert.deepEqual(states, ["pending", "failed"]);
});

test("cancel before readiness never dispatches; closing cancels a pending call without retry", async () => {
  let calls = 0;
  await assert.rejects(runAppCall(Promise.resolve(), async () => { calls++; }, { signal: AbortSignal.abort() }),
    (error: unknown) => error instanceof AppCallError && error.code === "CANCELLED");
  assert.equal(calls, 0);
  const lifetime = new AbortController(), states: string[] = [];
  const result = runAppCall(Promise.resolve(), async ({ signal }) => {
    calls++; lifetime.abort(); assert.equal(signal.aborted, true); return new Promise(() => {});
  }, { onstate: state => states.push(state) }, lifetime.signal);
  await assert.rejects(result, (error: unknown) => error instanceof AppCallError && error.code === "CLOSED");
  assert.equal(calls, 1); assert.deepEqual(states, ["pending", "cancelled"]);
});

test("App call exposes completion/failure and observer errors cannot repeat writes", async () => {
  let writes = 0;
  assert.equal(await runAppCall(Promise.resolve(), async () => ++writes, { onstate() { throw new Error("observer"); } }), 1);
  const states: string[] = [];
  await assert.rejects(runAppCall(Promise.resolve(), async () => { writes++; throw new Error("backend rejected"); }, { onstate: state => states.push(state) }),
    (error: unknown) => error instanceof AppCallError && error.code === "REMOTE_ERROR");
  assert.equal(writes, 2); assert.deepEqual(states, ["pending", "failed"]);
});

test("deadline aborts the dispatched request and reports an unknown outcome", async () => {
  let requestSignal: AbortSignal | undefined;
  await assert.rejects(runAppCall(Promise.resolve(), async ({ signal }) => {
    requestSignal = signal; return new Promise(() => {});
  }, { timeout: 25 }), (error: unknown) => error instanceof AppCallError && error.code === "TIMEOUT");
  assert.equal(requestSignal?.aborted, true);
});

test("MCP SDK timeouts retain the timeout category instead of becoming remote failures", async () => {
  await assert.rejects(runAppCall(Promise.resolve(), async () => { throw Object.assign(new Error("Request timed out"), { code: "REQUEST_TIMEOUT" }); }),
    (error: unknown) => error instanceof AppCallError && error.code === "TIMEOUT");
});
