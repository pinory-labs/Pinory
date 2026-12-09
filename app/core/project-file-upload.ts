import { constants } from 'node:fs';
import { open, link, unlink, realpath } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { prepareProjectStorage } from './project-storage-policy.ts';
import { projectPiWriteIssue } from "./project-pi-layout.ts";

export class UploadLimitError extends Error { readonly status = 413; }
export const projectUploadFolder = "Attachments";
/** Same-directory atomic create. Never buffers a file or overwrites an existing destination. */
export async function streamProjectFile(projectDir: string, destination: string, source: Readable | AsyncIterable<Uint8Array>, options: { signal?: AbortSignal; contentLength?: number; validate?: () => void | Promise<void> } = {}) {
  const policy = await prepareProjectStorage(projectDir);
  const limit = policy.maxUploadBytes;
  if (options.contentLength !== undefined && (!Number.isSafeInteger(options.contentLength) || options.contentLength < 0)) throw new Error('Invalid upload content length');
  if (limit !== undefined && options.contentLength !== undefined && options.contentLength > limit) throw new UploadLimitError('单个上传文件超过容量限制');
  options.signal?.throwIfAborted();
  const parent = await realpath(dirname(destination));
  const issue = projectPiWriteIssue(projectDir, destination, "file") ?? projectPiWriteIssue(await realpath(projectDir), join(parent, basename(destination)), "file");
  if (issue) throw new Error(issue);
  const temporary = join(parent, '.pinory-upload-' + randomUUID());
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  let bytes = 0;
  const counter = new Transform({ transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    done(limit !== undefined && bytes > limit ? new UploadLimitError('单个上传文件超过容量限制') : null, chunk);
  } });
  try {
    const input = source instanceof Readable ? Readable.from(source.iterator({ destroyOnReturn: false })) : Readable.from(source);
    const sink = new Writable({ write(chunk: Buffer, _encoding, done) {
      void (async () => {
        for (let offset = 0; offset < chunk.length;) {
          const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
          if (!bytesWritten) throw new Error('Upload write made no progress');
          offset += bytesWritten;
        }
      })().then(() => done(), done);
    } });
    await pipeline(input, counter, sink, { signal: options.signal });
    if (options.contentLength !== undefined && bytes !== options.contentLength) throw new Error('Upload content length mismatch');
    await handle.sync(); await handle.close();
    options.signal?.throwIfAborted();
    if (await realpath(dirname(destination)) !== parent) throw new Error('Upload directory changed');
    await options.validate?.();
    await link(temporary, join(parent, basename(destination)));
    return { bytes };
  } finally {
    await handle.close().catch(() => {});
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
