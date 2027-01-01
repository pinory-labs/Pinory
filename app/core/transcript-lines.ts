export const largeRuntimeHistoryBytes = 16 * 1024 * 1024;

/** Shared byte framing for the UI index and the Agent's asynchronous reader. */
export class TranscriptLines {
  private parts: Buffer[] = [];
  private pending = 0;
  private readonly accept: (line: Buffer, offset: number) => void;
  private readonly checkLength?: (length: number) => void;
  offset: number;

  constructor(start: number, accept: (line: Buffer, offset: number) => void, checkLength?: (length: number) => void) {
    this.offset = start;
    this.accept = accept;
    this.checkLength = checkLength;
  }

  push(block: Buffer) {
    let from = 0;
    for (let to = block.indexOf(10); to !== -1; to = block.indexOf(10, from)) {
      const part = block.subarray(from, to);
      const length = this.pending + part.length;
      this.checkLength?.(length);
      this.accept(this.parts.length ? Buffer.concat([...this.parts, part], length) : part, this.offset);
      this.offset += length + 1;
      this.parts = []; this.pending = 0;
      from = to + 1;
    }
    if (from < block.length) {
      this.pending += block.length - from;
      this.checkLength?.(this.pending);
      this.parts.push(block.subarray(from));
    }
  }

  get hasPartialLine() { return this.pending !== 0; }

  acceptPartialLine() {
    if (this.pending) this.accept(Buffer.concat(this.parts, this.pending), this.offset);
  }
}
