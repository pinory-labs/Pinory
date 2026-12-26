import { responseByteLength } from "./transfer-size.ts";

export type AppAssetProgress = { received: number; total?: number };
export const appAssetTransport = "pinory:packaged-asset";
export type AppAssetTransfer = { progress: AppAssetProgress } | { bytes: ArrayBuffer } | { error: string };
type AppAssetOptions = { signal?: AbortSignal; contentType?: string; onProgress?: (progress: AppAssetProgress) => void };

/** Read a packaged binary using the browser's HTTP cache. No App storage is needed. */
export function loadAppAsset(path: string, options: AppAssetOptions = {}): Promise<ArrayBuffer> {
  const base = new URL(".", document.baseURI);
  if (typeof window !== "undefined" && window.parent !== window && document.querySelector(`meta[name="${appAssetTransport}"]`)) {
    return loadFromHost(base, path, options);
  }
  return readPackagedAsset(base, path, options);
}

function loadFromHost(base: URL, path: string, { signal, contentType, onProgress }: AppAssetOptions): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    const close = () => { signal?.removeEventListener("abort", abort); port1.close(); };
    const abort = () => { port1.postMessage("cancel"); close(); reject(signal?.reason); };
    port1.onmessage = ({ data }: MessageEvent<AppAssetTransfer>) => {
      if ("progress" in data) {
        try { onProgress?.(data.progress); }
        catch (error) { port1.postMessage("cancel"); close(); reject(error); }
      } else {
        close();
        if ("bytes" in data) resolve(data.bytes); else reject(new Error(data.error));
      }
    };
    port1.onmessageerror = () => { port1.postMessage("cancel"); close(); reject(new Error("Could not read the App asset")); };
    signal?.addEventListener("abort", abort, { once: true });
    try { window.parent.postMessage({ type: appAssetTransport, path, contentType, progress: Boolean(onProgress) }, base.origin, [port2]); }
    catch (error) { close(); port2.close(); reject(error); }
  });
}

export async function readPackagedAsset(base: URL, path: string, { signal, contentType, onProgress }: AppAssetOptions = {}): Promise<ArrayBuffer> {
  const url = new URL(path, base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.pathname === base.pathname
    || url.username || url.password) throw new Error("Asset must be inside the App resource directory");
  const response = await fetch(url, { signal, credentials: "omit", redirect: "error" });
  if (!response.ok || !response.body || (contentType && response.headers.get("content-type")?.split(";")[0] !== contentType)) {
    await response.body?.cancel();
    throw new Error(!response.ok ? `Asset HTTP ${response.status}: ${path}` : `Invalid asset response: ${path}`);
  }
  if (!onProgress) return response.arrayBuffer();
  let total = responseByteLength(response.headers), received = 0, reported = 0;
  let lastReport = performance.now();
  try { onProgress({ received, total }); }
  catch (error) { await response.body.cancel(); throw error; }
  const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (total !== undefined && received > total) total = undefined;
      const now = performance.now();
      if (now - lastReport >= 125) {
        onProgress({ received, total });
        reported = received;
        lastReport = now;
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (received !== reported) onProgress({ received, total: total === received ? total : undefined });
    },
  }), { signal });
  return new Response(stream).arrayBuffer();
}
