import assert from "node:assert/strict";
import test from "node:test";
import { checkAppSchema, checkAppValue } from "./validation.ts";

test("synchronous lazy schema validation preserves JSON and schema constraints", () => {
  const schema = { type: "object", properties: { items: { type: "array", minItems: 1, items: { type: "integer", minimum: 1 } } }, required: ["items"], additionalProperties: false };
  checkAppSchema(schema);
  assert.equal(checkAppValue({ items: [1, 2] }, schema), '{"items":[1,2]}');
  for (const value of [{}, { items: [] }, { items: [0] }, { items: [1.5] }, { items: [1], extra: true }]) {
    assert.throws(() => checkAppValue(value, schema), /不符合/);
  }
  assert.equal(checkAppValue("plain", true), '"plain"');
  assert.throws(() => checkAppValue("plain", false), /不符合/);
  assert.equal(checkAppValue(null), "null");
  for (const value of [NaN, Infinity, { x: undefined }, new Date(), [, 1]]) assert.throws(() => checkAppValue(value));
  const circular: any = {}; circular.self = circular;
  assert.throws(() => checkAppValue(circular), /acyclic/);
  assert.throws(() => checkAppSchema({ $ref: "https://example.invalid/schema" }), /Unsupported/);
});
