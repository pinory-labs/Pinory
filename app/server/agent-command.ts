import type { JsonValue } from "../core/types.ts";

export type AgentCommandSender = {
  send(command: Record<string, unknown>): Promise<JsonValue | undefined>;
};

const sessionCommandQueues = new WeakMap<AgentCommandSender, Promise<void>>();
const immediateCommandTypes = new Set(["abort", "abort_retry", "abort_compaction", "abort_branch_summary", "abort_bash"]);

export function dispatchAgentCommand(
  session: AgentCommandSender,
  body: Record<string, unknown>
): Promise<JsonValue | undefined> {
  if (immediateCommandTypes.has(readOptionalString(body.type))) {
    return dispatchAgentCommandNow(session, body);
  }
  const previous = sessionCommandQueues.get(session) ?? Promise.resolve();
  const result = previous.then(
    () => dispatchAgentCommandNow(session, body),
    () => dispatchAgentCommandNow(session, body)
  );
  const queueTail = result.then(() => undefined, () => undefined);
  sessionCommandQueues.set(session, queueTail);
  void queueTail.then(() => {
    if (sessionCommandQueues.get(session) === queueTail) sessionCommandQueues.delete(session);
  });
  return result;
}

async function dispatchAgentCommandNow(
  session: AgentCommandSender,
  body: Record<string, unknown>
): Promise<JsonValue | undefined> {
  const promptProvider = readOptionalString(body.promptProvider);
  const promptModelId = readOptionalString(body.promptModelId);

  if (promptProvider || promptModelId) {
    if (!promptProvider || !promptModelId) {
      throw new Error("promptProvider and promptModelId must be provided together");
    }
    if (body.type !== "prompt") {
      throw new Error("prompt model selection is only valid for prompt commands");
    }
  }

  return session.send(body);
}

function readOptionalString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
