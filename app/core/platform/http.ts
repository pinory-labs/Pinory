import {setTimeout as delay} from 'node:timers/promises';

/** Reopen a reset connection once for a read, inside the caller's existing deadline. */
export async function retryServiceRead<T>(method: string, request: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  try { return await request(); }
  catch (error) {
    const cause = (error as { cause?: { code?: string } } | undefined)?.cause?.code;
    if (method !== 'GET' || signal.aborted || (cause !== 'ECONNRESET' && cause !== 'UND_ERR_SOCKET')) throw error;
    await delay(200, undefined, { signal });
    return request();
  }
}

/** Only retry the idempotent range read, and only if the origin gives a short explicit retry interval. */
export async function readMarketRange(request:()=>Promise<Response>, signal:AbortSignal) {
  for(let attempt=0;;attempt++){
    signal.throwIfAborted();
    const response=await request();
    if(response.status===206 && response.body)return response.body;
    await response.body?.cancel();
    const after=response.headers.get('retry-after');
    if(attempt===0 && (response.status===429||response.status===503) && after!==null && /^\d{1,2}$/.test(after) && Number(after)<=60){
      await delay(Number(after)*1000,undefined,{signal});continue;
    }
    throw new Error(`Marketplace download interrupted (HTTP ${response.status})`);
  }
}

/** Bound streamed control responses too; Content-Length alone does not bound chunked data. */
export async function readServiceJson(response: Response, limit = 4 * 1024 * 1024): Promise<any> {
  if (Number(response.headers.get('content-length') ?? 0) > limit) { await response.body?.cancel(); throw new Error('服务返回数据过大'); }
  if (!response.body) throw new Error('服务没有返回数据');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > limit) throw new Error('服务返回数据过大'); chunks.push(value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('服务没有返回有效数据'); }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
