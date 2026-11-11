import assert from "node:assert/strict";
import test from "node:test";
import { observeLayout } from "./observe-layout.ts";

test("resize bursts defer layout writes, coalesce frames and cancel on disposal", t => {
  const originalObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  let notify!: () => void;
  let next = 0, disconnected = false, updates = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const observed: Element[] = [];
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
    constructor(callback: () => void) { notify = callback; }
    observe(element: Element) { observed.push(element); }
    disconnect() { disconnected = true; }
  } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    requestAnimationFrame(callback: FrameRequestCallback) { frames.set(++next, callback); return next; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  } });
  t.after(() => {
    for (const [key, original] of [["ResizeObserver", originalObserver], ["window", originalWindow]] as const) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const elements = [{} as Element, {} as Element];
  const stop = observeLayout(elements, () => { updates++; });
  assert.deepEqual(observed, elements);
  notify(); notify(); notify();
  assert.equal(updates, 0, "must not write layout during observer delivery");
  assert.equal(frames.size, 1);
  const first = frames.values().next().value!; frames.clear(); first(0);
  assert.equal(updates, 1);
  notify();
  const pending = frames.values().next().value!;
  stop(); stop();
  assert.equal(disconnected, true);
  assert.equal(frames.size, 0);
  pending(0); notify();
  assert.equal(updates, 1, "disposed work must not update detached UI");
  assert.equal(frames.size, 0);
});
