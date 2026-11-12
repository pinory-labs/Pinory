import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserWorker } from "./service.ts";

const flush = () => new Promise(resolve => setImmediate(resolve));

for (const state of [{ sessions: 0, jobs: 0 }, { sessions: 1, jobs: 0 }, { sessions: 0, jobs: 1 }]) {
  test(`Worker retirement respects browsers and background jobs: ${JSON.stringify(state)}`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
    const worker = new BrowserWorker("fixture") as any;
    const managed = {}; worker.managed = managed;
    let stopped = 0, probes = 0;
    t.mock.method(worker, "request", async () => { probes++; return state; });
    t.mock.method(worker, "stop", async () => { stopped++; worker.managed = undefined; });
    const lease = worker.retainTask();
    t.mock.timers.tick(100000); await flush(); assert.equal(probes, 0);
    lease.release(); lease.release();
    t.mock.timers.tick(299999); await flush(); assert.equal(probes, 0);
    t.mock.timers.tick(1); await flush();
    assert.equal(probes, 1); assert.equal(stopped, state.sessions + state.jobs === 0 ? 1 : 0);
  });
}

test("a pending idle probe cannot stop a replacement Worker or a newly active task", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const worker = new BrowserWorker("fixture") as any;
  worker.managed = {};
  let finish: (state: unknown) => void = () => {}, stopped = 0;
  t.mock.method(worker, "request", () => new Promise(resolve => { finish = resolve; }));
  t.mock.method(worker, "stop", async () => { stopped++; });
  worker.retainTask().release(); t.mock.timers.tick(300000);
  const active = worker.retainTask(); worker.managed = {};
  finish({ sessions: 0, jobs: 0 }); await flush(); assert.equal(stopped, 0);
  active.release(); worker.cancelIdle();
});

test("screen streams keep the Worker alive until the last stream is released", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const worker = new BrowserWorker("fixture") as any; worker.managed = {};
  let probes = 0;
  t.mock.method(worker, "request", async () => { probes++; return { sessions: 0, jobs: 0 }; });
  t.mock.method(worker, "write", () => {});
  t.mock.method(worker, "stop", async () => {});
  await worker.openStream("screen", "session", "viewer", () => {});
  const before = probes;
  t.mock.timers.tick(100000); await flush(); assert.equal(probes, before);
  worker.closeStream("screen");
  t.mock.timers.tick(300000); await flush(); assert.equal(probes, before + 1);
});

test("an idle-expired browser lets its empty Worker retire without a second idle window", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const worker = new BrowserWorker("fixture") as any; worker.managed = {};
  let stopped = 0;
  t.mock.method(worker, "request", async () => ({ sessions: 0, jobs: 0 }));
  t.mock.method(worker, "stop", async () => { stopped++; });
  worker.browserIdleExpired = true; worker.scheduleIdle();
  t.mock.timers.tick(1); await flush(); assert.equal(stopped, 1);
});

test("passive panel polling cannot restart the Worker idle window", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const worker = new BrowserWorker("fixture") as any; worker.managed = {};
  let stopped = 0;
  t.mock.method(worker, "request", async () => ({ sessions: 0, jobs: 0 }));
  t.mock.method(worker, "stop", async () => { stopped++; });
  worker.retainTask().release();
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(60000);
    await worker.currentRequest("pinory/panel", { action: "refresh" }, {}, false);
  }
  t.mock.timers.tick(60000); await flush(); assert.equal(stopped, 1);
});

test("a failed idle probe retries instead of losing Worker retirement", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const worker = new BrowserWorker("fixture") as any; worker.managed = {};
  let probes = 0, stopped = 0;
  t.mock.method(worker, "request", async () => {
    if (++probes === 1) throw new Error("temporary idle response failure");
    return { sessions: 0, jobs: 0 };
  });
  t.mock.method(worker, "stop", async () => { stopped++; worker.managed = undefined; });
  worker.retainTask().release();
  t.mock.timers.tick(300000); await flush(); assert.equal(probes, 1);
  t.mock.timers.tick(4999); await flush(); assert.equal(stopped, 0);
  t.mock.timers.tick(1); await flush(); assert.equal(stopped, 1);
});

test("a stale idle response cannot retire a Worker after new work has already finished", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const worker = new BrowserWorker("fixture") as any; worker.managed = {};
  let finish: (state: unknown) => void = () => {}, stopped = 0;
  t.mock.method(worker, "request", () => new Promise(resolve => { finish = resolve; }));
  t.mock.method(worker, "stop", async () => { stopped++; worker.managed = undefined; });
  worker.retainTask().release();
  t.mock.timers.tick(300000);
  worker.retainTask().release();
  finish({ sessions: 0, jobs: 0 }); await flush(); assert.equal(stopped, 0);
  t.mock.timers.tick(300000);
  finish({ sessions: 0, jobs: 0 }); await flush(); assert.equal(stopped, 1);
});

test("passive requests preserve failed-probe backoff and cannot duplicate an in-flight probe", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const worker = new BrowserWorker("fixture") as any; worker.managed = {};
  let probes = 0, fail: (error: Error) => void = () => {};
  t.mock.method(worker, "request", (method: string) => method !== "pinory/idle" ? Promise.resolve({})
    : (++probes, new Promise((_resolve, reject) => { fail = reject; })));
  worker.retainTask().release();
  t.mock.timers.tick(300000);
  await worker.currentRequest("pinory/panel", {}, {}, false);
  t.mock.timers.tick(1000); await flush(); assert.equal(probes, 1);
  fail(new Error("fixture failure")); await flush();
  for (let index = 0; index < 4; index++) {
    await worker.currentRequest("pinory/panel", {}, {}, false);
    t.mock.timers.tick(1000); await flush(); assert.equal(probes, 1);
  }
  t.mock.timers.tick(1000); await flush(); assert.equal(probes, 2);
  worker.managed = undefined; fail(new Error("fixture done")); await flush(); worker.cancelIdle();
});

test("passive request completion during an idle reply cannot lose the retirement wakeup", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const worker = new BrowserWorker("fixture") as any; worker.managed = {};
  let finish: (state: unknown) => void = () => {}, stopped = 0;
  t.mock.method(worker, "request", () => new Promise(resolve => { finish = resolve; }));
  t.mock.method(worker, "stop", async () => { stopped++; worker.managed = undefined; });
  worker.retainTask().release(); t.mock.timers.tick(300000);
  const passive = worker.retainTask(false);
  finish({ sessions: 0, jobs: 0 });
  queueMicrotask(() => passive.release());
  await flush(); assert.equal(stopped, 0);
  t.mock.timers.tick(1); finish({ sessions: 0, jobs: 0 });
  await flush(); assert.equal(stopped, 1);
});
