import assert from "node:assert/strict";
import test from "node:test";
import { ToolExecutionGate } from "./tool-execution-gate.ts";

test("independent reads are bounded and stateful operations form FIFO barriers", async () => {
  const gate = new ToolExecutionGate(3);
  let active = 0, peak = 0;
  const order: string[] = [];
  const read = (id: string) => gate.run(true, async () => {
    order.push(id); active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 10)); active--;
  });
  const before = Array.from({ length: 8 }, (_, i) => read(`before${i}`));
  const write = gate.run(false, async () => { assert.equal(active, 0); order.push("write"); });
  const after = read("after");
  await gate.close(); await Promise.all([...before, write, after]);
  assert.equal(peak, 3);
  assert.equal(order.at(-2), "write"); assert.equal(order.at(-1), "after");
  await assert.rejects(gate.run(true, async () => {}), /finished/);
});

test("rejected or cancelled jobs release the queue and close waits for all jobs", async () => {
  const gate = new ToolExecutionGate(2), controller = new AbortController();
  let finished = false;
  const cancelled = gate.run(false, async () => { controller.signal.throwIfAborted(); });
  controller.abort();
  const next = gate.run(true, async () => { finished = true; });
  await assert.rejects(cancelled);
  await gate.close(); await next; assert.ok(finished);
});
