/** Runtime-safe bounded text reads shared by extensions and Core. */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";

/** Read at most maxBytes; a preview must not allocate the full source file. */
export function readTextPrefix(filePath: string, maxBytes: number, withVersion = false): { content: string; truncated: boolean; version?: string } {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("Invalid text read limit");
  const fd = openSync(filePath, "r");
  try {
    const size = fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, maxBytes));
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes, bytes);
      if (count === 0) break;
      bytes += count;
    }
    const truncated = size > maxBytes;
    const content = new TextDecoder().decode(buffer.subarray(0, bytes), { stream: truncated });
    return { content, truncated, ...(withVersion && !truncated ? { version: createHash("sha256").update(buffer.subarray(0, bytes)).digest("hex") } : {}) };
  } finally { closeSync(fd); }
}

export function readLimitedText(filePath: string, maxBytes: number): string {
  const { content, truncated } = readTextPrefix(filePath, maxBytes);
  return truncated ? `${content}\n\n[File truncated]` : content;
}
