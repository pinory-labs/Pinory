import type { ServerResponse } from "node:http";

/** Bound each slow client's queue without ever blocking Agent execution. */
export class SseWriter {
  private queue: string[] = [];
  private bytes = 0;
  private blocked = false;
  private stopped = false;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly response: ServerResponse;
  private readonly limit: number;
  constructor(response: ServerResponse, limit = 1024 * 1024) {
    this.response = response; this.limit = limit;
    response.on("drain", this.drain);
    response.once("close", this.dispose);
  }
  send(frame: string): void {
    if (this.stopped || this.response.destroyed) return;
    if (this.blocked) {
      this.bytes += Buffer.byteLength(frame);
      if (this.bytes > this.limit) { this.response.destroy(); this.dispose(); return; }
      this.queue.push(frame);
    } else this.write(frame);
  }
  private write(frame: string): void {
    if (!this.response.write(frame)) {
      this.blocked = true;
      this.timer = setTimeout(() => { this.response.destroy(); this.dispose(); }, 30_000);
      this.timer.unref();
    }
  }
  private drain = (): void => {
    clearTimeout(this.timer); this.timer = undefined; this.blocked = false;
    while (!this.stopped && !this.blocked && this.queue.length) {
      const frame = this.queue.shift()!; this.bytes -= Buffer.byteLength(frame); this.write(frame);
    }
  };
  dispose = (): void => {
    this.stopped = true; clearTimeout(this.timer); this.queue = []; this.bytes = 0;
    this.response.off("drain", this.drain); this.response.off("close", this.dispose);
  };
}
