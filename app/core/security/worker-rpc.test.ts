import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { WorkerRpc } from "./worker-rpc.ts";
import { beginUserWait } from "../user-wait.ts";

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
    await assert.rejects(host.call("anything"), /closed|limit/);
  } finally { host.close(); input.destroy(); output.destroy(); }
});

test("worker transport EOF preserves the owning process failure", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const worker = new WorkerRpc(input, output, () => {}, 1024, () => {
    const error = new Error("Worker process exited (code=7, signal=none)");
    error.name = "WorkerProcessExitedError";
    return error;
  });
  try {
    const request = worker.call("pending");
    input.end();
    await assert.rejects(request, error => error instanceof Error
      && error.name === "WorkerProcessExitedError" && /code=7/.test(error.message));
  } finally { worker.close(); input.destroy(); output.destroy(); }
});

test("worker transport EOF waits for the process exit result before closing the RPC", async () => {
  const input = new PassThrough(), output = new PassThrough();
  let reportExit!: (error: Error) => void;
  let settled = false;
  const exit = new Error("Worker process exited (code=9, signal=none)");
  const exitResult = new Promise<Error>(resolve => { reportExit = resolve; });
  const worker = new WorkerRpc(input, output, () => {}, 1024, () => exitResult);
  try {
    const request = worker.call("pending");
    void request.then(() => { settled = true; }, () => { settled = true; });
    input.end();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    reportExit(exit);
    await assert.rejects(request, /code=9/);
  } finally { worker.close(); input.destroy(); output.destroy(); }
});

test("waiting propagates through nested worker calls without spending either execution budget", async () => {
  const a = new PassThrough(), b = new PassThrough(), c = new PassThrough(), d = new PassThrough();
  let answer!: () => void;
  const leaf = new WorkerRpc(c, d, async (method) => {
    if (method === "echo") return "ready";
    const end = beginUserWait();
    try { await new Promise<void>(resolve => { answer = resolve; }); return "answered"; }
    finally { end(); }
  });
  const downstream = new WorkerRpc(d, c, () => null);
  const middle = new WorkerRpc(a, b, async (_method, { signal }) => downstream.call("input", {}, { timeoutMs: 150, signal }));
  const client = new WorkerRpc(b, a, () => null);
  try {
    const call = client.call("operation", {}, { timeoutMs: 150 });
    await new Promise(resolve => setTimeout(resolve, 250));
    answer(); assert.equal(await call, "answered");
    assert.equal(await downstream.call("echo", {}, { timeoutMs: 150 }), "ready");
  } finally { client.close(); middle.close(); downstream.close(); leaf.close(); for (const stream of [a, b, c, d]) stream.destroy(); }
});
