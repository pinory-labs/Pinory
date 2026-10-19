import assert from "node:assert/strict";
import test from "node:test";
import { attachPromptModelSelection, reconcileRuntimeModelSelection, snapshotPromptModelSelection } from "./model-selection.ts";

test("preserves the composer model while a response is streaming", () => {
  assert.deepEqual(
    reconcileRuntimeModelSelection(
      { activeModelId: "agnes:agnes-2.0-flash", sendModelId: "newapi:gpt-5.6-sol" },
      "agnes:agnes-2.0-flash",
      true
    ),
    { activeModelId: "agnes:agnes-2.0-flash", sendModelId: "newapi:gpt-5.6-sol" }
  );
});

test("synchronizes both model states after streaming completes", () => {
  assert.deepEqual(
    reconcileRuntimeModelSelection(
      { activeModelId: "agnes:agnes-2.0-flash", sendModelId: "newapi:gpt-5.6-sol" },
      "newapi:gpt-5.6-sol",
      false
    ),
    { activeModelId: "newapi:gpt-5.6-sol", sendModelId: "newapi:gpt-5.6-sol" }
  );
});

test("keeps an edited prompt on the model selected at send time", () => {
  const selectedModel = snapshotPromptModelSelection({
    id: "newapi:gpt-5.6-sol",
    label: "GPT-5.6 Sol",
    provider: "newapi",
    modelId: "gpt-5.6-sol",
    input: ["text", "image"]
  });
  const afterHistoricalContextRefresh = reconcileRuntimeModelSelection(
    { activeModelId: "newapi:gpt-5.6-luna", sendModelId: selectedModel.id },
    "newapi:gpt-5.6-luna",
    true
  );

  assert.equal(afterHistoricalContextRefresh.sendModelId, "newapi:gpt-5.6-sol");
  assert.deepEqual(
    attachPromptModelSelection({ type: "prompt", message: "edited" }, selectedModel),
    {
      type: "prompt",
      message: "edited",
      promptProvider: "newapi",
      promptModelId: "gpt-5.6-sol"
    }
  );
});

test("copies model input capabilities into the send snapshot", () => {
  const source = {
    id: "newapi:gpt-5.6-sol",
    label: "GPT-5.6 Sol",
    provider: "newapi",
    modelId: "gpt-5.6-sol",
    input: ["text", "image"]
  };
  const snapshot = snapshotPromptModelSelection(source);
  source.modelId = "gpt-5.6-luna";
  source.input.splice(1, 1);

  assert.equal(snapshot.modelId, "gpt-5.6-sol");
  assert.deepEqual(snapshot.input, ["text", "image"]);
});

test("sends an explicit thinking choice with the prompt and leaves auto to the session", () => {
  const model = { id: "proxy:gpt-6.1-sol", label: "GPT-6.1 Sol", provider: "proxy", modelId: "gpt-6.1-sol", input: ["text"] };
  const command = { type: "prompt", message: "hello" };
  for (const level of ["off", "xhigh", "max"] as const) {
    assert.equal(attachPromptModelSelection(command, model, level).promptThinkingLevel, level);
  }
  assert.equal(Object.hasOwn(attachPromptModelSelection(command, model, "auto"), "promptThinkingLevel"), false);
  assert.equal(Object.hasOwn(attachPromptModelSelection(command, model), "promptThinkingLevel"), false);
});
