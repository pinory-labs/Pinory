import type { BinaryRead } from "./binary-storage.ts";

/** Supply bytes only from the admitted descriptor, and recheck before releasing the last block. */
export async function* verifiedFileChunks(file: Pick<BinaryRead, "read">, start: number, end: number, signal: AbortSignal,
  verify: () => Promise<void>, changed: () => Error) {
  let checked = performance.now();
  for (let offset = start; offset < end;) {
    signal.throwIfAborted();
    const buffer = Buffer.allocUnsafe(Math.min(end - offset, 128 * 1024));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    if (!bytesRead) throw changed();
    offset += bytesRead;
    if (offset === end || performance.now() - checked >= 1_000) {
      await verify();
      checked = performance.now();
    }
    signal.throwIfAborted();
    yield buffer.subarray(0, bytesRead);
  }
}
