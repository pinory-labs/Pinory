import assert from "node:assert/strict";
import test from "node:test";
import { resolveSessionComposerContext } from "./session-composer.ts";

test("restores model and thinking level independently for two sessions", () => {
  const models = [
    { id: "model-a", provider: "fixture", modelId: "reasoner-a" },
    { id: "model-b", provider: "fixture", modelId: "reasoner-b" }
  ];

  assert.deepEqual(resolveSessionComposerContext(models, {
    model: { provider: "fixture", id: "reasoner-a" },
    thinkingLevel: "high"
  }), { modelId: "model-a", thinkingLevel: "high" });
  assert.deepEqual(resolveSessionComposerContext(models, {
    model: { provider: "fixture", id: "reasoner-b" },
    thinkingLevel: "low"
  }), { modelId: "model-b", thinkingLevel: "low" });
});

test("falls back to automatic thinking and leaves an unknown model untouched", () => {
  assert.deepEqual(resolveSessionComposerContext([], {
    model: { provider: "missing", id: "missing" },
    thinkingLevel: "unsupported"
  }), { thinkingLevel: "auto" });
});
