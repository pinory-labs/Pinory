import assert from "node:assert/strict";
import test from "node:test";
import { catalogModelIds, modelConfigFingerprint } from "./model-manager-state.ts";

test("catalog IDs keep provider order without duplicates or blank entries", () => {
  assert.deepEqual(catalogModelIds(["b", " a ", "b", " ", "a"], new Set()), ["b", "a"]);
});

test("a refreshed catalog includes pending models even when the provider stops listing them", () => {
  assert.deepEqual(catalogModelIds(["current"], new Set(["previous", "current"])), ["current", "previous"]);
});

test("uses a deterministic JSON fingerprint for model drafts", () => {
  assert.equal(
    modelConfigFingerprint({ provider: "newapi", models: [{ id: "gpt" }] }),
    modelConfigFingerprint({ provider: "newapi", models: [{ id: "gpt" }] })
  );
});
