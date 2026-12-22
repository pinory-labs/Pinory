import assert from "node:assert/strict";
import test from "node:test";
import { agentNavigationLayout } from "../../../sdk/theme/@pinory/theme-ui/agent-navigation-layout.ts";
test("Accordion preserves order and bounds rendered work for large projects", () => {
  for (const count of [1, 2, 8, 50, 1000]) for (const selected of [0, Math.floor(count / 2), count - 1]) {
    const layout = agentNavigationLayout(170, count, selected);
    assert.ok(layout.items.length <= 9);
    assert.equal(layout.items.filter(item => !item.depth).length, 1);
    assert.equal(layout.items.find(item => !item.depth)?.index, selected);
    assert.ok(layout.items.every((item, i, items) => !i || item.index === items[i - 1]!.index + 1));
    for (const item of layout.items.filter(item => item.depth === 1)) assert.ok(item.left < 170 && item.left + item.width > 0);
  }
});
test("One Agent has no empty stacked slots", () => {
  assert.deepEqual(agentNavigationLayout(170, 1).items, [{ index: 0, left: 0, width: 128, depth: 0 }]);
});

test("Fitting Agents use normal order with no overlap", () => {
  for (const width of [170, 300, 500]) for (const count of [1, 2]) for (let selected = 0; selected < count; selected++) {
    const layout = agentNavigationLayout(width, count, selected);
    assert.equal(layout.stacked, false);
    assert.equal(layout.items[0]!.left, 0);
    for (let i = 1; i < count; i++) assert.ok(layout.items[i]!.left >= layout.items[i - 1]!.left + layout.items[i - 1]!.width);
    assert.ok(layout.items.at(-1)!.left + layout.items.at(-1)!.width <= width);
  }
});

test("Overflow expands at its ordered position and fills the rail", () => {
  let previous = -1;
  for (let selected = 0; selected < 7; selected++) {
    const layout = agentNavigationLayout(190, 7, selected);
    assert.equal(layout.stacked, true);
    const open = layout.items.find(item => !item.depth)!;
    assert.ok(open.left > previous); previous = open.left;
    assert.equal(layout.items[0]!.left, 0);
    assert.equal(layout.items.at(-1)!.left + layout.items.at(-1)!.width, 190);
    assert.ok(layout.items.every((item, i, items) => !i || item.left >= items[i - 1]!.left));
  }
  assert.deepEqual(agentNavigationLayout(170, 0).items, []);
});
