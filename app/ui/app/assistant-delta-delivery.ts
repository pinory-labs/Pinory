type Update = Record<string, unknown>;

// Pace rendering, not receipt: the first fragment of each block is immediate.
// Like OpenClaw's live text delivery, new fragments never postpone a pending flush.
const liveTextIntervalMs = 75;

export class AssistantDeltaDelivery {
  private readonly publish: (update: Update) => void;
  private block?: { type: string; index: number; lastSent: number };
  private pending?: Update & { delta: string };
  private timer?: ReturnType<typeof setTimeout>;

  constructor(publish: (update: Update) => void) {
    this.publish = publish;
  }

  push(update: Update): void {
    const { type, contentIndex, delta } = update;
    if ((type !== "text_delta" && type !== "thinking_delta") ||
        typeof contentIndex !== "number" || typeof delta !== "string") {
      this.boundary();
      this.publish(update);
      return;
    }
    if (!delta) return;
    const now = Date.now();
    if (this.block?.type !== type || this.block.index !== contentIndex) {
      this.boundary();
      this.block = { type, index: contentIndex, lastSent: now };
      this.publish(update);
      return;
    }
    const delay = liveTextIntervalMs - Math.max(0, now - this.block.lastSent);
    if (this.pending) {
      this.pending.delta += delta;
      // A busy browser may keep receiving events before running the timer.
      if (delay <= 0) this.flush();
      return;
    }
    if (delay <= 0) {
      this.block.lastSent = now;
      this.publish(update);
      return;
    }
    this.pending = { ...update, delta };
    this.timer = setTimeout(() => this.flush(), delay);
  }

  private flush(): void {
    const pending = this.pending;
    if (!pending) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
    if (this.block) this.block.lastSent = Date.now();
    this.publish(pending);
  }

  boundary(): void {
    this.flush();
    this.block = undefined;
  }

  reset(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
    this.block = undefined;
  }
}
