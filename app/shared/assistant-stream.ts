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
  if (typeof update.type === "string" && (update.type.endsWith("_start") || update.type === "toolcall_delta") && record(block)) {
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
  private pendingText = new Map<number, { key: "text" | "thinking"; parts: string[] }>();

  reset(message?: unknown): void {
    this.message = assistantCheckpoint(message) ?? { role: "assistant", content: [] };
    this.pendingText.clear();
  }

  apply(value: unknown): RecordValue {
    this.applyDelta(value);
    return this.snapshot();
  }

  applyDelta(value: unknown): void {
    if (!record(value)) return;
    const content = this.message.content as RecordValue[];
    const index = Number(value.contentIndex);
    if (!Number.isSafeInteger(index) || index < 0 || index > 10000) return;
    const type = String(value.type);
    if (type.endsWith("_start")) {
      this.flushPendingText();
      content[index] = record(value.block) ? structuredClone(value.block) : { type: type.split("_")[0] };
    }
    if (type === "text_delta" || type === "thinking_delta") {
      const key = type === "text_delta" ? "text" : "thinking";
      const delta = String(value.delta ?? "");
      if (delta) {
        let pending = this.pendingText.get(index);
        if (pending && pending.key !== key) {
          this.flushPendingText(index);
          pending = undefined;
        }
        if (!pending) this.pendingText.set(index, pending = { key, parts: [] });
        pending.parts.push(delta);
      }
    }
    if (type === "text_end" || type === "thinking_end") {
      this.flushPendingText();
      const key = type === "text_end" ? "text" : "thinking";
      const block = content[index] ??= { type: key };
      block[key] = String(value.content ?? block[key] ?? "");
    }
    if (type === "toolcall_delta" && record(value.block)) {
      this.flushPendingText();
      content[index] = structuredClone(value.block);
    }
    if (type === "toolcall_end" && record(value.toolCall)) {
      this.flushPendingText();
      content[index] = structuredClone(value.toolCall);
    }
  }

  snapshot(): RecordValue {
    this.flushPendingText();
    return this.message;
  }

  private flushPendingText(onlyIndex?: number): void {
    const content = this.message.content as RecordValue[];
    for (const [index, pending] of this.pendingText) {
      if (onlyIndex !== undefined && index !== onlyIndex) continue;
      const block = content[index] ??= { type: pending.key };
      block[pending.key] = String(block[pending.key] ?? "") + pending.parts.join("");
      this.pendingText.delete(index);
    }
  }
}
