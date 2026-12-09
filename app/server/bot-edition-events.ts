import type { ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { HttpError } from "./http.ts";

async function* chunks(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      yield part.value;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** The Pinory session proxies account events without exposing its access token. */
export async function relayBotEditionEvents(response: ServerResponse, connect: (signal: AbortSignal) => Promise<Response>) {
  const abort = new AbortController();
  const disconnect = () => abort.abort();
  response.once("close", disconnect);
  try {
    const upstream = await connect(abort.signal);
    const mediaType = upstream.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!upstream.ok || !upstream.body || mediaType !== "text/event-stream") {
      await upstream.body?.cancel();
      throw new HttpError(upstream.status === 404 ? 404 : 502, "定时更新暂不可用");
    }
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
    await pipeline(chunks(upstream.body), response, { signal: abort.signal }).catch(() => {});
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally {
    response.off("close", disconnect);
  }
}
