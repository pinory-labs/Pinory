import assert from "node:assert/strict";
import test from "node:test";
import { measureAppLayout } from "./app-layout.ts";

test("immersive coordinates preserve full frame and report safe area and floating capsule", () => {
  const layout = measureAppLayout({ frame: { x: 0, y: 0, width: 390, height: 844 }, window: { width: 390, height: 844 },
    safeArea: { top: 47, bottom: 34, left: 0, right: 0 }, capsule: { x: 300, y: 50, width: 80, height: 48 }, mode: "immersive" });
  assert.equal(layout.height, 844);
  assert.equal(layout.safeArea.top, 47);
  assert.deepEqual(layout.usableRect, { x: 0, y: 98, width: 390, height: 712 });
});

test("safe frame converts insets once and clips capsule outside its bounds", () => {
  const layout = measureAppLayout({ frame: { x: 0, y: 98, width: 390, height: 712 }, window: { width: 390, height: 844 },
    safeArea: { top: 47, bottom: 34, left: 0, right: 0 }, capsule: { x: 300, y: 50, width: 80, height: 48 }, mode: "safe" });
  assert.deepEqual(layout.safeArea, { top: 0, bottom: 0, left: 0, right: 0 });
  assert.equal(layout.capsule, null);
  assert.deepEqual(layout.usableRect, { x: 0, y: 0, width: 390, height: 712 });
});

test("keyboard and disjoint visual viewport rectangles remain bounded by the frame", () => {
  for (const visible of [{ x: 0, y: 0, width: 390, height: 450 }, { x: 900, y: 900, width: 100, height: 100 }, { x: -100, y: -100, width: 20, height: 20 }]) {
    const layout = measureAppLayout({ frame: { x: 0, y: 0, width: 390, height: 844 }, window: { width: 390, height: 844 },
      safeArea: { top: 47, bottom: 34, left: 0, right: 0 }, visible, mode: "immersive" });
    for (const rect of [layout.visibleRect, layout.usableRect]) {
      assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 390 && rect.y + rect.height <= 844);
    }
  }
});
