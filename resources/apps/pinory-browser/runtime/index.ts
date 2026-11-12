import { WebSocketServer } from "ws";
import type { ExtensionServerApiRequest } from "../../../extension-runtime/pinory-host.ts";

export async function handleBrowserHttp({ context, signal }: ExtensionServerApiRequest): Promise<void> {
  const { request, response, pinory } = context;
  if (!request || !response || request.method !== "POST") throw new Error("Browser App requires POST");
  let text = "";
  for await (const chunk of request) {
    text += chunk;
    if (Buffer.byteLength(text) > 1024 * 1024) throw new Error("Browser request too large");
  }
  const body = JSON.parse(text);
  const result = body.action === "tool"
    ? await pinory.browser.call(body.name, body.arguments ?? {}, { signal })
    : await pinory.browser.panel(String(body.action ?? "observe"), body.viewerId, body.payload ?? {}, { signal });
  response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(result));
}

/** The App's ordinary business WebSocket carries RFB bytes; no host port is exposed. */
export async function handleBrowserSocket({ context, signal }: ExtensionServerApiRequest): Promise<void> {
  const { request, socket, head, url, pinory } = context;
  if (!request || !socket || !url) throw new Error("Browser display context unavailable");
  const display = await pinory.browser.openDisplay(url.searchParams.get("display_ticket") ?? "");
  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024, perMessageDeflate: false });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", close);
    socket.destroy();
    wss.close();
    void pinory.browser.closeDisplay(display.id).catch(() => {});
  };
  signal?.addEventListener("abort", close, { once: true });
  socket.once("close", close);
  if (signal?.aborted) { close(); return; }
  try {
    wss.handleUpgrade(request, socket, head ?? Buffer.alloc(0), ws => {
      let pending = 0;
      ws.on("error", close);
      ws.on("message", (data, binary) => {
        if (!binary || data instanceof Array || ++pending > 32) { ws.close(1008); return; }
        void pinory.browser.writeDisplay(display.id, Buffer.from(data as Buffer).toString("base64"))
          .catch(() => ws.close(1012, "display-input-closed")).finally(() => { pending--; });
      });
      void (async () => {
        while (ws.readyState === ws.OPEN) {
          const chunk = await pinory.browser.readDisplay(display.id);
          if (ws.readyState !== ws.OPEN) return;
          if (chunk.done) { ws.close(1012, "display-closed"); return; }
          if (ws.bufferedAmount > 4 * 1024 * 1024) { ws.close(1013, "slow-viewer"); return; }
          await new Promise<void>((resolve, reject) => ws.send(Buffer.from(chunk.data!, "base64"), { binary: true }, error => error ? reject(error) : resolve()));
        }
      })().catch(() => ws.close(1012, "display-closed"));
    });
  } catch (error) { close(); throw error; }
}
