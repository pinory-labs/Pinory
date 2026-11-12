/** Pinory Browser Display RFB input boundary. */
const inputTypes = new Set([4, 5, 6, 251, 255]);
const fixed = new Map([[0, 20], [3, 10], [4, 8], [5, 6], [150, 10], [255, 12]]);
export class RfbClientFilter {
  private buffer = Buffer.alloc(0);
  private handshakeLeft = 14;
  private readonly allowInput: () => boolean;
  private readonly onInput: () => void;
  constructor(allowInput: () => boolean, onInput: () => void = () => {}) { this.allowInput = allowInput; this.onInput = onInput; }
  feed(chunk: Buffer): Buffer {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const output: Buffer[] = [];
    if (this.handshakeLeft) {
      const take = Math.min(this.handshakeLeft, this.buffer.length);
      const head = Buffer.from(this.buffer.subarray(0, take));
      if (this.handshakeLeft - take === 0 && take >= 1) head[take - 1] = 1;
      output.push(head); this.buffer = this.buffer.subarray(take); this.handshakeLeft -= take;
      if (this.handshakeLeft) return Buffer.concat(output);
    }
    while (this.buffer.length) {
      const length = this.messageLength();
      if (length === undefined || this.buffer.length < length) break;
      const message = this.buffer.subarray(0, length); this.buffer = this.buffer.subarray(length);
      if (!inputTypes.has(message[0]!)) output.push(message);
      else if (this.allowInput()) { this.onInput(); output.push(message); }
    }
    return Buffer.concat(output);
  }
  private messageLength(): number | undefined {
    const b = this.buffer, type = b[0]!;
    if (fixed.has(type)) return fixed.get(type);
    if (type === 2) return b.length < 4 ? undefined : 4 + 4 * b.readUInt16BE(2);
    if (type === 6) {
      if (b.length < 8) return undefined;
      const length = Math.abs(b.readInt32BE(4));
      if (length > 256 * 1024) throw new Error("clipboard message too large");
      return 8 + length;
    }
    if (type === 248) return b.length < 9 ? undefined : 9 + b[8]!;
    if (type === 251) return b.length < 8 ? undefined : 8 + 16 * b[6]!;
    throw new Error(`unknown RFB client message type ${type}`);
  }
}
