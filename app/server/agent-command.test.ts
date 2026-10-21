import assert from "node:assert/strict";
import test from "node:test";
import { dispatchAgentCommand } from "./agent-command.ts";

test("forwards prompt model selection as part of the prompt command", async () => {
  const commands: Record<string, unknown>[] = [];
  const result = await dispatchAgentCommand({
    async send(command) {
      commands.push(command);
      return command.type === "prompt" ? "sent" : undefined;
    }
  }, {
    type: "prompt",
    message: "hello",
    promptProvider: "newapi",
    promptModelId: "gpt-5.6-sol"
  });

  assert.equal(result, "sent");
  assert.deepEqual(commands, [{
    type: "prompt",
    message: "hello",
    promptProvider: "newapi",
    promptModelId: "gpt-5.6-sol"
  }]);
});

test("leaves non-prompt commands unchanged", async () => {
  const commands: Record<string, unknown>[] = [];
  await dispatchAgentCommand({
    async send(command) {
      commands.push(command);
      return undefined;
    }
  }, { type: "abort" });

  assert.deepEqual(commands, [{ type: "abort" }]);
});

test("serializes model selection and prompts for the same session", async () => {
  const commands: Record<string, unknown>[] = [];
  const session = {
    async send(command: Record<string, unknown>) {
      commands.push(command);
      await Promise.resolve();
      return null;
    }
  };

  await Promise.all([
    dispatchAgentCommand(session, {
      type: "prompt",
      message: "first",
      promptProvider: "newapi",
      promptModelId: "gpt-5.6-luna"
    }),
    dispatchAgentCommand(session, {
      type: "prompt",
      message: "second",
      promptProvider: "newapi",
      promptModelId: "gpt-5.6-sol"
    })
  ]);

  assert.deepEqual(commands, [
    {
      type: "prompt",
      message: "first",
      promptProvider: "newapi",
      promptModelId: "gpt-5.6-luna"
    },
    {
      type: "prompt",
      message: "second",
      promptProvider: "newapi",
      promptModelId: "gpt-5.6-sol"
    }
  ]);
});

test("does not queue abort or branch-summary cancellation behind a pending operation", async () => {
  const commands: string[] = [];
  let finishPrompt!: () => void;
  const promptPending = new Promise<void>((resolve) => {
    finishPrompt = resolve;
  });
  const session = {
    async send(command: Record<string, unknown>) {
      commands.push(String(command.type));
      if (command.type === "prompt") await promptPending;
      return null;
    }
  };

  const prompt = dispatchAgentCommand(session, { type: "prompt", message: "long running" });
  await Promise.resolve();
  await dispatchAgentCommand(session, { type: "abort" });
  await dispatchAgentCommand(session, { type: "abort_branch_summary" });

  assert.deepEqual(commands, ["prompt", "abort", "abort_branch_summary"]);
  finishPrompt();
  await prompt;
});
