import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { WorkerRpc } from "./worker-rpc.ts";

test("worker cancellation aborts the remote operation and the channel stays usable", async () => {
  const toHost = new PassThrough(); const toWorker = new PassThrough();
  let aborted = false;
  const host = new WorkerRpc(toHost, toWorker, async (_method, { signal }) => await new Promise(done => signal.addEventListener("abort", () => { aborted = true; done(null); }, { once: true })));
  const worker = new WorkerRpc(toWorker, toHost, (_method, { value }) => value);
  try {
    const controller = new AbortController(); const call = worker.call("long-running", {}, { signal: controller.signal });
    await new Promise(done => setImmediate(done)); controller.abort(); await assert.rejects(call, /aborted/);
    await new Promise(done => setImmediate(done)); assert.equal(aborted, true);
    assert.equal(await host.call("echo", "中文"), "中文");
  } finally { host.close(); worker.close(); toHost.destroy(); toWorker.destroy(); }
});

test("oversized worker input is rejected before host capabilities run", async () => {
  const input = new PassThrough(); const output = new PassThrough(); let calls = 0;
  const host = new WorkerRpc(input, output, () => { calls++; }, 1024);
  try {
    const closed = new Promise<Error>(done => { host.onclose = done; });
    input.write("x".repeat(2048)); assert.match((await closed).message, /limit/); assert.equal(calls, 0);
    await assert.rejects(host.call("anything"), /closed/);
  } finally { host.close(); input.destroy(); output.destroy(); }
});
