import assert from "node:assert/strict";
import test from "node:test";
import { observable, runInAction } from "mobx";
import { WorkspaceLifecycle } from "./workspace-lifecycle.ts";

test("discarded construction starts no effects; connect runs once and disposal stops reactions", () => {
  const source = observable({ value: 0 });
  const lifetime = new WorkspaceLifecycle();
  const values: number[] = [];
  lifetime.react(() => source.value, value => values.push(value), true);
  assert.deepEqual(values, []);
  lifetime.connect();
  runInAction(() => { source.value = 1; });
  assert.deepEqual(values, [0, 1]);
  assert.throws(lifetime.connect, /already started/);
  lifetime.dispose();
  runInAction(() => { source.value = 2; });
  assert.deepEqual(values, [0, 1]);
  lifetime.dispose();
  assert.throws(() => lifetime.start(() => {}), /already started/);
});

test("requests respect both caller cancellation and workspace disposal", async t => {
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    signals.push(init!.signal!);
    return new Response();
  });
  const lifetime = new WorkspaceLifecycle();
  const caller = new AbortController();
  await lifetime.fetch("https://test.invalid/one", { signal: caller.signal });
  await lifetime.fetch(new Request("https://test.invalid/two"));
  caller.abort();
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
  lifetime.dispose();
  assert.equal(signals[1].aborted, true);
  await assert.rejects(lifetime.fetch("https://test.invalid/three"), /abort/i);
  assert.equal(signals.length, 2);
});

test("unmount settles pending render callbacks without running stale DOM work", async t => {
  let callback!: FrameRequestCallback;
  const cancelled: number[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    requestAnimationFrame(fn: FrameRequestCallback) { callback = fn; return 3; },
    cancelAnimationFrame(id: number) { cancelled.push(id); },
  }});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const lifetime = new WorkspaceLifecycle();
  const rendering = lifetime.afterRender(() => assert.fail("stale render"));
  lifetime.dispose();
  assert.equal(await rendering, undefined);
  callback(0);
  assert.deepEqual(cancelled, [3]);
  assert.equal(await lifetime.afterRender(() => assert.fail("disposed render")), undefined);
});

test("failed setup and failed cleanup still release all previously acquired effects", () => {
  const lifetime = new WorkspaceLifecycle();
  const cleaned: string[] = [];
  lifetime.start(() => () => { cleaned.push("first"); });
  lifetime.start(() => () => { cleaned.push("second"); throw new Error("cleanup"); });
  lifetime.start(() => { throw new Error("setup"); });
  assert.throws(lifetime.connect, AggregateError);
  assert.deepEqual(cleaned, ["second", "first"]);
  lifetime.cleanup(() => { cleaned.push("late"); });
  assert.deepEqual(cleaned, ["second", "first", "late"]);
  lifetime.dispose();
});
