import assert from "node:assert/strict";
import test from "node:test";
import { createKeyboardTracker } from "./keyboard-state.ts";
import { measureAppLayout } from "../../shared/app-layout.ts";

const full = { width: 430, height: 932, layoutHeight: 932, visualHeight: 932, scale: 1, orientation: "0", touch: true, focused: true };
const zero = { top: 0, bottom: 0, left: 0, right: 0 };
const rect = (height: number, width = 430) => ({ x: 0, y: 0, width, height });

test("keyboard presence survives frame resizing and does not subtract height twice", () => {
  const tracker = createKeyboardTracker();
  tracker.update(full);
  const keyboard = tracker.update({ ...full, visualHeight: 550 });
  const layout = (height: number) => measureAppLayout({ frame: rect(height), window: full, visible: rect(550), safeArea: zero, keyboard, mode: "immersive" });
  assert.deepEqual(layout(932).keyboard, { visible: true, height: 382 });
  assert.deepEqual(layout(550).keyboard, { visible: true, height: 0 });
  assert.equal(layout(550).usableRect.height, 550);
  assert.equal(layout(550).visibleRect.height, 550);
  const below = measureAppLayout({ frame: { ...rect(100), y: 1100 }, window: full, visible: rect(550), safeArea: zero, keyboard, mode: "immersive" });
  assert.equal(below.keyboard.height, 0, "an offscreen frame is not necessarily covered by the keyboard");
  assert.deepEqual(tracker.update(full), { visible: false }, "closing the keyboard may leave the input focused");
});

test("small windows, ordinary clipping and pinch zoom do not claim a keyboard", () => {
  const tracker = createKeyboardTracker();
  tracker.update({ ...full, focused: false });
  assert.deepEqual(tracker.update({ ...full, height: 550, layoutHeight: 550, visualHeight: 550, focused: false }), { visible: false });
  assert.deepEqual(tracker.update({ ...full, visualHeight: 450, scale: 2 }), { visible: false });
  assert.deepEqual(tracker.update({ ...full, visualHeight: 550, touch: false }), { visible: false });
  const clipped = measureAppLayout({ frame: rect(932), window: full, visible: rect(550), safeArea: zero, mode: "immersive" });
  assert.deepEqual(clipped.keyboard, { visible: false, height: 0 });
  assert.equal(clipped.visibleRect.height, 550);
});

test("candidate bar changes and portrait/landscape rotation retain bounded frame overlap", () => {
  const tracker = createKeyboardTracker(); tracker.update(full);
  for (const visualHeight of [550, 506, 570, 520]) assert.equal(tracker.update({ ...full, visualHeight }).visible, true);
  const landscape = { ...full, width: 932, height: 430, layoutHeight: 430, visualHeight: 230, orientation: "90" };
  assert.equal(tracker.update(landscape).visible, true);
  assert.equal(tracker.update({ ...landscape, visualHeight: 430 }).visible, false);
  assert.equal(tracker.update(full).visible, false, "a rotation must not compare portrait heights with landscape heights");
});

test("focused text supports browsers resizing the layout viewport as well", () => {
  const tracker = createKeyboardTracker(); tracker.update(full);
  assert.equal(tracker.update({ ...full, height: 550, layoutHeight: 550, visualHeight: 550 }).visible, true);
  assert.equal(tracker.update(full).visible, false);
});

test("native keyboard geometry can arrive after the frame resize and uses frame-local overlap", () => {
  const tracker = createKeyboardTracker();
  const native = { ...full, nativeRect: { x: 0, y: 550, width: 430, height: 382 } };
  const keyboard = tracker.update(native);
  assert.equal(keyboard.visible, true);
  for (const height of [932, 550]) {
    const result = measureAppLayout({ frame: rect(height), window: full, safeArea: zero, keyboard, mode: "immersive" });
    assert.deepEqual(result.keyboard, { visible: true, height: height === 932 ? 382 : 0 });
    assert.equal(result.visibleRect.height, 550, "native overlay geometry also limits the visible region exactly once");
  }
  const offset = measureAppLayout({ frame: { x: 40, y: 100, width: 350, height: 500 }, window: full, safeArea: zero, keyboard, mode: "safe" });
  assert.equal(offset.keyboard.height, 50);
  assert.equal(tracker.update({ ...native, nativeRect: rect(0) }).visible, false);
});
