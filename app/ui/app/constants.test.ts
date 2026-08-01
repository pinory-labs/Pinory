import assert from "node:assert/strict";
import test from "node:test";
import { thinkingLevels } from "./constants.ts";

test("exposes max as a distinct opt-in thinking level", () => {
  assert.deepEqual(thinkingLevels.slice(-2).map((level) => level.id), ["xhigh", "max"]);
});
