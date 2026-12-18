import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { readServiceJson } from './http.ts';

export async function uploadRelease(archive: string, size: number, boundary: string, locale: string | undefined,
  signal: AbortSignal, post: (init: RequestInit) => Promise<Response>) {
  const english = locale === 'en';
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="archive"; filename="package.zip"\r\nContent-Type: application/zip\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  async function* multipart() {
    yield head;
    yield* createReadStream(archive, { signal });
    yield tail;
  }
  const body = Readable.from(multipart());
  const check = english
    ? 'Refresh the release status. If it is a draft, retry with the same version.'
    : '请刷新版本状态。如果是草稿，可以用原版本号重试。';
  try {
    const response = await post({
      method: 'POST', duplex: 'half', body: Readable.toWeb(body) as ReadableStream<Uint8Array>,
      headers: { 'content-type': 'multipart/form-data; boundary=' + boundary,
        'content-length': String(head.length + size + tail.length), 'accept-language': english ? 'en' : 'zh-CN' },
    } as RequestInit & { duplex: 'half' });
    if (response.status === 413) {
      await response.body?.cancel().catch(() => {});
      const mib = (size / 1048576).toFixed(2);
      throw new Error(english
        ? `Upload failed (HTTP 413). The ${mib} MiB ZIP exceeds the store or proxy limit. Check both limits before retrying.`
        : `上传失败（HTTP 413）。${mib} MiB 的压缩包超过商城或代理的限制，请检查两处上限后重试。`);
    }
    const result = await readServiceJson(response).catch(() => undefined);
    if (!response.ok) {
      const reason = result?.error?.message;
      throw new Error(`${english ? 'Upload failed' : '上传失败'} (HTTP ${response.status}) ${reason || check}`);
    }
    if (!result?.id || result.status !== 'review') throw new Error(
      (english ? 'The store did not confirm submission. ' : '商城尚未确认收到审核申请。') + check);
    return result;
  } catch (error) {
    if (signal.reason?.name === 'TimeoutError' || (error instanceof Error && error.name === 'TimeoutError'))
      throw new Error((english ? 'The upload timed out. ' : '上传超时。') + check);
    if (error instanceof TypeError && error.message === 'fetch failed')
      throw new Error((english ? 'The upload connection was interrupted. ' : '上传连接中断。') + check);
    throw error;
  } finally {
    body.destroy();
  }
}
