type RecordValue = Record<string, unknown>;

const isRecord = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Keeps live display blocks current without rebuilding the accumulated message on every delta. */
export class AssistantLiveBlocks {
  private readonly blocks = new Map<number, RecordValue>();

  reset(content: unknown): RecordValue[] {
    this.blocks.clear();
    const source = Array.isArray(content) ? content : typeof content === "string" ? [content] : [];
    source.forEach((block, index) => {
      if (typeof block === "string") this.blocks.set(index, { type: "text", text: block });
      else if (isRecord(block)) this.blocks.set(index, { ...block });
    });
    return this.snapshot();
  }

  getBlock(index: number): RecordValue | undefined {
    return this.blocks.get(index);
  }

  snapshotEntries(): [number, RecordValue][] {
    return [...this.blocks.entries()].sort(([left], [right]) => left - right);
  }

  applyDelta(event: RecordValue): RecordValue[] {
    const index = Number(event.contentIndex);
    if (!Number.isSafeInteger(index) || index < 0 || index > 10_000) return this.snapshot();

    const type = typeof event.type === "string" ? event.type : "";
    const current = this.blocks.get(index) ?? {};
    if (type.endsWith("_start")) {
      const blockType = type.slice(0, -"_start".length);
      this.blocks.set(index, isRecord(event.block) ? { ...event.block } : { type: blockType });
    } else if (type === "text_delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      if (delta) this.blocks.set(index, { ...current, type: "text", text: String(current.text ?? "") + delta });
    } else if (type === "thinking_delta") {
      const delta = typeof event.delta === "string" ? event.delta : "";
      if (delta) this.blocks.set(index, { ...current, type: "thinking", thinking: String(current.thinking ?? "") + delta });
    } else if (type === "text_end" && typeof event.content === "string") {
      this.blocks.set(index, { ...current, type: "text", text: event.content });
    } else if (type === "thinking_end" && typeof event.content === "string") {
      this.blocks.set(index, { ...current, type: "thinking", thinking: event.content });
    } else if (type === "toolcall_delta" && isRecord(event.block)) {
      this.blocks.set(index, { ...event.block });
    } else if (type === "toolcall_end" && isRecord(event.toolCall)) {
      this.blocks.set(index, { ...event.toolCall });
    }

    return this.snapshot();
  }

  snapshot(): RecordValue[] {
    return this.snapshotEntries().map(([, block]) => block);
  }
}
