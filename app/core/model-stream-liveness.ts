/** One timer and one cancellation listener per model response, never per token. */
export class ModelStreamLiveness {
  readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout>;
  private pending?: (reason: unknown) => void;
  private failure?: unknown;
  private disposed = false;
  private readonly parent?: AbortSignal;
  private readonly onAbort = () => this.interrupt(this.parent?.reason ?? new Error("Request was aborted"));

  constructor(idleMs: number, parent?: AbortSignal) {
    this.parent = parent;
    this.timer = setTimeout(() => this.interrupt(new ModelStreamIdleError(idleMs)), idleMs);
    // The model transport normally keeps the process alive. The watchdog must
    // not keep an otherwise stopped Core running.
    this.timer.unref();
    parent?.addEventListener("abort", this.onAbort, { once: true });
    if (parent?.aborted) this.onAbort();
  }

  progress(): void {
    if (!this.disposed && !this.controller.signal.aborted) this.timer.refresh();
  }

  /** Bound setup and iterator reads even when an adapter ignores cancellation. */
  wait<T>(operation: PromiseLike<T>): Promise<T> {
    const result = Promise.resolve(operation);
    if (this.controller.signal.aborted) {
      void result.catch(() => {});
      return Promise.reject(this.failure);
    }
    return new Promise<T>((resolve, reject) => {
      this.pending = reject;
      result.then(value => {
        this.pending = undefined;
        resolve(value);
      }, error => {
        this.pending = undefined;
        reject(error);
      });
    });
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.parent?.removeEventListener("abort", this.onAbort);
    this.pending = undefined;
  }

  private interrupt(reason: unknown): void {
    if (this.disposed || this.controller.signal.aborted) return;
    this.failure = reason;
    this.pending?.(reason);
    this.pending = undefined;
    this.controller.abort(reason);
    clearTimeout(this.timer);
  }
}

export class ModelStreamIdleError extends Error {
  constructor(idleMs: number) {
    super(`Model stream idle timeout: ${Math.ceil(idleMs / 1000)} 秒未收到有效模型内容，Pinory 已停止等待（空事件和纯空白增量不延长等待）。本轮未完成的工具调用没有执行。`);
    this.name = "ModelStreamIdleError";
  }
}

/** Provider keepalives and empty argument deltas are transport activity, not work. */
export function providerContentProgress(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const value = event as Record<string, unknown>;
  if (typeof value.type === "string" && /(?:reasoning|thinking|text|arguments|input).*\.delta$/.test(value.type)) {
    if (hasContent(value.delta)) return true;
  }
  // Anthropic can stream opaque thinking signatures without visible text.
  const delta = value.delta;
  return Boolean(delta && typeof delta === "object" && ["thinking", "text", "signature", "partial_json"]
    .some(key => hasContent((delta as Record<string, unknown>)[key])));
}

export function normalizedContentProgress(event: { type: string; delta?: unknown }): boolean {
  return ["text_delta", "thinking_delta", "toolcall_delta"].includes(event.type) && hasContent(event.delta);
}

function hasContent(value: unknown): boolean { return typeof value === "string" && value.trim().length > 0; }
