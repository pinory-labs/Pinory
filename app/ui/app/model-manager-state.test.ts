import assert from "node:assert/strict";
import test from "node:test";
import { mergeFetchedModelDrafts, modelConfigFingerprint } from "./model-manager-state.ts";

test("keeps existing model order when a fetched selection is unchanged", () => {
  const current = [{ id: "model-b" }, { id: "model-a" }];
  const result = mergeFetchedModelDrafts(
    current,
    ["model-a", "model-b", "model-c"],
    { "model-a": true, "model-b": true, "model-c": false },
    (id) => ({ id })
  );
  assert.deepEqual(result, current);
  assert.equal(result[0], current[0]);
  assert.equal(result[1], current[1]);
});

test("catalog selection adds models without removing existing or manual models", () => {
  const result = mergeFetchedModelDrafts(
    [{ id: "manual" }, { id: "old" }],
    ["old", "new"],
    { old: false, new: true },
    (id) => ({ id })
  );
  assert.deepEqual(result, [{ id: "manual" }, { id: "old" }, { id: "new" }]);
});

test("uses a deterministic JSON fingerprint for model drafts", () => {
  assert.equal(
    modelConfigFingerprint({ provider: "newapi", models: [{ id: "gpt" }] }),
    modelConfigFingerprint({ provider: "newapi", models: [{ id: "gpt" }] })
  );
});
