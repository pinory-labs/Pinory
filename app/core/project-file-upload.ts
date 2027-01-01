import { constants } from 'node:fs';
import { open, link, unlink, realpath } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { finished, PassThrough, Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { prepareProjectStorage } from './project-storage-policy.ts';
import { projectPiWriteIssue } from "./project-pi-layout.ts";

export class UploadLimitError extends Error { readonly status = 413; }
export const projectUploadFolder = "Attachments";

type UploadBodyOptions = { signal?: AbortSignal; contentLength?: number; limit?: number; checkpoint?: () => void };
export function checkUploadLength({ contentLength, limit }: UploadBodyOptions) {
  if (contentLength !== undefined && (!Number.isSafeInteger(contentLength) || contentLength < 0)) throw new Error('Invalid upload content length');
  if (limit !== undefined && contentLength !== undefined && contentLength > limit) throw new UploadLimitError('单个上传文件超过容量限制');
}

/** Pump one request into a caller-owned stage without buffering the whole body. */
export async function writeUploadBody(handle: {
  write(buffer: Buffer, offset: number, length: number): Promise<{ bytesWritten: number }>;
}, source: Readable | AsyncIterable<Uint8Array>, options: UploadBodyOptions) {
  checkUploadLength(options);
  options.signal?.throwIfAborted();
  const { limit, contentLength } = options;
  let bytes = 0;
  const counter = new Transform({ transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    try {
      if (limit !== undefined && bytes > limit) throw new UploadLimitError('单个上传文件超过容量限制');
      if (contentLength !== undefined && bytes > contentLength) throw new Error('Upload content length mismatch');
      options.checkpoint?.();
      done(null, chunk);
    } catch (error) { done(error as Error); }
  } });
  const sink = new Writable({ write(chunk: Buffer, _encoding, done) {
    void (async () => {
      for (let offset = 0; offset < chunk.length;) {
        options.signal?.throwIfAborted();
        const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
        if (!bytesWritten) throw new Error('Upload write made no progress');
        offset += bytesWritten;
      }
    })().then(() => done(), done);
  } });
  const owned = !(source instanceof Readable);
  const upstream = owned ? Readable.from(source, { objectMode: false }) : source;
  const input = new PassThrough();
  const writing = pipeline(input, counter, sink, { signal: options.signal });
  // Stop waiting for bytes without destroying the transport that sends the receipt.
  const unwatch = finished(upstream, { writable: false }, error => {
    unwatch();
    if (error) input.destroy(error);
  });
  upstream.pipe(input);
  try { await writing; }
  finally {
    upstream.unpipe(input);
    if (owned) upstream.destroy();
    else unwatch();
  }
  if (contentLength !== undefined && bytes !== contentLength) throw new Error('Upload content length mismatch');
  return bytes;
}

/** Same-directory atomic create. Never buffers a file or overwrites an existing destination. */
export async function streamProjectFile(projectDir: string, destination: string, source: Readable | AsyncIterable<Uint8Array>, options: Pick<UploadBodyOptions, "signal" | "contentLength" | "checkpoint"> & { validate?: () => void | Promise<void> } = {}) {
  const policy = await prepareProjectStorage(projectDir);
  const limit = policy.maxUploadBytes;
  checkUploadLength({ ...options, limit });
  options.signal?.throwIfAborted();
  const parent = await realpath(dirname(destination));
  const issue = projectPiWriteIssue(projectDir, destination, "file") ?? projectPiWriteIssue(await realpath(projectDir), join(parent, basename(destination)), "file");
  if (issue) throw new Error(issue);
  const temporary = join(parent, '.pinory-upload-' + randomUUID());
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const bytes = await writeUploadBody(handle, source, { ...options, limit });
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
