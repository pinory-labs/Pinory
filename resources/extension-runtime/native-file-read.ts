import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { fileVersion } from './server-files.ts';

export const MAX_NATIVE_FILE_BYTES = 15 * 1024 * 1024;

/** OS execution only. The caller resolves and authorizes the path. Invoke off
 * Core's event loop: a deadline cannot interrupt a blocked kernel read. */
export function readNativeFile(path: string, limit = MAX_NATIVE_FILE_BYTES): { bytes: Uint8Array; version: string } {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_NATIVE_FILE_BYTES) throw new Error('Invalid native file read limit');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw Object.assign(new Error('请选择普通文件'), { code: 'FILE_NOT_REGULAR' });
    const tooLarge = () => Object.assign(new Error('文件超过 15 MB 或当前读取限制'), { code: 'FILE_TOO_LARGE' });
    if (stat.size > limit) throw tooLarge();
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      // Read at most one byte past the limit even if the file grows after stat.
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, limit + 1 - size));
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      size += count;
      if (size > limit) throw tooLarge();
      chunks.push(chunk.subarray(0, count));
    }
    // A dedicated exact-sized buffer is transferable; no pooled tail bytes or
    // second full-content copy cross the trusted execution boundary.
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return { bytes, version: fileVersion(bytes) };
  } finally { closeSync(fd); }
}
