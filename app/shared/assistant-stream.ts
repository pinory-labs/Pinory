type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => value !== null && typeof value === "object" && !Array.isArray(value);

/** The wire carries deltas. Full messages are sent only at boundaries or reconnect. */
export function projectAssistantUpdate(event: RecordValue): RecordValue {
  const update = event.assistantMessageEvent;
  if (event.type !== "message_update" || !record(update) || !record(update.partial)) return event;
  const { message: _message, ...outer } = event;
  const { partial, ...delta } = update;
  const content = Array.isArray(partial.content) ? partial.content : [];
  const block = content[Number(update.contentIndex)];
  if (typeof update.type === "string" && update.type.endsWith("_start") && record(block)) {
    delta.block = displayBlock(block);
  }
  return { ...outer, assistantDelta: true, assistantMessageEvent: delta };
}

function displayBlock(block: RecordValue): RecordValue {
  return Object.fromEntries(["type", "text", "thinking", "textSignature", "id", "name", "arguments", "mimeType", "data"]
    .filter(key => block[key] !== undefined).map(key => [key, block[key]]));
}

export function assistantCheckpoint(value: unknown): RecordValue | undefined {
  if (!record(value) || value.role !== "assistant" || !Array.isArray(value.content)) return undefined;
  return { role: "assistant", timestamp: value.timestamp, content: value.content.filter(record).map(displayBlock) };
}

/** Browser-owned state; it never changes persisted history or model input. */
export class AssistantStreamAccumulator {
  private message: RecordValue = { role: "assistant", content: [] };
  reset(message?: unknown): void { this.message = assistantCheckpoint(message) ?? { role: "assistant", content: [] }; }
  apply(value: unknown): RecordValue {
    if (!record(value)) return this.message;
    const content = this.message.content as RecordValue[];
    const index = Number(value.contentIndex);
    if (!Number.isSafeInteger(index) || index < 0 || index > 10000) return this.message;
    const type = String(value.type);
    if (type.endsWith("_start")) content[index] = record(value.block) ? structuredClone(value.block) : { type: type.split("_")[0] };
    if (type === "text_delta" || type === "thinking_delta") {
      const key = type === "text_delta" ? "text" : "thinking";
      const block = content[index] ??= { type: key };
      block[key] = String(block[key] ?? "") + String(value.delta ?? "");
    }
    if (type === "text_end" || type === "thinking_end") {
      const key = type === "text_end" ? "text" : "thinking";
      const block = content[index] ??= { type: key };
      block[key] = String(value.content ?? block[key] ?? "");
    }
    if (type === "toolcall_end" && record(value.toolCall)) content[index] = structuredClone(value.toolCall);
    return this.message;
  }
}
