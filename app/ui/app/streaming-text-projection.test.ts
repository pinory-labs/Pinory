import assert from "node:assert/strict";
import test from "node:test";
import { StreamingTextProjection } from "./streaming-text-projection.ts";

test("text deltas append without formatting the accumulated prefix", () => {
  const projection = new StreamingTextProjection();
  projection.reset("", null, false);
  projection.apply({ type: "text_start", contentIndex: 0, formattedText: "", blockHasText: false });
  assert.equal(projection.apply({ type: "text_delta", contentIndex: 0, delta: "hello" }).text, "hello");
  assert.equal(projection.apply({ type: "text_delta", contentIndex: 0, delta: " world" }).text, "hello world");
});

test("new text blocks keep message separators and end events reconcile canonical text", () => {
  const projection = new StreamingTextProjection();
  projection.reset("first", 0, true);
  projection.apply({ type: "text_start", contentIndex: 1, formattedText: "first", blockHasText: false });
  assert.equal(projection.apply({ type: "text_delta", contentIndex: 1, delta: "second" }).text, "first\n\nsecond");

  const beforeEnd = projection.apply({ type: "text_delta", contentIndex: 1, delta: "!" });
  const afterEnd = projection.apply({ type: "text_end", contentIndex: 1, formattedText: "canonical", blockHasText: true });
  assert.equal(afterEnd.text, "canonical");
  assert.equal(beforeEnd.text, "first\n\nsecond!");
});
