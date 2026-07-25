import assert from "node:assert/strict";
import test from "node:test";
import { formatAssistantError, projectAssistantErrorMessage } from "./index.ts";

test("projects an empty assistant error into model-visible context", () => {
  const message = {
    role: "assistant",
    provider: "newapi",
    model: "gpt-5.6-sol",
    api: "openai-responses",
    stopReason: "error",
    errorMessage: "OpenAI API error (403): 403 openai_error"
  };

  const projected = projectAssistantErrorMessage(message) as { content: Array<{ type: string; text: string }> };
  assert.deepEqual(projected.content, [{
    type: "text",
    text: [
      "[Previous assistant request failed]",
      "Provider: newapi",
      "Model: gpt-5.6-sol",
      "API: openai-responses",
      "Stop reason: error",
      "Error: OpenAI API error (403): 403 openai_error"
    ].join("\n")
  }]);
  assert.equal(message.errorMessage, "OpenAI API error (403): 403 openai_error");
});

test("preserves partial assistant content and does not duplicate the projection", () => {
  const message = {
    role: "assistant",
    content: [{ type: "text", text: "Partial response" }],
    stopReason: "error",
    errorMessage: "upstream failed"
  };

  const projected = projectAssistantErrorMessage(message);
  const projectedAgain = projectAssistantErrorMessage(projected);
  assert.equal((projected as { content: unknown[] }).content.length, 2);
  assert.deepEqual(projectedAgain, projected);
});

test("leaves successful and non-assistant messages unchanged", () => {
  const assistant = { role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop" };
  const user = { role: "user", content: [{ type: "text", text: "Hello" }], errorMessage: "not an assistant error" };
  assert.equal(projectAssistantErrorMessage(assistant), assistant);
  assert.equal(projectAssistantErrorMessage(user), user);
  assert.equal(formatAssistantError(assistant), "");
});
